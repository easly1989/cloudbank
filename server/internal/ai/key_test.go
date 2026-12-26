package ai

import (
	"context"
	"errors"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// A key saved under another CB_SECRET_KEY, as in a backup restored on another
// phone, is never sent. It is kept as it is until a new one is typed (#1013).
func TestKeyThatCannotBeDecrypted(t *testing.T) {
	use := func(k string) {
		c, err := secrets.New(k)
		if err != nil {
			t.Fatal(err)
		}
		secrets.Configure(c)
	}
	t.Cleanup(func() { secrets.Configure(nil) })
	svc, q, uid, wid := newFixture(t)
	svc.AllowLocal() // so that the test asks no name server
	svc.SkipUnreadableKey()
	mock := &mockDoer{reply: "Food"}
	svc.hc = mock
	ctx := context.Background()
	_, _ = q.InsertCategory(ctx, db.InsertCategoryParams{WalletID: wid, Name: "Food"})
	in := SettingsInput{Enabled: true, BaseURL: "https://api.example/v1", Model: "m", Features: &Features{Suggest: true}}
	key := "sk-typed"
	save := func(apiKey *string) Settings {
		t.Helper()
		in.APIKey = apiKey
		st, err := svc.UpdateSettings(ctx, uid, false, in)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	use("the first phone")
	if !save(&key).HasKey {
		t.Fatal("no key with the key that sealed it")
	}

	use("another phone")
	if save(nil).HasKey {
		t.Error("a key that cannot be decrypted counts as one")
	}
	if got, err := svc.SuggestCategory(ctx, uid, wid, false, SuggestInput{Payee: "Market"}); !errors.Is(err, ErrNotConfigured) || mock.lastBody != nil {
		t.Errorf("suggestion = %+v, %v, sent %q", got, err, mock.lastBody)
	}
	if !save(&key).HasKey {
		t.Error("the key typed again is none")
	}
	if got, err := svc.SuggestCategory(ctx, uid, wid, false, SuggestInput{Payee: "Market"}); err != nil || got == nil {
		t.Errorf("with the key typed again: %+v, %v", got, err)
	}
}
