package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
)

// The temperature (#956): omitted keeps it, null clears it, a string or a
// value out of range is refused; a 400 to a call that carried one answers
// ai_temperature.
func TestAITemperature(t *testing.T) {
	c := newTestAPI(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}))
	t.Cleanup(srv.Close)
	wid, _ := makeAccount(t, c)
	put := func(extra map[string]any) (int, map[string]any) {
		t.Helper()
		body := map[string]any{"enabled": true, "baseUrl": srv.URL, "model": "m", "apiKey": "k", "features": map[string]bool{"ask": true}}
		for k, v := range extra {
			body[k] = v
		}
		r := c.do(http.MethodPut, "/api/v1/ai/settings", body, true)
		defer r.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(r.Body).Decode(&out)
		return r.StatusCode, out
	}

	if code, out := put(nil); code != http.StatusOK || out["temperature"] != float64(0) {
		t.Fatalf("default = %d %v", code, out["temperature"])
	}
	if code, out := put(map[string]any{"temperature": 0.5}); code != http.StatusOK || out["temperature"] != 0.5 {
		t.Fatalf("0.5 = %d %v", code, out["temperature"])
	}
	if code, out := put(nil); code != http.StatusOK || out["temperature"] != 0.5 {
		t.Fatalf("omitted = %d %v, want 0.5 kept", code, out["temperature"])
	}
	for _, bad := range []any{"0.5", 2.5} {
		if code, out := put(map[string]any{"temperature": bad}); code != http.StatusBadRequest || codeOf(out) != "invalid" {
			t.Fatalf("%v = %d %v", bad, code, out)
		}
	}

	ask := func() (int, map[string]any) {
		t.Helper()
		r := c.do(http.MethodPost, "/api/v1/wallets/"+strconv.FormatInt(wid, 10)+"/insights/ask", map[string]any{"question": "How much?"}, true)
		defer r.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(r.Body).Decode(&out)
		return r.StatusCode, out
	}
	if code, out := ask(); code != http.StatusBadGateway || codeOf(out) != "ai_temperature" {
		t.Fatalf("400 with a temperature = %d %v", code, out)
	}

	if code, out := put(map[string]any{"temperature": nil}); code != http.StatusOK || out["temperature"] != nil {
		t.Fatalf("null = %d %v", code, out["temperature"])
	}
	if code, out := ask(); code != http.StatusBadGateway || codeOf(out) != "ai_error" {
		t.Fatalf("400 without = %d %v", code, out)
	}
}
