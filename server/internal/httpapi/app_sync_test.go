package httpapi

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/appsync"
)

// The answers and codes of the phones' data (#981); what is in it is tested in
// the store package.
func TestAppSyncData(t *testing.T) {
	c := newTestAPI(t)
	setupAdmin(c)
	_, out := app(t, c, http.MethodPost, appSyncPath+"/link", "", map[string]any{"code": linkCode(t, c, "Pixel 8"), "verifier": testVerifier})
	credential, _ := out["credential"].(string)
	mine := createWalletWithBase(t, c, "EUR")
	status(t, c, http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "giulia", "password": "supersecret"})
	g := c.fork()
	status(t, g, http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "giulia", "password": "supersecret"})
	theirs := createWalletWithBase(t, g, "EUR")

	ask := func(path string) (int, map[string]any) {
		return app(t, c, http.MethodGet, appSyncPath+path, credential, nil)
	}
	v := fmt.Sprintf("?syncVersion=%d", appsync.Version)
	got, start := ask("/changes" + v)
	if got != http.StatusOK || start["more"] != false || fmt.Sprint(start["wallets"]) != fmt.Sprintf("[%d]", mine) || start["checks"] != nil ||
		fmt.Sprint(start["tables"].(map[string]any)["users"]) != "[[1 admin]]" {
		t.Fatalf("start = %d %v", got, start)
	}
	cursor := "&cursor=" + url.QueryEscape(start["cursor"].(string))
	got, page := ask(fmt.Sprintf("/copy%s%s&wallet=%d", v, cursor, mine))
	tables, _ := page["tables"].(map[string]any)
	if got != http.StatusOK || page["next"] != "" || tables["wallets"] == nil || tables["currencies"] == nil {
		t.Errorf("copy = %d %v", got, page)
	}
	if got, out := ask("/changes" + v + cursor + "&check=true"); got != http.StatusOK || len(out["checks"].(map[string]any)) != len(appsync.Tables) || len(out["deleted"].(map[string]any)) != 0 {
		t.Errorf("no changes = %d %v", got, out)
	}

	old, next := fmt.Sprintf("?syncVersion=%d", appsync.Version-1), fmt.Sprintf("?syncVersion=%d", appsync.Version+1)
	for _, tc := range []struct {
		path string
		want int
		code string
	}{
		{"/changes", http.StatusBadRequest, "invalid"},
		{"/changes" + old, http.StatusConflict, "app_too_old"},
		{"/changes" + next, http.StatusConflict, "server_too_old"},
		{"/copy" + old, http.StatusConflict, "app_too_old"},
		{"/copy" + next, http.StatusConflict, "server_too_old"},
		{"/changes" + v + "&cursor=x", http.StatusBadRequest, "invalid"},
		{fmt.Sprintf("/changes%s&cursor=%d:other:1:1", v, appsync.Version+1), http.StatusConflict, "full_copy_required"},
		{fmt.Sprintf("/changes%s&cursor=%d:other:1:1", v, appsync.Version), http.StatusConflict, "full_copy_required"},
		{fmt.Sprintf("/copy%s&wallet=%d", v, mine), http.StatusBadRequest, "invalid"},
		{fmt.Sprintf("/copy%s&cursor=%d:other:1:1&wallet=%d", v, appsync.Version, mine), http.StatusConflict, "full_copy_required"},
		{fmt.Sprintf("/copy%s%s&wallet=%d&after=users:0", v, cursor, mine), http.StatusBadRequest, "invalid"},
		{"/copy" + v + cursor + "&wallet=x", http.StatusBadRequest, "invalid"},
		// Someone else's wallet and one that never was are one answer.
		{fmt.Sprintf("/copy%s%s&wallet=%d", v, cursor, theirs), http.StatusNotFound, "not_found"},
		{"/copy" + v + cursor + "&wallet=999", http.StatusNotFound, "not_found"},
	} {
		if got, out := ask(tc.path); got != tc.want || codeOf(out) != tc.code {
			t.Errorf("%s = %d %v, want %d %s", strings.ReplaceAll(tc.path, cursor, "&cursor=…"), got, out, tc.want, tc.code)
		}
	}
}
