//go:build android || phone

package phone

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/easly1989/cloudbank/server/internal/ai"
	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/secrets"
	"github.com/easly1989/cloudbank/server/internal/store"
)

// The backup is one zip (#1013): manifest.json, cloudbank.db, and each
// attachment under the name it has in the data folder. A copy that the app saved
// when the server did not start has "raw" in its manifest, and may have the
// database's -wal and -shm.
const (
	format       = 1
	manifestName = "manifest.json"
	dbName       = "cloudbank.db"
)

// BackupFile is where Backup puts the zip, in the data folder.
const BackupFile = "backup/cloudbank.zip"

// Nothing else may be in the zip, so no name in it can lead out of a folder.
var (
	entryName      = regexp.MustCompile(`^(manifest\.json|cloudbank\.db(-wal|-shm)?|attachments/[1-9][0-9]{0,18}/[0-9a-f]{32})$`)
	entryFolder    = regexp.MustCompile(`^attachments/([1-9][0-9]{0,18}/)?$`)
	attachmentPath = regexp.MustCompile(`^[1-9][0-9]{0,18}/[0-9a-f]{32}$`)
)

type manifest struct {
	Format    int    `json:"format"`
	Raw       bool   `json:"raw,omitempty"`
	Version   string `json:"version"`
	Schema    string `json:"schema,omitempty"`
	CreatedAt string `json:"createdAt"`
	// Attachments is how many are in the zip. Missing were already lost when it
	// was made: the database names them, but their files were not there or not
	// whole.
	Attachments int `json:"attachments"`
	Missing     int `json:"missingAttachments"`
}

// limits are what a zip may ask of the phone.
type limits struct {
	size      int64         // of the zip, and of all that it unpacks to
	ratio     int64         // times its own size that it may unpack to...
	free      int64         // ...past this much
	directory int64         // bytes of its list of files, which is read into memory
	silence   time.Duration // while it is sent
}

var defaultLimits = limits{size: 16 << 30, ratio: 100, free: 100 << 20, directory: 8 << 20, silence: 2 * time.Minute}

// Contents is what the screens tell of a backup.
type Contents struct {
	CreatedAt   string            `json:"createdAt"`
	Version     string            `json:"version"`
	Size        int64             `json:"size"`
	Attachments int               `json:"attachments"`
	Missing     int               `json:"missingAttachments"`
	Wallets     []WalletContents  `json:"wallets"`
	Last        *TransactionBrief `json:"lastTransaction"`
	// Retype names the credentials that this server cannot decrypt.
	Retype []string `json:"retype"`
	// AIAddress is where the AI would send, when the backup had it on. See quiet.
	AIAddress string `json:"aiAddress,omitempty"`
	// State names the data that a new backup has. See stateOf.
	State string `json:"state,omitempty"`
}

// WalletContents is a wallet in a backup.
type WalletContents struct {
	Title        string `json:"title"`
	Transactions int64  `json:"transactions"`
}

// TransactionBrief is the latest transaction, by which a person knows a backup.
type TransactionBrief struct {
	Date  string `json:"date"`
	Payee string `json:"payee"`
	Memo  string `json:"memo"`
}

// refusal is why a file cannot be used, with a code for the screens.
type refusal struct {
	code string
	why  error
}

func (r *refusal) Error() string { return r.code + ": " + r.why.Error() }
func (r *refusal) Unwrap() error { return r.why }

func refuse(code, format string, args ...any) error {
	return &refusal{code, fmt.Errorf(format, args...)}
}

// Data is the person's data as files: how it becomes a backup, and how a backup
// takes its place.
type Data struct {
	Store   *store.Store // once it is open
	Version string
	// Restart is closed when the server has to start again for a restore.
	Restart chan struct{}

	dir    string
	limits limits
	mu     sync.Mutex // one backup or restore at a time
	staged *Contents  // what restore/new has. It is whole and good, and waits for Apply
	// step comes before each thing done to a file. Only tests set it, to stop or
	// fail there.
	step func(string) error
	room func(dir string, size int64) error // see there. A test has its own phone
}

// NewData is for the data folder, which must be locked.
func NewData(dir string) *Data {
	return &Data{dir: dir, limits: defaultLimits, Restart: make(chan struct{}), step: func(string) error { return nil }, room: room}
}

func (d *Data) path(name string) string { return filepath.Join(d.dir, filepath.FromSlash(name)) }

// short is path backwards.
func (d *Data) short(path string) string {
	name, err := filepath.Rel(d.dir, path)
	if err != nil {
		return path
	}
	return filepath.ToSlash(name)
}

// Backup makes BackupFile from the data as it is now, while the server goes on.
// It replaces the one before only when it is complete, on the disk and read back.
func (d *Data) Backup(ctx context.Context) (Contents, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	// The state is that of the restore from now on, and the data is not yet.
	if waiting, err := d.waiting(); err != nil {
		return Contents{}, err
	} else if waiting {
		return Contents{}, errWaiting
	}
	work := d.path("backup/work")
	defer func() { _ = os.RemoveAll(work) }()
	var c Contents
	for try, again := 1, true; again; try++ {
		if try > 3 {
			return c, errBusy
		}
		if err := os.RemoveAll(work); err != nil {
			return c, err
		}
		if err := os.MkdirAll(work, 0o700); err != nil {
			return c, err
		}
		var err error
		if c, again, err = d.pack(ctx, work); err != nil {
			return c, err
		}
	}
	made := filepath.Join(work, "cloudbank.zip")
	if err := d.verify(ctx, made); err != nil {
		return c, err
	}
	info, err := os.Stat(made)
	if err != nil {
		return c, err
	}
	c.Size = info.Size()
	if err := d.rename(made, d.path(BackupFile)); err != nil {
		return c, err
	}
	return c, d.sync(d.path("backup"))
}

// pack writes work/cloudbank.zip. again says that an attachment was deleted
// between the copy of the database and its own: the zip is of no use.
func (d *Data) pack(ctx context.Context, work string) (c Contents, again bool, err error) {
	if err := d.step("copy the database"); err != nil {
		return c, false, err
	}
	size, err := sizeOf(d.path(dbName))
	if err != nil {
		return c, false, err
	}
	wal, err := sizeOf(d.path(dbName + "-wal"))
	if err != nil {
		return c, false, err
	}
	if err := d.room(work, size+max(wal, 0)); err != nil {
		return c, false, err
	}
	now := time.Now().UTC()
	copied := filepath.Join(work, dbName)
	if err := d.Store.Backup(ctx, copied); err != nil {
		if strings.Contains(err.Error(), "malformed") {
			err = &refusal{"damaged", err}
		}
		return c, false, err
	}
	m := manifest{Format: format, Version: d.Version, CreatedAt: now.Format(time.RFC3339)}
	var files []savedFile
	if err := store.Inspect(ctx, work, func(q *sql.DB) error {
		if err := q.QueryRowContext(ctx, `SELECT MAX(version) FROM schema_migrations`).Scan(&m.Schema); err != nil {
			return err
		}
		if c, files, err = contents(ctx, q, now); err != nil {
			return err
		}
		c.State, err = d.state(ctx, q)
		return err
	}); err != nil {
		return c, false, judged(err)
	}
	lost, again, err := d.settle(ctx, files)
	if again || err != nil {
		return c, again, err
	}
	need, err := sizeOf(copied) // the zip has it smaller
	if err != nil {
		return c, false, err
	}
	for _, a := range files {
		need += a.size
	}
	if err := d.room(work, need); err != nil {
		return c, false, err
	}

	f, err := os.OpenFile(filepath.Join(work, "cloudbank.zip"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return c, false, err
	}
	defer func() { _ = f.Close() }()
	z := zip.NewWriter(f)
	// The attachments are mostly photos and PDFs, which do not get smaller.
	add := func(name string, method uint16, r io.Reader) (int64, error) {
		w, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: method, Modified: now})
		if err != nil {
			return 0, err
		}
		return io.Copy(w, &steps{r, d, "write " + name})
	}
	addFile := func(name string, method uint16, path string) (int64, error) {
		in, err := os.Open(path)
		if err != nil {
			return 0, err
		}
		defer func() { _ = in.Close() }()
		return add(name, method, in)
	}
	if _, err := addFile(dbName, zip.Deflate, copied); err != nil {
		return c, false, err
	}
	for _, a := range files {
		if slices.Contains(lost, a) {
			continue
		}
		// An upload does not wait for the disk. Were a power cut to leave zeros in a
		// photo that an earlier backup has, the next would take them for the photo.
		path, n := d.path("attachments/"+a.path), int64(0)
		err := d.sync(path)
		if err == nil {
			n, err = addFile("attachments/"+a.path, zip.Store, path)
		}
		if errors.Is(err, fs.ErrNotExist) || err == nil && n != a.size { // deleted just now
			return c, true, nil
		}
		if err != nil {
			return c, false, err
		}
		m.Attachments++
	}
	kept, err := d.keep(z, lost)
	if err != nil {
		return c, false, err
	}
	m.Attachments += kept
	m.Missing = len(lost) - kept
	if len(lost) > 0 {
		slog.Warn("backup: attachments without their file", "from the backup before", kept, "missing", m.Missing)
	}
	c.Version, c.CreatedAt, c.Attachments, c.Missing = m.Version, m.CreatedAt, m.Attachments, m.Missing
	text, err := json.Marshal(m)
	if err != nil {
		return c, false, err
	}
	if _, err := add(manifestName, zip.Store, strings.NewReader(string(text))); err != nil {
		return c, false, err
	}
	if err := z.Close(); err != nil {
		return c, false, err
	}
	if err := d.step("sync the zip"); err != nil {
		return c, false, err
	}
	return c, false, errors.Join(f.Sync(), f.Close())
}

// settle returns the attachments whose file is not there, or not whole. An
// import of a wallet writes its files after their rows, so while any of them
// changes it waits. again says that one was deleted meanwhile.
func (d *Data) settle(ctx context.Context, files []savedFile) (lost []savedFile, again bool, err error) {
	was := map[savedFile]int64{}
	for still := 0; ; {
		if err := d.step("look at the attachments"); err != nil {
			return nil, false, err
		}
		lost = nil
		changed := false
		for _, a := range files {
			size, err := sizeOf(d.path("attachments/" + a.path))
			if err != nil {
				return nil, false, err
			}
			if size != a.size {
				lost = append(lost, a)
			}
			changed = changed || size != was[a]
			was[a] = size
		}
		if still++; changed {
			still = 0
		}
		if len(lost) == 0 || still == 3 {
			return lost, false, nil
		}
		time.Sleep(time.Second)
		// A transaction's files go just before its rows.
		rows, err := attachments(ctx, d.Store.Write())
		if err != nil {
			return nil, false, err
		}
		for _, a := range lost {
			if !slices.Contains(rows, a) {
				return nil, true, nil
			}
		}
	}
}

// keep adds what the phone has lost from the backup before, as far as that has
// it: a new backup never has less than the one it replaces.
func (d *Data) keep(z *zip.Writer, lost []savedFile) (int, error) {
	if len(lost) == 0 {
		return 0, nil
	}
	// Only a broken one may go. When the phone cannot read it now, it stays.
	var bad *refusal
	before, err := d.open(d.path(BackupFile))
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	} else if errors.As(err, &bad) {
		slog.Warn("backup: the one before is of no use", "error", err)
		return 0, nil
	} else if err != nil {
		return 0, err
	}
	defer func() { _ = before.Close() }()
	n := 0
	for _, f := range before.files {
		if !slices.ContainsFunc(lost, func(a savedFile) bool {
			return f.Name == "attachments/"+a.path && f.UncompressedSize64 == uint64(a.size) // #nosec G115 -- not below 0
		}) {
			continue
		}
		if err := d.readBack(f); errors.As(err, &bad) {
			slog.Warn("backup: a file in the one before is broken", "error", err)
			continue
		} else if err != nil {
			return n, err
		}
		if err := z.Copy(f); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

// verify reads the zip back as a restore would.
func (d *Data) verify(ctx context.Context, path string) error {
	a, err := d.open(path)
	if err != nil {
		return err
	}
	defer func() { _ = a.Close() }()
	for _, f := range a.files {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := d.readBack(f); err != nil {
			return err
		}
	}
	return nil
}

func (d *Data) readBack(f *zip.File) error {
	r, err := f.Open()
	if err != nil {
		return refuse("damaged", "%s: %w", f.Name, err)
	}
	_, err = io.Copy(io.Discard, &steps{r, d, "read back " + f.Name})
	_ = r.Close()
	if err != nil {
		return broken(f.Name, err)
	}
	return nil
}

// archive is a zip with nothing in it but what a backup has.
type archive struct {
	*os.File
	manifest
	size     int64
	unpacked int64
	files    []*zip.File
}

// open looks at a zip without unpacking anything. The caller closes it.
func (d *Data) open(path string) (_ *archive, err error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			_ = f.Close()
		}
	}()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	a := &archive{File: f, size: info.Size()}
	read := &meter{f, d.limits.directory}
	z, err := zip.NewReader(read, a.size)
	if err != nil {
		return nil, broken("the zip", err)
	}
	read.left = math.MaxInt64

	// First what version it is: a later one may have other files.
	if err := a.readManifest(z); err != nil {
		return nil, err
	}
	seen, total, stored := map[string]bool{}, int64(0), 0
	most := min(d.limits.size, max(d.limits.free, a.size*d.limits.ratio))
	for _, e := range z.File {
		if entryFolder.MatchString(e.Name) {
			continue
		}
		if !entryName.MatchString(e.Name) || !e.Mode().IsRegular() || seen[e.Name] {
			return nil, refuse("unsafe", "%q may not be in a backup", e.Name)
		}
		seen[e.Name] = true
		if e.UncompressedSize64 > uint64(most-total) {
			return nil, refuse("too_large", "it unpacks to more than %d bytes", most)
		}
		total += int64(e.UncompressedSize64) // #nosec G115 -- just compared
		if strings.HasPrefix(e.Name, "attachments/") {
			stored++
		}
		if strings.HasPrefix(e.Name, dbName+"-") && !a.Raw {
			return nil, refuse("unsafe", "%q is only in a raw copy", e.Name)
		}
		a.files = append(a.files, e)
	}
	if !seen[dbName] {
		return nil, refuse("damaged", "it has no database")
	}
	if !a.Raw && stored != a.Attachments {
		return nil, refuse("damaged", "%d attachments, and it had %d", stored, a.Attachments)
	}
	a.unpacked = total
	return a, nil
}

func (a *archive) readManifest(z *zip.Reader) error {
	i := slices.IndexFunc(z.File, func(f *zip.File) bool { return f.Name == manifestName })
	if i < 0 {
		return refuse("not_backup", "it has no %s", manifestName)
	}
	r, err := z.File[i].Open()
	if err != nil {
		return refuse("damaged", "%s: %w", manifestName, err)
	}
	defer func() { _ = r.Close() }()
	text, err := io.ReadAll(io.LimitReader(r, 64<<10))
	if err != nil {
		return broken(manifestName, err)
	}
	if err := json.Unmarshal(text, &a.manifest); err != nil || a.Format < 1 {
		return refuse("not_backup", "%s: %v", manifestName, err)
	}
	if a.Format > format {
		return refuse("newer", "its format is %d", a.Format)
	}
	if _, err := time.Parse(time.RFC3339, a.CreatedAt); err != nil {
		return refuse("not_backup", "%s: %w", manifestName, err)
	}
	return nil
}

// contents reads what a backup's database has, and the attachments it names. It
// refuses one that a phone could not use.
func contents(ctx context.Context, q *sql.DB, made time.Time) (Contents, []savedFile, error) {
	c := Contents{Wallets: []WalletContents{}}
	var people, admins int
	if err := q.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(is_admin <> 0), 0) FROM users`).Scan(&people, &admins); err != nil {
		return c, nil, err
	}
	if people == 0 {
		return c, nil, refuse("no_accounts", "nobody has used it yet")
	}
	if people > 1 || admins > 0 {
		return c, nil, refuse("not_phone", "it has %d people, %d of them administrators", people, admins)
	}
	rows, err := q.QueryContext(ctx, `SELECT w.title, COUNT(t.id) FROM wallets w
		LEFT JOIN transactions t ON t.wallet_id = w.id GROUP BY w.id ORDER BY w.id`)
	if err != nil {
		return c, nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var w WalletContents
		if err := rows.Scan(&w.Title, &w.Transactions); err != nil {
			return c, nil, err
		}
		c.Wallets = append(c.Wallets, w)
	}
	if err := rows.Err(); err != nil {
		return c, nil, err
	}
	// Such a backup would also take the place of the day's good one.
	if len(c.Wallets) == 0 {
		return c, nil, refuse("no_accounts", "it has no wallet")
	}
	last := TransactionBrief{}
	err = q.QueryRowContext(ctx, `SELECT t.date, COALESCE(p.name, ''), t.memo FROM transactions t
		LEFT JOIN payees p ON p.id = t.payee_id
		WHERE t.date <= ? ORDER BY t.date DESC, t.id DESC LIMIT 1`, made.Local().Format(time.DateOnly)).
		Scan(&last.Date, &last.Payee, &last.Memo)
	if err == nil {
		c.Last = &last
	} else if !errors.Is(err, sql.ErrNoRows) {
		return c, nil, err
	}
	if c.Retype, err = retype(ctx, q); err != nil {
		return c, nil, err
	}
	files, err := attachments(ctx, q)
	return c, files, err
}

// state is the same for as long as nothing that a person sees changes: the
// revisions of #830. A start of the server and a sign-in do not move them. The
// money notifications do, once after new entries: that costs one more backup.
// A restore winds them back, so the name of the last one comes first.
func (d *Data) state(ctx context.Context, q *sql.DB) (s string, err error) {
	restores, err := d.restores()
	if err != nil {
		return "", err
	}
	err = q.QueryRowContext(ctx, `SELECT '-' || (SELECT revision FROM data_revision) ||
		COALESCE((SELECT group_concat('-' || id || '.' || revision, '') FROM (SELECT id, revision FROM wallets ORDER BY id)), '')`).Scan(&s)
	return strings.Join(restores, "") + s, err
}

const restoreName = "restore."

// restores has the random name of the last restore, in the name of an empty file.
// It has two when a stop came before the older one was removed.
func (d *Data) restores() (names []string, err error) {
	entries, err := os.ReadDir(d.path("backup"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	for _, e := range entries {
		if name, ok := strings.CutPrefix(e.Name(), restoreName); ok {
			names = append(names, name)
		}
	}
	return names, err
}

// nameRestore gives the next state another beginning. It comes before the mark of
// a restore: afterwards a stop at any point could leave it out.
func (d *Data) nameRestore() error {
	old, err := d.restores()
	if err != nil {
		return err
	}
	if err := d.step("name the restore"); err != nil {
		return err
	}
	if err := os.MkdirAll(d.path("backup"), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(d.path("backup/"+restoreName+rand.Text()), nil, 0o600); err != nil {
		return err
	}
	if err := d.sync(d.path("backup")); err != nil {
		return err
	}
	for _, name := range old {
		if err := os.Remove(d.path("backup/" + restoreName + name)); err != nil {
			return err
		}
	}
	return nil
}

// savedFile is an attachment that the database names, below attachments/.
type savedFile struct {
	path string
	size int64
}

// attachments lists them all. The database may come from anywhere, and a name
// must stay there.
func attachments(ctx context.Context, q *sql.DB) ([]savedFile, error) {
	rows, err := q.QueryContext(ctx, `SELECT wallet_id || '/' || storage_key, MAX(0, MAX(CAST(size AS INTEGER))) FROM attachments GROUP BY 1 ORDER BY 1`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []savedFile
	for rows.Next() {
		var a savedFile
		if err := rows.Scan(&a.path, &a.size); err != nil {
			return nil, err
		}
		if !attachmentPath.MatchString(a.path) {
			return nil, refuse("unsafe", "%q is no attachment", a.path)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// sizeOf is the size of a file, or -1 when it is not there.
func sizeOf(path string) (int64, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) { // the latter: its folder is a file
		return -1, nil
	}
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}

// retype names the saved credentials that this server cannot decrypt, because
// the data was saved under another CB_SECRET_KEY. On a phone the key of the AI
// provider is the only one.
func retype(ctx context.Context, q *sql.DB) ([]string, error) {
	out := []string{}
	var key string
	err := q.QueryRowContext(ctx, `SELECT api_key FROM ai_settings WHERE api_key <> '' LIMIT 1`).Scan(&key)
	if err == nil && secrets.Sealed(secrets.Open(key)) {
		out = append(out, "ai")
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return out, err
}

// quiet turns the AI of a backup off, before anything can use it: the address may
// be somebody else's (#1060). It says where the AI would send. The address, the
// key and the rest stay, and the person can turn it on again.
func quiet(ctx context.Context, q *sql.DB) (string, error) {
	done, err := q.ExecContext(ctx, `UPDATE ai_settings SET enabled = 0 WHERE enabled <> 0`)
	if err != nil {
		return "", err
	}
	if n, err := done.RowsAffected(); err != nil || n == 0 {
		return "", err
	}
	return aiAddress(ctx, q)
}

// aiAddress is where the AI sends, as the person reads it. A phone has one person.
func aiAddress(ctx context.Context, q *sql.DB) (string, error) {
	var base string
	err := q.QueryRowContext(ctx, `SELECT s.base_url FROM ai_settings s JOIN users u ON u.id = s.user_id`).Scan(&base)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return ai.ReadableURL(base), err
}

// judged gives what Inspect says a code.
func judged(err error) error {
	for cause, code := range map[error]string{store.ErrDamaged: "damaged", store.ErrNewer: "newer", store.ErrForeign: "not_backup"} {
		if errors.Is(err, cause) {
			return &refusal{code, err}
		}
	}
	return err
}

// broken is an error while reading a zip: the zip's fault, unless the phone's own
// files are in trouble.
func broken(name string, err error) error {
	var ours *fs.PathError
	var known *refusal
	if backup.DiskFull(err) || errors.As(err, &ours) || errors.As(err, &known) {
		return err
	}
	return refuse("damaged", "%s: %w", name, err)
}

// meter ends a read of the zip that asks for more than it may.
type meter struct {
	r    io.ReaderAt
	left int64
}

func (m *meter) ReadAt(p []byte, off int64) (int, error) {
	if m.left -= int64(len(p)); m.left < 0 {
		return 0, refuse("too_large", "it has too many files")
	}
	return m.r.ReadAt(p, off)
}

// steps is a reader with a step before each read.
type steps struct {
	r    io.Reader
	d    *Data
	name string
}

func (s *steps) Read(p []byte) (int, error) {
	if err := s.d.step(s.name); err != nil {
		return 0, err
	}
	return s.r.Read(p)
}

func (d *Data) rename(from, to string) error {
	if err := d.step("rename " + d.short(from) + " to " + d.short(to)); err != nil {
		return err
	}
	return os.Rename(from, to)
}

// sync makes files, and the names in folders, last through a power cut.
func (d *Data) sync(paths ...string) error {
	for _, name := range paths {
		if err := d.step("sync " + d.short(name)); err != nil {
			return err
		}
		if runtime.GOOS == "windows" { // cannot, and only developers run it there
			continue
		}
		f, err := os.Open(name)
		if err != nil {
			return err
		}
		if err := errors.Join(f.Sync(), f.Close()); err != nil {
			return err
		}
	}
	return nil
}
