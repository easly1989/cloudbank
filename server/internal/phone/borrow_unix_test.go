//go:build (android || phone) && !windows

package phone

import (
	"io"
	"net"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// lend does what the app does: it sends ln to whoever connects.
func lend(t *testing.T, ln net.Listener) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "s")
	door, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = door.Close() })
	f, err := ln.(*net.TCPListener).File()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	rights := syscall.UnixRights(int(f.Fd())) // here, or it races with the Close above
	go func() {
		for {
			conn, err := door.Accept()
			if err != nil {
				return
			}
			_, _, _ = conn.(*net.UnixConn).WriteMsgUnix([]byte{1}, rights, nil)
			_ = conn.Close()
		}
	}()
	t.Setenv(socketEnv, path)
}

func TestListenBorrowsTheAppsSocket(t *testing.T) {
	apps, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = apps.Close() }()
	addr := apps.Addr().String()
	lend(t, apps)

	// The first server ends. What is asked before the next one is there waits for it.
	first, err := Listen(addr)
	if err != nil {
		t.Fatal(err)
	}
	_ = first.Close()
	asks, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		t.Fatal("nobody listens between two servers:", err)
	}
	_, _ = io.WriteString(asks, "for the next one")
	_ = asks.Close()
	if other, err := net.Listen("tcp", addr); err == nil {
		_ = other.Close()
		t.Error("the port was free between two servers")
	}

	next, err := Listen(addr)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = next.Close() }()
	if next.Addr().String() != addr {
		t.Errorf("address = %s, want %s", next.Addr(), addr)
	}
	_ = next.(*net.TCPListener).SetDeadline(time.Now().Add(5 * time.Second))
	conn, err := next.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	if got, _ := io.ReadAll(conn); string(got) != "for the next one" {
		t.Errorf("the next server got %q", got)
	}
}

// With the variable set, no other port will do: the page would not be there.
func TestListenWantsTheAppsSocketAndNoOther(t *testing.T) {
	apps, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = apps.Close() }()
	lend(t, apps)
	if ln, err := Listen("127.0.0.1:1"); err == nil {
		t.Errorf("took %s for 127.0.0.1:1", ln.Addr())
	}
	t.Setenv(socketEnv, filepath.Join(t.TempDir(), "none"))
	if ln, err := Listen("127.0.0.1:0"); err == nil {
		t.Errorf("took %s without the app's socket", ln.Addr())
	}
}
