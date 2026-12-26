// Package proto defines the pairing code and the encrypted messages exchanged
// between the employee PC and the manager PC. Relay servers only ever see
// random topic names and ciphertext.
package proto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"rustdeskguard/internal/guard"
)

const Version = "1.0.0"

// DefaultBrokers are free public relays. Both are used at once so that either
// one may fail without raising a false alarm.
var DefaultBrokers = []string{"ssl://broker.emqx.io:8883", "ssl://broker.hivemq.com:8883"}

// Status is what the employee PC reports.
type Status struct {
	Boot       string       `json:"boot"`
	Seq        uint64       `json:"seq"`
	Rev        int64        `json:"rev"`
	Reason     guard.Reason `json:"reason,omitempty"`
	RustDesk   bool         `json:"rustdesk"`
	Session    bool         `json:"session"`
	Online     bool         `json:"online"`
	Paused     bool         `json:"paused,omitempty"`
	Stopped    bool         `json:"stopped,omitempty"`
	IdleSec    int          `json:"idle"`
	WorkedSec  int          `json:"worked"`
	AwaySec    int          `json:"away"`
	OffSec     int          `json:"off"`
	TimerKills int          `json:"timer_kills,omitempty"`
}

// Command is the state the manager wants the employee PC to be in. Rev only
// ever grows, so an old command cannot be replayed.
type Command struct {
	Rev    int64       `json:"rev"`
	Paused bool        `json:"paused"`
	Rules  guard.Rules `json:"rules"`
}

const (
	secretLen = 20
	checkLen  = 2
	prefix    = "RDG"
)

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// ErrCode is returned for a pairing code that was mistyped or cut off.
var ErrCode = errors.New("this pairing code is not valid; copy the whole code again")

// Pairing is the shared secret for one employee.
type Pairing struct {
	secret  []byte
	Brokers []string
	id      string
	aead    cipher.AEAD
}

// NewPairing creates a fresh secret. A nil brokers list means DefaultBrokers.
func NewPairing(brokers []string) *Pairing {
	secret := make([]byte, secretLen)
	rand.Read(secret)
	return derive(secret, brokers)
}

func derive(secret []byte, brokers []string) *Pairing {
	key := func(info string, n int) []byte {
		out, err := hkdf.Key(sha256.New, secret, nil, info, n)
		if err != nil {
			panic(err)
		}
		return out
	}
	block, err := aes.NewCipher(key("rustdesk-guard key", 32))
	if err != nil {
		panic(err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		panic(err)
	}
	p := &Pairing{secret: secret, Brokers: brokers, aead: aead, id: hex.EncodeToString(key("rustdesk-guard topic", 16))}
	if len(brokers) == 0 {
		p.Brokers = DefaultBrokers
	}
	return p
}

func checksum(secret []byte) []byte {
	sum := sha256.Sum256(append([]byte(prefix), secret...))
	return sum[:checkLen]
}

// Code is the text the manager copies to the employee PC.
func (p *Pairing) Code() string {
	raw := b32.EncodeToString(append(append([]byte{}, p.secret...), checksum(p.secret)...))
	var sb strings.Builder
	sb.WriteString(prefix)
	for i := 0; i < len(raw); i += 6 {
		sb.WriteString("-" + raw[i:min(i+6, len(raw))])
	}
	if custom := strings.Join(p.Brokers, ","); custom != strings.Join(DefaultBrokers, ",") {
		sb.WriteString("@" + custom)
	}
	return sb.String()
}

func ParseCode(code string) (*Pairing, error) {
	code = strings.Join(strings.Fields(code), "")
	head, tail, _ := strings.Cut(code, "@")
	head = strings.ToUpper(strings.ReplaceAll(head, "-", ""))
	head, ok := strings.CutPrefix(head, prefix)
	if !ok {
		return nil, ErrCode
	}
	raw, err := b32.DecodeString(head)
	if err != nil || len(raw) != secretLen+checkLen || string(checksum(raw[:secretLen])) != string(raw[secretLen:]) {
		return nil, ErrCode
	}
	var brokers []string
	if tail != "" {
		brokers = strings.Split(tail, ",")
	}
	return derive(raw[:secretLen], brokers), nil
}

func (p *Pairing) StatusTopic() string  { return "rdguard/1/" + p.id + "/status" }
func (p *Pairing) CommandTopic() string { return "rdguard/1/" + p.id + "/command" }

// Seal encrypts v for one topic; it cannot be opened as a message of another.
func (p *Pairing) Seal(topic string, v any) []byte {
	plain, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	nonce := make([]byte, p.aead.NonceSize())
	rand.Read(nonce)
	return p.aead.Seal(nonce, nonce, plain, []byte(topic))
}

func (p *Pairing) Open(topic string, msg []byte, v any) error {
	n := p.aead.NonceSize()
	if len(msg) < n {
		return errors.New("message too short")
	}
	plain, err := p.aead.Open(nil, msg[:n], msg[n:], []byte(topic))
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, v)
}
