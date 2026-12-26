package main

import (
	"bufio"
	"encoding/json"
	"os"
	"sync"
	"time"
	"unsafe"

	"rustdeskguard/internal/agent"

	"golang.org/x/sys/windows"
)

// report is a line written by the timer window. Exactly one field is set.
type report struct {
	IdleMS  *int64         `json:"idle_ms,omitempty"`
	Request *agent.Request `json:"request,omitempty"`
}

const (
	// exitSignedOut is the timer's exit code when Windows closes it at
	// sign-out or shutdown, as opposed to someone ending it by force.
	exitSignedOut = 7

	// A timer that is suspended or stuck is replaced after this long.
	reportTimeout = 5 * time.Second
)

// screen keeps the timer window open in the session of whoever is signed in.
// The two talk over inherited anonymous pipes, which nothing else can open.
type screen struct {
	requests chan agent.Request

	proc    *timerProcess
	session uint32
	kills   int
	day     int
	lastRun time.Time
}

type timerProcess struct {
	handle windows.Handle
	views  chan []byte

	mu     sync.Mutex
	idle   time.Duration
	seenAt time.Time
}

func newScreen() *screen { return &screen{requests: make(chan agent.Request, 4)} }

func (s *screen) Kills() int { return s.kills }

func (s *screen) Observe(now time.Time) (signedIn, idleKnown bool, idle time.Duration) {
	if s.day != now.YearDay() {
		s.day, s.kills = now.YearDay(), 0
	}
	session, token, ok := activeUser()
	if ok {
		defer token.Close()
	}
	resumed := now.Sub(s.lastRun) > reportTimeout
	s.lastRun = now
	if s.proc != nil {
		code, exited := s.proc.exitCode()
		s.proc.mu.Lock()
		if resumed {
			// The PC was asleep, and the timer with it.
			s.proc.seenAt = now
		}
		stuck := now.Sub(s.proc.seenAt) > reportTimeout
		s.proc.mu.Unlock()
		switch {
		case !ok || session != s.session:
			s.close()
		case exited || stuck:
			if code != exitSignedOut {
				s.kills++
			}
			s.close()
		}
	}
	if !ok {
		return false, false, 0
	}
	if s.proc == nil {
		if p, err := startTimer(token, s.requests); err == nil {
			s.proc, s.session = p, session
		}
		return true, false, 0
	}
	s.proc.mu.Lock()
	defer s.proc.mu.Unlock()
	return true, s.proc.idle >= 0 && now.Sub(s.proc.seenAt) < reportTimeout, max(s.proc.idle, 0)
}

func (s *screen) Show(v agent.View) {
	if s.proc == nil {
		return
	}
	line, _ := json.Marshal(v)
	select {
	case s.proc.views <- append(line, '\n'):
	default: // The timer is stuck and about to be replaced.
	}
}

func (s *screen) close() {
	if s.proc != nil {
		windows.TerminateProcess(s.proc.handle, 0)
		close(s.proc.views)
		windows.CloseHandle(s.proc.handle)
		s.proc = nil
	}
}

func (p *timerProcess) exitCode() (code uint32, exited bool) {
	if ev, _ := windows.WaitForSingleObject(p.handle, 0); ev != windows.WAIT_OBJECT_0 {
		return 0, false
	}
	windows.GetExitCodeProcess(p.handle, &code)
	return code, true
}

// activeUser finds the session someone is using, at the PC itself or through
// Windows Remote Desktop.
func activeUser() (session uint32, token windows.Token, ok bool) {
	var list *windows.WTS_SESSION_INFO
	var count uint32
	if windows.WTSEnumerateSessions(0, 0, 1, &list, &count) != nil {
		return 0, 0, false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(list)))
	for _, s := range unsafe.Slice(list, count) {
		if s.State == windows.WTSActive && windows.WTSQueryUserToken(s.SessionID, &token) == nil {
			return s.SessionID, token, true
		}
	}
	return 0, 0, false
}

func startTimer(token windows.Token, requests chan<- agent.Request) (*timerProcess, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	childIn, in, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer childIn.Close()
	out, childOut, err := os.Pipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	defer childOut.Close()
	p, err := spawn(token, exe, childIn, childOut)
	if err != nil {
		in.Close()
		out.Close()
		return nil, err
	}
	t := &timerProcess{handle: p, views: make(chan []byte, 16), idle: -1, seenAt: time.Now()}
	go func() {
		defer in.Close()
		for line := range t.views {
			in.Write(line)
		}
	}()
	go func() {
		defer out.Close()
		for lines := bufio.NewScanner(out); lines.Scan(); {
			var r report
			if json.Unmarshal(lines.Bytes(), &r) != nil {
				continue
			}
			if r.IdleMS != nil {
				t.mu.Lock()
				t.idle, t.seenAt = time.Duration(*r.IdleMS)*time.Millisecond, time.Now()
				t.mu.Unlock()
			}
			if r.Request != nil {
				select {
				case requests <- *r.Request:
				default:
				}
			}
		}
	}()
	return t, nil
}

func spawn(token windows.Token, exe string, stdin, stdout *os.File) (windows.Handle, error) {
	var env *uint16
	if err := windows.CreateEnvironmentBlock(&env, token, false); err != nil {
		return 0, err
	}
	defer windows.DestroyEnvironmentBlock(env)

	handles := []windows.Handle{windows.Handle(stdin.Fd()), windows.Handle(stdout.Fd())}
	for _, h := range handles {
		if err := windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, windows.HANDLE_FLAG_INHERIT); err != nil {
			return 0, err
		}
	}
	attrs, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return 0, err
	}
	defer attrs.Delete()
	if err := attrs.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])); err != nil {
		return 0, err
	}
	desktop, _ := windows.UTF16PtrFromString(`winsta0\default`)
	si := windows.StartupInfoEx{
		StartupInfo: windows.StartupInfo{
			Desktop:   desktop,
			Flags:     windows.STARTF_USESTDHANDLES,
			StdInput:  handles[0],
			StdOutput: handles[1],
		},
		ProcThreadAttributeList: attrs.List(),
	}
	si.Cb = uint32(unsafe.Sizeof(si))
	app, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return 0, err
	}
	args, err := windows.UTF16PtrFromString(windows.ComposeCommandLine([]string{exe, "timer"}))
	if err != nil {
		return 0, err
	}
	var pi windows.ProcessInformation
	flags := uint32(windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT)
	if err := windows.CreateProcessAsUser(token, app, args, nil, nil, true, flags, env, nil, &si.StartupInfo, &pi); err != nil {
		return 0, err
	}
	windows.CloseHandle(pi.Thread)
	return pi.Process, nil
}
