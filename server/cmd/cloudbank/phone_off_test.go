//go:build !android && !phone

package main

import (
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

// Only the phone build knows the app's secret: with it, this one answers as it
// does without (#1003).
func TestNormalBuildIgnoresTheAppSecret(t *testing.T) {
	answers := func(env ...string) string {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		addr := ln.Addr().String()
		_ = ln.Close()
		c := start(t, t.TempDir(), append(env, "CB_ADDR="+addr)...)
		// Unlike the phone's, it logs to stdout and lives on without stdin.
		if line, err := c.stdout.ReadString('\n'); err != nil || !strings.Contains(line, "starting cloudbank") {
			t.Fatalf("log = %q, %v\n%s", line, err, c.stderr.String())
		}
		go func() { _, _ = c.stdout.WriteTo(discard{}) }()
		_ = c.stdin.Close()
		for end := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
			conn, err := net.Dial("tcp", addr)
			if err == nil {
				_ = conn.Close()
				break
			}
			if time.Now().After(end) {
				t.Fatal(err)
			}
		}
		var out strings.Builder
		for _, secret := range []string{"", testSecret} {
			for _, r := range []string{
				"GET /", "GET /healthz", "GET /sw.js", "GET /api/v1/setup/status", "GET /api/v1/bootstrap",
				"GET /api/v1/auth/config", "POST /api/v1/app/start", "POST /api/v1/app/catch-up",
				"POST /api/v1/app/backup", "GET /api/v1/app/restore", "PUT /api/v1/app/restore",
				"DELETE /api/v1/app/restore", "POST /api/v1/app/restore/apply",
				"GET /api/v1/auth/me", "GET /api/v1/wallets", "OPTIONS /healthz",
			} {
				method, path, _ := strings.Cut(r, " ")
				code, body := call(t, method, "http://"+addr+path, secret, "")
				fmt.Fprintln(&out, r, code, body)
			}
		}
		return out.String()
	}
	without, with := answers(), answers("CB_APP_SECRET="+testSecret)
	if with != without {
		t.Errorf("with the secret:\n%s\nwithout:\n%s", with, without)
	}
	for _, want := range []string{
		fmt.Sprintf(`GET /api/v1/setup/status 200 {"needsSetup":%t}`, !demoBuild),
		"GET /healthz 200", "GET /api/v1/auth/me 401", "POST /api/v1/app/start 404", "POST /api/v1/app/catch-up 404",
		"POST /api/v1/app/backup 404", "PUT /api/v1/app/restore 404", "DELETE /api/v1/app/restore 404", "POST /api/v1/app/restore/apply 404",
	} {
		if strings.Count(with, want) != 2 {
			t.Errorf("no %q twice in:\n%s", want, with)
		}
	}
}

type discard struct{}

func (discard) Write(p []byte) (int, error) { return len(p), nil }
