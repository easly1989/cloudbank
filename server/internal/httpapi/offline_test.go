package httpapi

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

type unusedDeps struct {
	HealthChecker
	HotBackuper
}

// everyService sets each service opts leaves out, so that each route is mounted;
// those are not to be called. The demo is left out: it only swaps handlers and
// adds its own start.
func everyService(opts Options) Options {
	opts.Health, opts.HotBackup, opts.RateProvider = unusedDeps{}, unusedDeps{}, stubRateProvider{}
	v := reflect.ValueOf(&opts).Elem()
	for i := range v.NumField() {
		if f := v.Field(i); f.Kind() == reflect.Pointer && f.IsNil() && v.Type().Field(i).Name != "Demo" {
			f.Set(reflect.New(f.Type().Elem()))
		}
	}
	return opts
}

// Every route that changes something says what the app does with it offline.
func TestEveryChangingRouteHasAnOfflineMode(t *testing.T) {
	opts := everyService(Options{})
	seen := map[string]bool{}
	for _, ssoOnly := range []bool{false, true} {
		opts.SSOOnly = ssoOnly
		if err := chi.Walk(New(opts).(chi.Routes), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
			if path, ok := strings.CutPrefix(route, "/api/v1"); ok && !slices.Contains([]string{"GET", "HEAD", "OPTIONS"}, method) {
				seen[method+" "+strings.TrimSuffix(path, "/")] = true
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if len(seen) < 150 {
		t.Fatalf("only %d routes found", len(seen))
	}
	for route := range seen {
		if offlineRoutes[route] == 0 {
			t.Errorf("%s has no offline mode: add it to offlineRoutes", route)
		}
	}
	for route := range offlineRoutes {
		if !seen[route] {
			t.Errorf("%s is in offlineRoutes and not in the router", route)
		}
	}
}
