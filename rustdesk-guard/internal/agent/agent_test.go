package agent

import (
	"path/filepath"
	"testing"
	"time"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/proto"
)

type fakes struct {
	idle time.Duration
	view View
	sent []proto.Status
	p    *proto.Pairing
}

func (f *fakes) Observe(time.Time) (bool, bool, time.Duration) { return true, true, f.idle }
func (f *fakes) Show(v View)                                   { f.view = v }
func (f *fakes) Kills() int                                    { return 0 }
func (f *fakes) Connected() bool                               { return true }
func (f *fakes) Publish(topic string, payload []byte, _ bool) {
	var st proto.Status
	if err := f.p.Open(topic, payload, &st); err != nil {
		panic(err)
	}
	f.sent = append(f.sent, st)
}

func setup(t *testing.T) (*Agent, *fakes) {
	f := &fakes{p: proto.NewPairing(nil)}
	a := &Agent{
		Pairing: f.p, Password: proto.NewPassword("right"), StatePath: filepath.Join(t.TempDir(), "state.json"),
		Probe: func() (bool, bool) { return true, true }, Screen: f, Relay: f,
	}
	a.load()
	return a, f
}

func TestAlarmReachesTimerAndManager(t *testing.T) {
	a, f := setup(t)
	now := time.Now()
	a.step(now, nil)
	f.idle = 16 * time.Second
	a.step(now.Add(tick), nil)
	if f.view.Reason != guard.Idle {
		t.Fatalf("timer shows %q", f.view.Reason)
	}
	if last := f.sent[len(f.sent)-1]; len(f.sent) != 2 || last.Reason != guard.Idle || last.Seq != 2 {
		t.Fatalf("a change must be sent at once: %+v", f.sent)
	}
}

func TestPasswordIsRequired(t *testing.T) {
	a, _ := setup(t)
	now := time.Now()
	for _, action := range []Action{Pause, TurnOff} {
		if r, off := a.handle(now, Request{action, "wrong"}); r.OK || off || a.engine.Paused {
			t.Fatalf("%s accepted a wrong password", action)
		}
	}
	if r, _ := a.handle(now, Request{Pause, "right"}); !r.OK || !a.engine.Paused {
		t.Fatal("right password refused")
	}
	if r, off := a.handle(now, Request{TurnOff, "right"}); !r.OK || !off {
		t.Fatal("turn off refused")
	}
	for range maxFailures {
		a.handle(now, Request{Resume, "guess"})
	}
	if r, _ := a.handle(now, Request{Resume, "right"}); r.OK {
		t.Fatal("no lock after repeated wrong passwords")
	}
	if r, _ := a.handle(now.Add(lockAfterFail), Request{Resume, "right"}); !r.OK {
		t.Fatal("lock did not expire")
	}
}

func TestCommandsApplyOnceAndSurviveRestart(t *testing.T) {
	a, _ := setup(t)
	now := time.Now()
	rules := guard.Rules{IdleSeconds: 60, GraceSeconds: 10}
	a.apply(now, proto.Command{Rev: 10, Paused: true, Rules: rules})
	a.apply(now, proto.Command{Rev: 9, Rules: guard.DefaultRules()})
	b := &Agent{StatePath: a.StatePath}
	b.load()
	if b.rev != 10 || !b.engine.Paused || b.engine.Rules != rules {
		t.Fatalf("restored %+v", b.engine)
	}
}

func TestTurnOffKeepsTotals(t *testing.T) {
	a, f := setup(t)
	a.engine.Totals = guard.Totals{Day: time.Now().Format("2006-01-02"), Worked: time.Hour}
	f.idle = time.Minute
	a.step(time.Now(), nil)
	a.AnnounceStopped()
	if last := f.sent[len(f.sent)-1]; !last.Stopped || last.Reason != guard.None || last.WorkedSec == 0 || last.Seq != 2 {
		t.Fatalf("%+v", last)
	}
}
