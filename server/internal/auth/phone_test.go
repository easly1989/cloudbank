package auth

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
	"unsafe"

	"github.com/easly1989/cloudbank/server/internal/notify"
)

const verifier = "a-verifier-only-the-app-knows-0123456789abcdef"

func phoneCode(t *testing.T, s *Service, userID int64) string {
	t.Helper()
	code, err := s.NewPhoneCode(context.Background(), userID, "Pixel 8", s256(verifier))
	if err != nil {
		t.Fatal(err)
	}
	return code
}

func TestPhoneCodeWorksOnceInTimeForItsApp(t *testing.T) {
	s, st := newTestService(t)
	ctx := context.Background()
	now := time.Now()
	s.now = func() time.Time { return now }
	u, _, err := s.Setup(ctx, "admin", "", "s3cret-pass", "")
	if err != nil {
		t.Fatal(err)
	}
	refused := func(what, code, verifier string) {
		t.Helper()
		if _, _, credential, err := s.LinkPhone(ctx, "ip", code, verifier); !errors.Is(err, ErrInvalidCredentials) || credential != "" {
			t.Errorf("%s: %v", what, err)
		}
	}

	code := phoneCode(t, s, u.ID)
	p, owner, credential, err := s.LinkPhone(ctx, "ip", code, verifier)
	if err != nil || p.Name != "Pixel 8" || owner.ID != u.ID {
		t.Fatalf("link: %+v %+v %v", p, owner, err)
	}
	refused("a code used twice", code, verifier)
	var stored string
	if err := st.Read().QueryRow(`SELECT credential_hash FROM linked_phones`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored == "" || strings.Contains(stored, credential) || strings.Contains(stored, strings.TrimPrefix(credential, PhonePrefix)) {
		t.Error("the credential itself is stored")
	}

	code = phoneCode(t, s, u.ID)
	refused("another app's verifier", code, verifier+"x")
	refused("a code another app tried", code, verifier)

	code = phoneCode(t, s, u.ID)
	now = now.Add(2*time.Minute + time.Second)
	refused("an expired code", code, verifier)
	code = phoneCode(t, s, u.ID)
	now = now.Add(2*time.Minute - time.Second)
	if _, _, _, err := s.LinkPhone(ctx, "ip", code, verifier); err != nil {
		t.Errorf("a code about to expire: %v", err)
	}
	if _, err := s.NewPhoneCode(ctx, u.ID, "x", s256(verifier)+"\n"); !errors.Is(err, ErrBadChallenge) {
		t.Errorf("a challenge with a line break: %v", err)
	}

	// Neither a session nor an API token, though it is as long as one.
	if _, err := s.Authenticate(ctx, credential); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("the credential as a session: %v", err)
	}
	if _, _, err := s.AuthenticateToken(ctx, credential); !errors.Is(err, ErrUnauthorized) {
		t.Errorf("the credential as an API token: %v", err)
	}

	spare := phoneCode(t, s, u.ID)
	for i := 2; i < MaxPhones; i++ {
		if _, _, _, err := s.LinkPhone(ctx, "ip", phoneCode(t, s, u.ID), verifier); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.NewPhoneCode(ctx, u.ID, "", s256(verifier)); !errors.Is(err, ErrPhoneLimit) {
		t.Errorf("one phone too many: %v", err)
	}
	refused("a code from before the list was full", spare, verifier)
}

// A phone deletes its copy when told it was unlinked, so a disabled user's is
// told nothing of the kind, and a new password leaves it linked.
func TestPhoneFollowsItsUser(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	now := time.Now()
	s.now = func() time.Time { return now }
	u, err := s.CreateUser(ctx, "giulia", "", "s3cret-pass", false)
	if err != nil {
		t.Fatal(err)
	}
	pending := phoneCode(t, s, u.ID)
	p, _, credential, err := s.LinkPhone(ctx, "ip", phoneCode(t, s, u.ID), verifier)
	if err != nil {
		t.Fatal(err)
	}
	seen := func() string {
		t.Helper()
		list, err := s.ListPhones(ctx, u.ID)
		if err != nil || len(list) != 1 {
			t.Fatalf("phones: %+v %v", list, err)
		}
		return list[0].LastSeenAt
	}
	check := func(want error) {
		t.Helper()
		if _, _, err := s.AuthenticatePhone(ctx, credential); !errors.Is(err, want) {
			t.Errorf("got %v, want %v", err, want)
		}
	}

	// The last contact is written once a minute.
	now = now.Add(30 * time.Second)
	check(nil)
	if seen() != p.LastSeenAt {
		t.Error("the last contact was written again within the minute")
	}
	now = now.Add(time.Minute)
	check(nil)
	if seen() == p.LastSeenAt {
		t.Error("the last contact was not written")
	}

	if err := s.ResetPassword(ctx, u.ID, "another-pass"); err != nil {
		t.Fatal(err)
	}
	check(nil)

	if err := s.SetDisabled(ctx, u.ID, true); err != nil {
		t.Fatal(err)
	}
	check(ErrUnauthorized)
	if _, _, _, err := s.LinkPhone(ctx, "ip", pending, verifier); !errors.Is(err, ErrInvalidCredentials) {
		t.Errorf("a disabled user's code: %v", err)
	}
	if err := s.SetDisabled(ctx, u.ID, false); err != nil {
		t.Fatal(err)
	}
	check(nil)

	if err := s.UnlinkPhone(ctx, u.ID, p.ID); err != nil {
		t.Fatal(err)
	}
	check(ErrPhoneUnlinked)
}

func TestLinkingAPhoneIsAnnounced(t *testing.T) {
	s, _ := newTestService(t)
	ctx := context.Background()
	n := &fakeNotifier{}
	s.SetNotify(n)
	u, _, err := s.Setup(ctx, "admin", "", "s3cret-pass", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateSettings(ctx, u.ID, "it", "", "{}"); err != nil {
		t.Fatal(err)
	}
	code := phoneCode(t, s, u.ID)
	if got := n.take(); len(got) != 0 {
		t.Errorf("a code alone announced: %+v", got)
	}
	if _, _, _, err := s.LinkPhone(ctx, "ip", code, verifier); err != nil {
		t.Fatal(err)
	}
	if got := n.take(); len(got) != 1 || got[0].userID != u.ID || got[0].e.Kind != notify.KindNewDevice ||
		got[0].e.URL != securityURL || !strings.Contains(got[0].e.Body, "«Pixel 8»") {
		t.Errorf("announced %+v", got)
	}
}

// A name waits in memory with its code: it must not keep a huge request alive.
func TestCleanNameIsACopy(t *testing.T) {
	sent := "Pixel 8" + strings.Repeat(" ", 1<<20)
	if got := cleanName(sent, "Phone"); got != "Pixel 8" || unsafe.StringData(got) == unsafe.StringData(sent) {
		t.Errorf("%q still points into what was sent", got)
	}
}
