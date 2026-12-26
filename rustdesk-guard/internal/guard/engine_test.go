package guard

import (
	"testing"
	"time"
)

var start = time.Date(2026, 1, 5, 9, 0, 0, 0, time.UTC)

type sim struct {
	*Engine
	now time.Time
}

func newSim() *sim {
	s := &sim{&Engine{Rules: DefaultRules()}, start}
	s.Step(s.now, working)
	return s
}

func (s *sim) run(d time.Duration, sample Sample) (st State) {
	for end := s.now.Add(d); s.now.Before(end); {
		s.now = s.now.Add(500 * time.Millisecond)
		st = s.Step(s.now, sample)
	}
	return st
}

var working = Sample{RustDeskOn: true, SessionOn: true, SignedIn: true, IdleKnown: true}

func with(f func(*Sample)) Sample { s := working; f(&s); return s }

func TestDisconnectAlarmStartsAfterGraceAndStopsOnReconnect(t *testing.T) {
	for name, off := range map[string]Sample{
		"rustdesk closed": with(func(s *Sample) { s.RustDeskOn, s.SessionOn = false, false }),
		"session dropped": with(func(s *Sample) { s.SessionOn = false }),
	} {
		t.Run(name, func(t *testing.T) {
			s := newSim()
			if st := s.run(4*time.Second, off); st.Alarm() {
				t.Fatalf("alarm during grace: %v", st.Reason)
			}
			if st := s.run(2*time.Second, off); st.Reason != Disconnected {
				t.Fatalf("reason = %q", st.Reason)
			}
			if st := s.run(time.Hour, off); st.Reason != Disconnected {
				t.Fatal("alarm must not stop by itself")
			}
			if st := s.run(500*time.Millisecond, working); st.Alarm() {
				t.Fatal("alarm must stop on reconnect")
			}
		})
	}
}

func TestSessionNotRequired(t *testing.T) {
	s := newSim()
	s.Rules.RequireSession = false
	if st := s.run(time.Minute, with(func(s *Sample) { s.SessionOn = false })); st.Alarm() {
		t.Fatalf("reason = %q", st.Reason)
	}
	if st := s.run(time.Minute, with(func(s *Sample) { s.SessionOn, s.RustDeskOn = false, false })); st.Reason != Disconnected {
		t.Fatalf("reason = %q", st.Reason)
	}
}

func TestIdleAlarmAtFifteenSeconds(t *testing.T) {
	s := newSim()
	idle := func(d time.Duration) Sample { return with(func(s *Sample) { s.Idle = d }) }
	if st := s.run(time.Second, idle(14900*time.Millisecond)); st.Alarm() {
		t.Fatal("too early")
	}
	if st := s.run(time.Second, idle(15*time.Second)); st.Reason != Idle {
		t.Fatalf("reason = %q", st.Reason)
	}
	if st := s.run(500*time.Millisecond, working); st.Alarm() {
		t.Fatal("must stop as soon as the employee is active")
	}
}

func TestIdleAlarmHasNoGapWhenConnectionDrops(t *testing.T) {
	s := newSim()
	s.run(time.Second, with(func(s *Sample) { s.Idle = time.Minute }))
	both := with(func(s *Sample) { s.Idle, s.SessionOn = time.Minute, false })
	for range 40 {
		if st := s.run(500*time.Millisecond, both); !st.Alarm() {
			t.Fatal("alarm paused between idle and disconnected")
		}
	}
}

func TestClosingTimerDoesNotSilenceAlarm(t *testing.T) {
	s := newSim()
	s.run(time.Second, with(func(s *Sample) { s.Idle = time.Minute }))
	blind := with(func(s *Sample) { s.IdleKnown = false })
	if st := s.run(time.Second, blind); st.Reason != Idle {
		t.Fatalf("reason = %q", st.Reason)
	}
	if st := s.run(20*time.Second, blind); st.Reason != TimerBlocked {
		t.Fatalf("reason = %q", st.Reason)
	}
	if st := s.run(20*time.Second, with(func(s *Sample) { s.IdleKnown, s.SignedIn = false, false })); st.Reason != SignedOut {
		t.Fatalf("reason = %q", st.Reason)
	}
}

func TestPauseSilencesAndResumeGivesFreshGrace(t *testing.T) {
	s := newSim()
	off := with(func(s *Sample) { s.SessionOn = false })
	s.run(time.Minute, off)
	s.Paused = true
	if st := s.run(time.Minute, off); st.Alarm() {
		t.Fatal("alarm while paused")
	}
	before := s.Totals
	s.run(time.Minute, off)
	if s.Totals != before {
		t.Fatal("time counted while paused")
	}
	s.Paused = false
	if st := s.run(2*time.Second, off); st.Alarm() {
		t.Fatal("no grace after resume")
	}
}

func TestTotals(t *testing.T) {
	s := newSim()
	s.run(10*time.Minute, working)
	for i := range 60 {
		s.run(time.Second, with(func(x *Sample) { x.Idle = time.Duration(i+1) * time.Second }))
	}
	s.run(30*time.Second, with(func(s *Sample) { s.SessionOn = false }))
	near := func(name string, got, want time.Duration) {
		if d := got - want; d < -time.Second || d > time.Second {
			t.Errorf("%s = %v, want about %v", name, got, want)
		}
	}
	near("worked", s.Totals.Worked, 10*time.Minute)
	near("away", s.Totals.Away, time.Minute)
	near("off", s.Totals.Off, 30*time.Second)

	before := s.Totals
	s.now = s.now.Add(time.Hour)
	s.Step(s.now, working)
	if s.Totals != before {
		t.Error("sleep was counted")
	}
	s.now = s.now.Add(24 * time.Hour)
	if st := s.Step(s.now, working); st.Totals.Worked != 0 {
		t.Error("totals must restart each day")
	}
}
