//go:build android || phone

package phone

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	osexec "os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"syscall"
	"testing"

	"github.com/easly1989/cloudbank/server/internal/store"
)

// TestMain is also the process that dies in the middle of its work.
func TestMain(m *testing.M) {
	if work := os.Getenv("CB_TEST_WORK"); work != "" {
		if err := works[work](os.Getenv("CB_TEST_DIR"), dieAt(os.Getenv("CB_TEST_STEP"))); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// dieAt kills this process before the step with that number, as Android does.
func dieAt(step string) func(string) error {
	left, _ := strconv.Atoi(step)
	return func(name string) error {
		if left--; left == 0 {
			fmt.Println(name)
			p, _ := os.FindProcess(os.Getpid())
			_ = p.Kill()
			select {}
		}
		return nil
	}
}

// works are what a server does with a folder that prepared has made.
var works = map[string]func(dir string, step func(string) error) error{
	"backup": func(dir string, step func(string) error) error {
		d := NewData(dir)
		st, err := begun(d)
		if err != nil {
			return err
		}
		if _, err := st.Write().Exec(`UPDATE vehicles SET name = 'unfinished'`); err != nil { // in the WAL
			return err
		}
		d.step = step
		if _, err = d.Backup(context.Background()); err != nil {
			return errors.Join(err, st.Close())
		}
		return st.Close()
	},
	// From the choice of the file to the start after it.
	"restore": func(dir string, step func(string) error) error {
		d := NewData(dir)
		d.step = step
		st, err := begun(d)
		if err != nil {
			return err
		}
		file, err := os.Open(filepath.Join(dir, "chosen.zip"))
		if err != nil {
			return err
		}
		defer func() { _ = file.Close() }()
		if _, err := d.Stage(context.Background(), file); err != nil {
			return errors.Join(err, st.Close())
		}
		if err := d.Apply(); err != nil {
			return errors.Join(err, st.Close())
		}
		if err := st.Close(); err != nil {
			return err
		}
		return startOnce(dir, step)
	},
	"start": startOnce,
}

func startOnce(dir string, step func(string) error) error {
	d := NewData(dir)
	d.step = step
	st, err := begun(d)
	if err != nil {
		return err
	}
	return st.Close()
}

// prepared is a folder with one phone's data, another's backup to restore, and
// what each of the two is as a whole.
func prepared(t *testing.T) (dir string, old, fresh map[string]string) {
	t.Helper()
	from, dir := t.TempDir(), t.TempDir()
	phoneData(t, from, "new")
	phoneData(t, dir, "old")
	exec(t, raw(t, filepath.Join(from, dbName)), `DELETE FROM sessions`, `INSERT INTO tags (wallet_id, name) VALUES (1, 'only here')`)
	file := backedUp(t, from)
	if err := os.WriteFile(filepath.Join(dir, "chosen.zip"), file, 0o600); err != nil {
		t.Fatal(err)
	}
	backedUp(t, dir) // so that there is an earlier backup to keep
	return dir, dump(t, dir), dump(t, from)
}

func copied(t *testing.T, dir string) string {
	t.Helper()
	to := t.TempDir()
	if err := os.CopyFS(to, os.DirFS(dir)); err != nil {
		t.Fatal(err)
	}
	return to
}

// which says whose data the next starts find: "old" or "new", whole, and the same
// for each of them.
func which(t *testing.T, dir string, old, fresh map[string]string) string {
	t.Helper()
	whose := ""
	for i := range maxTries + 2 {
		d, st, err := begin(t, dir)
		if err != nil {
			t.Fatalf("the next start: %v", err)
		}
		mark, _ := d.mark()
		_ = st.Close()
		left := names(t, filepath.Join(dir, "restore"))
		if mark == markDone { // and what was in it
			left = slices.DeleteFunc(left, func(name string) bool { return name == found })
		}
		if len(left) > 1 || len(left) == 1 && left[0] != mark {
			t.Errorf("left in restore/: %v", left)
		}
		if left, _ := exists(d.path("backup/work")); left {
			t.Error("backup/work is left")
		}
		got := dump(t, dir)
		a, b := differences(old, got), differences(fresh, got)
		now := ""
		switch {
		case len(a) == 0 && mark != markDone:
			now = "old"
		case len(b) == 0 && mark == markDone:
			now = "new"
		default:
			t.Fatalf("start %d: mark %q, and neither: not the old for %v, not the new for %v", i+1, mark, a, b)
		}
		if i > 0 && now != whose {
			t.Fatalf("start %d has the %s data, and the one before the %s", i+1, now, whose)
		}
		whose = now
	}
	return whose
}

// count runs work whole on a copy, and returns the steps it took.
func count(t *testing.T, work, dir string) []string {
	t.Helper()
	var steps []string
	if err := works[work](copied(t, dir), func(name string) error { steps = append(steps, name); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(steps) < 5 {
		t.Fatalf("%s took only %v", work, steps)
	}
	return steps
}

// middle says that step i is a read of a file between its first and its last:
// stopping there shows nothing that those two do not.
func middle(steps []string, i int) bool {
	return i > 0 && i < len(steps)-1 && steps[i] == steps[i-1] && steps[i] == steps[i+1]
}

// killed runs work in a process of its own, which dies before step n.
func killed(t *testing.T, work, dir string, n int, name string) {
	t.Helper()
	c := osexec.Command(os.Args[0])
	c.Env = append(os.Environ(), "CB_TEST_WORK="+work, "CB_TEST_DIR="+dir, "CB_TEST_STEP="+strconv.Itoa(n))
	var log bytes.Buffer
	c.Stderr = &log
	out, err := c.Output()
	if err == nil || string(out) != name+"\n" {
		t.Fatalf("did not die at %q but at %q: %v\n%s", name, out, err, log.String())
	}
}

// Kill the process, or fail with a full disk, before each step from the choice
// of the file to the first start after it. The next start has the data from
// before, or, from the moment the mark is left, the restored one.
func TestRestoreStoppedAtEachStep(t *testing.T) {
	dir, old, fresh := prepared(t)
	steps := count(t, "restore", dir)
	marked := slices.Index(steps, "leave the mark")
	t.Logf("%d steps, the mark is %d", len(steps), marked+1)
	for i, name := range steps {
		if middle(steps, i) {
			continue
		}
		want := "old"
		if i > marked {
			want = "new"
		}
		t.Run(fmt.Sprintf("%d killed at %s", i+1, filepath.Base(name)), func(t *testing.T) {
			t.Parallel()
			dir := copied(t, dir)
			killed(t, "restore", dir, i+1, name)
			if got := which(t, dir, old, fresh); got != want {
				t.Errorf("the %s data, want the %s", got, want)
			}
			if names, err := NewData(dir).restores(); want == "new" && len(names) == 0 {
				t.Errorf("the state does not tell of the restore: %v", err)
			}
		})
		t.Run(fmt.Sprintf("%d disk full at %s", i+1, filepath.Base(name)), func(t *testing.T) {
			t.Parallel()
			dir := copied(t, dir)
			left := i + 1
			err := works["restore"](dir, func(string) error {
				if left--; left == 0 {
					return fmt.Errorf("write: %w", syscall.ENOSPC)
				}
				return nil
			})
			if code(err) != "disk_full" {
				t.Errorf("a full disk is told as %v", err)
			}
			want := want
			if i == marked+1 { // the mark could not be made to last, so it went away
				want = "old"
			}
			if got := which(t, dir, old, fresh); got != want {
				t.Errorf("the %s data, want the %s", got, want)
			}
		})
	}
}

// The restored data never opens, or each start is killed: the old data is back
// after three, and that way back can be stopped anywhere too.
func TestRestoreThatNeverOpensIsUndone(t *testing.T) {
	dir, old, fresh := prepared(t)
	d, st := mustBegin(t, dir)
	file, err := os.ReadFile(d.path("chosen.zip"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Stage(t.Context(), bytes.NewReader(file)); err != nil {
		t.Fatal(err)
	}
	if err := d.Apply(); err != nil {
		t.Fatal(err)
	}
	_ = st.Close()

	for range maxTries {
		if err := NewData(dir).Recover(); err != nil {
			t.Fatal(err)
		}
		st, err := store.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		_ = st.Close() // and it dies before Confirm
	}
	undo := count(t, "start", dir)
	t.Logf("undo: %v", undo)
	for i, name := range undo {
		t.Run(fmt.Sprintf("killed at %d %s", i+1, name), func(t *testing.T) {
			t.Parallel()
			dir := copied(t, dir)
			killed(t, "start", dir, i+1, name)
			if got := which(t, dir, old, fresh); got != "old" {
				t.Errorf("the %s data", got)
			}
		})
	}
	if got := which(t, copied(t, dir), old, fresh); got != "old" {
		t.Errorf("not stopped: the %s data", got)
	}
}

// Each of the three starts stops at step i of the swap, and the undo at its
// step j.
func TestSwapStoppedAndUndoStopped(t *testing.T) {
	dir, _, fresh := prepared(t)
	d, st := mustBegin(t, dir)
	file, err := os.ReadFile(d.path("chosen.zip"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Stage(t.Context(), bytes.NewReader(file)); err != nil {
		t.Fatal(err)
	}
	if err := d.Apply(); err != nil {
		t.Fatal(err)
	}
	// The server was killed: its last write is only in the WAL, which has to go
	// away with the database and come back with it.
	exec(t, st.Write(), `UPDATE payees SET name = 'in the WAL'`)
	dir = copied(t, dir)
	if there, err := exists(filepath.Join(dir, dbName+"-wal")); !there {
		t.Fatalf("no WAL: %v", err)
	}
	old := dump(t, copied(t, dir))
	swap := count(t, "start", dir)
	stopAt := func(n int) func(string) error {
		return func(string) error {
			if n--; n < 0 {
				return errors.New("stopped")
			}
			return nil
		}
	}
	for i := 1; i < len(swap); i++ {
		for j := range 2 * len(items) {
			dir := copied(t, dir)
			for range maxTries {
				d := NewData(dir)
				d.step = stopAt(i)
				_ = d.Recover()
			}
			d := NewData(dir)
			if mark, _ := d.mark(); mark != markApply+"3" {
				t.Fatalf("mark = %q", mark)
			}
			d.step = stopAt(j)
			_ = d.Recover()
			if got := which(t, dir, old, fresh); got != "old" {
				t.Errorf("swap stopped at %d and undo at %d: the %s data", i, j, got)
			}
		}
	}
}

// A backup that is stopped leaves the one before, and no other trace.
func TestBackupStoppedAtEachStep(t *testing.T) {
	dir, old, _ := prepared(t)
	steps := count(t, "backup", dir)
	before, err := os.ReadFile(filepath.Join(dir, "backup", "cloudbank.zip"))
	if err != nil {
		t.Fatal(err)
	}
	for i, name := range steps {
		if middle(steps, i) {
			continue
		}
		for how, stop := range map[string]func(t *testing.T, dir string){
			"killed": func(t *testing.T, dir string) { killed(t, "backup", dir, i+1, name) },
			"disk full": func(t *testing.T, dir string) {
				left := i + 1
				err := works["backup"](dir, func(string) error {
					if left--; left == 0 {
						return fmt.Errorf("write: %w", syscall.ENOSPC)
					}
					return nil
				})
				if code(err) != "disk_full" {
					t.Errorf("a full disk is told as %v", err)
				}
			},
		} {
			t.Run(fmt.Sprintf("%d %s at %s", i+1, how, filepath.Base(name)), func(t *testing.T) {
				t.Parallel()
				dir := copied(t, dir)
				stop(t, dir)
				d, st := mustBegin(t, dir)
				if left := names(t, d.path("backup")); !slices.Equal(left, []string{"cloudbank.zip"}) {
					t.Errorf("left in backup/: %v", left)
				}
				if now, _ := os.ReadFile(d.path(BackupFile)); !bytes.Equal(now, before) && i < len(steps)-1 {
					t.Error("the earlier backup changed")
				}
				if err := d.verify(t.Context(), d.path(BackupFile)); err != nil {
					t.Errorf("the backup is no good: %v", err)
				}
				if diff := differences(old, dump(t, dir)); !slices.Equal(diff, []string{"sync_changes", "sync_state", "vehicles", "wallets"}) {
					t.Errorf("the data changed: %v, want the last write and what its triggers did", diff)
				}
				if _, err := d.Backup(t.Context()); err != nil {
					t.Errorf("the next backup: %v", err)
				}
				_ = st.Close()
			})
		}
	}
}
