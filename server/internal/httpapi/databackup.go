package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/easly1989/cloudbank/server/internal/backup"
	"github.com/easly1989/cloudbank/server/internal/exporter"
)

// HotBackuper produces a consistent on-disk copy of the whole database.
type HotBackuper interface {
	Backup(ctx context.Context, destPath string) error
}

// backupHandlers serves wallet JSON backup/restore and the admin hot-backup.
type backupHandlers struct {
	svc     *backup.Service
	hot     HotBackuper
	dataDir string
}

// walletRoutes mounts the per-wallet backup downloads (inside walletContext).
func (h *backupHandlers) walletRoutes(r chi.Router) {
	r.Get("/backup", h.export)
	r.Get("/export/xhb", h.exportXHB)
}

// exportXHB streams the wallet as a HomeBank .xhb file, so it can be opened in
// the HomeBank desktop app.
func (h *backupHandlers) exportXHB(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	doc, err := h.svc.Export(r.Context(), wl.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not export the wallet")
		return
	}
	data, err := exporter.Build(doc)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not build the .xhb file")
		return
	}
	w.Header().Set("Content-Type", "application/x-homebank")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"wallet-%d.xhb\"", wl.ID))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (h *backupHandlers) export(w http.ResponseWriter, r *http.Request) {
	wl, _ := walletFromContext(r.Context())
	write, err := h.svc.ExportTo(r.Context(), wl.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not export the wallet")
		return
	}
	// Half a backup must not arrive as a whole one. HTTP/1.0, which nginx speaks
	// unless told otherwise, has no chunks: a cut answer looks whole without its
	// length, so the backup is made in memory first.
	var whole bytes.Buffer
	if !r.ProtoAtLeast(1, 1) {
		if err := write(&whole); err != nil {
			slog.Error("wallet backup failed", "wallet", wl.ID, "error", err)
			writeError(w, http.StatusInternalServerError, "internal", "could not export the wallet")
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(whole.Len()))
		w.Header().Set("Content-Encoding", "identity") // gzip would drop the length
		write = func(w io.Writer) error {
			_, err := whole.WriteTo(w)
			return err
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition",
		fmt.Sprintf("attachment; filename=\"wallet-%d-backup.json\"", wl.ID))
	w.WriteHeader(http.StatusOK)
	if err := write(w); err != nil {
		// Without the addresses: one can be the person's own.
		if op := (*net.OpError)(nil); errors.As(err, &op) {
			err = op.Err
		}
		slog.Warn("wallet backup cut short", "wallet", wl.ID, "error", err)
		panic(http.ErrAbortHandler) // cuts the connection
	}
}

// restore reads a backup document and restores it into a new wallet owned by the
// current user. Mounted in the authenticated group (not under walletContext).
func (h *backupHandlers) restore(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	body := bufio.NewReader(http.MaxBytesReader(w, r.Body, backup.MaxRestoreBytes))
	// The file comes as it is on the disk: an editor may have put a byte order mark before it.
	if mark, _ := body.Peek(3); string(mark) == "\xef\xbb\xbf" {
		_, _ = body.Discard(3)
	}
	var doc backup.Document
	dec := json.NewDecoder(body)
	err := dec.Decode(&doc)
	if err == nil {
		// Decode stops after the document; more text means that the file is damaged.
		if _, end := dec.Token(); !errors.Is(end, io.EOF) {
			err = errors.New("text after the backup")
		}
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_file", "could not parse the backup file")
		return
	}
	walletID, err := h.svc.Restore(r.Context(), user.ID, &doc)
	if err != nil {
		writeError(w, http.StatusBadRequest, "restore_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"walletId": walletID})
}

// hotBackup streams a VACUUM INTO copy of the entire database (all wallets and
// users). Admin only.
func (h *backupHandlers) hotBackup(w http.ResponseWriter, r *http.Request) {
	dir, err := os.MkdirTemp(h.dataDir, "hotbackup-")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not create a backup")
		return
	}
	defer func() { _ = os.RemoveAll(dir) }()

	dest := filepath.Join(dir, "cloudbank.db")
	if err := h.hot.Backup(r.Context(), dest); err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not create a backup")
		return
	}
	f, err := os.Open(dest)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal", "could not read the backup")
		return
	}
	defer func() { _ = f.Close() }()

	name := fmt.Sprintf("cloudbank-%s.db", time.Now().UTC().Format("20060102-150405"))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+name+"\"")
	http.ServeContent(w, r, name, time.Now(), f)
}
