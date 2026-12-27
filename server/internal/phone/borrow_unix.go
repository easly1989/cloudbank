//go:build (android || phone) && !windows

package phone

import (
	"errors"
	"net"
	"os"
	"syscall"
	"time"
)

// borrow gets the app's listening socket. The app sends it to whoever connects
// to the Unix socket at path, which only the app's own processes can reach.
func borrow(path string) (net.Listener, error) {
	conn, err := net.DialTimeout("unix", path, borrowWait)
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	if err := conn.SetDeadline(time.Now().Add(borrowWait)); err != nil {
		return nil, err
	}
	rights := make([]byte, syscall.CmsgSpace(4)) // one file descriptor
	_, n, _, _, err := conn.(*net.UnixConn).ReadMsgUnix(make([]byte, 1), rights)
	if err != nil {
		return nil, err
	}
	messages, err := syscall.ParseSocketControlMessage(rights[:n])
	if err != nil {
		return nil, err
	}
	if len(messages) != 1 {
		return nil, errors.New("the app sent no socket")
	}
	fds, err := syscall.ParseUnixRights(&messages[0])
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fds[0]), "the app's socket")
	defer func() { _ = f.Close() }() // FileListener has its own copy
	return net.FileListener(f)
}
