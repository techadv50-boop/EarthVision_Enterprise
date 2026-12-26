package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"rustdeskguard/internal/agent"
	"rustdeskguard/internal/alarm"
	"rustdeskguard/internal/guard"

	"github.com/tailscale/walk"
	"github.com/tailscale/win"
	"golang.org/x/sys/windows"
)

var (
	user32               = windows.NewLazySystemDLL("user32.dll")
	kernel32             = windows.NewLazySystemDLL("kernel32.dll")
	gdi32                = windows.NewLazySystemDLL("gdi32.dll")
	procGetLastInputInfo = user32.NewProc("GetLastInputInfo")
	procSetWindowRgn     = user32.NewProc("SetWindowRgn")
	procGetTickCount     = kernel32.NewProc("GetTickCount")
	procCreateSolidBrush = gdi32.NewProc("CreateSolidBrush")
	procCreateRoundRgn   = gdi32.NewProc("CreateRoundRectRgn")
)

// Window size and all drawing coordinates are for 96 DPI and scaled later.
const (
	timerWidth  = 312
	timerHeight = 178
	refresh     = 250 * time.Millisecond
)

var optionsBox = win.RECT{Left: 236, Top: 8, Right: 304, Bottom: 30}

type timerWindow struct {
	hwnd   win.HWND
	dpi    int32
	fonts  map[fontKey]win.HFONT
	player *alarm.Player
	out    *json.Encoder

	options *optionsDialog

	mu      sync.Mutex
	view    agent.View
	replies []agent.Reply
}

type fontKey struct {
	size   int32
	weight int32
}

var timer = &timerWindow{fonts: map[fontKey]win.HFONT{}}

func idleTime() time.Duration {
	info := struct{ size, tick uint32 }{size: 8}
	procGetLastInputInfo.Call(uintptr(unsafe.Pointer(&info)))
	now, _, _ := procGetTickCount.Call()
	// 32-bit arithmetic keeps this right when the tick counter wraps.
	return time.Duration(uint32(now)-info.tick) * time.Millisecond
}

func runTimer() {
	app, err := walk.InitApp()
	if err != nil {
		os.Exit(1)
	}
	timer.player = alarm.NewPlayer(true)
	timer.out = json.NewEncoder(os.Stdout)
	go timer.readViews()
	if err := timer.create(); err != nil {
		os.Exit(1)
	}
	app.Run()
}

// readViews ends the program when the service that started it goes away; the
// service opens a new one when it is back.
func (t *timerWindow) readViews() {
	in := bufio.NewScanner(os.Stdin)
	for in.Scan() {
		var v agent.View
		if json.Unmarshal(in.Bytes(), &v) != nil {
			continue
		}
		t.mu.Lock()
		t.view = v
		if v.Reply != nil {
			t.replies = append(t.replies, *v.Reply)
		}
		t.mu.Unlock()
		t.player.Set(v.Reason != guard.None)
	}
	os.Exit(0)
}

func (t *timerWindow) snapshot() agent.View {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.view
}

func (t *timerWindow) create() error {
	class, _ := windows.UTF16PtrFromString("RustDeskGuardTimer")
	title, _ := windows.UTF16PtrFromString("RustDesk Guard timer")
	instance := win.GetModuleHandle(nil)
	wc := win.WNDCLASSEX{
		LpfnWndProc:   syscall.NewCallback(timerProc),
		HInstance:     instance,
		HCursor:       win.LoadCursor(0, win.MAKEINTRESOURCE(win.IDC_ARROW)),
		LpszClassName: class,
	}
	wc.CbSize = uint32(unsafe.Sizeof(wc))
	if win.RegisterClassEx(&wc) == 0 {
		return syscall.GetLastError()
	}
	// No caption, no buttons and no taskbar entry: there is nothing to close
	// or minimize the window with.
	const ex = win.WS_EX_TOPMOST | win.WS_EX_TOOLWINDOW | win.WS_EX_NOACTIVATE
	t.hwnd = win.CreateWindowEx(ex, class, title, win.WS_POPUP, 0, 0, timerWidth, timerHeight, 0, 0, instance, nil)
	if t.hwnd == 0 {
		return syscall.GetLastError()
	}
	t.rescale()
	area := workArea(t.hwnd)
	win.SetWindowPos(t.hwnd, win.HWND_TOPMOST, area.Right-t.px(timerWidth+16), area.Top+t.px(16), 0, 0,
		win.SWP_NOSIZE|win.SWP_NOACTIVATE|win.SWP_SHOWWINDOW)
	win.SetTimer(t.hwnd, 1, uint32(refresh/time.Millisecond), 0)
	return nil
}

func (t *timerWindow) px(v int32) int32 { return v * t.dpi / 96 }

func (t *timerWindow) rescale() {
	if t.dpi = int32(win.GetDpiForWindow(t.hwnd)); t.dpi == 0 {
		t.dpi = 96
	}
	for k, f := range t.fonts {
		win.DeleteObject(win.HGDIOBJ(f))
		delete(t.fonts, k)
	}
	w, h := t.px(timerWidth), t.px(timerHeight)
	win.SetWindowPos(t.hwnd, 0, 0, 0, w, h, win.SWP_NOMOVE|win.SWP_NOZORDER|win.SWP_NOACTIVATE)
	round := uintptr(t.px(14))
	rgn, _, _ := procCreateRoundRgn.Call(0, 0, uintptr(w+1), uintptr(h+1), round, round)
	procSetWindowRgn.Call(uintptr(t.hwnd), rgn, 1)
}

func workArea(hwnd win.HWND) win.RECT {
	mi := win.MONITORINFO{}
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	win.GetMonitorInfo(win.MonitorFromWindow(hwnd, win.MONITOR_DEFAULTTONEAREST), &mi)
	return mi.RcWork
}

func timerProc(hwnd win.HWND, msg uint32, wp, lp uintptr) uintptr {
	t := timer
	switch msg {
	case win.WM_TIMER:
		t.tick()
		return 0
	case win.WM_PAINT:
		t.paint(hwnd)
		return 0
	case win.WM_ERASEBKGND:
		return 1
	case win.WM_NCHITTEST:
		pt := win.POINT{X: win.GET_X_LPARAM(lp), Y: win.GET_Y_LPARAM(lp)}
		win.ScreenToClient(hwnd, &pt)
		if pt.X >= t.px(optionsBox.Left) && pt.Y < t.px(optionsBox.Bottom) {
			return win.HTCLIENT
		}
		return win.HTCAPTION // Lets the employee drag it off whatever it covers.
	case win.WM_NCLBUTTONDBLCLK, win.WM_CLOSE, win.WM_SYSCOMMAND:
		if msg == win.WM_SYSCOMMAND && wp&0xFFF0 == win.SC_MOVE {
			break
		}
		return 0
	case win.WM_LBUTTONUP:
		t.showOptions()
		return 0
	case win.WM_WINDOWPOSCHANGING:
		pos := *(**win.WINDOWPOS)(unsafe.Pointer(&lp))
		pos.Flags &^= win.SWP_HIDEWINDOW
		if pos.Flags&win.SWP_NOMOVE == 0 {
			area := workArea(hwnd)
			w, h := t.px(timerWidth), t.px(timerHeight)
			var cursor win.POINT
			// Follow the pointer to another monitor, but never off-screen.
			if win.GetCursorPos(&cursor) {
				if a, ok := areaAt(cursor); ok && win.GetKeyState(win.VK_LBUTTON) < 0 {
					area = a
				}
			}
			pos.X = max(area.Left, min(pos.X, area.Right-w))
			pos.Y = max(area.Top, min(pos.Y, area.Bottom-h))
		}
		return 0
	case win.WM_DPICHANGED:
		t.rescale()
		return 0
	case win.WM_ENDSESSION:
		if wp != 0 {
			os.Exit(exitSignedOut)
		}
		return 0
	}
	return win.DefWindowProc(hwnd, msg, wp, lp)
}

func areaAt(pt win.POINT) (win.RECT, bool) {
	r, _, _ := user32.NewProc("MonitorFromPoint").Call(uintptr(uint32(pt.X))|uintptr(uint32(pt.Y))<<32, win.MONITOR_DEFAULTTONEAREST)
	mi := win.MONITORINFO{}
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	ok := win.GetMonitorInfo(win.HMONITOR(r), &mi)
	return mi.RcWork, ok
}

func (t *timerWindow) tick() {
	idle := idleTime().Milliseconds()
	if t.out.Encode(report{IdleMS: &idle}) != nil {
		os.Exit(0)
	}
	if win.IsIconic(t.hwnd) {
		win.ShowWindow(t.hwnd, win.SW_SHOWNOACTIVATE)
	}
	// Undoes "Show desktop", other topmost windows, screen changes and tools
	// that hide windows. NOMOVE is left out so the position is clamped again.
	var r win.RECT
	win.GetWindowRect(t.hwnd, &r)
	win.SetWindowPos(t.hwnd, win.HWND_TOPMOST, r.Left, r.Top, 0, 0, win.SWP_NOSIZE|win.SWP_NOACTIVATE|win.SWP_SHOWWINDOW)
	win.InvalidateRect(t.hwnd, nil, false)

	t.mu.Lock()
	replies := t.replies
	t.replies = nil
	t.mu.Unlock()
	for _, r := range replies {
		if t.options != nil {
			t.options.replied(r)
		}
	}
}

const (
	white   = 0xFFFFFF
	grey    = 0x9CA3AF
	navy    = 0x111827
	track   = 0x374151
	green   = 0x22C55E
	amber   = 0xF59E0B
	red     = 0xB91C1C
	darkRed = 0x7F1D1D
	pink    = 0xFECACA
)

func colorref(rgb uint32) win.COLORREF {
	return win.COLORREF(rgb>>16&0xFF | rgb&0xFF00 | rgb&0xFF<<16)
}

func clock(seconds int) string {
	return fmt.Sprintf("%02d:%02d:%02d", seconds/3600, seconds/60%60, seconds%60)
}

func (t *timerWindow) paint(hwnd win.HWND) {
	var ps win.PAINTSTRUCT
	screen := win.BeginPaint(hwnd, &ps)
	defer win.EndPaint(hwnd, &ps)
	w, h := t.px(timerWidth), t.px(timerHeight)
	dc := win.CreateCompatibleDC(screen)
	defer win.DeleteDC(dc)
	bmp := win.CreateCompatibleBitmap(screen, w, h)
	defer win.DeleteObject(win.HGDIOBJ(bmp))
	old := win.SelectObject(dc, win.HGDIOBJ(bmp))
	defer win.SelectObject(dc, old)
	win.SetBkMode(dc, win.TRANSPARENT)

	t.draw(dc, t.snapshot(), int(idleTime()/time.Second))
	win.BitBlt(screen, 0, 0, w, h, dc, 0, 0, win.SRCCOPY)
}

func (t *timerWindow) draw(dc win.HDC, v agent.View, idle int) {
	label, accent, back, soft := "WORKING", uint32(green), uint32(navy), uint32(grey)
	message := ""
	switch {
	case v.Reason == guard.Disconnected:
		label, message = "RUSTDESK IS OFF", "Open RustDesk again to stop the alarm."
		if v.RustDesk {
			label = "RUSTDESK DISCONNECTED"
			message = "Keep RustDesk open. The alarm stops when your manager is connected again."
		}
	case v.Reason != guard.None:
		label = "NOT WORKING"
		message = fmt.Sprintf("No activity for %d seconds. Use the keyboard or mouse to stop the alarm.", idle)
	case v.Paused:
		label, accent = "MONITORING PAUSED", grey
	case !v.Online:
		label, accent = "RUSTDESK CONNECTION LOST...", amber
	}
	if v.Reason != guard.None {
		accent, back, soft = white, red, pink
		if time.Now().UnixMilli()/500%2 == 0 {
			back = darkRed
		}
	}

	t.fill(dc, 0, 0, timerWidth, timerHeight, back)
	t.fill(dc, 0, 0, 6, timerHeight, accent)
	t.text(dc, label, 20, 10, 232, 30, 13, win.FW_BOLD, accent, win.DT_LEFT)
	t.text(dc, "Options", optionsBox.Left, 10, 300, 30, 12, win.FW_NORMAL, soft, win.DT_RIGHT)
	t.text(dc, clock(v.WorkedSec), 18, 28, 220, 78, 40, win.FW_SEMIBOLD, white, win.DT_LEFT)
	t.text(dc, "worked today", 210, 52, 300, 72, 12, win.FW_NORMAL, soft, win.DT_RIGHT)

	if message != "" {
		t.text(dc, message, 20, 80, 300, 116, 13, win.FW_SEMIBOLD, white, win.DT_LEFT|win.DT_WORDBREAK)
	} else {
		text, frac := "Activity is not being checked", 0
		if !v.Paused && v.IdleLimit > 0 {
			text = fmt.Sprintf("No activity: %d s  (alarm at %d s)", idle, v.IdleLimit)
			frac = min(100, idle*100/v.IdleLimit)
		}
		bar := uint32(green)
		if frac >= 60 {
			bar = amber
		}
		t.text(dc, text, 20, 80, 300, 98, 12, win.FW_NORMAL, white, win.DT_LEFT)
		t.fill(dc, 20, 102, 300, 107, track)
		t.fill(dc, 20, 102, 20+280*int32(frac)/100, 107, bar)
	}
	t.text(dc, "Away "+clock(v.AwaySec), 20, 118, 160, 136, 12, win.FW_NORMAL, soft, win.DT_LEFT)
	t.text(dc, "RustDesk off "+clock(v.OffSec), 150, 118, 300, 136, 12, win.FW_NORMAL, soft, win.DT_RIGHT)
	note := "Your employer sees your RustDesk connection and how long the keyboard and mouse are unused."
	if !v.Linked && !v.Paused {
		note = "The manager PC cannot be reached. Check the internet connection."
	}
	t.text(dc, note, 20, 142, 300, 174, 11, win.FW_NORMAL, soft, win.DT_LEFT|win.DT_WORDBREAK)
}

func (t *timerWindow) fill(dc win.HDC, l, top, r, b int32, rgb uint32) {
	brush, _, _ := procCreateSolidBrush.Call(uintptr(colorref(rgb)))
	defer win.DeleteObject(win.HGDIOBJ(brush))
	win.FillRect(dc, &win.RECT{Left: t.px(l), Top: t.px(top), Right: t.px(r), Bottom: t.px(b)}, win.HBRUSH(brush))
}

func (t *timerWindow) text(dc win.HDC, s string, l, top, r, b, size, weight int32, rgb uint32, format uint32) {
	key := fontKey{size, weight}
	font, ok := t.fonts[key]
	if !ok {
		lf := win.LOGFONT{LfHeight: -t.px(size), LfWeight: weight, LfQuality: win.CLEARTYPE_QUALITY}
		face, _ := windows.UTF16FromString("Segoe UI")
		copy(lf.LfFaceName[:], face)
		font = win.CreateFontIndirect(&lf)
		t.fonts[key] = font
	}
	old := win.SelectObject(dc, win.HGDIOBJ(font))
	defer win.SelectObject(dc, old)
	win.SetTextColor(dc, colorref(rgb))
	str, _ := windows.UTF16FromString(s)
	rc := win.RECT{Left: t.px(l), Top: t.px(top), Right: t.px(r), Bottom: t.px(b)}
	win.DrawTextEx(dc, &str[0], int32(len(str)-1), &rc, format|win.DT_NOPREFIX, nil)
}
