package auth

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"time"

	"github.com/easly1989/cloudbank/server/internal/notify"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Linked phones (#980): the Android app gets a credential of its own, through a
// page the user confirms on and a one-time code only the app that asked can
// exchange (PKCE, S256).

const (
	// MaxPhones is how many phones one user can have linked.
	MaxPhones = 20
	// linkCodeTTL is how long the app has to exchange the code.
	linkCodeTTL = 2 * time.Minute
	// phoneSeenEvery bounds how often a phone's last contact is written.
	phoneSeenEvery = time.Minute
	// PhonePrefix tags a phone's credential, as apiTokenPrefix does a token.
	PhonePrefix = "cbd_"
)

var (
	// ErrPhoneLimit means the user already has MaxPhones linked.
	ErrPhoneLimit = errors.New("auth: linked phone limit reached")
	// ErrBadChallenge means the PKCE challenge is not a base64url SHA-256.
	ErrBadChallenge = errors.New("auth: invalid code challenge")
	// ErrPhoneUnlinked means the credential is known and its phone was unlinked.
	// The phone deletes its copy on it, so nothing else may answer it.
	ErrPhoneUnlinked = errors.New("auth: phone unlinked")
)

// Phone is a linked phone as its owner sees it, never its credential.
type Phone struct {
	ID         int64
	Name       string
	CreatedAt  string
	LastSeenAt string
}

func toPhone(p db.LinkedPhone) Phone {
	return Phone{ID: p.ID, Name: p.Name, CreatedAt: p.CreatedAt, LastSeenAt: p.LastSeenAt}
}

// NewPhoneCode returns the one-time code that links a phone to the user, for
// the app that holds the verifier of challenge.
func (s *Service) NewPhoneCode(ctx context.Context, userID int64, name, challenge string) (string, error) {
	// Both lengths: the decoder skips line breaks, and the challenge is kept.
	if b, err := base64.RawURLEncoding.Strict().DecodeString(challenge); err != nil || len(b) != 32 || len(challenge) != 43 {
		return "", ErrBadChallenge
	}
	if err := s.phoneRoom(ctx, userID); err != nil {
		return "", err
	}
	code, id, err := newToken()
	if err != nil {
		return "", err
	}
	s.links.put(id, ceremony{
		userID: userID, phone: cleanName(name, "Phone"), challenge: challenge, expires: s.now().Add(linkCodeTTL),
	}, s.now())
	return code, nil
}

func (s *Service) phoneRoom(ctx context.Context, userID int64) error {
	n, err := s.q.CountLinkedPhones(ctx, userID)
	if err == nil && n >= MaxPhones {
		return ErrPhoneLimit
	}
	return err
}

// LinkPhone exchanges a code for the phone's credential, returned this once. A
// code is good for one try, right or wrong, and whatever is wrong is
// ErrInvalidCredentials. ip scopes the rate limit, which only failures meet:
// behind a proxy everyone shares one address, and someone else's wrong codes
// must not stop a right one.
func (s *Service) LinkPhone(ctx context.Context, ip, code, verifier string) (Phone, User, string, error) {
	fail := func() (Phone, User, string, error) {
		limit := "phone-link|" + ip
		if !s.begins.allow(limit) {
			return Phone{}, User{}, "", ErrRateLimited
		}
		s.begins.record(limit)
		return Phone{}, User{}, "", ErrInvalidCredentials
	}
	c, ok := s.links.take(hashToken(code), s.now())
	if !ok || subtle.ConstantTimeCompare([]byte(s256(verifier)), []byte(c.challenge)) != 1 {
		return fail()
	}
	// The account may have been disabled, deleted or filled up since the code.
	u, err := s.enabledUser(ctx, c.userID)
	if err == nil {
		err = s.phoneRoom(ctx, u.ID)
	}
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, ErrUnauthorized) || errors.Is(err, ErrPhoneLimit) {
		return fail()
	}
	if err != nil {
		return Phone{}, User{}, "", err
	}
	token, _, err := newToken()
	if err != nil {
		return Phone{}, User{}, "", err
	}
	credential := PhonePrefix + token
	now := s.now().UTC().Format(time.RFC3339)
	p, err := s.q.CreateLinkedPhone(ctx, db.CreateLinkedPhoneParams{
		UserID: u.ID, Name: c.phone, CredentialHash: hashToken(credential), CreatedAt: now, LastSeenAt: now,
	})
	if err != nil {
		return Phone{}, User{}, "", err
	}
	// Announced like a passkey: it outlives a password change.
	s.tell(ctx, u.ID, notify.KindNewDevice, func(t alertText) (string, string) {
		return t.phoneTitle, fmt.Sprintf(t.phone, p.Name)
	})
	return toPhone(p), u, credential, nil
}

// AuthenticatePhone returns the phone a credential belongs to, and its user. An
// unknown credential, or one whose user is disabled, is ErrUnauthorized: only
// ErrPhoneUnlinked may cost the phone its copy.
func (s *Service) AuthenticatePhone(ctx context.Context, credential string) (Phone, User, error) {
	p, err := s.q.GetLinkedPhoneByHash(ctx, hashToken(credential))
	if errors.Is(err, sql.ErrNoRows) {
		return Phone{}, User{}, ErrUnauthorized
	}
	if err != nil {
		return Phone{}, User{}, err
	}
	if p.UnlinkedAt.Valid {
		return Phone{}, User{}, ErrPhoneUnlinked
	}
	u, err := s.enabledUser(ctx, p.UserID)
	if errors.Is(err, sql.ErrNoRows) {
		return Phone{}, User{}, ErrUnauthorized
	}
	if err != nil {
		return Phone{}, User{}, err
	}
	now := s.now().UTC()
	if p.LastSeenAt <= now.Add(-phoneSeenEvery).Format(time.RFC3339) {
		_ = s.q.TouchLinkedPhone(ctx, db.TouchLinkedPhoneParams{LastSeenAt: now.Format(time.RFC3339), ID: p.ID})
	}
	return toPhone(p), u, nil
}

// ListPhones returns the user's linked phones, newest first.
func (s *Service) ListPhones(ctx context.Context, userID int64) ([]Phone, error) {
	rows, err := s.q.ListLinkedPhones(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]Phone, 0, len(rows))
	for _, p := range rows {
		out = append(out, toPhone(p))
	}
	return out, nil
}

// RenamePhone renames one of the user's linked phones.
func (s *Service) RenamePhone(ctx context.Context, userID, id int64, name string) error {
	return found(s.q.RenameLinkedPhone(ctx, db.RenameLinkedPhoneParams{Name: cleanName(name, "Phone"), ID: id, UserID: userID}))
}

// UnlinkPhone ends one of the user's linked phones.
func (s *Service) UnlinkPhone(ctx context.Context, userID, id int64) error {
	return found(s.q.UnlinkPhone(ctx, db.UnlinkPhoneParams{
		UnlinkedAt: sql.NullString{String: s.now().UTC().Format(time.RFC3339), Valid: true}, ID: id, UserID: userID,
	}))
}

// found is ErrNotFound when a write touched no row.
func found(n int64, err error) error {
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}
