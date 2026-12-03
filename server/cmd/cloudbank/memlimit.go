package main

import (
	"context"
	"os"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"time"
)

// The files a container's memory limit is read from: cgroup v2, then v1.
var cgroupMemoryFiles = []string{
	"/sys/fs/cgroup/memory.max",
	"/sys/fs/cgroup/memory/memory.limit_in_bytes",
}

// setMemoryLimit gives the Go runtime the container's memory limit (#833), so
// it collects garbage before it grows past it instead of being killed for it.
// Go does not read the limit by itself. It aims at 80% of it, leaving the rest
// to SQLite's page caches, which live outside the Go heap. GOMEMLIMIT, when
// set, wins. It returns the limit it set, or 0.
func setMemoryLimit() int64 {
	if os.Getenv("GOMEMLIMIT") != "" {
		return 0
	}
	for _, f := range cgroupMemoryFiles {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		if limit, ok := cgroupLimit(string(b)); ok {
			soft := limit / 10 * 8
			if soft <= 0 {
				return 0
			}
			debug.SetMemoryLimit(soft)
			return soft
		}
		return 0
	}
	return 0
}

// cgroupLimit reads a cgroup memory limit: "max" (v2) or a huge number (v1's
// way of saying none) is no limit.
func cgroupLimit(s string) (int64, bool) {
	s = strings.TrimSpace(s)
	if s == "" || s == "max" {
		return 0, false
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n <= 0 || n >= 1<<60 {
		return 0, false
	}
	return n, true
}

// returnMemory hands what the Go runtime freed back to the system (#833).
// After a burst of page loads the server kept 200-400 MB it no longer used for
// minutes; on a small NAS that memory is wanted elsewhere. Every two minutes it
// looks, and forces a collection only when at least 64 MB wait to go back.
func returnMemory(ctx context.Context) {
	t := time.NewTicker(2 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			var m runtime.MemStats
			runtime.ReadMemStats(&m)
			if m.HeapIdle-m.HeapReleased >= 64<<20 {
				debug.FreeOSMemory()
			}
		}
	}
}
