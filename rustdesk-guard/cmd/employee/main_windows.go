// Command employee is the program installed on the employee PC. The same file
// is the installer, the background service and the on-screen timer.
package main

import (
	"fmt"
	"os"

	"github.com/tailscale/walk"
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
		// Unattended: RustDeskGuard install <pairing code>, with the password
		// in RDG_PASSWORD so that it does not show up in the process list.
		if len(os.Args) != 3 {
			exit(fmt.Errorf("usage: %s install <pairing code>", os.Args[0]))
		}
		exit(install(os.Args[2], os.Getenv("RDG_PASSWORD")))
	case "uninstall":
		if pw, ok := os.LookupEnv("RDG_PASSWORD"); ok {
			exit(uninstall(pw))
		}
		runSetup()
	default:
		runSetup()
	}
}

func exit(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(0)
}

func runSetup() {
	if !windows.GetCurrentProcessToken().IsElevated() {
		if err := elevate(); err != nil {
			walk.InitApp()
			walk.MsgBox(nil, appName, "Administrator permission is needed to continue.", walk.MsgBoxIconError)
		}
		return
	}
	if _, err := walk.InitApp(); err != nil {
		exit(err)
	}
	if installed() {
		showInstalled()
	} else {
		showInstall()
	}
}

func elevate() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, verb, file, nil, nil, windows.SW_SHOWNORMAL)
}
