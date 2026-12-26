package proto

import (
	"strings"
	"testing"
)

func TestCodeRoundTrip(t *testing.T) {
	for _, brokers := range [][]string{nil, {"ssl://relay.example.com:8883", "tcp://10.0.0.5:1883"}} {
		p := NewPairing(brokers)
		q, err := ParseCode("  " + strings.ToLower(p.Code()[:20]) + "\r\n" + p.Code()[20:] + " ")
		if err != nil {
			t.Fatal(err)
		}
		if q.StatusTopic() != p.StatusTopic() || strings.Join(q.Brokers, ",") != strings.Join(p.Brokers, ",") {
			t.Fatal("pairing changed")
		}
		var got Status
		if err := q.Open(p.StatusTopic(), p.Seal(p.StatusTopic(), Status{Seq: 7}), &got); err != nil || got.Seq != 7 {
			t.Fatal(got, err)
		}
	}
}

func TestBadCodesAreRejected(t *testing.T) {
	good := NewPairing(nil).Code()
	flipped := []byte(good)
	if flipped[8]++; flipped[8] > 'Z' || flipped[8] < 'A' {
		flipped[8] = 'A'
	}
	for _, code := range []string{"", "hello", good[:len(good)-3], good[4:], string(flipped)} {
		if _, err := ParseCode(code); err == nil {
			t.Errorf("accepted %q", code)
		}
	}
}

func TestMessagesAreBoundToKeyAndTopic(t *testing.T) {
	a, b := NewPairing(nil), NewPairing(nil)
	msg := a.Seal(a.StatusTopic(), Status{})
	if a.Open(a.CommandTopic(), msg, &Command{}) == nil {
		t.Error("status accepted as a command")
	}
	if b.Open(a.StatusTopic(), msg, &Status{}) == nil {
		t.Error("another employee's key opened the message")
	}
}

func TestPassword(t *testing.T) {
	p := NewPassword("s3cret")
	if !p.Matches("s3cret") || p.Matches("S3cret") || p.Matches("") || (Password{}).Matches("") {
		t.Fatal("password check is wrong")
	}
}
