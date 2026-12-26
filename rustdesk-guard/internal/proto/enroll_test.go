package proto

import (
	"strings"
	"testing"
)

func TestEnrollmentTokenCarriesPairingAndPassword(t *testing.T) {
	code := NewPairing([]string{"ssl://relay.example.com:8883"}).Code()
	enr, err := NewEnrollment(code, "manager-pass")
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseToken("  " + enr.Token()[:16] + "\n" + enr.Token()[16:] + " ")
	if err != nil {
		t.Fatal(err)
	}
	if got.Code != code {
		t.Fatal("code changed")
	}
	if !got.Password.Matches("manager-pass") || got.Password.Matches("wrong") {
		t.Fatal("password did not survive the token")
	}
}

func TestShortPasswordIsRefused(t *testing.T) {
	code := NewPairing(nil).Code()
	if _, err := NewEnrollment(code, "12345"); err == nil {
		t.Fatal("a five-character password was accepted")
	}
	if _, err := NewEnrollment("not-a-code", "long-enough"); err == nil {
		t.Fatal("a bad pairing code was accepted")
	}
}

func TestBadTokensAreRejected(t *testing.T) {
	enr, _ := NewEnrollment(NewPairing(nil).Code(), "manager-pass")
	good := enr.Token()
	for _, tok := range []string{"", "hello", strings.TrimPrefix(good, tokenPrefix), good[:len(good)-6], good + "!!"} {
		if _, err := ParseToken(tok); err == nil {
			t.Errorf("accepted %q", tok)
		}
	}
	empty := Enrollment{Code: NewPairing(nil).Code()}.Token()
	if _, err := ParseToken(empty); err == nil {
		t.Error("accepted a token with no password")
	}
}
