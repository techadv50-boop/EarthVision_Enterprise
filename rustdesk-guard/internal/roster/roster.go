// Package roster holds the manager's list of employees and works out what to
// show, and whether to sound the alarm, for each of them.
package roster

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/proto"
)

const (
	// Heartbeats arrive every two seconds.
	offlineAfter = 10 * time.Second
	// Time to connect to the relays before silence means anything.
	startupGrace = 20 * time.Second
	resendAfter  = 5 * time.Second
)

type Employee struct {
	Name    string        `json:"name"`
	Code    string        `json:"code"`
	Desired proto.Command `json:"desired"`
	// Password is what this employee's next setup file will contain.
	Password proto.Password `json:"password"`
	// Seen is set once the employee PC has reported at least once.
	Seen    bool `json:"seen"`
	Stopped bool `json:"stopped"`

	pairing  *proto.Pairing
	last     proto.Status
	lastAt   time.Time
	sentAt   time.Time
	silenced string
}

func (e *Employee) Pairing() *proto.Pairing { return e.pairing }

// HasPassword is false for employees added before the manager program asked
// for the password.
func (e *Employee) HasPassword() bool { return len(e.Password.Hash) > 0 }

// Token is the installation code for this employee's PC.
func (e *Employee) Token() string {
	return proto.Enrollment{Code: e.Code, Password: e.Password}.Token()
}

type Config struct {
	Rules     guard.Rules `json:"rules"`
	Brokers   []string    `json:"brokers"`
	Employees []*Employee `json:"employees"`
}

// Roster is not safe for concurrent use.
type Roster struct {
	Config
	path    string
	started time.Time
	send    func(topic string, payload []byte, retain bool)
}

func Load(path string, now time.Time, send func(string, []byte, bool)) (*Roster, error) {
	r := &Roster{path: path, started: now, send: send, Config: Config{Rules: guard.DefaultRules(), Brokers: proto.DefaultBrokers}}
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return r, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &r.Config); err != nil {
		return nil, fmt.Errorf("%s is damaged: %w", path, err)
	}
	r.Rules = r.Rules.Clamped()
	if len(r.Brokers) == 0 {
		r.Brokers = proto.DefaultBrokers
	}
	for _, e := range r.Employees {
		if e.pairing, err = proto.ParseCode(e.Code); err != nil {
			return nil, fmt.Errorf("%s: %s: %w", path, e.Name, err)
		}
	}
	return r, nil
}

func (r *Roster) Save() error {
	raw, _ := json.MarshalIndent(r.Config, "", "  ")
	if err := os.MkdirAll(filepath.Dir(r.path), 0o700); err != nil {
		return err
	}
	tmp := r.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, r.path)
}

func (r *Roster) Add(now time.Time, name, password string) (*Employee, error) {
	p := proto.NewPairing(r.Brokers)
	enrollment, err := proto.NewEnrollment(p.Code(), password)
	if err != nil {
		return nil, err
	}
	e := &Employee{Name: name, Code: p.Code(), Password: enrollment.Password, pairing: p, Desired: proto.Command{Rev: now.UnixMilli(), Rules: r.Rules}}
	r.Employees = append(r.Employees, e)
	return e, r.Save()
}

// SetPassword only affects setup files made from now on, not a PC where the
// program is already installed.
func (r *Roster) SetPassword(e *Employee, password string) error {
	enrollment, err := proto.NewEnrollment(e.Code, password)
	if err != nil {
		return err
	}
	e.Password = enrollment.Password
	return r.Save()
}

// Remove also stops the alarm on the employee PC, where the program stays
// installed until it is uninstalled there.
func (r *Roster) Remove(now time.Time, e *Employee) error {
	r.command(now, e, true)
	r.Employees = slices.DeleteFunc(r.Employees, func(x *Employee) bool { return x == e })
	return r.Save()
}

func (r *Roster) SetPaused(now time.Time, e *Employee, paused bool) error {
	r.command(now, e, paused)
	return r.Save()
}

func (r *Roster) SetRules(now time.Time, rules guard.Rules) error {
	r.Rules = rules.Clamped()
	for _, e := range r.Employees {
		r.command(now, e, r.Paused(e))
	}
	return r.Save()
}

func (r *Roster) command(now time.Time, e *Employee, paused bool) {
	e.Desired = proto.Command{Rev: max(now.UnixMilli(), e.Desired.Rev+1), Paused: paused, Rules: r.Rules}
	e.silenced = ""
	r.push(now, e)
}

func (r *Roster) push(now time.Time, e *Employee) {
	e.sentAt = now
	topic := e.pairing.CommandTopic()
	r.send(topic, e.pairing.Seal(topic, e.Desired), true)
}

// Push repeats the current command to everyone, after a relay reconnects.
func (r *Roster) Push(now time.Time) {
	for _, e := range r.Employees {
		r.push(now, e)
	}
}

// Paused reports the pause state in force, which someone may have changed on
// the employee PC with the password.
func (r *Roster) Paused(e *Employee) bool {
	if !e.lastAt.IsZero() && e.last.Rev == e.Desired.Rev {
		return e.last.Paused
	}
	return e.Desired.Paused
}

func (r *Roster) Receive(now time.Time, topic string, payload []byte) {
	for _, e := range r.Employees {
		if e.pairing.StatusTopic() != topic {
			continue
		}
		var st proto.Status
		if e.pairing.Open(topic, payload, &st) != nil {
			return
		}
		// The same message arrives once per relay.
		if st.Boot == e.last.Boot && st.Seq <= e.last.Seq {
			return
		}
		dirty := !e.Seen || e.Stopped != st.Stopped
		e.Seen, e.Stopped = true, st.Stopped
		e.last, e.lastAt = st, now
		if st.Rev < e.Desired.Rev && !st.Stopped && now.Sub(e.sentAt) >= resendAfter {
			r.push(now, e)
		}
		if dirty {
			r.Save()
		}
		return
	}
}

type Level int

const (
	Quiet Level = iota
	Good
	Warning
	Alarm
)

// Row is one line of the manager's table.
type Row struct {
	Employee  *Employee
	Name      string
	Status    string
	Level     Level
	Silenced  bool
	Live      bool
	Paused    bool
	IdleSec   int
	WorkedSec int
	AwaySec   int
	OffSec    int
	Kills     int
	LastSeen  time.Time
}

// Rows evaluates everyone. relayUp is false while this PC itself is cut off.
func (r *Roster) Rows(now time.Time, relayUp bool) []Row {
	rows := make([]Row, 0, len(r.Employees))
	for _, e := range r.Employees {
		row := Row{
			Employee: e, Name: e.Name, LastSeen: e.lastAt, Paused: r.Paused(e),
			Live: !e.lastAt.IsZero() && now.Sub(e.lastAt) < offlineAfter && !e.Stopped,
		}
		if row.Live {
			row.IdleSec, row.Kills = e.last.IdleSec, e.last.TimerKills
		}
		row.WorkedSec, row.AwaySec, row.OffSec = e.last.WorkedSec, e.last.AwaySec, e.last.OffSec
		var cause string
		cause, row.Status, row.Level = r.judge(now, e, row, relayUp)
		if row.Level != Alarm {
			e.silenced = ""
		}
		row.Silenced = e.silenced != "" && e.silenced == cause
		rows = append(rows, row)
	}
	return rows
}

func (r *Roster) judge(now time.Time, e *Employee, row Row, relayUp bool) (cause, text string, level Level) {
	switch {
	case !e.Seen:
		return "", "Waiting for installation on the employee PC", Quiet
	case e.Stopped:
		return "", "Turned off with the password", Quiet
	case row.Paused:
		return "", "Paused", Quiet
	case !row.Live && now.Sub(r.started) < startupGrace:
		return "", "Connecting...", Quiet
	case !row.Live && !relayUp:
		return "relay", "No contact: THIS computer has lost its internet connection", Alarm
	case !row.Live:
		return "offline", "NO CONTACT: PC is off, has no internet, or the program was stopped", Alarm
	}
	switch e.last.Reason {
	case guard.Disconnected:
		if e.last.RustDesk {
			return "session", "RUSTDESK DISCONNECTED: no remote session is open", Alarm
		}
		return "rustdesk", "RUSTDESK IS OFF on the employee PC", Alarm
	case guard.Idle:
		return "idle", "NOT WORKING: no keyboard or mouse activity", Alarm
	case guard.SignedOut:
		return "signed_out", "NOT WORKING: signed out of Windows", Alarm
	case guard.TimerBlocked:
		return "timer", "TIMER BLOCKED: the timer window is being closed", Alarm
	}
	if !e.last.Online {
		return "", "RustDesk connection lost...", Warning
	}
	return "", "Working", Good
}

// Silence quiets this PC for the problems showing now. A new or different
// problem sounds again.
func (r *Roster) Silence(now time.Time, relayUp bool) {
	for _, row := range r.Rows(now, relayUp) {
		if row.Level == Alarm {
			row.Employee.silenced, _, _ = r.judge(now, row.Employee, row, relayUp)
		}
	}
}
