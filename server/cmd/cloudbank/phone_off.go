//go:build !android && !phone

package main

import (
	"context"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/easly1989/cloudbank/server/internal/config"
	"github.com/easly1989/cloudbank/server/internal/httpapi"
	"github.com/easly1989/cloudbank/server/internal/store"
)

const (
	phoneBuild = false
	// drainTime is how long a stop waits for the requests still running.
	drainTime = 15 * time.Second
)

var logOutput = os.Stdout

// phoneServer does nothing outside the Android app, whose server is built for
// Android or with the `phone` tag (phone_on.go).
type phoneServer struct{}

func startPhone(*config.Config) (phoneServer, error) { return phoneServer{}, nil }

func (phoneServer) close() {}

func (phoneServer) apply(context.Context, *store.Store, *httpapi.Options, func(context.Context, time.Time) error) error {
	return nil
}

func (phoneServer) gate(h http.Handler) http.Handler { return h }

func (phoneServer) listen(addr string) (net.Listener, error) { return net.Listen("tcp", addr) }

func (phoneServer) ready(net.Listener, func()) {}

func (phoneServer) whenOpen(_ context.Context, run func()) { run() }

func exitCode(error) int { return 1 }
