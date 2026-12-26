package main

import (
	"errors"
	"strings"
	"time"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/roster"

	"github.com/tailscale/walk"
	. "github.com/tailscale/walk/declarative"
)

func buttons(children ...Widget) Composite {
	return Composite{Layout: HBox{MarginsZero: true}, Children: append([]Widget{HSpacer{}}, children...)}
}

var dialogFont = Font{Family: "Segoe UI", PointSize: 9}

func askName(owner walk.Form) (name string, ok bool) {
	var dlg *walk.Dialog
	var edit *walk.LineEdit
	var next, cancel *walk.PushButton
	Dialog{
		AssignTo: &dlg, Title: "Add employee", Font: dialogFont, FixedSize: true,
		MinSize: Size{Width: 360, Height: 130}, DefaultButton: &next, CancelButton: &cancel, Layout: VBox{},
		Children: []Widget{
			Label{Text: "Employee name:"},
			LineEdit{AssignTo: &edit, MaxLength: 40},
			VSpacer{},
			buttons(
				PushButton{AssignTo: &next, Text: "Next", OnClicked: func() {
					if name = strings.TrimSpace(edit.Text()); name != "" {
						dlg.Accept()
					}
				}},
				PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { dlg.Cancel() }},
			),
		},
	}.Create(owner)
	dlg.Starting().Attach(func() { edit.SetFocus() })
	return name, dlg.Run() == walk.DlgCmdOK
}

func (m *manager) showPairing(e *roster.Employee) {
	var dlg *walk.Dialog
	var done, copyButton *walk.PushButton
	runDialog(m, &dlg, Dialog{
		AssignTo: &dlg, Title: "Pairing code for " + e.Name, Font: dialogFont,
		MinSize: Size{Width: 520, Height: 260}, DefaultButton: &done, CancelButton: &done, Layout: VBox{},
		Children: []Widget{
			TextLabel{Text: "1. On " + e.Name + "'s PC, open RustDeskGuard-Employee.exe. You can do this through RustDesk."},
			TextLabel{Text: "2. Paste this code there, and choose a password only you know."},
			TextEdit{Text: e.Code, ReadOnly: true, MinSize: Size{Height: 50}, Font: Font{Family: "Consolas", PointSize: 11}},
			TextLabel{Text: "Use the code on this one PC only. Anyone who has it can read this PC's status and pause its alarm."},
			VSpacer{},
			buttons(
				PushButton{AssignTo: &copyButton, Text: "Copy code", OnClicked: func() {
					if walk.Clipboard().SetText(e.Code) == nil {
						copyButton.SetText("Copied")
					}
				}},
				PushButton{AssignTo: &done, Text: "Close", OnClicked: func() { dlg.Accept() }},
			),
		},
	})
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
