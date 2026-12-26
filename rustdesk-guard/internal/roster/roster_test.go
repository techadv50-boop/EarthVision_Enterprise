package roster

import (
	"path/filepath"
	"testing"
	"time"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/proto"
)

type desk struct {
	*Roster
	t    *testing.T
	now  time.Time
	e    *Employee
	st   proto.Status
	sent []proto.Command
}

func newDesk(t *testing.T) *desk {
	d := &desk{t: t, now: time.UnixMilli(1_800_000_000_000)}
	r, err := Load(filepath.Join(t.TempDir(), "sub", "manager.json"), d.now, func(topic string, b []byte, retain bool) {
		var c proto.Command
		if err := d.e.pairing.Open(topic, b, &c); err != nil || !retain {
			t.Fatal("bad command", err, retain)
		}
		d.sent = append(d.sent, c)
	})
	if err != nil {
		t.Fatal(err)
	}
	d.Roster = r
	if d.e, err = r.Add(d.now, "Ali", "manager-pass"); err != nil {
		t.Fatal(err)
	}
	d.now = d.now.Add(startupGrace)
	d.st = proto.Status{Boot: "a", Rev: d.e.Desired.Rev, RustDesk: true, Session: true, Online: true}
	return d
}

func (d *desk) report(change func(*proto.Status)) {
	if change != nil {
		change(&d.st)
	}
	d.st.Seq++
	d.Receive(d.now, d.e.pairing.StatusTopic(), d.e.pairing.Seal(d.e.pairing.StatusTopic(), d.st))
}

func (d *desk) row() Row { return d.Rows(d.now, true)[0] }

func TestAlarmLevels(t *testing.T) {
	d := newDesk(t)
	if d.row().Level != Quiet {
		t.Fatal("alarm before the employee PC was set up")
	}
	d.report(nil)
	if d.row().Level != Good {
		t.Fatal(d.row().Status)
	}
	for _, reason := range []guard.Reason{guard.Disconnected, guard.Idle, guard.SignedOut, guard.TimerBlocked} {
		if d.report(func(s *proto.Status) { s.Reason = reason }); d.row().Level != Alarm {
			t.Errorf("%s: %s", reason, d.row().Status)
		}
	}
	d.report(func(s *proto.Status) { s.Reason = guard.None })
	d.now = d.now.Add(offlineAfter)
	if d.row().Level != Alarm {
		t.Error("no alarm when the employee PC goes quiet")
	}
}

func TestPausedOrTurnedOffPCIsQuietWhenOffline(t *testing.T) {
	d := newDesk(t)
	d.report(nil)
	d.now = d.now.Add(time.Second)
	d.SetPaused(d.now, d.e, true)
	d.now = d.now.Add(time.Hour)
	if d.row().Level != Quiet {
		t.Error(d.row().Status)
	}
	d.SetPaused(d.now, d.e, false)
	if d.row().Level != Alarm {
		t.Error("resume must alarm if the PC is still off")
	}
	d.report(func(s *proto.Status) { s.Stopped = true })
	d.now = d.now.Add(time.Hour)
	if d.row().Level != Quiet {
		t.Error(d.row().Status)
	}
}

func TestSilenceLastsForOneProblemOnly(t *testing.T) {
	d := newDesk(t)
	idle := func(s *proto.Status) { s.Reason = guard.Idle }
	d.report(idle)
	d.Silence(d.now, true)
	if !d.row().Silenced {
		t.Fatal("not silenced")
	}
	d.report(func(s *proto.Status) { s.Reason = guard.Disconnected })
	if d.row().Silenced {
		t.Error("a different problem stayed silent")
	}
	d.report(idle)
	d.Silence(d.now, true)
	d.report(func(s *proto.Status) { s.Reason = guard.None })
	d.row()
	d.report(idle)
	if d.row().Silenced {
		t.Error("the next occurrence stayed silent")
	}
}

func TestDuplicatesAndLateCopiesAreIgnored(t *testing.T) {
	d := newDesk(t)
	topic := d.e.pairing.StatusTopic()
	d.report(func(s *proto.Status) { s.Reason = guard.Idle })
	old := d.e.pairing.Seal(topic, d.st)
	d.report(func(s *proto.Status) { s.Reason = guard.None })
	d.Receive(d.now, topic, old)
	if d.row().Level != Good {
		t.Error("late copy from the other relay was used")
	}
}

func TestMissedCommandIsRepeated(t *testing.T) {
	d := newDesk(t)
	d.report(nil)
	d.SetPaused(d.now, d.e, true)
	n := len(d.sent)
	d.now = d.now.Add(resendAfter)
	d.report(nil)
	if len(d.sent) != n+1 || !d.sent[n].Paused {
		t.Fatalf("not repeated: %+v", d.sent)
	}
}

func TestLocalPasswordPauseIsKeptWhenRulesChange(t *testing.T) {
	d := newDesk(t)
	d.report(func(s *proto.Status) { s.Paused = true })
	d.SetRules(d.now, guard.Rules{IdleSeconds: 30, GraceSeconds: 5})
	if c := d.sent[len(d.sent)-1]; !c.Paused || c.Rules.IdleSeconds != 30 {
		t.Fatalf("%+v", c)
	}
}

func TestReload(t *testing.T) {
	d := newDesk(t)
	d.report(nil)
	r, err := Load(d.path, d.now, d.send)
	if err != nil || len(r.Employees) != 1 || r.Employees[0].pairing.StatusTopic() != d.e.pairing.StatusTopic() || !r.Employees[0].Seen {
		t.Fatal(r, err)
	}
	if row := r.Rows(d.now, true)[0]; row.Level != Quiet {
		t.Error("alarm before the relays had time to connect")
	}
	if row := r.Rows(d.now.Add(startupGrace), true)[0]; row.Level != Alarm {
		t.Error("no alarm for an employee PC that is off")
	}
}

func TestSetupCodeIsForThisEmployeeAndPassword(t *testing.T) {
	d := newDesk(t)
	if _, err := d.Add(d.now, "Sara", "short"); err == nil || len(d.Employees) != 1 {
		t.Fatal("a short password was accepted")
	}
	d.e.Password = proto.Password{} // As saved by the first version.
	if d.e.HasPassword() {
		t.Fatal("no password expected")
	}
	if err := d.SetPassword(d.e, "another-pass"); err != nil {
		t.Fatal(err)
	}
	r, _ := Load(d.path, d.now, d.send)
	enrollment, err := proto.ParseToken(r.Employees[0].Token())
	if err != nil || enrollment.Code != d.e.Code || !enrollment.Password.Matches("another-pass") {
		t.Fatal(enrollment, err)
	}
}
