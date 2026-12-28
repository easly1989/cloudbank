package httpapi

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/appsync"
)

// seeded is the database seedBase makes the first time, and who is signed in.
var seeded struct {
	once sync.Once
	db   []byte
	hc   *http.Client
}

// seedBase is a wallet as a phone finds it, on the server. Each has a database
// of its own, a copy of the first.
func seedBase(t *testing.T) *testClient {
	t.Helper()
	seeded.once.Do(func() {
		c := seedFirst(t)
		file := filepath.Join(t.TempDir(), "cloudbank.db")
		if err := c.st.Backup(t.Context(), file); err != nil {
			t.Fatal(err)
		}
		seeded.db, _ = os.ReadFile(file)
		seeded.hc = c.hc
	})
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "cloudbank.db"), seeded.db, 0o600); err != nil {
		t.Fatal(err)
	}
	c := openTestAPI(t, dir)
	c.hc = seeded.hc
	return c
}

func seedFirst(t *testing.T) *testClient {
	t.Helper()
	c := newTestAPI(t)
	setupAdmin(c)
	r := &recorder{testClient: c}
	w := r.send("POST", "/wallets", obj{"title": "Home", "baseCurrency": "EUR"})
	base := fmt.Sprintf("/wallets/%d", w)
	acc := r.send("POST", base+"/accounts", obj{"name": "Checking", "type": "checking", "initialBalance": 1000000})
	food := r.send("POST", base+"/categories", obj{"name": "Food"})
	market := r.send("POST", base+"/payees", obj{"name": "Market"})
	for i := range 6 {
		r.send("POST", base+"/transactions", obj{
			"accountId": acc, "date": fmt.Sprintf("2026-01-%02d", i+1), "amount": -100 - i, "payeeId": market, "categoryId": food, "tags": []string{"home"},
		})
	}
	return c
}

// decoy is a number that is also the id of the phone's first account.
var decoy = appsync.Block("accounts")

// everything makes each request the app may queue, on rows it has just made
// wherever it can: a phone's own numbers go everywhere an id goes.
func everything(p *recorder) {
	day := func(n int) string { return time.Now().UTC().AddDate(0, 0, n).Format(time.DateOnly) }
	last := func(table string) int64 { return sqlInt(p.t, p.testClient, `SELECT MAX(id) FROM `+table) }

	trip := p.send("POST", "/wallets", obj{"title": "Trip", "baseCurrency": "EUR"})
	w := fmt.Sprintf("/wallets/%d", trip)
	one := func(kind string, id int64) string { return fmt.Sprintf("%s/%s/%d", w, kind, id) }

	usd := p.send("POST", w+"/currencies", obj{"isoCode": "USD"})
	gbp := p.send("POST", w+"/currencies", obj{"isoCode": "GBP"})
	p.send("PATCH", one("currencies", usd), obj{"rate": 0.5})
	p.send("POST", one("currencies", usd)+"/base", nil)
	p.send("DELETE", one("currencies", gbp), nil)

	cash := p.send("POST", w+"/accounts", obj{"name": "Cash", "type": "cash", "currencyId": usd, "notes": fmt.Sprint(decoy)})
	bank := p.send("POST", w+"/accounts", obj{"name": "Bank", "type": "checking", "currencyId": usd})
	house := p.send("POST", w+"/accounts", obj{"name": "House", "type": "asset", "currencyId": usd})
	gone := p.send("POST", w+"/accounts", obj{"name": "Gone", "type": "cash", "currencyId": usd})
	p.send("PATCH", one("accounts", bank), obj{"name": "Bank 2", "type": "checking", "currencyId": usd, "initialBalance": decoy})
	p.send("POST", w+"/accounts/reorder", []obj{{"id": bank, "position": 0}, {"id": cash, "position": 1, "groupName": "g"}})
	p.send("DELETE", one("accounts", gone), nil)
	val := p.send("POST", one("accounts", house)+"/valuations", obj{"date": "2026-01-01", "value": 5})
	p.send("PATCH", fmt.Sprintf("%s/valuations/%d", one("accounts", house), val), obj{"date": "2026-02-01", "value": 6})
	p.send("DELETE", fmt.Sprintf("%s/valuations/%d", one("accounts", house), val), nil)

	food := p.send("POST", w+"/categories", obj{"name": "Food"})
	bar := p.send("POST", w+"/categories", obj{"name": "Bar", "parentId": food})
	misc := p.send("POST", w+"/categories", obj{"name": "Misc"})
	bin := p.send("POST", w+"/categories", obj{"name": "Bin"})
	p.send("PATCH", one("categories", misc), obj{"name": "Other", "parentId": food})
	p.send("PATCH", w, obj{"title": "Trip 2", "billsCategoryId": food})

	market := p.send("POST", w+"/payees", obj{"name": "Market", "defaultCategoryId": bar})
	kiosk := p.send("POST", w+"/payees", obj{"name": "KIOSK 1"})
	kiosk2 := p.send("POST", w+"/payees", obj{"name": "KIOSK 2"})
	shop := p.send("POST", w+"/payees", obj{"name": "Shop"})
	p.send("PATCH", one("payees", shop), obj{"name": "Shop 2", "defaultCategoryId": bar, "defaultPaymentMode": 3})

	home := p.send("POST", w+"/tags", obj{"name": "home"})
	work := p.send("POST", w+"/tags", obj{"name": "work"})
	old := p.send("POST", w+"/tags", obj{"name": "old"})
	p.send("PATCH", one("tags", work), obj{"name": "job"})
	p.send("DELETE", one("tags", old), nil)

	car := p.send("POST", w+"/vehicles", obj{"name": "Car"})
	bike := p.send("POST", w+"/vehicles", obj{"name": "Bike"})
	p.send("PATCH", one("vehicles", car), obj{"name": "Car", "plate": "AB123"})

	txn := func(more obj) int64 {
		body := obj{"accountId": cash, "date": "2026-03-01", "amount": -1000}
		for k, v := range more {
			body[k] = v
		}
		return p.send("POST", w+"/transactions", body)
	}
	coffee := txn(obj{
		"payeeId": market, "categoryId": bar, "vehicleId": car, "tags": []string{"home", "new"}, "amount": -decoy,
		"memo": fmt.Sprint(decoy), "info": fmt.Sprintf("acc=%d&ids=%d", decoy, decoy),
	})
	split := txn(obj{"splits": []obj{{"categoryId": bar, "amount": -300, "memo": "a"}, {"categoryId": misc, "amount": -700}}})
	p.send("PATCH", one("transactions", split), obj{
		"accountId": bank, "date": "2026-03-02", "amount": -900, "splits": []obj{{"categoryId": food, "amount": -400}, {"categoryId": bar, "amount": -500}}, "tags": []string{"home"},
	})
	dup1, dup2 := txn(obj{"payeeId": kiosk}), txn(obj{"payeeId": kiosk2})
	p.send("PATCH", one("transactions", dup1)+"/status", obj{"status": 1})
	p.send("POST", w+"/transactions/duplicates/dismiss", obj{"aId": dup1, "bId": dup2})
	txn(obj{})
	p.send("POST", w+"/transactions/duplicates/dismiss-all", nil)
	p.send("POST", w+"/transactions/duplicates/dismiss-probably-fine", nil)
	p.send("POST", w+"/transactions/bulk", obj{"ids": []int64{coffee, dup1}, "field": "category", "value": misc})
	p.send("POST", w+"/transactions/bulk", obj{"ids": []int64{dup1}, "field": "payee", "value": shop})
	p.send("POST", w+"/transactions/bulk", obj{"ids": []int64{dup2}, "field": "payee", "value": nil})
	p.send("POST", w+"/transactions/bulk", obj{"ids": []int64{dup1, dup2}, "field": "status", "value": 2})
	p.send("POST", w+"/transactions/bulk-tags", obj{"ids": []int64{dup1, dup2}, "tags": []string{"bulk", "home"}})
	p.send("POST", w+"/transactions/bulk-categorize", obj{"rows": []obj{{"id": dup1, "categoryId": bar}, {"id": dup2, "categoryId": food}}})
	merge := func() string {
		p.send("POST", w+"/transactions/merge", obj{"keepId": dup1, "dropId": dup2, "take": []string{"tags"}})
		return p.queue[len(p.queue)-1].Token
	}
	p.send("DELETE", w+"/transactions/merge?token="+merge(), nil)
	p.send("DELETE", w+"/transactions/merge?token="+merge(), nil)
	merge()
	stray, spare := txn(obj{"status": 2}), txn(nil)
	p.send("PATCH", one("transactions", stray)+"/status", obj{"status": 0, "replacementId": spare})
	p.send("PATCH", one("transactions", stray)+"/account", obj{"accountId": bank})
	p.send("DELETE", one("transactions", split), nil)
	p.send("POST", w+"/transactions/bulk-delete", obj{"ids": []int64{txn(nil), txn(nil)}})

	file := p.upload(trip, coffee, "receipt è.txt", []byte("one"))
	p.upload(trip, coffee, "b.txt", []byte("two"))
	p.send("DELETE", one("attachments", file), nil)

	p.send("POST", w+"/import/commit", obj{"accountId": cash, "rows": []obj{
		{"date": day(-7), "amount": -5000, "memo": "mail", "payee": "market", "category": "Food:Pizza", "tags": []string{"home", "imp"}, "importRef": "mail:1"},
		{"date": day(-6), "amount": -5000, "memo": "bank", "payee": "Newcomer", "category": "Fresh:One", "importRef": "b:1"},
		{"date": day(-5), "amount": -10, "memo": "settled", "importRef": "b:2", "updateId": dup1},
	}})
	booked := last("transactions")
	p.send("PUT", one("transactions", booked-1)+"/snooze", obj{"until": day(3)})
	p.send("DELETE", one("transactions", booked-1)+"/snooze", nil)
	p.send("PUT", one("transactions", booked-1)+"/snooze", obj{"until": day(4)})
	p.send("POST", w+"/transactions/merge-mail", obj{"mailId": booked - 1, "bankId": booked})
	mapping := obj{"columns": []string{"Date", "Amount"}, "mapping": obj{"date": 0, "amount": 1}, "dateFormat": "iso", "decimalChar": "."}
	p.send("PUT", w+"/import/csv-mappings", mapping)
	p.send("PUT", w+"/import/csv-mappings", mapping)
	p.send("DELETE", one("import/csv-mappings", last("csv_mappings")), nil)

	late := txn(obj{"date": day(400), "status": 2})
	txn(obj{"date": day(401), "status": 2})
	p.send("POST", w+"/integrity/resolve", obj{"type": "future_reconciled", "action": "ignore", "ids": []int64{late}})
	p.send("POST", w+"/integrity/fix", obj{"type": "future_reconciled"})

	move := p.send("POST", w+"/transfers", obj{"fromAccountId": cash, "toAccountId": bank, "date": "2026-03-05", "fromAmount": 100, "memo": "move"})
	p.send("PATCH", one("transfers", move), obj{"date": "2026-03-06", "fromAmount": 200})
	p.send("DELETE", one("transfers", p.send("POST", w+"/transfers", obj{"fromAccountId": bank, "toAccountId": cash, "date": "2026-03-05", "fromAmount": 1})), nil)

	rent := p.send("POST", w+"/templates", obj{"name": "Rent", "accountId": cash, "amount": -800, "payeeId": market, "categoryId": bar, "tags": []string{"home"}})
	top := p.send("POST", w+"/templates", obj{"name": "Top up", "accountId": bank, "amount": -50, "isTransfer": true, "toAccountId": cash})
	parts := p.send("POST", w+"/templates", obj{"name": "Parts", "accountId": bank, "amount": -50, "splits": []obj{{"categoryId": bar, "amount": -20}, {"categoryId": food, "amount": -30}}})
	p.send("PATCH", one("templates", parts), obj{"name": "Parts", "accountId": cash, "amount": -60, "splits": []obj{{"categoryId": bar, "amount": -20}, {"categoryId": food, "amount": -40}}})
	p.send("DELETE", one("templates", p.send("POST", fmt.Sprintf("%s/templates/from-transaction/%d", w, coffee), obj{"name": "Again"})), nil)
	txn(obj{"templateId": rent})
	plan := p.send("POST", w+"/schedules", obj{"templateId": rent, "unit": "month", "everyN": 1, "nextDue": "2026-02-01"})
	weekly := p.send("POST", w+"/schedules", obj{"templateId": top, "unit": "week", "everyN": 1, "nextDue": "2026-02-02"})
	p.send("PATCH", one("schedules", plan), obj{"templateId": rent, "unit": "month", "everyN": 2, "nextDue": "2026-02-03"})
	p.send("POST", one("schedules", plan)+"/post", nil)
	p.send("PATCH", one("transactions", last("transactions")), obj{"accountId": cash, "date": "2026-02-04", "amount": -810})
	p.send("POST", one("schedules", plan)+"/post", obj{"amount": -900, "date": "2026-04-04", "status": 1})
	p.send("POST", one("schedules", plan)+"/skip", nil)
	p.send("POST", one("schedules", plan)+"/apply-payee", nil)
	p.send("POST", one("schedules", weekly)+"/post", nil)
	p.send("DELETE", one("schedules", weekly), nil)
	p.send("POST", w+"/schedules/proposals/ignore", obj{"payeeId": market, "cadence": "monthly"})

	rule := func(more obj) obj {
		body := obj{"matchField": "memo", "matchType": "contains", "pattern": "x", "setCategoryId": bar, "applyOnManual": true, "applyOnImport": true}
		for k, v := range more {
			body[k] = v
		}
		return body
	}
	r1 := p.send("POST", w+"/assignments", rule(obj{"matchAccountId": cash, "setPayeeId": shop, "setTags": []string{"ruled"}}))
	r2 := p.send("POST", w+"/assignments", rule(obj{"pattern": fmt.Sprint(decoy), "setPayeeId": market}))
	p.send("PATCH", one("assignments", r1), rule(obj{"pattern": "settled", "setPayeeId": market}))
	p.send("POST", w+"/assignments/reorder", obj{"ids": []int64{r2, r1}})
	p.send("POST", w+"/assignments/apply", obj{"accountId": cash, "assignmentId": r1, "onlyFillEmpty": true})
	p.send("DELETE", one("assignments", r2), nil)

	p.send("PUT", one("budgets", bar), obj{"year": 2026, "mode": "same", "same": 1000})
	p.send("PUT", one("budgets", bar), obj{"year": 2026, "mode": "monthly", "monthly": []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}})
	p.send("PUT", one("budgets", food), obj{"year": 2026, "mode": "same", "same": 9})
	p.send("DELETE", one("budgets", food)+"?year=2026", nil)

	goal := p.send("POST", w+"/goals", obj{"name": "Bike", "targetAmount": 1000, "accountId": bank})
	p.send("PATCH", one("goals", goal), obj{"name": "Bike 2", "targetAmount": 1100, "accountId": cash})
	bit := p.send("POST", one("goals", goal)+"/contributions", obj{"date": "2026-01-01", "amount": 5})
	p.send("DELETE", fmt.Sprintf("%s/contributions/%d", one("goals", goal), bit), nil)
	again := p.send("POST", one("goals", goal)+"/repeats", obj{"date": "2026-01-01", "amount": 5, "unit": "month", "everyN": 1})
	p.send("PATCH", fmt.Sprintf("%s/repeats/%d", one("goals", goal), again), obj{"date": "2026-01-01", "amount": 6, "unit": "month", "everyN": 1})
	p.send("POST", "/wallets/1/dashboard/pins", obj{"kind": "account", "accountId": 1})
	view := fmt.Sprintf("tab=trend&acc=%d%%2C%d&v=%d&cat=%d&pe=%d&q=%d", cash, bank, car, bar, market, decoy)
	for _, body := range []obj{
		{"kind": "account", "accountId": cash}, {"kind": "budget", "categoryId": bar}, {"kind": "goal", "goalId": goal},
		{"kind": "report", "report": view}, {"kind": "report", "report": view}, {"kind": "account", "accountId": bank},
	} {
		p.send("POST", w+"/dashboard/pins", body)
	}
	p.send("DELETE", one("dashboard/pins", last("dashboard_pins")), nil)
	p.send("DELETE", fmt.Sprintf("%s/repeats/%d", one("goals", goal), again), nil)
	p.send("POST", one("goals", goal)+"/close", obj{"date": "2026-02-01"})
	p.send("POST", one("goals", goal)+"/reopen", nil)
	p.send("DELETE", one("goals", p.send("POST", w+"/goals", obj{"name": "Bin", "targetAmount": 1})), nil)

	p.send("POST", w+"/payees/cleanup", obj{"groups": []obj{{"name": "Kiosk", "payeeIds": []int64{kiosk, kiosk2}, "rule": "kiosk"}}})
	p.send("DELETE", w+"/payees/cleanup", nil)
	p.send("POST", one("payees", kiosk)+"/merge", obj{"targetId": market})
	p.send("DELETE", one("payees", kiosk2), nil)
	p.send("POST", one("categories", misc)+"/merge", obj{"targetId": food})
	p.send("DELETE", fmt.Sprintf("%s?reassignTo=%d", one("categories", bin), bar), nil)
	p.send("POST", one("tags", work)+"/merge", obj{"targetId": home})
	p.send("DELETE", one("vehicles", bike), nil)

	p.send("PATCH", "/auth/me", obj{"preferences": obj{
		"defaultAccountId": cash, "sidebarAccountIds": []int64{bank, 1}, "seen": decoy,
		"savedReports": []obj{{"name": fmt.Sprint(decoy), "walletId": trip, "search": "?" + view}},
		"lastBackupAt": map[string]string{fmt.Sprint(trip): "2026-03-01", "1": "2026-03-02"},
	}})
}

// Every request the app may queue gives the data it gives online: the server
// that gets them from the phone and one that gets them from the web are alike
// after each.
func TestReplayEveryQueuedRoute(t *testing.T) {
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	online, web, phone := c.twin(), &recorder{testClient: c.twin()}, c.phone()
	everything(web)
	everything(phone)
	if len(web.queue) != len(phone.queue) {
		t.Fatalf("%d requests online, %d on the phone", len(web.queue), len(phone.queue))
	}

	m := newMirror(t, c, credential, 1)
	m.pull()
	seen := map[string]bool{}
	for i, q := range phone.queue {
		allDone(t, []replayRequest{q}, replay(t, c, credential, m.cursor, q))
		if web.queue[i].Method == "DELETE" && strings.Contains(web.queue[i].Path, "token=") {
			// Each server has a token of its own.
			var undo string
			_ = online.st.Read().QueryRow(`SELECT json_extract(undo, '$.token') FROM transaction_merges`).Scan(&undo)
			web.queue[i].Path, _, _ = strings.Cut(web.queue[i].Path, "token=")
			web.queue[i].Path += "token=" + undo
		}
		if status, out := online.online(web.queue[i]); status >= 400 {
			t.Fatalf("online %s %s %s = %d %v", q.Method, web.queue[i].Path, web.queue[i].Body, status, out)
		}
		sameContents(t, fmt.Sprintf("after %d, %s %s %s", i, q.Method, q.Path, q.Body), contents(t, c), contents(t, online))
		m.pull()
		if t.Failed() {
			t.FailNow()
		}
		k, _ := matchQueued(q.Method, q.Path)
		seen[k.route] = true
	}
	for route, mode := range offlineRoutes {
		if mode == offlineQueue && !seen[route] {
			t.Errorf("everything has no %s: add one", route)
		}
	}
	if a, b := files(t, c), files(t, online); a != b || a != 1 {
		t.Errorf("%d files on the server, %d online, want 1", a, b)
	}

	// The whole queue again, and nothing moves.
	before := contents(t, c)
	allDone(t, phone.queue, replay(t, c, credential, cursor(t, c, credential), phone.queue...))
	sameContents(t, "sent again", contents(t, c), before)
	if n := sqlInt(t, c, `SELECT COUNT(*) FROM sync_receipts`); n != int64(len(phone.queue)) {
		t.Errorf("%d receipts for %d requests", n, len(phone.queue))
	}

	rows, adopted := map[phoneRow]int64{}, map[phoneRow]bool{} // looked up once
	translated := func() []string {
		out := make([]string, len(phone.queue))
		if err := c.replay.ops.Do(t.Context(), func(ctx context.Context) error {
			for i, q := range phone.queue {
				k, _ := matchQueued(q.Method, q.Path)
				tr := newTranslation(ctx, c.replay.ops.DB(), 1)
				tr.rows, tr.adopted = rows, adopted
				k, err := tr.call(k, q.Body, readBody(q.Body), q.Token)
				if err != nil {
					return err
				}
				out[i] = k.target() + " " + string(k.body)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return out
	}
	want := translated()
	for i, s := range want {
		for _, d := range regexp.MustCompile(`\d{16}`).FindAllString(s, -1) {
			if n, _ := strconv.ParseInt(d, 10, 64); appsync.IsLocalID(n) && n != decoy {
				t.Errorf("%s %s still says %s: %s", phone.queue[i].Method, phone.queue[i].Path, d, s)
			}
		}
	}
	// Each line of the maps is needed by one of the requests above.
	needed := func(name string, m map[string]string) {
		for _, key := range slices.Collect(maps.Keys(m)) {
			table := m[key]
			if table == "" {
				continue
			}
			delete(m, key)
			if slices.Equal(translated(), want) {
				t.Errorf("nothing in everything needs %s of %s", key, name)
			}
			m[key] = table
		}
	}
	needed("pathIDs", pathIDs)
	needed("bodyIDs", bodyIDs)
	needed("bulkIDs", bulkIDs)
	needed("reportIDs", reportIDs)
	for route, m := range routeIDs {
		needed(route, m)
	}
	for route, m := range queryKeys {
		needed(route, m)
	}
}

func TestReplayTakesOnlyWhatIsQueued(t *testing.T) {
	t.Parallel()
	skipInOps(t)
	c := seedBase(t)
	credential := link(t, c)
	before := contents(t, c)
	n := 0
	refused := func(method, path string) {
		t.Helper()
		n++
		res := replay(t, c, credential, cursor(t, c, credential), replayRequest{ID: fmt.Sprint("r", n), Method: method, Path: path, Body: []byte("{}")})[0]
		if res.Result != replayRefused || res.Code != "not_allowed" {
			t.Errorf("%s %s = %+v", method, path, res)
		}
	}
	for route, mode := range offlineRoutes {
		if mode != offlineQueue {
			method, pattern, _ := strings.Cut(route, " ")
			refused(method, "/api/v1"+regexp.MustCompile(`\{[^}]+\}`).ReplaceAllString(pattern, "1"))
		}
	}
	for _, r := range []string{
		"GET /api/v1/wallets/1/transactions", "TRACE /api/v1/wallets", "post /api/v1/wallets", "PUT /api/v1/wallets",
		"POST /wallets", "POST wallets", "POST https://elsewhere/api/v1/wallets", "POST //api/v1/wallets", "POST /api/v1//wallets", "POST /api/v1/wallets/",
		"POST /api/v1/app-sync/replay", "POST /api/v1/app-sync/../wallets", "POST /api/v1/wallets/1/../2/accounts", "POST /api/v1/./wallets",
		"POST /api/v1/wallets/1%2Faccounts", "POST /api/v1/wallets/1/%61ccounts", "PATCH /api/v1/wallets/%31", "PATCH /api/v1/wallets/01",
		"PATCH /api/v1/wallets/+1", "PATCH /api/v1/wallets/0", "PATCH /api/v1/wallets/-1", "PATCH /api/v1/wallets/1#", "PATCH /api/v1/wallets/1;x",
		"PATCH /api/v1/wallets/99999999999999999999", "POST /api/v1/wallets?x=1", "POST /api/v1/wallets?%zz",
		"DELETE /api/v1/wallets/1/categories/1?reassignTo=1&reassignTo=2", "DELETE /api/v1/wallets/1/categories/1?token=1",
	} {
		method, path, _ := strings.Cut(r, " ")
		refused(method, path)
	}
	sameContents(t, "after what is not queued", contents(t, c), before)
	if _, ok := matchQueued(http.MethodDelete, "/api/v1/wallets/1/categories/1?reassignTo=2"); !ok {
		t.Error("a good one is refused too")
	}
}
