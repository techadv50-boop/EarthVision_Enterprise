package rustdesk

import "testing"

// Pipe lists as seen on Windows with RustDesk 1.5.5.
func TestJudge(t *testing.T) {
	idle := []pipe{{`RustDesk\query_service`, 1}, {`RustDesk\query`, 2}, {`rdpdr\query-raw\RustDesk`, 1}}
	for _, c := range []struct {
		name        string
		pipes       []pipe
		on, session bool
	}{
		{"not running", []pipe{{"lsass", 3}}, false, false},
		{"service switched off", []pipe{{`RustDesk\query_service`, 1}}, false, false},
		{"running", idle, true, false},
		{"session open", append(idle[:3:3], pipe{`RustDesk\query_cm`, 2}), true, true},
		{"list window left over", append(idle[:3:3], pipe{`RustDesk\query_cm`, 1}), true, false},
	} {
		if on, session := judge(c.pipes); on != c.on || session != c.session {
			t.Errorf("%s: on=%v session=%v", c.name, on, session)
		}
	}
}
