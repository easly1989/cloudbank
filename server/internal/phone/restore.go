//go:build android || phone

package phone

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/store"
	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// A restore has two halves. The running server unpacks and checks the file in
// restore/new, and brings its database up to date there (Stage); then Apply
// leaves a mark. The next start, before anything is open, puts the current data
// in restore/old and the new data in its place (Recover), and gives up the old
// data only once the new one has opened (Confirm).
//
// Everything is a rename, and where things are says how far it got: a start after
// a stop at any point goes on from there. The mark is the name of an empty file,
// so changing it needs no space on a full phone.
const (
	markApply  = "apply-" // and how many starts have tried
	markDone   = "done"   // this one and the next stay until Discard: the person has seen how it ended
	markUndone = "undone"
	// found has what was in the restored backup. When the restored data has opened,
	// a schedule may have added to it already.
	found = "contents.json"
	// maxTries is how many starts may fail or be killed before the old data
	// comes back.
	maxTries = 3
)

// items are what makes up the data. A journal left behind would be taken for the
// new database's own.
var items = []string{dbName + "-wal", dbName + "-shm", dbName + "-journal", "attachments", dbName}

var (
	errWaiting = errors.New("a restore waits for the next start")
	errNothing = errors.New("no checked backup to restore")
	errBusy    = errors.New("attachments were deleted during each try")
	errInUse   = errors.New("there are wallets here already")
)

// mark is the name of the mark in restore/, or "" for none.
func (d *Data) mark() (string, error) {
	entries, err := os.ReadDir(d.path("restore"))
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	found := ""
	for _, e := range entries {
		switch name := e.Name(); {
		case strings.HasPrefix(name, markApply):
			return name, err
		case name == markDone, name == markUndone:
			found = name
		}
	}
	return found, err
}

func (d *Data) waiting() (bool, error) {
	mark, err := d.mark()
	return strings.HasPrefix(mark, markApply), err
}

// Stage unpacks a backup next to the data and checks all of it. What it had
// staged before is gone. The data itself is not touched.
func (d *Data) Stage(ctx context.Context, file io.Reader) (Contents, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.unstage(); err != nil {
		return Contents{}, err
	}
	c, err := d.unpack(ctx, file)
	if err != nil {
		return c, errors.Join(err, d.clean())
	}
	d.staged = &c
	return c, nil
}

// Discard forgets what Stage made, and how the last restore ended.
func (d *Data) Discard() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.unstage()
}

func (d *Data) unstage() error {
	if waiting, err := d.waiting(); err != nil {
		return err
	} else if waiting {
		return errWaiting
	}
	d.staged = nil
	for _, name := range []string{markDone, markUndone, found} {
		if err := os.Remove(d.path("restore/" + name)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return d.clean()
}

// clean removes what no restore needs any more. Never call it while one waits.
func (d *Data) clean() error {
	var errs []error
	for _, name := range []string{"file.zip", "new", "old-part", "old"} {
		errs = append(errs, os.RemoveAll(d.path("restore/"+name)))
	}
	return errors.Join(errs...)
}

func (d *Data) unpack(ctx context.Context, file io.Reader) (Contents, error) {
	fresh, zipped := d.path("restore/new"), d.path("restore/file.zip")
	if err := os.MkdirAll(filepath.Join(fresh, "attachments"), 0o750); err != nil {
		return Contents{}, err
	}
	if err := d.save(zipped, file, "receive"); err != nil {
		return Contents{}, err
	}
	a, err := d.open(zipped)
	if err != nil {
		return Contents{}, err
	}
	defer func() { _ = a.Close() }()
	if err := d.room(fresh, a.unpacked); err != nil {
		return Contents{}, err
	}

	folders := map[string]bool{filepath.Join(fresh, "attachments"): true}
	for _, e := range a.files {
		if ctx.Err() != nil {
			return Contents{}, ctx.Err()
		}
		if e.Name == manifestName || e.Name == dbName+"-shm" { // SQLite makes that one from the -wal
			continue
		}
		to := filepath.Join(fresh, filepath.FromSlash(e.Name)) // entryName matched it
		if strings.HasPrefix(e.Name, "attachments/") && !folders[filepath.Dir(to)] {
			if err := os.MkdirAll(filepath.Dir(to), 0o750); err != nil {
				return Contents{}, err
			}
			folders[filepath.Dir(to)] = true
		}
		r, err := e.Open()
		if err != nil {
			return Contents{}, refuse("damaged", "%s: %w", e.Name, err)
		}
		err = d.save(to, r, "unpack "+e.Name)
		_ = r.Close()
		if err != nil {
			return Contents{}, broken(e.Name, err)
		}
	}
	// The zip and its files are not needed side by side with the migrated database.
	if err := errors.Join(a.Close(), os.Remove(zipped)); err != nil {
		return Contents{}, err
	}

	if err := d.step("check the database"); err != nil {
		return Contents{}, err
	}
	if err := store.Inspect(ctx, fresh, nil); err != nil {
		return Contents{}, judged(err)
	}
	// Bring it up to date here, where a failure costs nothing.
	st, err := store.Open(fresh)
	if backup.DiskFull(err) {
		return Contents{}, err
	}
	if err != nil {
		return Contents{}, &refusal{"damaged", err}
	}
	made, _ := time.Parse(time.RFC3339, a.CreatedAt) // open checked it
	c, named, err := contents(ctx, st.Read(), made)
	if err == nil {
		c.AIAddress, err = quiet(ctx, st.Write())
	}
	if err = errors.Join(err, st.Close()); err != nil {
		return Contents{}, err
	}
	for _, f := range named {
		size, err := sizeOf(filepath.Join(fresh, "attachments", filepath.FromSlash(f.path)))
		if err != nil {
			return Contents{}, err
		}
		if size != f.size {
			c.Missing++
		}
	}
	if !a.Raw && c.Missing != a.Missing {
		return Contents{}, refuse("damaged", "%d attachments have no whole file, and it had %d", c.Missing, a.Missing)
	}
	c.CreatedAt, c.Version, c.Size, c.Attachments = a.CreatedAt, a.Version, a.size, len(named)-c.Missing

	// SQLite has folded the -wal in, and nothing else is left of it.
	if _, err := os.Lstat(filepath.Join(fresh, dbName+"-wal")); !errors.Is(err, fs.ErrNotExist) {
		return Contents{}, errors.Join(errors.New("the unpacked database is still in use"), err)
	}
	if err := d.step("sync the database"); err != nil {
		return Contents{}, err
	}
	f, err := os.OpenFile(filepath.Join(fresh, dbName), os.O_RDWR, 0)
	if err != nil {
		return Contents{}, err
	}
	if err := errors.Join(f.Sync(), f.Close()); err != nil {
		return Contents{}, err
	}
	for _, name := range slices.Sorted(maps.Keys(folders)) {
		if err := d.sync(name); err != nil {
			return Contents{}, err
		}
	}
	return c, d.sync(fresh, d.path("restore"), d.dir)
}

// save writes a new file that is on the disk when it returns.
func (d *Data) save(to string, from io.Reader, step string) error {
	f, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, &steps{from, d, step})
	if err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}

// Apply has the next start put what Stage made in the place of the data, and
// asks for that start.
func (d *Data) Apply() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if waiting, err := d.waiting(); err != nil || waiting {
		return err // asked twice
	}
	if d.staged == nil {
		return errNothing
	}
	seen, err := json.Marshal(d.staged)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(d.path("restore/" + found)); err != nil { // of a try that failed below
		return err
	}
	if err := d.save(d.path("restore/"+found), bytes.NewReader(seen), "note what is in it"); err != nil {
		return err
	}
	if err := d.nameRestore(); err != nil {
		return err
	}
	if err := d.step("leave the mark"); err != nil {
		return err
	}
	mark := d.path("restore/" + markApply + "0")
	if err := os.WriteFile(mark, nil, 0o600); err != nil {
		return errors.Join(err, os.Remove(mark))
	}
	if err := d.sync(d.path("restore")); err != nil {
		return errors.Join(err, os.Remove(mark))
	}
	d.staged = nil
	close(d.Restart)
	return nil
}

// Recover comes first at every start, before anything opens the data. It puts a
// restore in place, or takes back one that never opened, and removes what a stop
// left behind.
func (d *Data) Recover() error {
	mark, err := d.mark()
	if err != nil {
		return err
	}
	tries, waiting := strings.CutPrefix(mark, markApply)
	if !waiting {
		d.tidy()
		return nil
	}
	n, err := strconv.Atoi(tries)
	if err != nil {
		return err
	}
	if n >= maxTries {
		slog.Error("the restored data did not open: the data from before is back", "tries", n)
		return d.undo(mark)
	}
	if err := d.setMark(mark, markApply+strconv.Itoa(n+1)); err != nil {
		return err
	}
	return d.swap()
}

func (d *Data) setMark(from, to string) error {
	if err := d.rename(d.path("restore/"+from), d.path("restore/"+to)); err != nil {
		return err
	}
	return d.sync(d.path("restore"))
}

// swap moves the data to restore/old and restore/new to its place. While
// restore/old does not exist, the data folder has only old data.
func (d *Data) swap() error {
	part, old, fresh := d.path("restore/old-part"), d.path("restore/old"), d.path("restore/new")
	if there, err := exists(old); err != nil {
		return err
	} else if !there {
		if err := os.MkdirAll(part, 0o700); err != nil {
			return err
		}
		if err := d.move(d.dir, part); err != nil {
			return err
		}
		if err := d.rename(part, old); err != nil {
			return err
		}
		if err := d.sync(d.path("restore")); err != nil {
			return err
		}
	}
	if err := d.move(fresh, d.dir); err != nil {
		return err
	}
	// Never let the server make an empty database here and call it restored.
	if there, err := exists(d.path(dbName)); err != nil || !there {
		return errors.Join(errors.New("the restored database is not there"), err)
	}
	return nil
}

// undo is swap backwards. The new data is not needed: the person has the file.
func (d *Data) undo(mark string) error {
	part, old := d.path("restore/old-part"), d.path("restore/old")
	if there, err := exists(old); err != nil {
		return err
	} else if there {
		for _, item := range items {
			if err := d.step("remove the new " + item); err != nil {
				return err
			}
			if err := os.RemoveAll(filepath.Join(d.dir, item)); err != nil {
				return err
			}
		}
		if err := d.sync(d.dir); err != nil {
			return err
		}
		// From here on the data folder has only old data again.
		if err := d.rename(old, part); err != nil {
			return err
		}
		if err := d.sync(d.path("restore")); err != nil {
			return err
		}
	}
	if there, err := exists(part); err != nil {
		return err
	} else if there {
		if err := d.move(part, d.dir); err != nil {
			return err
		}
	}
	if err := d.setMark(mark, markUndone); err != nil {
		return err
	}
	d.tidy()
	return nil
}

// tidy removes what is left when nothing waits. It only takes space, so failing
// is no reason not to start.
func (d *Data) tidy() {
	mark, err := d.mark()
	if err == nil && mark != markDone {
		err = os.RemoveAll(d.path("restore/" + found))
	}
	if err := errors.Join(err, d.clean(), os.RemoveAll(d.path("backup/work"))); err != nil {
		slog.Warn("could not remove what a backup or a restore left", "error", err)
	}
}

// move takes the items that are in one folder to another, and makes that last.
func (d *Data) move(from, to string) error {
	for _, item := range items {
		there, err := exists(filepath.Join(from, item))
		if err != nil {
			return err
		}
		if there {
			if err := d.rename(filepath.Join(from, item), filepath.Join(to, item)); err != nil {
				return err
			}
		}
	}
	return d.sync(to, from)
}

func exists(path string) (bool, error) {
	_, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// Confirm says that the restored data has opened. When it returns an error the
// server must not go on: a later start could still bring the old data back, over
// what the person has added since.
func (d *Data) Confirm() error {
	mark, err := d.mark()
	if err != nil || !strings.HasPrefix(mark, markApply) {
		return err
	}
	// What was in the bell back then is no news for the morning reminder.
	if err := remindedOfAll(context.Background(), db.New(d.Store.Write())); err != nil {
		slog.Warn("the next reminder may repeat what is in the restored data", "error", err)
	}
	if err := d.setMark(mark, markDone); err != nil {
		return err
	}
	slog.Info("the restored data is in place")
	d.tidy()
	return nil
}

// handle answers a request of the app with what f returns, or with its code.
func (d *Data) handle(f func(ctx context.Context, w http.ResponseWriter, r *http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// A backup is made to its end, also when the app stops waiting for it.
		out, err := f(context.WithoutCancel(r.Context()), w, r)
		if err != nil {
			slog.Error("app: backup or restore", "path", r.URL.Path, "error", err)
			status, code := codeOf(err)
			answer(w, status, map[string]any{"error": map[string]string{"code": code, "message": "the backup or restore did not work: " + code}})
			return
		}
		if out == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		answer(w, http.StatusOK, out)
	}
}

func answer(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func codeOf(err error) (int, string) {
	var no *refusal
	var large *http.MaxBytesError
	switch {
	case backup.DiskFull(err):
		return http.StatusInsufficientStorage, "disk_full"
	case errors.As(err, &no):
		return http.StatusUnprocessableEntity, no.code
	case errors.As(err, &large):
		return http.StatusUnprocessableEntity, "too_large"
	case errors.Is(err, os.ErrDeadlineExceeded):
		return http.StatusRequestTimeout, "too_slow"
	case errors.Is(err, errWaiting):
		return http.StatusConflict, "restarting"
	case errors.Is(err, errNothing):
		return http.StatusConflict, "nothing_checked"
	case errors.Is(err, errBusy):
		return http.StatusConflict, "busy"
	case errors.Is(err, errInUse):
		return http.StatusConflict, "in_use"
	}
	return http.StatusInternalServerError, "internal"
}

func (d *Data) postBackup(ctx context.Context, _ http.ResponseWriter, r *http.Request) (any, error) {
	if have := r.URL.Query().Get("unless"); have != "" {
		if now, err := d.state(ctx, d.Store.Read()); err != nil || now == have {
			return nil, err
		}
	}
	return d.Backup(ctx)
}

func (d *Data) putRestore(ctx context.Context, w http.ResponseWriter, r *http.Request) (any, error) {
	body := http.MaxBytesReader(w, &sent{r.Body, http.NewResponseController(w), d.limits.silence}, d.limits.size)
	// The one checked before takes space, and is not needed any more.
	err := d.Discard()
	if err == nil {
		err = d.room(d.dir, max(r.ContentLength, 0))
	}
	var c Contents
	if err == nil {
		c, err = d.Stage(ctx, body)
	}
	if err != nil {
		// An app that is still sending would fail there, and never read the answer.
		_, _ = io.Copy(io.Discard, body)
	}
	return c, err
}

// sent is a body that may take its time, but not stay silent.
// The last deadline may pass during the work that follows: it only cancels the
// request's context, which handle leaves out.
type sent struct {
	io.ReadCloser
	line    *http.ResponseController
	silence time.Duration
}

func (s *sent) Read(p []byte) (int, error) {
	_ = s.line.SetReadDeadline(time.Now().Add(s.silence))
	return s.ReadCloser.Read(p)
}

func (d *Data) deleteRestore(context.Context, http.ResponseWriter, *http.Request) (any, error) {
	return nil, d.Discard()
}

func (d *Data) applyRestore(ctx context.Context, _ http.ResponseWriter, r *http.Request) (any, error) {
	if r.URL.Query().Get("ifEmpty") == "true" {
		var wallets int
		if err := d.Store.Read().QueryRowContext(ctx, `SELECT COUNT(*) FROM wallets`).Scan(&wallets); err != nil {
			return nil, err
		}
		if wallets > 0 {
			return nil, errInUse
		}
	}
	return nil, d.Apply()
}

// getRestore tells the app how the last restore ended, and what to type again.
func (d *Data) getRestore(ctx context.Context, _ http.ResponseWriter, _ *http.Request) (any, error) {
	mark, err := d.mark()
	if err != nil {
		return nil, err
	}
	if strings.HasPrefix(mark, markApply) {
		mark = "waiting"
	}
	if mark == "" {
		mark = "none"
	}
	again, err := retype(ctx, d.Store.Read())
	out := map[string]any{"outcome": mark, "retype": again}
	if mark == markDone {
		// Without it the page says less.
		var seen Contents
		if data, err := os.ReadFile(d.path("restore/" + found)); err == nil && json.Unmarshal(data, &seen) == nil {
			if seen.AIAddress != "" { // it may be another by now, and the page can turn it on
				if seen.AIAddress, err = aiAddress(ctx, d.Store.Read()); err != nil {
					return nil, err
				}
			}
			out["restored"] = seen
		}
	}
	return out, err
}
