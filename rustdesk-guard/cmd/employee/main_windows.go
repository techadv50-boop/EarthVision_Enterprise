// Command employee is the program installed on the employee PC. The same file
// is the installer, the background service and the on-screen timer.
package main

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"unsafe"

	"rustdeskguard/internal/setupfile"

	"github.com/tailscale/walk"
	"github.com/tailscale/win"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

const (
	appName     = "RustDesk Guard"
	serviceName = "RustDeskGuard"
	exeName     = "RustDeskGuard.exe"
)

func main() {
	if isService, _ := svc.IsWindowsService(); isService {
		if err := svc.Run(serviceName, service{}); err != nil {
			os.Exit(1)
		}
		return
	}
	cmd := ""
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	switch cmd {
	case "timer":
		runTimer()
	case "install":
		// Unattended, for scripts that already run as administrator.
		token, err := installationCode()
		if err == nil {
			err = install(token)
		}
		exit(err)
	case "elevated-install":
		token, err := installationCode()
		if err == nil {
			err = install(token)
		}
		finish(err)
	case "elevated-start":
		finish(startService())
	case "uninstall":
		if pw, ok := os.LookupEnv("RDG_PASSWORD"); ok {
			exit(uninstall(pw))
		}
		runSetup()
	case "elevated-uninstall":
		if _, err := walk.InitApp(); err != nil {
			exit(err)
		}
		showUninstall()
	default:
		runSetup()
	}
}

// installationCode is the one given on the command line, or else the one this
// file carries.
func installationCode() (string, error) {
	if len(os.Args) > 2 {
		return os.Args[2], nil
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return setupfile.Token(exe)
}

func exit(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(0)
}

// finish ends an administrator step started from the setup window. That window
// only learns whether it worked, so the reason for a failure is shown here.
func finish(err error) {
	if err != nil {
		walk.InitApp()
		walk.MsgBox(nil, appName, "That did not work: "+strings.TrimRight(err.Error(), ".")+".", walk.MsgBoxIconError)
	}
	exit(err)
}

// runSetup shows its windows without administrator rights on purpose: RustDesk
// often cannot click or type in administrator windows. Only the short step
// that needs those rights asks for them.
func runSetup() {
	if _, err := walk.InitApp(); err != nil {
		exit(err)
	}
	if there, _ := state(); there {
		showInstalled()
	} else {
		showInstall()
	}
}

var (
	procShellExecuteEx = windows.NewLazySystemDLL("shell32.dll").NewProc("ShellExecuteExW")

	errDeclined = errors.New("administrator permission was not given")
	errStep     = errors.New("the administrator step failed")
)

// elevate runs this program again as administrator and waits for it. Windows
// shows its permission prompt in front of owner.
func elevate(owner win.HWND, args ...string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return err
	}
	params, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(args))
	if err != nil {
		return err
	}
	const noCloseProcess = 0x40
	info := struct {
		size                          uint32
		mask                          uint32
		hwnd                          win.HWND
		verb, file, params, directory *uint16
		show                          int32
		instance                      windows.Handle
		idList                        uintptr
		class                         *uint16
		classKey                      windows.Handle
		hotKey                        uint32
		icon                          windows.Handle
		process                       windows.Handle
	}{mask: noCloseProcess, hwnd: owner, verb: verb, file: file, params: params, show: windows.SW_SHOWNORMAL}
	info.size = uint32(unsafe.Sizeof(info))
	if ok, _, err := procShellExecuteEx.Call(uintptr(unsafe.Pointer(&info))); ok == 0 {
		if err == windows.ERROR_CANCELLED {
			return errDeclined
		}
		return err
	}
	defer windows.CloseHandle(info.process)
	if _, err := windows.WaitForSingleObject(info.process, windows.INFINITE); err != nil {
		return err
	}
	var code uint32
	if err := windows.GetExitCodeProcess(info.process, &code); err != nil || code != 0 {
		return errStep
	}
	return nil
}
