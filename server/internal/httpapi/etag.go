package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// started marks this run of the server in every ETag: a restart with other
// settings (a key, a provider turned on) answers in full (#830).
var started = time.Now().UnixNano()

// walletETag is a wallet GET's validator (#830): the wallet's revision and the
// shared one, which triggers move on every write to what a wallet GET shows;
// the user, since some answers are theirs; the UTC day, which the handlers
// take as today; the app version, since an upgrade can change an answer's
// shape; and this run of the server.
// It is hashed: the shared revision moves when other users act, and a
// member must not be able to read that off the tag.
func walletETag(walletRev, sharedRev, userID int64, version string, now time.Time) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "w%d.s%d.u%d.%s.%s.%x", walletRev, sharedRev, userID,
		now.UTC().Format("2006-01-02"), version, started))
	return `"` + hex.EncodeToString(sum[:16]) + `"`
}

// etagMatches reports whether an If-None-Match header names the tag. The
// comparison is weak, as RFC 9110 asks for If-None-Match: a proxy may have
// marked the tag W/.
func etagMatches(header, tag string) bool {
	for _, t := range strings.Split(header, ",") {
		if t = strings.TrimPrefix(strings.TrimSpace(t), "W/"); t == tag || t == "*" {
			return true
		}
	}
	return false
}

// liveAnswer matches the wallet GETs whose answer moves without a write to
// the revisioned tables; they always answer in full:
//   - /mail: the mail watchers' state, held in memory;
//   - a mailbox's /folders, a bank connection's /accounts, Enable Banking's
//     /aspsps: asked of the mail server or the bank there and then;
//   - /insights/proposals and /insights/unusual: snoozes and ages that run
//     out at a time of day;
//   - /backup and /calendar.ics: stamped with the time they were made;
//   - /backups and its files: what is on disk (#959).
var liveAnswer = regexp.MustCompile(`/(mail|mail/mailboxes/\d+/folders|bank/connections/\d+/accounts|` +
	`bank/enablebanking/aspsps|insights/proposals|insights/unusual|backup|backups(/files/[^/]+)?|` +
	`schedules/calendar\.ics)/?$`)

func isLive(path string) bool { return liveAnswer.MatchString(path) }

// conditionalGet answers a wallet GET with 304 when the client already has
// what it would get (#830): no query beyond the revisions runs.
func (h *walletHandlers) conditionalGet(w http.ResponseWriter, r *http.Request, walletID, userID int64) bool {
	if r.Method != http.MethodGet || isLive(r.URL.Path) {
		return false
	}
	walletRev, sharedRev, err := h.svc.Revisions(r.Context(), walletID)
	if err != nil {
		return false // answer in full, without a validator
	}
	tag := walletETag(walletRev, sharedRev, userID, h.version, time.Now())
	w.Header().Set("ETag", tag)
	if etagMatches(r.Header.Get("If-None-Match"), tag) {
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	return false
}
