//go:build phone

package phone

import (
	"errors"
	"net"
)

func borrow(string) (net.Listener, error) {
	return nil, errors.New("not possible on Windows")
}
