package httpapi

import (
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
func walletETag(walletRev, sharedRev, userID int64, version string, now time.Time) string {
	return fmt.Sprintf(`"w%d.s%d.u%d.%s.%s.%x"`, walletRev, sharedRev, userID,
		now.UTC().Format("2006-01-02"), strings.ReplaceAll(version, `"`, ""), started)
}

// etagMatches reports whether an If-None-Match header names the tag.
func etagMatches(header, tag string) bool {
	for _, t := range strings.Split(header, ",") {
		if t = strings.TrimSpace(t); t == tag || t == "*" {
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
//   - /backup and /calendar.ics: stamped with the time they were made.
var liveAnswer = regexp.MustCompile(`/(mail|mail/mailboxes/\d+/folders|bank/connections/\d+/accounts|` +
	`bank/enablebanking/aspsps|insights/proposals|insights/unusual|backup|schedules/calendar\.ics)/?$`)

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
