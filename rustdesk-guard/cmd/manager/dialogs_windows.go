package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/roster"
	"rustdeskguard/internal/setupfile"

	"github.com/tailscale/walk"
	. "github.com/tailscale/walk/declarative"
	"github.com/tailscale/win"
)

func buttons(children ...Widget) Composite {
	return Composite{Layout: HBox{MarginsZero: true}, Children: append([]Widget{HSpacer{}}, children...)}
}

var dialogFont = Font{Family: "Segoe UI", PointSize: 9}

// askDetails asks for the name and password, or only for the password of an
// employee who has a name already. save keeps the window open on an error.
func askDetails(owner walk.Form, name string, save func(name, password string) error) bool {
	var dlg *walk.Dialog
	var nameEdit, password, again *walk.LineEdit
	var next, cancel *walk.PushButton
	known := name != ""
	submit := func() {
		name := strings.TrimSpace(nameEdit.Text())
		problem := ""
		switch {
		case name == "":
			problem = "Type the employee's name."
		case password.Text() != again.Text():
			problem = "The two passwords are not the same."
		default:
			if err := save(name, password.Text()); err != nil {
				problem = "Not saved: " + err.Error() + "."
			}
		}
		if problem != "" {
			walk.MsgBox(dlg, appName, problem, walk.MsgBoxIconWarning)
			return
		}
		dlg.Accept()
	}
	title := "Add employee"
	if known {
		title = "Password for " + name
	}
	d := Dialog{
		AssignTo: &dlg, Title: title, Font: dialogFont, FixedSize: true,
		MinSize: Size{Width: 420, Height: 230}, DefaultButton: &next, CancelButton: &cancel, Layout: VBox{},
		Children: []Widget{
			Label{Text: "Employee name:"},
			LineEdit{AssignTo: &nameEdit, Text: name, ReadOnly: known, MaxLength: 40},
			Label{Text: "Password to pause, turn off or uninstall on that PC:"},
			LineEdit{AssignTo: &password, PasswordMode: true},
			Label{Text: "Type the password again:"},
			LineEdit{AssignTo: &again, PasswordMode: true},
			Label{Text: "Keep it secret from the employee. It cannot be shown again."},
			VSpacer{},
			buttons(
				PushButton{AssignTo: &next, Text: "Next", OnClicked: submit},
				PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { dlg.Cancel() }},
			),
		},
	}
	if err := d.Create(owner); err != nil {
		walk.MsgBox(owner, appName, err.Error(), walk.MsgBoxIconError)
		return false
	}
	// The Tab key follows the stacking order, which is not always the order in
	// which the controls were added.
	for i := 0; i < dlg.Children().Len(); i++ {
		win.SetWindowPos(dlg.Children().At(i).Handle(), win.HWND_BOTTOM, 0, 0, 0, 0, win.SWP_NOMOVE|win.SWP_NOSIZE|win.SWP_NOACTIVATE)
	}
	dlg.Starting().Attach(func() {
		if known {
			password.SetFocus()
		} else {
			nameEdit.SetFocus()
		}
	})
	return dlg.Run() == walk.DlgCmdOK
}

func (m *manager) showSetup(e *roster.Employee) {
	if !e.HasPassword() && !askDetails(m, e.Name, func(_, password string) error { return m.roster.SetPassword(e, password) }) {
		return
	}
	var dlg *walk.Dialog
	var done, copyButton *walk.PushButton
	runDialog(m, &dlg, Dialog{
		AssignTo: &dlg, Title: "Set up " + e.Name + "'s PC", Font: dialogFont,
		MinSize: Size{Width: 560, Height: 200}, DefaultButton: &done, CancelButton: &done, Layout: VBox{},
		Children: []Widget{
			TextLabel{Text: "1. Click \"Save setup file\". The file already contains the code and the password."},
			TextLabel{Text: "2. Send the file to " + e.Name + "'s PC, for example with RustDesk file transfer."},
			TextLabel{Text: "3. Open it on that PC, click Install, then click Yes when Windows asks for permission. Nothing has to be typed."},
			TextLabel{Text: "Use the file on this one PC only, and delete it afterwards. It contains the key for this PC."},
			VSpacer{},
			buttons(
				PushButton{Text: "Save setup file", OnClicked: func() { m.saveSetup(dlg, e) }},
				PushButton{AssignTo: &copyButton, Text: "Copy code instead", ToolTipText: "To paste into RustDeskGuard-Employee.exe if it is already on that PC", OnClicked: func() {
					if walk.Clipboard().SetText(e.Token()) == nil {
						copyButton.SetText("Copied")
					}
				}},
				PushButton{AssignTo: &done, Text: "Close", OnClicked: func() { dlg.Accept() }},
			),
		},
	})
}

const employeeProgram = "RustDeskGuard-Employee.exe"

func (m *manager) saveSetup(owner walk.Form, e *roster.Employee) {
	exe, err := os.Executable()
	if err != nil {
		m.check(err)
		return
	}
	program := filepath.Join(filepath.Dir(exe), employeeProgram)
	if _, err := os.Stat(program); err != nil {
		walk.MsgBox(owner, appName, "Keep "+employeeProgram+" in the same folder as this program. Please show where it is now.", walk.MsgBoxIconInformation)
		pick := walk.FileDialog{Title: "Find " + employeeProgram, Filter: "Programs (*.exe)|*.exe"}
		if ok, err := pick.ShowOpen(owner); err != nil || !ok {
			return
		}
		program = pick.FilePath
	}
	dst := walk.FileDialog{Title: "Save setup file", Filter: "Programs (*.exe)|*.exe", FilePath: setupName(e.Name)}
	if ok, err := dst.ShowSave(owner); err != nil || !ok {
		return
	}
	if !strings.EqualFold(filepath.Ext(dst.FilePath), ".exe") {
		dst.FilePath += ".exe"
	}
	if strings.EqualFold(dst.FilePath, program) {
		walk.MsgBox(owner, appName, "Choose another name, so that "+employeeProgram+" is not replaced.", walk.MsgBoxIconWarning)
		return
	}
	if err := setupfile.Write(dst.FilePath, program, e.Token()); err != nil {
		walk.MsgBox(owner, appName, "The setup file could not be saved: "+err.Error()+".", walk.MsgBoxIconError)
		return
	}
	walk.MsgBox(owner, appName, "Saved:\n"+dst.FilePath+"\n\nNow send it to "+e.Name+"'s PC and open it there.", walk.MsgBoxIconInformation)
}

func setupName(employee string) string {
	safe := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return r
		}
		return '-'
	}, employee)
	return "RustDeskGuard-Setup-" + safe + ".exe"
}

func (m *manager) settings() {
	var dlg *walk.Dialog
	var idle, grace *walk.NumberEdit
	var session, autostart *walk.CheckBox
	var ok, cancel *walk.PushButton
	r := m.roster.Rules
	save := func() {
		rules := guard.Rules{IdleSeconds: int(idle.Value()), GraceSeconds: int(grace.Value()), RequireSession: session.Checked()}
		m.check(errors.Join(m.roster.SetRules(time.Now(), rules), setStartsWithWindows(autostart.Checked())))
		dlg.Accept()
	}
	runDialog(m, &dlg, Dialog{
		AssignTo: &dlg, Title: "Settings for all employees", Font: dialogFont, FixedSize: true,
		MinSize: Size{Width: 470, Height: 260}, DefaultButton: &ok, CancelButton: &cancel, Layout: VBox{},
		Children: []Widget{
			Composite{
				Layout: Grid{Columns: 2, MarginsZero: true},
				Children: []Widget{
					Label{Text: "Alarm when the keyboard and mouse are unused for:"},
					NumberEdit{AssignTo: &idle, Value: float64(r.IdleSeconds), MinValue: 5, MaxValue: 3600, Suffix: " seconds", SpinButtonsVisible: true},
					Label{Text: "Alarm when RustDesk is off or disconnected for:"},
					NumberEdit{AssignTo: &grace, Value: float64(r.GraceSeconds), MinValue: 3, MaxValue: 600, Suffix: " seconds", SpinButtonsVisible: true},
				},
			},
			CheckBox{AssignTo: &session, Checked: r.RequireSession, Text: "Alarm whenever no RustDesk session is open to the employee PC"},
			TextLabel{Text: "If this is not ticked, the alarm sounds only when RustDesk itself is off, so you do not have to stay connected."},
			CheckBox{AssignTo: &autostart, Checked: startsWithWindows(), Text: "Open this program when I sign in to Windows"},
			VSpacer{},
			buttons(
				PushButton{AssignTo: &ok, Text: "Save", OnClicked: save},
				PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { dlg.Cancel() }},
			),
		},
	})
}

func runDialog(owner walk.Form, dlg **walk.Dialog, d Dialog) {
	if err := d.Create(owner); err != nil {
		walk.MsgBox(owner, appName, err.Error(), walk.MsgBoxIconError)
		return
	}
	(*dlg).Run()
}
