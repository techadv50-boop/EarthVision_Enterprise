package proto

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// MinPasswordLen is the shortest manager password allowed.
const MinPasswordLen = 6

const tokenPrefix = "RDGI1-"

var b64 = base64.RawURLEncoding

// ErrToken is returned for an installation code that was mistyped or cut off.
var ErrToken = errors.New("this installation code is not valid; copy the whole code again")

// Enrollment is everything the employee PC needs to install itself: the
// pairing and the manager's password, already hashed. The manager makes it, so
// the password is never typed on the employee PC.
type Enrollment struct {
	Code     string   `json:"c"`
	Password Password `json:"p"`
}

func NewEnrollment(code, password string) (Enrollment, error) {
	if _, err := ParseCode(code); err != nil {
		return Enrollment{}, err
	}
	if utf8.RuneCountInString(password) < MinPasswordLen {
		return Enrollment{}, fmt.Errorf("the password must have at least %d characters", MinPasswordLen)
	}
	return Enrollment{Code: code, Password: NewPassword(password)}, nil
}

// Token is the single installation code the manager gives for one employee.
func (e Enrollment) Token() string {
	raw, err := json.Marshal(e)
	if err != nil {
		panic(err)
	}
	return tokenPrefix + b64.EncodeToString(raw)
}

func ParseToken(s string) (Enrollment, error) {
	s = strings.Join(strings.Fields(s), "")
	body, ok := strings.CutPrefix(s, tokenPrefix)
	if !ok {
		return Enrollment{}, ErrToken
	}
	raw, err := b64.DecodeString(body)
	if err != nil {
		return Enrollment{}, ErrToken
	}
	var e Enrollment
	if json.Unmarshal(raw, &e) != nil || len(e.Password.Hash) == 0 {
		return Enrollment{}, ErrToken
	}
	if _, err := ParseCode(e.Code); err != nil {
		return Enrollment{}, ErrToken
	}
	return e, nil
}
