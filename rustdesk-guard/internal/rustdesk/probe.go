// Package rustdesk detects whether RustDesk is running on this PC and whether
// someone is connected to it.
//
// RustDesk's processes talk over named pipes. The main one, "RustDesk\query",
// exists while RustDesk can accept connections. "RustDesk\query_cm" belongs to
// the window that lists incoming sessions: it always has one spare instance,
// plus one per open session. That window can outlive a session (after a file
// transfer, for example), so its process existing proves nothing; the instance
// count does.
package rustdesk

import "strings"

const (
	mainPipe    = `rustdesk\query`
	sessionPipe = `rustdesk\query_cm`
)

type pipe struct {
	name      string
	instances uint32
}

func judge(pipes []pipe) (on, session bool) {
	for _, p := range pipes {
		switch strings.ToLower(p.name) {
		case mainPipe:
			on = true
		case sessionPipe:
			session = p.instances >= 2
		}
	}
	return on, on && session
}
