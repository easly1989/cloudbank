//go:build android || phone

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/ai"
	"github.com/easly1989/cloudbank/server/internal/auth"
	"github.com/easly1989/cloudbank/server/internal/currency"
	"github.com/easly1989/cloudbank/server/internal/httpapi"
	"github.com/easly1989/cloudbank/server/internal/phone"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// startApp runs a server with what the contract with the app says, and extra.
func startApp(t *testing.T, dir string, extra ...string) *child {
	t.Helper()
	return start(t, dir, append([]string{
		"CB_ADDR=127.0.0.1:0", "CB_APP_SECRET=" + testSecret, "CB_SECRET_KEY=test-key", "TMPDIR=" + t.TempDir(), "TZ=Europe/Rome",
	}, extra...)...)
}

// address reads the ready line.
func (c *child) address(t *testing.T) string {
	t.Helper()
	line, err := c.stdout.ReadString('\n')
	addr, ok := strings.CutPrefix(line, "CLOUDBANK_READY ")
	if err != nil || !ok {
		_ = c.Wait()
		t.Fatalf("ready line = %q, %v\n%s", line, err, c.stderr.String())
	}
	return strings.TrimSuffix(addr, "\n")
}

// code waits for the end; nothing more may have come on stdout.
func (c *child) code(t *testing.T) int {
	t.Helper()
	rest, _ := io.ReadAll(c.stdout)
	if len(rest) > 0 {
		t.Errorf("stdout has more than the ready line: %q", rest)
	}
	var exit *exec.ExitError
	if err := c.Wait(); err != nil && !errors.As(err, &exit) {
		t.Fatal(err)
	}
	if strings.Contains(c.stderr.String(), testSecret) {
		t.Error("the log has the secret")
	}
	return c.ProcessState.ExitCode()
}

func TestPhoneRefusesABadStart(t *testing.T) {
	for name, env := range map[string]string{
		"no secret":     "CB_APP_SECRET=",
		"short secret":  "CB_APP_SECRET=" + testSecret[1:],
		"every address": "CB_ADDR=0.0.0.0:0",
		"no address":    "CB_ADDR=:0",
		"another host":  "CB_ADDR=192.168.1.2:8080",
		"a name":        "CB_ADDR=localhost:0",
		"no port":       "CB_ADDR=127.0.0.1",
		"a wrong port":  "CB_ADDR=127.0.0.1:x",
	} {
		c := startApp(t, t.TempDir(), env)
		if code := c.code(t); code != 2 || c.stderr.Len() == 0 {
			t.Errorf("%s: exit %d, stderr %q; want 2 and a reason", name, code, c.stderr.String())
		}
	}
}

func TestPhoneTimeZone(t *testing.T) {
	before := time.Local
	t.Cleanup(func() { time.Local = before })
	t.Setenv("TZ", "Asia/Kolkata")
	if err := phone.UseTimeZone(); err != nil {
		t.Fatal(err)
	}
	if got := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Local().Format("15:04"); got != "05:30" {
		t.Errorf("midnight UTC = %s", got)
	}
	// A wrong one does not stop the server, and changes nothing.
	for _, tz := range []string{"", "Nowhere/None"} {
		t.Setenv("TZ", tz)
		if err := phone.UseTimeZone(); err == nil || time.Local.String() != "Asia/Kolkata" {
			t.Errorf("TZ=%q: %v, %s", tz, err, time.Local)
		}
		c := startApp(t, t.TempDir(), "TZ="+tz)
		c.address(t)
		_ = c.stdin.Close()
		if code := c.code(t); code != 0 || !strings.Contains(c.stderr.String(), "time zone is not known") {
			t.Errorf("TZ=%q: exit %d\n%s", tz, code, c.stderr.String())
		}
	}
}

func TestPhoneRunsUntilStdinEnds(t *testing.T) {
	c := startApp(t, t.TempDir())
	url := c.address(t)
	if !strings.HasPrefix(url, "http://127.0.0.1:") {
		t.Fatalf("address = %q", url)
	}
	if code, _ := call(t, "GET", url+"/healthz", testSecret, ""); code != http.StatusOK {
		t.Errorf("with the secret: %d", code)
	}
	if code, _ := call(t, "GET", url+"/healthz", "", ""); code != http.StatusForbidden {
		t.Errorf("without it: %d", code)
	}
	// net/http answers this one by itself unless told not to.
	conn, err := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(conn, "OPTIONS * HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
	if answer, _ := io.ReadAll(conn); !bytes.HasPrefix(answer, []byte("HTTP/1.1 403")) {
		t.Errorf("OPTIONS *: %q", answer)
	}
	_ = conn.Close()

	_ = c.stdin.Close()
	if code := c.code(t); code != 0 {
		t.Errorf("exit %d\n%s", code, c.stderr.String())
	}
}

// send opens a connection and leaves it open after text.
func (c *child) send(t *testing.T, url, text string) net.Conn {
	t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if _, err := io.WriteString(conn, text); err != nil {
		t.Fatal(err)
	}
	return conn
}

func TestPhoneDropsARefusedRequestWithoutItsBody(t *testing.T) {
	c := startApp(t, t.TempDir())
	conn := c.send(t, c.address(t), "POST /api/v1/app/start HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\n")
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	answer, err := io.ReadAll(conn) // ends when the server closes
	if err != nil || !bytes.HasPrefix(answer, []byte("HTTP/1.1 403")) || !bytes.Contains(answer, []byte("app_only")) {
		t.Errorf("answer = %q, %v", answer, err)
	}
}

// Whoever keeps a connection open does not keep the next server from starting.
func TestPhoneStopsInTimeForTheNext(t *testing.T) {
	dir := t.TempDir()
	c := startApp(t, dir)
	url := c.address(t)
	c.send(t, url, "")
	c.send(t, url, "GET / HTTP/1.1\r\nHost:")
	c.send(t, url, "POST /api/v1/app/start HTTP/1.1\r\nHost: x\r\nCookie: cb_app="+testSecret+"\r\nContent-Length: 10\r\n\r\n")
	time.Sleep(200 * time.Millisecond) // the server has seen them
	_ = c.stdin.Close()
	next := startApp(t, dir)
	if code := c.code(t); code != 0 {
		t.Errorf("exit %d\n%s", code, c.stderr.String())
	}
	next.address(t)
}

// A browser whose connection breaks sends its request again by itself, also a
// change that the server has already made. The next server must not repeat it.
func TestPhoneDoesNotRepeatWhatTheLastServerDid(t *testing.T) {
	dir := t.TempDir()
	c := startApp(t, dir)
	url := c.address(t)
	if code, body := call(t, "POST", url+"/api/v1/app/start", testSecret, "{}"); code != http.StatusNoContent {
		t.Fatalf("start = %d %s", code, body)
	}
	body := `{"title":"Mine","baseCurrency":"EUR"}`
	request := fmt.Sprintf("POST /api/v1/wallets HTTP/1.1\r\nHost: x\r\nCookie: cb_app=%s\r\nX-Requested-With: x\r\n"+
		"Content-Type: application/json\r\nContent-Length: %d\r\n\r\n%s", testSecret, len(body), body)
	send := func(url string) string {
		conn := c.send(t, url, request)
		_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		answer := make([]byte, 12)
		n, _ := io.ReadFull(conn, answer)
		return string(answer[:n])
	}
	if got := send(url); got != "HTTP/1.1 201" {
		t.Fatalf("answer = %q", got)
	}
	_ = c.Process.Kill()
	_ = c.Wait()

	next := strings.ToUpper(testSecret)
	url = startApp(t, dir, "CB_APP_SECRET="+next).address(t)
	if got := send(url); got != "" {
		t.Errorf("the next server answers %q, want a closed connection", got)
	}
	if _, wallets := call(t, "GET", url+"/api/v1/wallets", next, ""); strings.Count(wallets, `"title":"Mine"`) != 1 {
		t.Errorf("wallets = %s, want one", wallets)
	}
}

func TestPhoneTakesAnotherPortWhenItsOwnIsBusy(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = busy.Close() }()
	c := startApp(t, t.TempDir(), "CB_ADDR="+busy.Addr().String())
	if url := c.address(t); !strings.HasPrefix(url, "http://127.0.0.1:") || strings.HasSuffix(url, busy.Addr().String()) {
		t.Errorf("address = %q with %s busy", url, busy.Addr())
	}
}

func TestPhoneServersShareNoFolder(t *testing.T) {
	dir := t.TempDir()
	first := startApp(t, dir)
	first.address(t)
	if code := startApp(t, dir).code(t); code != 3 {
		t.Fatalf("a second server: exit %d, want 3", code)
	}
	// One that waits gets its turn when the first is killed.
	next := startApp(t, dir)
	time.Sleep(500 * time.Millisecond)
	_ = first.Process.Kill()
	next.address(t)
}

// phoneRouter is the phone's router and its gate, with every service that the
// phone keeps.
func phoneRouter(t *testing.T) (chi.Routes, http.Handler) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	opts := httpapi.Options{
		Logger: slog.New(slog.DiscardHandler), Auth: auth.NewService(db.New(st.Write())), Health: st, HotBackup: st, RateProvider: &currency.Frankfurter{},
	}
	v := reflect.ValueOf(&opts).Elem()
	for i := range v.NumField() {
		if f := v.Field(i); f.Kind() == reflect.Pointer && f.IsNil() && v.Type().Field(i).Name != "Demo" {
			f.Set(reflect.New(f.Type().Elem()))
		}
	}
	p := &phoneServer{secret: testSecret, data: phone.NewData(t.TempDir()), opened: make(chan struct{})}
	if err := p.apply(context.Background(), st, &opts, nil); err != nil {
		t.Fatal(err)
	}
	router := httpapi.New(opts)
	return router.(chi.Routes), p.gate(router)
}

func TestPhoneAnswersNothingWithoutTheSecret(t *testing.T) {
	routes, gated := phoneRouter(t)
	refused := func(method, path string, cookies ...string) {
		t.Helper()
		req := httptest.NewRequest(method, "/", nil)
		req.URL.Path = path
		req.Header.Set("X-Requested-With", "test")
		for _, c := range cookies {
			req.Header.Add("Cookie", c)
		}
		rec := httptest.NewRecorder()
		gated.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"app_only"`) {
			t.Errorf("%s %s with %q = %d %s", method, path, cookies, rec.Code, rec.Body.String())
		}
	}
	n := 0
	if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		n++
		refused(method, route)
		return nil
	}); err != nil || n < 150 {
		t.Fatalf("%d routes, %v", n, err)
	}
	for _, path := range []string{"/", "/setup", "/sw.js", "/assets/x.js", "/healthz", "/ical/1/x.ics", "/api/docs", "/api/v1/none", "//healthz", "*", ""} {
		refused("GET", path)
	}
	refused("GET", "/healthz", "cb_session=x")
	for _, c := range []string{"", testSecret[1:], testSecret + "x", strings.ToLower(testSecret)} {
		func() {
			defer func() {
				if got := recover(); got != http.ErrAbortHandler {
					t.Errorf("another secret, %q: %v", c, got)
				}
			}()
			req := httptest.NewRequest("GET", "/healthz", nil)
			req.Header.Set("Cookie", "cb_app="+c)
			gated.ServeHTTP(httptest.NewRecorder(), req)
			t.Errorf("another secret, %q, got an answer", c)
		}()
	}

	req := httptest.NewRequest("GET", "/healthz", nil)
	req.Header.Set("Cookie", "cb_app="+testSecret)
	rec := httptest.NewRecorder()
	gated.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Errorf("with the secret = %d", rec.Code)
	}
}

// go test -tags phone -v -run TestPhoneLeavesOut ./cmd/cloudbank lists what
// remains.
func TestPhoneLeavesOut(t *testing.T) {
	routes, gated := phoneRouter(t)
	gone := []string{
		"/auth/", "/setup", "/admin", "/push/", "/app-sync", "/ical/", "/bank/", "/mail/", "/backups", "/channels",
		"/digest", "/calendar-feed", "/demo/",
	}
	stay := map[string]bool{"/api/v1/auth/me": true, "/api/v1/setup/status": true}
	if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		t.Log(method, route)
		for _, g := range gone {
			if strings.Contains(route, g) && !stay[route] {
				t.Errorf("%s %s is still there", method, route)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/sw.js", nil)
	req.Header.Set("Cookie", "cb_app="+testSecret)
	rec := httptest.NewRecorder()
	gated.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Errorf("/sw.js = %d", rec.Code)
	}
}

func TestPhoneHasOnePerson(t *testing.T) {
	dir := t.TempDir()
	c := startApp(t, dir)
	url := c.address(t)
	do := func(method, path, body string, want int) map[string]any {
		t.Helper()
		code, answer := call(t, method, url+path, testSecret, body)
		if code != want {
			t.Fatalf("%s %s = %d %s, want %d", method, path, code, answer, want)
		}
		var out map[string]any
		_ = json.Unmarshal([]byte(answer), &out)
		return out
	}
	if got := do("GET", "/api/v1/setup/status", "", 200); got["needsSetup"] != true || got["app"] != true {
		t.Errorf("setup status before = %v", got)
	}
	do("GET", "/api/v1/auth/me", "", 401)
	do("POST", "/api/v1/app/catch-up", "", 204) // nothing to do yet

	// All of these at once make one person.
	together(4, func() { do("POST", "/api/v1/app/start", "{}", 204) })
	if got := do("GET", "/api/v1/setup/status", "", 200); got["needsSetup"] != false || got["app"] != true {
		t.Errorf("setup status after = %v", got)
	}
	me := do("GET", "/api/v1/auth/me", "", 200)
	if me["isAdmin"] != false || me["locale"] != "it" {
		t.Errorf("me = %v", me)
	}

	// A bill due for ten days, asked for by the app several times at once.
	id := func(m map[string]any) string { t.Helper(); return fmt.Sprintf("%.0f", m["id"]) }
	wallet := "/api/v1/wallets/" + id(do("POST", "/api/v1/wallets", `{"title":"Mine","baseCurrency":"EUR"}`, 201))
	_, currencies := call(t, "GET", url+wallet+"/currencies", testSecret, "")
	var cur []struct{ ID int64 }
	if err := json.Unmarshal([]byte(currencies), &cur); err != nil || len(cur) != 1 {
		t.Fatalf("currencies = %s, %v", currencies, err)
	}
	account := id(do("POST", wallet+"/accounts", fmt.Sprintf(`{"name":"A","type":"checking","currencyId":%d}`, cur[0].ID), 201))
	payee := id(do("POST", wallet+"/payees", `{"name":"Landlord"}`, 201))
	template := id(do("POST", wallet+"/templates", `{"name":"Rent","amount":-100,"accountId":`+account+`,"payeeId":`+payee+`}`, 201))
	due := time.Now().UTC().AddDate(0, 0, -9).Format("2006-01-02")
	do("POST", wallet+"/schedules", `{"templateId":`+template+`,"unit":"day","everyN":1,"nextDue":"`+due+`","autoPost":true}`, 201)
	together(4, func() { do("POST", "/api/v1/app/catch-up", "", 204) })

	// The next start has a new secret, the same person and the same data.
	_ = c.stdin.Close()
	if code := c.code(t); code != 0 {
		t.Fatalf("exit %d\n%s", code, c.stderr.String())
	}
	next := strings.ToUpper(testSecret)
	c = startApp(t, dir, "CB_APP_SECRET="+next)
	url = c.address(t)
	if code, body := call(t, "GET", url+"/api/v1/auth/me", next, ""); code != 200 || !strings.Contains(body, `"username":"phone"`) {
		t.Errorf("me = %d %s", code, body)
	}
	if code, body := call(t, "GET", url+wallet+"/transactions/register?accountId="+account, next, ""); code != 200 || strings.Count(body, `"amount":-100`) != 10 {
		t.Errorf("transactions = %d %s, want ten", code, body)
	}
	if _, body := call(t, "GET", url+"/api/v1/notifications", next, ""); strings.Contains(body, "new_device") {
		t.Errorf("the app's own start was announced: %s", body)
	}
}

// ask is call as the app, with the answer that is wanted.
func ask(t *testing.T, method, url, body string, want int) map[string]any {
	t.Helper()
	code, answer := call(t, method, url, testSecret, body)
	if code != want {
		t.Fatalf("%s %s = %d %s, want %d", method, url, code, answer, want)
	}
	var out map[string]any
	_ = json.Unmarshal([]byte(answer), &out)
	return out
}

func id(made map[string]any) string { return fmt.Sprintf("%.0f", made["id"]) }

func TestPhoneReminders(t *testing.T) {
	c := startApp(t, t.TempDir(), closedEnv+"=1")
	url := c.address(t)
	do := func(method, path, body string, want int) map[string]any {
		t.Helper()
		return ask(t, method, url+path, body, want)
	}
	remind := func(want int) map[string]any { t.Helper(); return do("POST", "/api/v1/app/reminders", "", want) }
	remind(204) // nobody there yet
	do("POST", "/api/v1/app/start", "{}", 204)
	// It returns where the account's limits are.
	bill := func(wallet, payee string) string {
		t.Helper()
		w := "/api/v1/wallets/" + id(do("POST", "/api/v1/wallets", `{"title":"`+wallet+`","baseCurrency":"EUR"}`, 201))
		_, currencies := call(t, "GET", url+w+"/currencies", testSecret, "")
		var cur []struct{ ID int64 }
		if err := json.Unmarshal([]byte(currencies), &cur); err != nil || len(cur) != 1 {
			t.Fatalf("currencies = %s, %v", currencies, err)
		}
		account := id(do("POST", w+"/accounts", fmt.Sprintf(`{"name":"A","type":"checking","currencyId":%d}`, cur[0].ID), 201))
		who := id(do("POST", w+"/payees", `{"name":"`+payee+`"}`, 201))
		template := id(do("POST", w+"/templates", `{"name":"`+payee+`","amount":-98765,"accountId":`+account+`,"payeeId":`+who+`}`, 201))
		due := time.Now().UTC().Format("2006-01-02")
		do("POST", w+"/schedules", `{"templateId":`+template+`,"unit":"month","everyN":1,"nextDue":"`+due+`","autoPost":false}`, 201)
		return w + "/notifications/thresholds/" + account
	}
	seen := func(r map[string]any) {
		t.Helper()
		do("POST", "/api/v1/app/reminders/seen", fmt.Sprintf(`{"upTo":%.0f}`, r["upTo"]), 204)
	}

	remind(204) // somebody, without accounts
	limits := bill("Casa", "Landlord")
	var one map[string]any
	// The timers look at the same moment; then the app dies before it remembers.
	together(4, func() { do("POST", "/api/v1/app/catch-up", "", 204) })
	for range 2 {
		one = remind(200)
		if one["title"] != "Scadenze in arrivo" || one["body"] != "Casa" || one["entry"] != one["upTo"] {
			t.Errorf("one bill = %v", one)
		}
	}
	seen(one)
	remind(204)

	bill("Studio", "Notary")
	bill("Barca", "Harbour")
	two := remind(200)
	if two["title"] != "Il tuo riepilogo: 2 notifiche" || strings.Count(fmt.Sprint(two["body"]), "\n") != 1 || two["entry"] != nil {
		t.Errorf("two bills = %v", two)
	}
	for _, private := range []string{"987", "Notary", "Harbour"} {
		if strings.Contains(fmt.Sprint(two), private) {
			t.Errorf("a locked phone would show %q: %v", private, two)
		}
	}
	// Read in the app: nothing left to say, though nobody called seen.
	do("POST", "/api/v1/notifications/read-all", "", 204)
	remind(204)

	// The money watch came by when nobody was there, and its next time is minutes away.
	do("PUT", "/api/v1/notifications/preferences", `{"kind":"low_balance","channel":"inapp","enabled":true}`, 204)
	do("PUT", limits, `{"lowUnder":100}`, 200)
	if low := remind(200); low["title"] != "Un avviso da CloudBank" || low["body"] != "Casa" {
		t.Errorf("a low balance = %v", low)
	}
	bill("Garage", "Notary")
	if both := remind(200); both["body"] != "• Scadenze in arrivo: Garage\n• Un avviso da CloudBank: Casa" {
		t.Errorf("a low balance and a bill = %v", both)
	}
	do("POST", "/api/v1/app/reminders/seen", "no", 400)
}

// A server for a reminder asks nobody for rates and makes no AI report. Both come
// as soon as the app is on the screen.
func TestPhoneSendsNothingForAReminder(t *testing.T) {
	asked := make(chan struct{}, 100)
	rates := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked <- struct{}{}
		_, _ = io.WriteString(w, `{"base":"EUR","date":"2026-01-02","rates":{"USD":1.1}}`)
	}))
	defer rates.Close()
	dir := t.TempDir()
	c := startApp(t, dir, closedEnv+"=1", "CB_RATE_URL="+rates.URL)
	api := c.address(t) + "/api/v1"
	ask(t, "POST", api+"/app/start", "{}", 204)
	wallet := api + "/wallets/" + id(ask(t, "POST", api+"/wallets", `{"title":"Casa","baseCurrency":"EUR"}`, 201))
	ask(t, "POST", wallet+"/currencies", `{"isoCode":"USD"}`, 201)
	<-asked // its first rate: the person adds it
	ask(t, "PUT", api+"/ai/settings", `{"enabled":true,"baseUrl":"http://127.0.0.1:1","model":"m","features":{"reports":true}}`, 200)
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	// The app would look for unusual transactions as soon as this is turned on.
	// On the 1st a report is due from 7:00, so it is later than that there.
	zone := "UTC"
	if time.Now().UTC().Hour() < 7 {
		zone = "Etc/GMT-12"
	}
	for _, change := range []string{
		`UPDATE ai_settings SET unusual_on = 1`,
		`INSERT INTO notification_settings (user_id, timezone) SELECT user_id, '` + zone + `' FROM ai_settings`,
	} {
		if _, err := st.Write().ExecContext(t.Context(), change); err != nil {
			t.Fatal(err)
		}
	}
	// What each of the AI's two timers leaves behind, also when there is nothing to say.
	runs := func() (reports, looks bool) {
		t.Helper()
		err := st.Read().QueryRowContext(t.Context(), `SELECT EXISTS (SELECT 1 FROM ai_report_runs), EXISTS (SELECT 1 FROM ai_unusual_scans)`).Scan(&reports, &looks)
		if err != nil {
			t.Fatal(err)
		}
		return reports, looks
	}

	ask(t, "POST", api+"/app/reminders", "", 204)
	if reports, looks := runs(); len(asked) != 0 || reports || looks {
		t.Fatalf("with the app closed: rates %d, AI reports %v, unusual %v", len(asked), reports, looks)
	}
	ask(t, "POST", api+"/app/catch-up", "", 204)
	select {
	case <-asked:
	case <-time.After(20 * time.Second):
		t.Error("no rates with the app open")
	}
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		reports, looks := runs()
		if reports && looks {
			break
		}
		if time.Now().After(end) {
			t.Fatalf("with the app open: AI reports %v, unusual %v", reports, looks)
		}
	}
}

// What may reach the network waits for the app to be on the screen, when the
// app says that it is not.
func TestPhoneStaysQuietWhileClosed(t *testing.T) {
	for _, closed := range []string{"", "1"} {
		t.Setenv(closedEnv, closed)
		st, err := store.Open(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = st.Close() })
		p := &phoneServer{data: phone.NewData(t.TempDir()), opened: make(chan struct{})}
		opts := httpapi.Options{Auth: auth.NewService(db.New(st.Write())), AI: ai.NewService(st.Read(), st.Write())}
		if err := p.apply(t.Context(), st, &opts, nil); err != nil {
			t.Fatal(err)
		}
		ended, end := context.WithCancel(t.Context())
		end()
		if closed == "" {
			ended = t.Context()
		}
		ran := false
		p.whenOpen(ended, func() { ran = true })
		if ran != (closed == "") {
			t.Errorf("closed %q: ran = %v", closed, ran)
		}
	}
}

func together(n int, f func()) {
	var wg sync.WaitGroup
	for range n {
		wg.Go(f)
	}
	wg.Wait()
}
