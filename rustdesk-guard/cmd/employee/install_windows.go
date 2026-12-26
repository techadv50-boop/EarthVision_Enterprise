package main

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"

	"rustdeskguard/internal/proto"
	"rustdeskguard/internal/setupfile"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const (
	uninstallKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\` + serviceName
)

func programDir() string { return filepath.Join(os.Getenv("ProgramFiles"), appName) }
func dataDir() string    { return filepath.Join(os.Getenv("ProgramData"), serviceName) }
func configPath() string { return filepath.Join(dataDir(), "config.json") }

func withService(f func(*mgr.Service) error) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return err
	}
	defer s.Close()
	return f(s)
}

// state works without administrator rights, unlike withService.
func state() (installed, running bool) {
	m, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return false, false
	}
	defer windows.CloseServiceHandle(m)
	name, _ := windows.UTF16PtrFromString(serviceName)
	s, err := windows.OpenService(m, name, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return err != windows.ERROR_SERVICE_DOES_NOT_EXIST, false
	}
	defer windows.CloseServiceHandle(s)
	var st windows.SERVICE_STATUS
	if windows.QueryServiceStatus(s, &st) != nil {
		return true, false
	}
	return true, st.CurrentState != windows.SERVICE_STOPPED
}

func startService() error {
	return withService(func(s *mgr.Service) error { return s.Start() })
}

func install(token string) (err error) {
	enrollment, err := proto.ParseToken(token)
	if err != nil {
		return err
	}
	if there, _ := state(); there {
		return errors.New("already installed; uninstall it first")
	}
	defer func() {
		if err != nil {
			removeFiles()
		}
	}()

	if err := createDataDir(); err != nil {
		return err
	}
	raw, _ := json.Marshal(config{Code: enrollment.Code, Password: enrollment.Password})
	if err := os.WriteFile(configPath(), raw, 0o600); err != nil {
		return err
	}
	exe := filepath.Join(programDir(), exeName)
	if err := os.MkdirAll(programDir(), 0o755); err != nil {
		return err
	}
	if err := copySelf(exe); err != nil {
		return err
	}

	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	s, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName: appName,
		Description: "Tells the manager whether RustDesk is connected and this PC is in use, and shows the work timer.",
		StartType:   mgr.StartAutomatic,
	})
	if err != nil {
		return err
	}
	defer s.Close()
	restart := mgr.RecoveryAction{Type: mgr.ServiceRestart, Delay: time.Second}
	if err := errors.Join(
		s.SetRecoveryActions([]mgr.RecoveryAction{restart, restart, restart}, 60),
		s.SetRecoveryActionsOnNonCrashFailures(true),
		lockDownService(s.Handle),
		registerUninstaller(exe),
		s.Start(),
	); err != nil {
		s.Delete()
		registry.DeleteKey(registry.LOCAL_MACHINE, uninstallKey)
		return err
	}
	return nil
}

// lockDownService removes the right to send custom controls, which Windows
// gives every signed-in user by default. With it, a standard user could turn
// monitoring off with "sc control" and no password.
func lockDownService(service windows.Handle) error {
	const (
		// Full service rights, for SYSTEM and administrators.
		full = "CCDCLCSWRPWPDTLOCRSDRCWDWO"
		// Query, enumerate and interrogate only.
		look = "CCLCSWLORC"
	)
	sd, err := windows.SecurityDescriptorFromString("D:(A;;" + full + ";;;SY)(A;;" + full + ";;;BA)(A;;" + look + ";;;IU)(A;;" + look + ";;;SU)")
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetSecurityInfo(service, windows.SE_SERVICE, windows.DACL_SECURITY_INFORMATION, nil, nil, dacl, nil)
}

// createDataDir makes a folder only administrators and the service can read,
// replacing one that anybody may have put there beforehand.
func createDataDir() error {
	if err := os.RemoveAll(dataDir()); err != nil {
		return err
	}
	sd, err := windows.SecurityDescriptorFromString("O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
	if err != nil {
		return err
	}
	sa := windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(sa))
	path, err := windows.UTF16PtrFromString(dataDir())
	if err != nil {
		return err
	}
	return windows.CreateDirectory(path, &sa)
}

func copySelf(dst string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	return setupfile.CopyPlain(dst, self)
}

func registerUninstaller(exe string) error {
	k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, uninstallKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	return errors.Join(
		k.SetStringValue("DisplayName", appName),
		k.SetStringValue("DisplayVersion", proto.Version),
		k.SetStringValue("DisplayIcon", exe),
		k.SetStringValue("Publisher", appName),
		k.SetStringValue("UninstallString", `"`+exe+`" uninstall`),
		k.SetDWordValue("NoModify", 1),
		k.SetDWordValue("NoRepair", 1),
	)
}

func uninstall(password string) error {
	cfg, err := readConfig()
	if err != nil {
		return err
	}
	if !cfg.Password.Matches(password) {
		time.Sleep(2 * time.Second)
		return errors.New("wrong password")
	}
	err = withService(func(s *mgr.Service) error {
		if err := s.Delete(); err != nil {
			return err
		}
		if st, err := s.Query(); err != nil || st.State == svc.Stopped {
			return err
		}
		if _, err := s.Control(controlTurnOff); err != nil {
			return err
		}
		for range 100 {
			if st, err := s.Query(); err != nil || st.State == svc.Stopped {
				return nil
			}
			time.Sleep(100 * time.Millisecond)
		}
		return errors.New("the service did not stop; restart the PC to finish")
	})
	if err != nil {
		return err
	}
	registry.DeleteKey(registry.LOCAL_MACHINE, uninstallKey)
	removeFiles()
	return nil
}

func removeFiles() {
	os.RemoveAll(dataDir())
	if os.RemoveAll(programDir()) == nil {
		return
	}
	// This program may itself be running from there: delete it once it exits.
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"))
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow: true,
		CmdLine:    `cmd.exe /c ping -n 4 127.0.0.1 >nul & rmdir /s /q "` + programDir() + `"`,
	}
	cmd.Dir = os.Getenv("SystemRoot")
	cmd.Start()
}
