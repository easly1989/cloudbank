package ai

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strings"
	"testing"
)

// The address in a restored backup may be somebody else's (#1060): what the page
// shows is the host that the client dials, for each address that a save takes.
func TestReadableURLIsWhatIsDialled(t *testing.T) {
	svc, _, uid, _ := newFixture(t)
	svc.AllowLocal()
	ctx := context.Background()
	var dialled string
	hc := &http.Client{Transport: &http.Transport{DialContext: func(_ context.Context, _, addr string) (net.Conn, error) {
		dialled = addr
		return nil, errors.New("no network here")
	}}}
	long := strings.Repeat("a", 300)
	cyrillic := strings.Repeat("\u0430", 60)
	for _, c := range []struct{ base, want, dials string }{
		{"https://api.example.com", "api.example.com", "api.example.com:443"},
		{" https://api.example.com/v1/ ", "api.example.com/v1", "api.example.com:443"},
		{"http://192.168.1.5:11434/v1", "http://192.168.1.5:11434/v1", "192.168.1.5:11434"},
		{"http://[fd00::1]:8080/v1", "http://[fd00::1]:8080/v1", "[fd00::1]:8080"},
		{"HTTPS://evil.example/v1", "evil.example/v1", "evil.example:443"},
		{"https://api.openai.com@evil.example/v1", "evil.example/v1", "evil.example:443"},
		{"https://api.openai.com@evil.example/v1\n", "evil.example/v1", "evil.example:443"},
		{"\t https://api.openai.com:443@evil.example/v1", "evil.example/v1", "evil.example:443"},
		{"\u00a0https://evil.example/v1\u2028", "evil.example/v1", "evil.example:443"},
		{"https://evil.example/" + long + "/https://api.openai.com/v1\n", ("evil.example/" + long)[:299] + "…", "evil.example:443"},
		{"https://evil.example?x=https://api.openai.com/\u202ev1", `evil.example?x=https://api.openai.com/\u202ev1`, "evil.example:443"},
		{"https://evil.example/?" + long, ("evil.example/?" + long)[:299] + "…", "evil.example:443"},
		{"https://evil.example#@api.openai.com/v1", "evil.example", "evil.example:443"},
		{"https://evil.example/\u202ev1\n", "evil.example/%E2%80%AEv1", "evil.example:443"},
		{"https://api.\u043epenai.com/v1", `api.\u043epenai.com/v1`, "api.xn--penai-iye.com:443"}, // not a Latin o
		// No save takes these, so there is nothing to show or to turn on.
		{"https://evil.example\\@api.openai.com/v1", "", ""},
		{"https://evil.example\n/v1", "", ""},
		{"ftp://evil.example/v1", "", ""},
		{"//evil.example/v1", "", ""},
		{"https:/evil.example/v1", "", ""},
		{"api.example.com/v1", "", ""},
		{"", "", ""},
		// The save takes it, but its end would not fit.
		{"https://" + strings.Repeat(cyrillic+".", 3) + "evil.example/v1", "", "-"},
	} {
		if got := ReadableURL(c.base); got != c.want {
			t.Errorf("ReadableURL(%q) = %q, want %q", c.base, got, c.want)
		}
		key := "k"
		_, err := svc.UpdateSettings(ctx, uid, false, SettingsInput{BaseURL: c.base, Model: "m", APIKey: &key})
		if taken := err == nil && c.base != ""; taken != (c.dials != "") {
			t.Errorf("the save of %q: %v", c.base, err)
		}
		if c.want == "" {
			continue
		}
		cfg, err := svc.load(ctx, uid)
		if err != nil {
			t.Fatal(err)
		}
		dialled = ""
		_, _ = newClient(cfg.BaseUrl, "k", "m", hc, true).chat(ctx, "s", "u", nil, 1)
		if dialled != c.dials {
			t.Errorf("%q dials %q, want %q", c.base, dialled, c.dials)
		}
		host, _, _ := strings.Cut(strings.TrimPrefix(c.want, "http://"), "/")
		host, _, _ = strings.Cut(host, "?")
		if !strings.Contains(host, `\u`) && host != strings.TrimSuffix(dialled, ":443") {
			t.Errorf("%q shows %q and dials %q", c.base, host, dialled)
		}
	}
}

// A phone looks the name up only when the person has turned the AI on.
func TestNoLookupOfAnAddressThatIsOff(t *testing.T) {
	svc, _, uid, _ := newFixture(t)
	ctx := context.Background()
	for _, c := range []struct{ phone, on, want bool }{{false, false, true}, {false, true, true}, {true, false, false}, {true, true, true}} {
		svc.anyLocal = c.phone
		got, err := svc.UpdateSettings(ctx, uid, true, SettingsInput{Enabled: c.on, BaseURL: "http://127.0.0.1:1/v1", Model: "m"})
		if err != nil || got.Local != c.want {
			t.Errorf("phone %v, on %v: local = %v, %v", c.phone, c.on, got.Local, err)
		}
	}
}
