// Package guard decides, from what the employee PC reports, whether the alarm
// must sound and how the working day is adding up.
package guard

import "time"

type Reason string

const (
	None         Reason = ""
	Disconnected Reason = "disconnected"
	Idle         Reason = "idle"
	SignedOut    Reason = "signed_out"
	TimerBlocked Reason = "timer_blocked"
)

type Rules struct {
	IdleSeconds  int `json:"idle_seconds"`
	GraceSeconds int `json:"grace_seconds"`
	// RequireSession alarms whenever no RustDesk session is open. When false,
	// it is enough that RustDesk itself is running.
	RequireSession bool `json:"require_session"`
}

func DefaultRules() Rules {
	return Rules{IdleSeconds: 15, GraceSeconds: 5, RequireSession: true}
}

func (r Rules) Clamped() Rules {
	r.IdleSeconds = min(max(r.IdleSeconds, 5), 3600)
	r.GraceSeconds = min(max(r.GraceSeconds, 3), 600)
	return r
}

// Sample is one observation of the employee PC.
type Sample struct {
	RustDeskOn bool
	SessionOn  bool
	SignedIn   bool
	// IdleKnown is false while the on-screen timer is not reporting.
	IdleKnown bool
	Idle      time.Duration
}

type Totals struct {
	Day    string        `json:"day"`
	Worked time.Duration `json:"worked"`
	Away   time.Duration `json:"away"`
	Off    time.Duration `json:"off"`
}

type State struct {
	Reason Reason
	Online bool
	Totals Totals
}

func (s State) Alarm() bool { return s.Reason != None }

const (
	// Longer gaps mean the PC slept; that time is not attributed to anything.
	maxStep = 5 * time.Second
	// The timer needs a moment to restart after a sign-in or a forced close.
	minBlind = 10 * time.Second
)

type Engine struct {
	Rules  Rules
	Paused bool
	Totals Totals

	last       time.Time
	offSince   time.Time
	blindSince time.Time
	reason     Reason
}

func (e *Engine) Step(now time.Time, s Sample) State {
	var dt time.Duration
	if !e.last.IsZero() {
		if gap := now.Sub(e.last); gap > 0 && gap <= maxStep {
			dt = gap
		}
	}
	e.last = now
	if day := now.Format("2006-01-02"); e.Totals.Day != day {
		e.Totals = Totals{Day: day}
	}

	rules := e.Rules.Clamped()
	online := s.RustDeskOn && (s.SessionOn || !rules.RequireSession)
	if e.Paused {
		e.offSince, e.blindSince, e.reason = time.Time{}, time.Time{}, None
		return State{Online: online, Totals: e.Totals}
	}

	mark(&e.offSince, now, !online)
	mark(&e.blindSince, now, !s.SignedIn || !s.IdleKnown)

	limit := time.Duration(rules.IdleSeconds) * time.Second
	grace := time.Duration(rules.GraceSeconds) * time.Second
	reason := None
	switch {
	case !online && now.Sub(e.offSince) >= grace:
		reason = Disconnected
	case !e.blindSince.IsZero():
		if now.Sub(e.blindSince) >= max(limit, minBlind) {
			reason = TimerBlocked
			if !s.SignedIn {
				reason = SignedOut
			}
		} else if e.reason == Idle {
			reason = Idle
		}
	case s.Idle >= limit:
		reason = Idle
	}

	away := reason == Idle || reason == SignedOut || reason == TimerBlocked
	wasAway := e.reason == Idle || e.reason == SignedOut || e.reason == TimerBlocked
	switch {
	case !online:
		e.Totals.Off += dt
	case away:
		if !wasAway {
			// The seconds before the limit was reached were not work either.
			shift := min(limit, e.Totals.Worked)
			e.Totals.Worked -= shift
			e.Totals.Away += shift
		}
		e.Totals.Away += dt
	default:
		e.Totals.Worked += dt
	}
	e.reason = reason
	return State{Reason: reason, Online: online, Totals: e.Totals}
}

func mark(since *time.Time, now time.Time, active bool) {
	if !active {
		*since = time.Time{}
	} else if since.IsZero() {
		*since = now
	}
}
