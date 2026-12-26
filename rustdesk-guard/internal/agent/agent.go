// Package agent runs the monitoring loop on the employee PC.
package agent

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"time"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/proto"
)

// View is what the on-screen timer displays.
type View struct {
	Reason    guard.Reason `json:"reason,omitempty"`
	RustDesk  bool         `json:"rustdesk"`
	Online    bool         `json:"online"`
	Paused    bool         `json:"paused,omitempty"`
	Linked    bool         `json:"linked"`
	IdleLimit int          `json:"idle_limit"`
	WorkedSec int          `json:"worked"`
	AwaySec   int          `json:"away"`
	OffSec    int          `json:"off"`
	Reply     *Reply       `json:"reply,omitempty"`
}

type Action string

const (
	Pause   Action = "pause"
	Resume  Action = "resume"
	TurnOff Action = "turn_off"
)

// Request is a password-protected action made from the timer window.
type Request struct {
	Action   Action `json:"action"`
	Password string `json:"password"`
}

type Reply struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// Screen is the timer window in the signed-in employee's session.
type Screen interface {
	// Observe also (re)opens the window when it is missing.
	Observe(now time.Time) (signedIn, idleKnown bool, idle time.Duration)
	Show(View)
	Kills() int
}

// Relay carries messages to the manager PC.
type Relay interface {
	Publish(topic string, payload []byte, retain bool)
	Connected() bool
}

// ErrTurnedOff is returned by Run after a turn-off with the right password.
var ErrTurnedOff = errors.New("turned off with the manager password")

type Agent struct {
	Pairing   *proto.Pairing
	Password  proto.Password
	StatePath string
	Probe     func() (rustdeskOn, sessionOn bool)
	Screen    Screen
	Relay     Relay

	// Requests and Commands may be sent to from any goroutine.
	Requests chan Request
	Commands chan proto.Command

	engine guard.Engine
	rev    int64
	boot   string
	seq    uint64

	lastSent  proto.Status
	sentAt    time.Time
	savedAt   time.Time
	failures  int
	lockUntil time.Time
}

type savedState struct {
	Rev    int64        `json:"rev"`
	Paused bool         `json:"paused"`
	Rules  guard.Rules  `json:"rules"`
	Totals guard.Totals `json:"totals"`
}

const (
	tick          = 500 * time.Millisecond
	heartbeat     = 2 * time.Second
	saveEvery     = 30 * time.Second
	maxFailures   = 5
	lockAfterFail = time.Minute
)

func (a *Agent) load() {
	a.boot = rand.Text()
	st := savedState{Rules: guard.DefaultRules()}
	if raw, err := os.ReadFile(a.StatePath); err == nil {
		if json.Unmarshal(raw, &st) != nil {
			st = savedState{Rules: guard.DefaultRules()}
		}
	}
	a.rev = st.Rev
	a.engine = guard.Engine{Rules: st.Rules.Clamped(), Paused: st.Paused, Totals: st.Totals}
}

func (a *Agent) save(now time.Time) {
	a.savedAt = now
	raw, _ := json.Marshal(savedState{Rev: a.rev, Paused: a.engine.Paused, Rules: a.engine.Rules, Totals: a.engine.Totals})
	tmp := a.StatePath + ".tmp"
	if os.WriteFile(tmp, raw, 0o600) == nil {
		os.Rename(tmp, a.StatePath)
	}
}

func (a *Agent) Run(ctx context.Context) error {
	a.load()
	t := time.NewTicker(tick)
	defer t.Stop()
	defer func() { a.save(time.Now()) }()
	for {
		select {
		case <-ctx.Done():
			return nil
		case cmd := <-a.Commands:
			a.apply(time.Now(), cmd)
			a.step(time.Now(), nil)
		case req := <-a.Requests:
			reply, off := a.handle(time.Now(), req)
			a.step(time.Now(), &reply)
			if off {
				a.AnnounceStopped()
				return ErrTurnedOff
			}
		case <-t.C:
			a.step(time.Now(), nil)
		}
	}
}

func (a *Agent) apply(now time.Time, cmd proto.Command) {
	if cmd.Rev <= a.rev {
		return
	}
	a.rev, a.engine.Paused, a.engine.Rules = cmd.Rev, cmd.Paused, cmd.Rules.Clamped()
	a.save(now)
}

func (a *Agent) handle(now time.Time, req Request) (reply Reply, turnOff bool) {
	if now.Before(a.lockUntil) {
		return Reply{Message: "Too many wrong passwords. Try again in one minute."}, false
	}
	if !a.Password.Matches(req.Password) {
		if a.failures++; a.failures >= maxFailures {
			a.failures, a.lockUntil = 0, now.Add(lockAfterFail)
		}
		return Reply{Message: "Wrong password."}, false
	}
	a.failures = 0
	switch req.Action {
	case Pause, Resume:
		a.engine.Paused = req.Action == Pause
		a.save(now)
		return Reply{OK: true}, false
	case TurnOff:
		return Reply{OK: true}, true
	}
	return Reply{Message: "Unknown action."}, false
}

func (a *Agent) step(now time.Time, reply *Reply) {
	var s guard.Sample
	s.RustDeskOn, s.SessionOn = a.Probe()
	s.SignedIn, s.IdleKnown, s.Idle = a.Screen.Observe(now)
	st := a.engine.Step(now, s)

	secs := func(d time.Duration) int { return int(d / time.Second) }
	a.Screen.Show(View{
		Reason:    st.Reason,
		RustDesk:  s.RustDeskOn,
		Online:    st.Online,
		Paused:    a.engine.Paused,
		Linked:    a.Relay.Connected(),
		IdleLimit: a.engine.Rules.IdleSeconds,
		WorkedSec: secs(st.Totals.Worked),
		AwaySec:   secs(st.Totals.Away),
		OffSec:    secs(st.Totals.Off),
		Reply:     reply,
	})

	status := proto.Status{
		Rev:        a.rev,
		Reason:     st.Reason,
		RustDesk:   s.RustDeskOn,
		Session:    s.SessionOn,
		Online:     st.Online,
		Paused:     a.engine.Paused,
		IdleSec:    secs(s.Idle),
		WorkedSec:  secs(st.Totals.Worked),
		AwaySec:    secs(st.Totals.Away),
		OffSec:     secs(st.Totals.Off),
		TimerKills: a.Screen.Kills(),
	}
	if a.engine.Paused {
		status.IdleSec = 0
	}
	last := a.lastSent
	changed := last.Rev != status.Rev || last.Reason != status.Reason || last.RustDesk != status.RustDesk ||
		last.Session != status.Session || last.Paused != status.Paused
	if changed || now.Sub(a.sentAt) >= heartbeat {
		a.send(now, status)
	}
	if now.Sub(a.savedAt) >= saveEvery {
		a.save(now)
	}
}

// AnnounceStopped tells the manager that the stop was authorised, so that the
// silence that follows is not treated as a problem. Call it once Run is over.
func (a *Agent) AnnounceStopped() {
	st := a.lastSent // Keeps the day's totals on the manager's list.
	st.Reason, st.Stopped = guard.None, true
	a.send(time.Now(), st)
}

func (a *Agent) send(now time.Time, st proto.Status) {
	a.lastSent, a.sentAt = st, now
	a.seq++
	st.Boot, st.Seq = a.boot, a.seq
	topic := a.Pairing.StatusTopic()
	a.Relay.Publish(topic, a.Pairing.Seal(topic, st), false)
}
