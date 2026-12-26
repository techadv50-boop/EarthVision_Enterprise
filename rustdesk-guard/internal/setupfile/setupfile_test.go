package setupfile

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestCodeIsCarriedAndRemovedAgain(t *testing.T) {
	dir := t.TempDir()
	at := func(name string) string { return filepath.Join(dir, name) }
	program := append([]byte("MZ"), bytes.Repeat([]byte("program"), 1000)...)
	os.WriteFile(at("plain"), program, 0o600)

	if tok, err := Token(at("plain")); tok != "" || err != nil {
		t.Fatalf("%q %v", tok, err)
	}
	if err := Write(at("ali"), at("plain"), "CODE-ALI"); err != nil {
		t.Fatal(err)
	}
	// Starting from someone else's setup file must not leave their code inside.
	if err := Write(at("sara"), at("ali"), "CODE-SARA"); err != nil {
		t.Fatal(err)
	}
	if tok, _ := Token(at("sara")); tok != "CODE-SARA" {
		t.Fatalf("token = %q", tok)
	}
	if raw, _ := os.ReadFile(at("sara")); bytes.Contains(raw, []byte("CODE-ALI")) {
		t.Fatal("the first employee's code is still inside")
	}
	for _, from := range []string{"plain", "sara"} {
		if err := CopyPlain(at("installed"), at(from)); err != nil {
			t.Fatal(err)
		}
		if raw, _ := os.ReadFile(at("installed")); !bytes.Equal(raw, program) {
			t.Fatalf("copy of %s differs from the plain program", from)
		}
	}
	os.WriteFile(at("text"), []byte("hello"), 0o600)
	if Write(at("bad"), at("text"), "CODE") == nil {
		t.Fatal("accepted a file that is not a program")
	}
}
