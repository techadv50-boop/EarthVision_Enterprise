package proto

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
)

const pbkdf2Rounds = 600_000

// Password is a salted hash; the password itself is never stored.
type Password struct {
	Salt []byte `json:"salt"`
	Hash []byte `json:"hash"`
}

func NewPassword(plain string) Password {
	salt := make([]byte, 16)
	rand.Read(salt)
	return Password{Salt: salt, Hash: hash(plain, salt)}
}

func (p Password) Matches(plain string) bool {
	return len(p.Hash) > 0 && subtle.ConstantTimeCompare(p.Hash, hash(plain, p.Salt)) == 1
}

func hash(plain string, salt []byte) []byte {
	key, err := pbkdf2.Key(sha256.New, plain, salt, pbkdf2Rounds, 32)
	if err != nil {
		panic(err)
	}
	return key
}
