package main

import (
	"rustdeskguard/internal/agent"

	"github.com/tailscale/walk"
	. "github.com/tailscale/walk/declarative"
)

// optionsDialog is what the "Options" link on the timer opens.
type optionsDialog struct {
	dlg      *walk.Dialog
	password *walk.LineEdit
	message  *walk.Label
}

func (t *timerWindow) showOptions() {
	if t.options != nil {
		t.options.dlg.BringToTop()
		return
	}
	o := &optionsDialog{}
	paused := t.snapshot().Paused
	action, label := agent.Pause, "Pause monitoring"
	if paused {
		action, label = agent.Resume, "Resume monitoring"
	}
	ask := func(a agent.Action) func() {
		return func() {
			o.message.SetText("Checking...")
			t.out.Encode(report{Request: &agent.Request{Action: a, Password: o.password.Text()}})
			o.password.SetText("")
		}
	}
	var cancel *walk.PushButton
	err := Dialog{
		AssignTo:     &o.dlg,
		Title:        appName,
		Font:         Font{Family: "Segoe UI", PointSize: 9},
		FixedSize:    true,
		MinSize:      Size{Width: 400, Height: 190},
		CancelButton: &cancel,
		Layout:       VBox{},
		Children: []Widget{
			Label{Text: "Only the manager can pause or turn off monitoring."},
			Label{Text: "Manager password:"},
			LineEdit{AssignTo: &o.password, PasswordMode: true},
			Label{AssignTo: &o.message, Text: "If turned off, it starts again with Windows."},
			VSpacer{},
			Composite{
				Layout: HBox{MarginsZero: true},
				Children: []Widget{
					PushButton{Text: label, OnClicked: ask(action)},
					PushButton{Text: "Turn off", OnClicked: ask(agent.TurnOff)},
					HSpacer{},
					PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { o.dlg.Cancel() }},
				},
			},
		},
	}.Create(nil)
	if err != nil {
		return
	}
	t.options = o
	defer func() { t.options = nil }()
	o.dlg.Starting().Attach(func() { o.password.SetFocus() })
	o.dlg.Run()
}

func (o *optionsDialog) replied(r agent.Reply) {
	if r.OK {
		o.dlg.Accept()
		return
	}
	o.message.SetText(r.Message)
	o.password.SetFocus()
}

func showInstall() {
	var dlg *walk.Dialog
	var code *walk.TextEdit
	var password, again *walk.LineEdit
	var ok, cancel *walk.PushButton
	submit := func() {
		if password.Text() != again.Text() {
			walk.MsgBox(dlg, appName, "The two passwords are not the same.", walk.MsgBoxIconWarning)
			return
		}
		dlg.SetEnabled(false)
		err := install(code.Text(), password.Text())
		dlg.SetEnabled(true)
		if err != nil {
			walk.MsgBox(dlg, appName, "Not installed: "+err.Error()+".", walk.MsgBoxIconError)
			return
		}
		walk.MsgBox(dlg, appName, "Installed. The timer is now on this screen, and this PC will appear in the manager program within a few seconds.", walk.MsgBoxIconInformation)
		dlg.Accept()
	}
	runDialog(nil, &dlg, Dialog{
		AssignTo:      &dlg,
		Title:         "Install " + appName + " on this employee PC",
		Font:          Font{Family: "Segoe UI", PointSize: 9},
		MinSize:       Size{Width: 500, Height: 400},
		DefaultButton: &ok,
		CancelButton:  &cancel,
		Layout:        VBox{},
		Children: []Widget{
			TextLabel{Text: "This PC will show a work timer. An alarm sounds here and on the manager PC when RustDesk is disconnected or the keyboard and mouse are not used."},
			TextLabel{Text: "It reports the RustDesk connection and activity time only. It does not record keys, screens or files."},
			Label{Text: "Pairing code (from \"Add employee\" in the manager program):"},
			TextEdit{AssignTo: &code, MinSize: Size{Height: 48}},
			Label{Text: "Choose a manager password. Keep it secret from the employee:"},
			LineEdit{AssignTo: &password, PasswordMode: true},
			Label{Text: "Type the password again:"},
			LineEdit{AssignTo: &again, PasswordMode: true},
			VSpacer{},
			Composite{
				Layout: HBox{MarginsZero: true},
				Children: []Widget{
					HSpacer{},
					PushButton{AssignTo: &ok, Text: "Install", OnClicked: submit},
					PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { dlg.Cancel() }},
				},
			},
		},
	})
}

func showInstalled() {
	var dlg *walk.Dialog
	var password *walk.LineEdit
	var cancel *walk.PushButton
	state := "It is running."
	if !running() {
		state = "It is turned off."
	}
	report := func(err error, done string) {
		if err != nil {
			walk.MsgBox(dlg, appName, "That did not work: "+err.Error()+".", walk.MsgBoxIconError)
			return
		}
		walk.MsgBox(dlg, appName, done, walk.MsgBoxIconInformation)
		dlg.Accept()
	}
	runDialog(nil, &dlg, Dialog{
		AssignTo:     &dlg,
		Title:        appName,
		Font:         Font{Family: "Segoe UI", PointSize: 9},
		FixedSize:    true,
		MinSize:      Size{Width: 420, Height: 190},
		CancelButton: &cancel,
		Layout:       VBox{},
		Children: []Widget{
			Label{Text: appName + " is installed on this PC. " + state},
			Label{Text: "Manager password (needed to uninstall):"},
			LineEdit{AssignTo: &password, PasswordMode: true},
			VSpacer{},
			Composite{
				Layout: HBox{MarginsZero: true},
				Children: []Widget{
					PushButton{Text: "Start", Enabled: !running(), OnClicked: func() { report(startService(), "Monitoring is on.") }},
					PushButton{Text: "Uninstall", OnClicked: func() { report(uninstall(password.Text()), "Uninstalled.") }},
					HSpacer{},
					PushButton{AssignTo: &cancel, Text: "Close", OnClicked: func() { dlg.Cancel() }},
				},
			},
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
