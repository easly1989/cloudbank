//go:build android || phone

// Package phone is what the server does only inside the Android app (#1003):
// how the app starts and stops it, the gate that lets in nobody else, and its
// one person, who has no password. Every file has the build tag, so no other
// build can contain it.
package phone

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"time"
	_ "time/tzdata" // so that UseTimeZone knows every zone on any system
)

// The app puts the secret that it makes for each start in secretEnv: 32 random
// bytes, base64url without padding.
const (
	secretEnv = "CB_APP_SECRET"
	secretLen = 43
)

// lockWait is how long a start waits for the server before it to go.
const lockWait = 5 * time.Second

// The exit codes that the app tells apart; any other failure is 1.
const (
	exitBadStart = 2
	exitInUse    = 3
)

type exitError struct {
	code int
	msg  string
}

func (e *exitError) Error() string { return e.msg }

// ExitCode is the code the process ends with after err.
func ExitCode(err error) int {
	var e *exitError
	if errors.As(err, &e) {
		return e.code
	}
	return 1
}

// Secret returns the app's secret and takes it out of the environment. It fails
// without a good one, and when addr could be reached from another device.
func Secret(addr string) (string, error) {
	secret := os.Getenv(secretEnv)
	if err := os.Unsetenv(secretEnv); err != nil {
		return "", err
	}
	if len(secret) < secretLen {
		return "", &exitError{exitBadStart, fmt.Sprintf("%s must have at least %d characters", secretEnv, secretLen)}
	}
	host, port, err := net.SplitHostPort(addr)
	if err == nil {
		_, err = strconv.ParseUint(port, 10, 16)
	}
	if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
		return "", &exitError{exitBadStart, fmt.Sprintf("CB_ADDR must be a loopback IP address and a port, not %q", addr)}
	}
	return secret, nil
}

// UseTimeZone makes TZ the local zone, which Go does not do on Android: it
// takes UTC.
func UseTimeZone() error {
	name := os.Getenv("TZ")
	if name == "" {
		return errors.New("TZ is not set")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return err
	}
	time.Local = loc
	return nil
}

var errLocked = errors.New("locked")

// Lock keeps other servers off the data folder until release runs or the
// process dies.
func Lock(dir string) (release func(), err error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	for end := time.Now().Add(lockWait); ; time.Sleep(50 * time.Millisecond) {
		f, err := tryLock(filepath.Join(dir, "cloudbank.lock"))
		if err == nil {
			return func() { _ = f.Close() }, nil
		}
		if !errors.Is(err, errLocked) {
			return nil, fmt.Errorf("lock the data dir: %w", err)
		}
		if time.Now().After(end) {
			return nil, &exitError{exitInUse, "another server uses the data folder"}
		}
	}
}

// Listen takes any free port when the one in addr is not to be had.
func Listen(addr string) (net.Listener, error) {
	if ln, err := net.Listen("tcp", addr); err == nil {
		return ln, nil
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	return net.Listen("tcp", net.JoinHostPort(host, "0"))
}

// Ready writes the one line that the app waits for.
func Ready(w io.Writer, ln net.Listener) error {
	_, err := fmt.Fprintf(w, "CLOUDBANK_READY http://%s\n", ln.Addr())
	return err
}

// AtEnd calls stop when r ends, as stdin does when the app closes it or dies.
func AtEnd(r io.Reader, stop func()) {
	_, _ = io.Copy(io.Discard, r)
	stop()
}
