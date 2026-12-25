package appsync

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/easly1989/cloudbank/server/internal/store"
)

func newStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	for _, q := range []string{
		`INSERT INTO users (id, username, password_hash) VALUES (1, 'ada', 'x')`,
		`INSERT INTO wallets (id, title) VALUES (1, 'W')`,
		`INSERT INTO wallet_members (wallet_id, user_id) VALUES (1, 1)`,
		`INSERT INTO linked_phones (user_id, name, credential_hash, created_at, last_seen_at) VALUES (1, 'x', 'a', '', '')`,
	} {
		if _, err := st.Write().Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	return st
}

// Phones cannot take every read connection from the web app: the third answer
// waits for one of two to end, and no longer than whoever asked for it.
func TestTwoAnswersAtOnce(t *testing.T) {
	st := newStore(t)
	s := NewService(st.Read())
	if n := st.Read().Stats().MaxOpenConnections; n <= cap(s.slots) {
		t.Errorf("%d read connections for %d answers at once", n, cap(s.slots))
	}

	_, end1, err1 := s.begin(t.Context())
	_, end2, err2 := s.begin(t.Context())
	if err := errors.Join(err1, err2); err != nil {
		t.Fatal(err)
	}
	defer end2()
	gone, leave := context.WithCancel(t.Context())
	third, left := make(chan error, 1), make(chan error, 1)
	go func() { _, err := s.Changes(gone, 1, "", false); left <- err }()
	leave()
	if err := <-left; !errors.Is(err, context.Canceled) {
		t.Errorf("a wait given up = %v", err)
	}
	if _, err := s.Copy(gone, 1, 1, "x", ""); !errors.Is(err, context.Canceled) {
		t.Errorf("a copy given up = %v", err)
	}

	go func() { _, err := s.Changes(t.Context(), 1, "", false); third <- err }()
	select {
	case err := <-third:
		t.Fatalf("the third did not wait: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	end1()
	if err := <-third; err != nil {
		t.Error(err)
	}
	// Whatever way an answer ends, its place is free again.
	for range 3 {
		_, _ = s.Copy(t.Context(), 1, 1, "x", "")
	}
}

// What the server logs says which table, not what is in it.
func TestAnErrorNamesItsTable(t *testing.T) {
	st := newStore(t)
	if _, err := st.Write().Exec(`INSERT INTO currencies (id, wallet_id, iso_code, name, rate) VALUES (1, 1, 'EUR', 'secret', 9e999)`); err != nil {
		t.Fatal(err)
	}
	_, err := Sums(t.Context(), st.Read(), 1)
	if err == nil || !strings.HasPrefix(err.Error(), "currencies: ") || strings.Contains(err.Error(), "secret") {
		t.Errorf("error = %v", err)
	}
}
