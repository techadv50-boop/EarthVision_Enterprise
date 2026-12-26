package alarm

import (
	"runtime"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// Needs a sound device, which CI machines normally lack.
func TestMutedSpeakersAreTurnedUpAndPutBack(t *testing.T) {
	runtime.LockOSThread()
	windows.CoInitializeEx(0, windows.COINIT_MULTITHREADED)
	found := false
	withDevice(func(*object) { found = true })
	if !found {
		t.Skip("no sound device")
	}
	var peak float32
	state := func() (level float32, muted int32) {
		withDevice(func(d *object) {
			ep := activate(d, iidEndpointVolume)
			defer ep.release()
			ep.call(endpointGetVolume, out(&level))
			ep.call(endpointGetMute, out(&muted))
			meter := activate(d, guid("{C02216F6-8C67-4B5B-9D00-D008E73E0064}"))
			defer meter.release()
			meter.call(3, out(&peak))
		})
		return level, muted
	}
	set := func(level float32, muted uintptr) {
		withDevice(func(d *object) {
			ep := activate(d, iidEndpointVolume)
			defer ep.release()
			ep.call(endpointSetVolume, float(level), 0)
			ep.call(endpointSetMute, muted, 0)
		})
	}
	level0, muted0 := state()
	defer set(level0, uintptr(muted0))

	set(0.1, 1)
	p := NewPlayer(true)
	p.Set(true)
	var loudest float32
	for range 20 {
		time.Sleep(100 * time.Millisecond)
		state()
		loudest = max(loudest, peak)
	}
	if level, muted := state(); level < minVolume-0.02 || muted != 0 {
		t.Errorf("during the alarm: volume %.2f, muted %d", level, muted)
	}
	if loudest < 0.05 {
		t.Errorf("no sound reached the speakers (peak %.3f)", loudest)
	}
	set(0.1, 1)
	time.Sleep(time.Second)
	if level, muted := state(); level < minVolume-0.02 || muted != 0 {
		t.Errorf("after muting again: volume %.2f, muted %d", level, muted)
	}
	p.Set(false)
	time.Sleep(time.Second)
	if level, muted := state(); level > 0.12 || muted == 0 {
		t.Errorf("after the alarm: volume %.2f, muted %d", level, muted)
	}
	t.Logf("peak level %.3f", loudest)
}
