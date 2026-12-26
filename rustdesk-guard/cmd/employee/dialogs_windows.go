package main

import (
	"strings"

	"rustdeskguard/internal/agent"
	"rustdeskguard/internal/proto"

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

// inBackground keeps the window responsive while an administrator step runs.
func inBackground(dlg *walk.Dialog, done func(error), args ...string) {
	dlg.SetEnabled(false)
	owner := dlg.Handle()
	go func() {
		err := elevate(owner, args...)
		dlg.Synchronize(func() {
			dlg.SetEnabled(true)
			done(err)
		})
	}()
}

func showInstall() {
	var dlg *walk.Dialog
	var code *walk.TextEdit
	var ok, cancel *walk.PushButton
	carried, _ := installationCode()
	submit := func() {
		args := []string{"elevated-install"}
		if carried == "" {
			if _, err := proto.ParseToken(code.Text()); err != nil {
				walk.MsgBox(dlg, appName, "Not installed: "+err.Error()+".", walk.MsgBoxIconWarning)
				return
			}
			args = append(args, strings.Join(strings.Fields(code.Text()), ""))
		}
		inBackground(dlg, func(err error) {
			if err == errStep {
				return // The reason was shown by that step.
			}
			if err != nil {
				walk.MsgBox(dlg, appName, "Not installed: "+err.Error()+".", walk.MsgBoxIconError)
				return
			}
			walk.MsgBox(dlg, appName, "Installed. The timer is now on this screen.\n\nYou can delete the setup file.", walk.MsgBoxIconInformation)
			dlg.Accept()
		}, args...)
	}
	children := []Widget{
		TextLabel{Text: "This PC will show a work timer. An alarm sounds here and on your manager's PC when RustDesk is disconnected or the keyboard and mouse are not used."},
		TextLabel{Text: "It reports the RustDesk connection and activity time only. It does not record keys, screens or files."},
	}
	if carried == "" {
		children = append(children,
			Label{Text: "Installation code from the manager program:"},
			TextEdit{AssignTo: &code, MinSize: Size{Height: 90}, VScroll: true},
		)
	}
	children = append(children,
		TextLabel{Text: "Click Install, then click Yes when Windows asks for permission."},
		VSpacer{},
		Composite{
			Layout: HBox{MarginsZero: true},
			Children: []Widget{
				HSpacer{},
				PushButton{AssignTo: &ok, Text: "Install", OnClicked: submit},
				PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { dlg.Cancel() }},
			},
		},
	)
	runDialog(nil, &dlg, Dialog{
		AssignTo:      &dlg,
		Title:         "Install " + appName,
		Font:          Font{Family: "Segoe UI", PointSize: 9},
		MinSize:       Size{Width: 500, Height: 190},
		DefaultButton: &ok,
		CancelButton:  &cancel,
		Layout:        VBox{},
		Children:      children,
	})
}

func showInstalled() {
	var dlg *walk.Dialog
	var cancel *walk.PushButton
	_, running := state()
	text := "It is running."
	if !running {
		text = "It is turned off."
	}
	step := func(verb, done string) func() {
		return func() {
			inBackground(dlg, func(err error) {
				if err == errDeclined {
					walk.MsgBox(dlg, appName, "Nothing changed: "+err.Error()+".", walk.MsgBoxIconWarning)
				} else if err == nil {
					if done != "" {
						walk.MsgBox(dlg, appName, done, walk.MsgBoxIconInformation)
					}
					dlg.Accept()
				}
			}, verb)
		}
	}
	runDialog(nil, &dlg, Dialog{
		AssignTo:     &dlg,
		Title:        appName,
		Font:         Font{Family: "Segoe UI", PointSize: 9},
		FixedSize:    true,
		MinSize:      Size{Width: 420, Height: 130},
		CancelButton: &cancel,
		Layout:       VBox{},
		Children: []Widget{
			Label{Text: appName + " is installed on this PC. " + text},
			VSpacer{},
			Composite{
				Layout: HBox{MarginsZero: true},
				Children: []Widget{
					PushButton{Text: "Start", Enabled: !running, OnClicked: step("elevated-start", "Monitoring is on.")},
					PushButton{Text: "Uninstall", OnClicked: step("elevated-uninstall", "")},
					HSpacer{},
					PushButton{AssignTo: &cancel, Text: "Close", OnClicked: func() { dlg.Cancel() }},
				},
			},
		},
	})
}

// showUninstall runs as administrator, so that the password goes straight to
// the program that checks it.
func showUninstall() {
	var dlg *walk.Dialog
	var password *walk.LineEdit
	var ok, cancel *walk.PushButton
	runDialog(nil, &dlg, Dialog{
		AssignTo:      &dlg,
		Title:         "Uninstall " + appName,
		Font:          Font{Family: "Segoe UI", PointSize: 9},
		FixedSize:     true,
		MinSize:       Size{Width: 380, Height: 140},
		DefaultButton: &ok,
		CancelButton:  &cancel,
		Layout:        VBox{},
		Children: []Widget{
			Label{Text: "Manager password:"},
			LineEdit{AssignTo: &password, PasswordMode: true},
			VSpacer{},
			Composite{
				Layout: HBox{MarginsZero: true},
				Children: []Widget{
					HSpacer{},
					PushButton{AssignTo: &ok, Text: "Uninstall", OnClicked: func() {
						if err := uninstall(password.Text()); err != nil {
							walk.MsgBox(dlg, appName, "Not uninstalled: "+err.Error()+".", walk.MsgBoxIconError)
							return
						}
						walk.MsgBox(dlg, appName, "Uninstalled.", walk.MsgBoxIconInformation)
						dlg.Accept()
					}},
					PushButton{AssignTo: &cancel, Text: "Cancel", OnClicked: func() { dlg.Cancel() }},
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
