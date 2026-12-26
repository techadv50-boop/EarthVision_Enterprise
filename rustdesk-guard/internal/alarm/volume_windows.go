package alarm

import (
	"math"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Minimal bindings for the Core Audio COM interfaces; the numbers are vtable
// slots from mmdeviceapi.h, endpointvolume.h and audioclient.h.
const (
	slotRelease = 2

	enumGetDefaultEndpoint = 4
	deviceActivate         = 3

	endpointSetVolume = 7
	endpointGetVolume = 9
	endpointSetMute   = 14
	endpointGetMute   = 15

	managerGetSimpleVolume = 4
	simpleSetVolume        = 3
	simpleSetMute          = 5
)

var (
	procCoCreateInstance = windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")

	clsidDeviceEnumerator = guid("{BCDE0395-E52F-467C-8E3D-C4579291692E}")
	iidDeviceEnumerator   = guid("{A95664D2-9614-4F35-A746-DE8DB63617E6}")
	iidEndpointVolume     = guid("{5CDF2C82-841E-4546-9722-0CF74078229A}")
	iidSessionManager     = guid("{BFA971F1-4D5E-40BB-935E-967039BFBEE4}")
)

func guid(s string) *windows.GUID {
	g, err := windows.GUIDFromString(s)
	if err != nil {
		panic(err)
	}
	return &g
}

type object struct{ vtbl *[32]uintptr }

func (o *object) call(slot int, args ...uintptr) bool {
	r, _, _ := syscall.SyscallN(o.vtbl[slot], append([]uintptr{uintptr(unsafe.Pointer(o))}, args...)...)
	return int32(r) >= 0
}

func (o *object) release() {
	if o != nil {
		o.call(slotRelease)
	}
}

func out[T any](p *T) uintptr { return uintptr(unsafe.Pointer(p)) }

func float(f float32) uintptr { return uintptr(math.Float32bits(f)) }

// volume remembers how the speakers were set before the siren took over.
type volume struct {
	saved bool
	level float32
	muted int32
}

func withDevice(f func(device *object)) {
	var enum, device *object
	const clsctxAll = 0x17
	r, _, _ := procCoCreateInstance.Call(out(clsidDeviceEnumerator), 0, clsctxAll, out(iidDeviceEnumerator), out(&enum))
	if int32(r) < 0 || enum == nil {
		return
	}
	defer enum.release()
	const render, multimedia = 0, 1
	if !enum.call(enumGetDefaultEndpoint, render, multimedia, out(&device)) || device == nil {
		return
	}
	defer device.release()
	f(device)
}

func activate(device *object, iid *windows.GUID) (o *object) {
	const clsctxAll = 0x17
	if !device.call(deviceActivate, out(iid), clsctxAll, 0, out(&o)) {
		return nil
	}
	return o
}

func (v *volume) force() {
	withDevice(func(device *object) {
		if ep := activate(device, iidEndpointVolume); ep != nil {
			defer ep.release()
			var level float32
			var muted int32
			if ep.call(endpointGetVolume, out(&level)) && ep.call(endpointGetMute, out(&muted)) {
				if !v.saved {
					*v = volume{true, level, muted}
				}
				if level < minVolume {
					ep.call(endpointSetVolume, float(minVolume), 0)
				}
				if muted != 0 {
					ep.call(endpointSetMute, 0, 0)
				}
			}
		}
		// The per-program slider in the Windows volume mixer.
		if mgr := activate(device, iidSessionManager); mgr != nil {
			defer mgr.release()
			var own *object
			if mgr.call(managerGetSimpleVolume, 0, 0, out(&own)) && own != nil {
				defer own.release()
				own.call(simpleSetVolume, float(1), 0)
				own.call(simpleSetMute, 0, 0)
			}
		}
	})
}

func (v *volume) restore() {
	if !v.saved {
		return
	}
	v.saved = false
	withDevice(func(device *object) {
		if ep := activate(device, iidEndpointVolume); ep != nil {
			defer ep.release()
			ep.call(endpointSetVolume, float(v.level), 0)
			ep.call(endpointSetMute, uintptr(v.muted), 0)
		}
	})
}
