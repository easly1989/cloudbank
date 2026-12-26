package backup

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/easly1989/cloudbank/server/internal/store/db"
)

// Kept backups (#959): copies CloudBank writes by itself, on a schedule, into
// <data dir>/backups: the whole database under db/, each wallet's JSON backup
// under wallets/<id>-<created>/. Each run keeps the newest Keep copies of its kind. The
// copies sit on the same disk as the database, so they are no off-site copy.
//
// A scope names what is copied: Database (0) or a wallet's id.

// Database is the scope of the whole database.
const Database int64 = 0

// The schedule's choices.
const (
	FrequencyOff    = "off"
	FrequencyDaily  = "daily"
	FrequencyWeekly = "weekly"
	DefaultKeep     = 7
	MaxKeep         = 90
)

// What went wrong with the last run, as KeptSchedule.LastError gives it. The
// error itself goes to the server's log only.
const (
	// codeInterrupted is written before a copy starts, so it is what stays when
	// CloudBank stops in the middle of one.
	codeInterrupted       = "interrupted"
	codeDiskFull          = "disk_full"
	codeAttachmentMissing = "attachment_missing"
	codeTooLarge          = "too_large"
	codeFailed            = "failed"
)

// retryAfter is how long a run that did not work waits for the next try.
const retryAfter = time.Hour

// stampLayout is the time in a kept file's name, UTC.
const stampLayout = "20060102-150405"

var (
	// ErrInvalidSchedule is a frequency or a number to keep out of range.
	ErrInvalidSchedule = errors.New("frequency must be off, daily or weekly, and keep between 1 and 90")
	// ErrNoFile is a name that is not a kept backup of the scope.
	ErrNoFile = errors.New("backup not found")
	// errTooLarge is a wallet whose backup a restore would refuse.
	errTooLarge = errors.New("the wallet is too large for a backup that can be restored")
)

// Copier writes a consistent copy of the whole database to a path that does
// not exist yet (store.Store, through VACUUM INTO).
type Copier interface {
	Backup(ctx context.Context, destPath string) error
}

// KeptSchedule is how often a scope is copied and how the last run went.
type KeptSchedule struct {
	Frequency string `json:"frequency"`
	Keep      int    `json:"keep"`
	// LastRunAt is the last attempt (UTC RFC3339), empty before the first.
	LastRunAt string `json:"lastRunAt"`
	// LastError is the code of what went wrong then, empty when it worked.
	LastError string `json:"lastError"`
	// Enabled is false when CB_BACKUP_INTERVAL is 0: no schedule runs.
	Enabled bool `json:"enabled"`
}

// File is one kept backup.
type File struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt string `json:"createdAt"`
}

// Kept writes, lists, serves and prunes the kept backups.
type Kept struct {
	q       *db.Queries
	dir     string
	hot     Copier
	wallets *Service
	enabled bool
	now     func() time.Time
}

// NewKept keeps backups under dataDir/backups. hot copies the database,
// wallets exports a wallet, enabled says whether Run is going to be called.
func NewKept(write *sql.DB, dataDir string, hot Copier, wallets *Service, enabled bool) *Kept {
	return &Kept{
		q: db.New(write), dir: filepath.Join(dataDir, "backups"),
		hot: hot, wallets: wallets, enabled: enabled, now: time.Now,
	}
}

// scopeDir is a scope's folder. A wallet's has the time it was created next to
// its id: restoring another database can give the id to a different wallet,
// which must not get the first one's files.
func (k *Kept) scopeDir(ctx context.Context, scope int64) (string, error) {
	if scope == Database {
		return filepath.Join(k.dir, "db"), nil
	}
	w, err := k.q.GetWallet(ctx, scope)
	if err != nil {
		return "", err
	}
	t, err := time.Parse(time.RFC3339, w.CreatedAt)
	if err != nil {
		return "", fmt.Errorf("wallet %d created at: %w", scope, err)
	}
	return filepath.Join(k.dir, "wallets", fmt.Sprintf("%d-%s", scope, t.UTC().Format(stampLayout))), nil
}

// nameParts are what a kept file's name has around its time.
func nameParts(scope int64) (prefix, ext string) {
	if scope == Database {
		return "cloudbank-", ".db"
	}
	return fmt.Sprintf("wallet-%d-", scope), ".json"
}

// stampOf is the time in name when name is a kept backup of scope: the prefix,
// a time written exactly as stampLayout writes it, the extension.
func stampOf(scope int64, name string) (time.Time, bool) {
	prefix, ext := nameParts(scope)
	s, ok := strings.CutPrefix(name, prefix)
	if !ok {
		return time.Time{}, false
	}
	if s, ok = strings.CutSuffix(s, ext); !ok {
		return time.Time{}, false
	}
	t, err := time.Parse(stampLayout, s)
	if err != nil || t.Format(stampLayout) != s {
		return time.Time{}, false
	}
	return t, true
}

// path is where a scope's kept backup is; ErrNoFile when name is not one. The
// path is made of the name found in the folder: the one asked for, which comes
// from a request, is only compared with it.
func (k *Kept) path(ctx context.Context, scope int64, name string) (string, error) {
	files, err := k.List(ctx, scope)
	if err != nil {
		return "", err
	}
	dir, err := k.scopeDir(ctx, scope)
	if err != nil {
		return "", err
	}
	for _, f := range files {
		if f.Name == name {
			return filepath.Join(dir, f.Name), nil
		}
	}
	return "", ErrNoFile
}

// Schedule reads a scope's schedule; a wallet never set is off, keeping 7.
func (k *Kept) Schedule(ctx context.Context, scope int64) (KeptSchedule, error) {
	var row db.GetDatabaseBackupScheduleRow
	var err error
	if scope == Database {
		row, err = k.q.GetDatabaseBackupSchedule(ctx)
	} else {
		var w db.GetWalletBackupScheduleRow
		w, err = k.q.GetWalletBackupSchedule(ctx, sql.NullInt64{Int64: scope, Valid: true})
		row = db.GetDatabaseBackupScheduleRow(w)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return KeptSchedule{Frequency: FrequencyOff, Keep: DefaultKeep, Enabled: k.enabled}, nil
	}
	if err != nil {
		return KeptSchedule{}, err
	}
	return KeptSchedule{
		Frequency: row.Frequency, Keep: int(row.Keep), LastRunAt: row.LastRunAt, LastError: row.LastError, Enabled: k.enabled,
	}, nil
}

// SetSchedule changes how often a scope is copied and how many copies stay.
// The copies past keep go at the next run, not now.
func (k *Kept) SetSchedule(ctx context.Context, scope int64, frequency string, keep int) error {
	if period(frequency) < 0 || keep < 1 || keep > MaxKeep {
		return ErrInvalidSchedule
	}
	if scope == Database {
		return k.q.SetDatabaseBackupSchedule(ctx, db.SetDatabaseBackupScheduleParams{Frequency: frequency, Keep: int64(keep)})
	}
	return k.q.SetWalletBackupSchedule(ctx, db.SetWalletBackupScheduleParams{
		WalletID: sql.NullInt64{Int64: scope, Valid: true}, Frequency: frequency, Keep: int64(keep),
	})
}

// period is how long a frequency waits between copies: 0 for off, -1 for
// what is not a frequency.
func period(frequency string) time.Duration {
	switch frequency {
	case FrequencyOff:
		return 0
	case FrequencyDaily:
		return 24 * time.Hour
	case FrequencyWeekly:
		return 7 * 24 * time.Hour
	}
	return -1
}

// List is a scope's kept backups, newest first.
func (k *Kept) List(ctx context.Context, scope int64) ([]File, error) {
	dir, err := k.scopeDir(ctx, scope)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return []File{}, nil
	}
	if err != nil {
		return nil, err
	}
	files := []File{}
	for _, e := range entries {
		t, ok := stampOf(scope, e.Name())
		if !ok || !e.Type().IsRegular() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue // pruned meanwhile
		}
		files = append(files, File{Name: e.Name(), Size: info.Size(), CreatedAt: t.Format(time.RFC3339)})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name > files[j].Name })
	return files, nil
}

// Open opens one of a scope's kept backups, for a download.
func (k *Kept) Open(ctx context.Context, scope int64, name string) (*os.File, error) {
	path, err := k.path(ctx, scope, name)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNoFile
	}
	return f, err
}

// Delete removes one of a scope's kept backups.
func (k *Kept) Delete(ctx context.Context, scope int64, name string) error {
	path, err := k.path(ctx, scope, name)
	if err != nil {
		return err
	}
	err = os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return ErrNoFile
	}
	return err
}

// Backup writes one copy of the scope, then keeps the newest keep copies.
// The copy is written under a temporary name and renamed when complete, so a
// listed backup is never a half-written one.
func (k *Kept) Backup(ctx context.Context, scope int64, keep int) error {
	dir, err := k.scopeDir(ctx, scope)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	prefix, ext := nameParts(scope)
	name := prefix + k.now().UTC().Format(stampLayout) + ext
	tmp := filepath.Join(dir, "."+name+".tmp")
	removeTemp(dir) // a crashed run's
	if err := k.write(ctx, scope, tmp); err != nil {
		removeTemp(dir)
		return err
	}
	if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
		removeTemp(dir)
		return err
	}
	return k.prune(ctx, scope, keep)
}

// removeTemp deletes the unfinished copies in a scope's folder, and the
// journals SQLite left next to them. Only one copy is ever being made.
func removeTemp(dir string) {
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		n := e.Name()
		if strings.HasPrefix(n, ".") && (strings.HasSuffix(n, ".tmp") || strings.HasSuffix(n, ".tmp-journal")) {
			_ = os.Remove(filepath.Join(dir, n))
		}
	}
}

func (k *Kept) write(ctx context.Context, scope int64, path string) error {
	if scope == Database {
		return k.hot.Backup(ctx, path)
	}
	// Export holds every attachment in memory, as base64 (4 bytes for 3).
	size, err := k.q.AttachmentBytesForWallet(ctx, scope)
	if err != nil {
		return err
	}
	if size/3*4 > MaxRestoreBytes {
		return errTooLarge
	}
	doc, err := k.wallets.Export(ctx, scope)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if err := json.NewEncoder(f).Encode(doc); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return err
	}
	if info.Size() > MaxRestoreBytes {
		_ = f.Close()
		return errTooLarge
	}
	return f.Close()
}

// prune removes the scope's kept backups past the newest keep.
func (k *Kept) prune(ctx context.Context, scope int64, keep int) error {
	files, err := k.List(ctx, scope)
	if err != nil {
		return err
	}
	for i := keep; i < len(files); i++ {
		if err := k.Delete(ctx, scope, files[i].Name); err != nil && !errors.Is(err, ErrNoFile) {
			return err
		}
	}
	return nil
}

// errorCode is the short code of a failed copy's error.
func errorCode(err error) string {
	switch {
	case errors.Is(err, errTooLarge):
		return codeTooLarge
	case errors.Is(err, errAttachmentMissing):
		return codeAttachmentMissing
	case DiskFull(err):
		return codeDiskFull
	}
	return codeFailed
}

// DiskFull reports whether err is a full disk, in the system's words or SQLite's.
func DiskFull(err error) bool {
	return err != nil && (errors.Is(err, syscall.ENOSPC) || strings.Contains(err.Error(), "database or disk is full"))
}

// RunDue copies every scope whose schedule is due. The attempt is recorded
// before the copy, as interrupted, so one that takes the server down is not
// started again at once; then its outcome is. A run that did not work is tried
// again after retryAfter.
func (k *Kept) RunDue(ctx context.Context, logger *slog.Logger) error {
	rows, err := k.q.ListActiveBackupSchedules(ctx)
	if err != nil {
		return err
	}
	for _, r := range rows {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		now := k.now().UTC()
		p := period(r.Frequency)
		if p <= 0 {
			continue
		}
		if r.LastError != "" {
			p = retryAfter
		}
		if last, err := time.Parse(time.RFC3339, r.LastRunAt); err == nil && now.Before(last.Add(p)) {
			continue
		}
		scope := Database
		if r.WalletID.Valid {
			scope = r.WalletID.Int64
		}
		record := func(code string) error {
			err := k.q.RecordBackupRun(ctx, db.RecordBackupRunParams{
				LastRunAt: now.Format(time.RFC3339), LastError: code, ID: r.ID,
			})
			if err != nil {
				logger.Error("scheduled backup: could not record the run", "scope", scope, "error", err)
			}
			return err
		}
		if record(codeInterrupted) != nil {
			continue
		}
		code := ""
		if err := k.Backup(ctx, scope, int(r.Keep)); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			logger.Error("scheduled backup failed", "scope", scope, "error", err)
			code = errorCode(err)
		}
		_ = record(code) // logged; the run stays interrupted
	}
	return nil
}

// Run looks for due backups at start and then every interval until ctx ends.
func (k *Kept) Run(ctx context.Context, interval time.Duration, logger *slog.Logger) {
	run := func() {
		if err := k.RunDue(ctx, logger); err != nil && ctx.Err() == nil {
			logger.Error("scheduled backups", "error", err)
		}
	}
	run()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			run()
		}
	}
}
