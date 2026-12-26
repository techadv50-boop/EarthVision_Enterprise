package alarm

import (
	"runtime"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var procPlaySound = windows.NewLazySystemDLL("winmm.dll").NewProc("PlaySoundW")

const (
	sndAsync     = 0x1
	sndNoDefault = 0x2
	sndMemory    = 0x4
	sndLoop      = 0x8

	// Restarting now and then moves the siren to a newly plugged-in device.
	restartEvery = 10 * time.Second
	minVolume    = 0.6
)

// Player sounds the siren on this PC.
type Player struct{ on atomic.Bool }

// NewPlayer starts a silent player. With force, the speakers are unmuted and
// turned up while the siren sounds, and put back afterwards.
func NewPlayer(force bool) *Player {
	p := &Player{}
	go p.run(force)
	return p
}

func (p *Player) Set(on bool) { p.on.Store(on) }

func (p *Player) run(force bool) {
	runtime.LockOSThread()
	windows.CoInitializeEx(0, windows.COINIT_MULTITHREADED)
	wav := siren()
	var playing bool
	var startedAt time.Time
	var vol volume
	for range time.Tick(200 * time.Millisecond) {
		if !p.on.Load() {
			if playing {
				procPlaySound.Call(0, 0, 0)
				vol.restore()
				playing = false
			}
			continue
		}
		if force {
			vol.force()
		}
		if !playing || time.Since(startedAt) > restartEvery {
			procPlaySound.Call(uintptr(unsafe.Pointer(&wav[0])), 0, sndAsync|sndNoDefault|sndMemory|sndLoop)
			playing, startedAt = true, time.Now()
		}
	}
}
