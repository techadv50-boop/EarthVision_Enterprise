// Package setupfile makes a copy of the employee program that carries an
// installation code, so that nothing has to be typed on the employee PC. The
// code is added after the end of the program, where Windows ignores it.
package setupfile

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"os"
)

const (
	magic    = "RDGUARD-SETUP-01"
	tailLen  = 4 + len(magic)
	maxToken = 4096
)

// Write creates dst from the plain employee program src.
func Write(dst, src, token string) error {
	if len(token) == 0 || len(token) > maxToken {
		return errors.New("bad installation code")
	}
	raw, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if !bytes.HasPrefix(raw, []byte("MZ")) {
		return errors.New(src + " is not a Windows program")
	}
	if n, _ := split(bytes.NewReader(raw), int64(len(raw))); n >= 0 {
		raw = raw[:n]
	}
	raw = append(raw, token...)
	raw = binary.LittleEndian.AppendUint32(raw, uint32(len(token)))
	raw = append(raw, magic...)
	return os.WriteFile(dst, raw, 0o600)
}

// Token returns the installation code carried by the program at path, or ""
// if it has none.
func Token(path string) (string, error) {
	_, token, err := open(path)
	return token, err
}

// CopyPlain copies the program at src without its installation code, which
// must not stay in a folder that every user can read.
func CopyPlain(dst, src string) error {
	n, _, err := open(src)
	if err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	_, err = io.CopyN(out, in, n)
	return errors.Join(err, out.Close())
}

func open(path string) (programLen int64, token string, err error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return 0, "", err
	}
	n, token := split(f, info.Size())
	if n < 0 {
		n = info.Size()
	}
	return n, token, nil
}

// split finds where the program ends; n is -1 when there is no code after it.
func split(r io.ReaderAt, size int64) (n int64, token string) {
	tail := make([]byte, tailLen)
	if size < int64(tailLen) {
		return -1, ""
	}
	if _, err := r.ReadAt(tail, size-int64(tailLen)); err != nil || string(tail[4:]) != magic {
		return -1, ""
	}
	length := int64(binary.LittleEndian.Uint32(tail))
	n = size - int64(tailLen) - length
	if length == 0 || length > maxToken || n < 0 {
		return -1, ""
	}
	raw := make([]byte, length)
	if _, err := r.ReadAt(raw, n); err != nil {
		return -1, ""
	}
	return n, string(raw)
}
