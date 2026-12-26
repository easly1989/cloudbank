package main

import (
	"bufio"
	"bytes"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
)

// The tests of a whole server start this very binary as one.
func TestMain(m *testing.M) {
	if os.Getenv("CB_TEST_MAIN") != "" {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

const testSecret = "abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOP"

type child struct {
	*exec.Cmd
	stdin  io.Closer
	stdout *bufio.Reader
	stderr bytes.Buffer
}

// start runs a server that never leaves this machine.
func start(t *testing.T, dir string, env ...string) *child {
	t.Helper()
	c := &child{Cmd: exec.Command(os.Args[0])}
	c.Env = append(os.Environ(), "CB_TEST_MAIN=1", "CB_DATA_DIR="+dir, "CB_LOG_LEVEL=debug",
		"CB_RATE_URL=http://127.0.0.1:1", "CB_UPDATE_CHECK=false")
	c.Env = append(c.Env, env...)
	c.Stderr = &c.stderr
	c.stdin, _ = c.StdinPipe()
	out, _ := c.StdoutPipe()
	c.stdout = bufio.NewReader(out)
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Process.Kill(); _ = c.Wait() })
	return c
}

// call answers with the status and the body. secret is the app's cookie.
func call(t *testing.T, method, url, secret, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Accept-Language", "it-IT,it;q=0.9")
	req.Header.Set("X-Requested-With", "test")
	if secret != "" {
		req.AddCookie(&http.Cookie{Name: "cb_app", Value: secret})
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}
