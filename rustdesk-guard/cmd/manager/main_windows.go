// Command manager runs on the manager's PC. It lists the employees and sounds
// the alarm when one of them disconnects or stops working.
package main

import (
	"os"
	"path/filepath"
	"time"

	"rustdeskguard/internal/alarm"
	"rustdeskguard/internal/link"
	"rustdeskguard/internal/roster"

	"github.com/tailscale/walk"
	. "github.com/tailscale/walk/declarative"
	"github.com/tailscale/win"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const appName = "RustDesk Guard - Manager"

type manager struct {
	*walk.MainWindow
	roster *roster.Roster
	link   *link.Link
	player *alarm.Player

	banner      *walk.Composite
	bannerText  *walk.Label
	table       *walk.TableView
	model       *tableModel
	pauseButton *walk.PushButton
	remove      *walk.PushButton
	setup       *walk.PushButton
	silence     *walk.PushButton
	relayState  *walk.StatusBarItem

	alarming bool
	level    roster.Level
}

func main() {
	if _, err := walk.InitApp(); err != nil {
		os.Exit(1)
	}
	name, _ := windows.UTF16PtrFromString(`Local\RustDeskGuardManager`)
	if _, err := windows.CreateMutex(nil, false, name); err == windows.ERROR_ALREADY_EXISTS {
		walk.MsgBox(nil, appName, "The manager program is already open.", walk.MsgBoxIconInformation)
		return
	}
	m := &manager{level: -1}
	if err := m.start(); err != nil {
		walk.MsgBox(nil, appName, "The program could not start: "+err.Error(), walk.MsgBoxIconError)
		os.Exit(1)
	}
	walk.App().Run()
	m.link.Close()
}

func (m *manager) start() error {
	dir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "RustDeskGuard", "manager.json")
	m.roster, err = roster.Load(path, time.Now(), func(topic string, payload []byte, retain bool) {
		m.link.Publish(topic, payload, retain)
	})
	if err != nil {
		return err
	}
	m.player = alarm.NewPlayer(false)
	m.model = &tableModel{}
	if err := m.create(); err != nil {
		return err
	}
	m.Closing().Attach(m.confirmExit)

	// The roster is only ever touched on the window's own thread.
	ready := make(chan struct{})
	m.link = link.Open(m.roster.Brokers, func(topic string, payload []byte) {
		m.Synchronize(func() {
			m.roster.Receive(time.Now(), topic, payload)
			m.refresh()
		})
	}, func() {
		<-ready
		m.Synchronize(func() { m.roster.Push(time.Now()) })
	})
	close(ready)
	for _, e := range m.roster.Employees {
		m.link.Subscribe(e.Pairing().StatusTopic())
	}
	go func() {
		for range time.Tick(time.Second) {
			m.Synchronize(m.refresh)
		}
	}()
	m.refresh()
	return nil
}

func (m *manager) create() error {
	icon, _ := walk.NewIconFromResource("APP")
	return MainWindow{
		AssignTo: &m.MainWindow,
		Title:    appName,
		Icon:     icon,
		Font:     Font{Family: "Segoe UI", PointSize: 9},
		MinSize:  Size{Width: 760, Height: 360},
		Size:     Size{Width: 1040, Height: 460},
		Layout:   VBox{},
		Children: []Widget{
			Composite{
				AssignTo: &m.banner,
				MinSize:  Size{Height: 56},
				MaxSize:  Size{Height: 56},
				Layout:   VBox{Margins: Margins{Left: 16, Top: 12, Right: 16, Bottom: 12}},
				Children: []Widget{
					Label{AssignTo: &m.bannerText, Text: "Starting...", MinSize: Size{Height: 30}, Font: Font{Family: "Segoe UI", PointSize: 14, Bold: true}, TextColor: walk.RGB(255, 255, 255), EllipsisMode: EllipsisEnd},
				},
			},
			TableView{
				AssignTo: &m.table,
				Model:    m.model,
				Columns: []TableViewColumn{
					{Title: "Employee", Width: 130},
					{Title: "Not used for", Width: 85},
					{Title: "Worked today", Width: 95},
					{Title: "Away today", Width: 85},
					{Title: "RustDesk off", Width: 90},
					{Title: "Last contact", Width: 85},
					{Title: "Status", Width: 420},
				},
				StyleCell:             m.model.style,
				OnCurrentIndexChanged: m.updateButtons,
			},
			Composite{
				Layout: HBox{MarginsZero: true},
				Children: []Widget{
					PushButton{Text: "Add employee", OnClicked: m.add},
					PushButton{AssignTo: &m.pauseButton, Text: "Pause", OnClicked: m.togglePause},
					PushButton{AssignTo: &m.setup, Text: "Setup file", OnClicked: func() { m.showSetup(m.selected().Employee) }},
					PushButton{AssignTo: &m.remove, Text: "Remove", OnClicked: m.removeSelected},
					HSpacer{},
					PushButton{Text: "Settings", OnClicked: m.settings},
					PushButton{AssignTo: &m.silence, Text: "Silence on this PC", OnClicked: func() {
						m.roster.Silence(time.Now(), m.link.Connected())
						m.refresh()
					}},
				},
			},
		},
		StatusBarItems: []StatusBarItem{{AssignTo: &m.relayState, Width: 600}},
	}.Create()
}

func (m *manager) refresh() {
	up := m.link.Connected()
	rows := m.roster.Rows(time.Now(), up)
	m.model.update(rows)
	m.updateButtons()

	worst, sound, text := roster.Quiet, false, "No employees yet. Click \"Add employee\" to begin."
	var alarms []string
	working := 0
	for _, r := range rows {
		worst = max(worst, r.Level)
		if r.Level == roster.Good {
			working++
		}
		if r.Level == roster.Alarm {
			alarms = append(alarms, r.Name+": "+r.Status)
			sound = sound || !r.Silenced
		}
	}
	switch {
	case len(alarms) == 1:
		text = alarms[0]
	case len(alarms) > 1:
		text = itoa(len(alarms)) + " employees need attention"
	case len(rows) > 0:
		text = itoa(working) + " of " + itoa(len(rows)) + " working"
	}
	m.bannerText.SetText(text)
	if worst != m.level {
		m.level = worst
		if brush, err := walk.NewSolidColorBrush(bannerColor(worst)); err == nil {
			m.banner.SetBackground(brush)
		}
	}
	m.player.Set(sound)
	m.silence.SetEnabled(sound)
	if sound && !m.alarming && win.IsIconic(m.Handle()) {
		win.ShowWindow(m.Handle(), win.SW_SHOWNOACTIVATE)
	}
	m.alarming = sound
	state := "Connected to the relay servers"
	if !up {
		state = "Not connected to the relay servers. Check this PC's internet connection."
	}
	m.relayState.SetText(state)
}

func bannerColor(l roster.Level) walk.Color {
	switch l {
	case roster.Good:
		return walk.RGB(21, 128, 61)
	case roster.Warning:
		return walk.RGB(180, 83, 9)
	case roster.Alarm:
		return walk.RGB(185, 28, 28)
	}
	return walk.RGB(75, 85, 99)
}

func (m *manager) selected() *roster.Row {
	if i := m.table.CurrentIndex(); i >= 0 && i < len(m.model.rows) {
		return &m.model.rows[i]
	}
	return nil
}

func (m *manager) updateButtons() {
	row := m.selected()
	for _, b := range []*walk.PushButton{m.pauseButton, m.remove, m.setup} {
		b.SetEnabled(row != nil)
	}
	label := "Pause"
	if row != nil && row.Paused {
		label = "Resume"
	}
	if m.pauseButton.Text() != label {
		m.pauseButton.SetText(label)
	}
}

func (m *manager) check(err error) {
	if err != nil {
		walk.MsgBox(m, appName, "The change could not be saved: "+err.Error(), walk.MsgBoxIconError)
	}
}

func (m *manager) togglePause() {
	if row := m.selected(); row != nil {
		m.check(m.roster.SetPaused(time.Now(), row.Employee, !row.Paused))
		m.refresh()
	}
}

func (m *manager) removeSelected() {
	row := m.selected()
	if row == nil {
		return
	}
	text := "Remove " + row.Name + " from this list?\n\nMonitoring is paused on that PC. To delete the program there, open Installed apps in Windows settings and uninstall RustDesk Guard with the password."
	if walk.MsgBox(m, appName, text, walk.MsgBoxYesNo|walk.MsgBoxIconQuestion) != win.IDYES {
		return
	}
	m.link.Unsubscribe(row.Employee.Pairing().StatusTopic())
	m.check(m.roster.Remove(time.Now(), row.Employee))
	m.refresh()
}

func (m *manager) add() {
	var e *roster.Employee
	ok := askDetails(m, "", func(name, password string) (err error) {
		e, err = m.roster.Add(time.Now(), name, password)
		return err
	})
	if !ok {
		return
	}
	m.link.Subscribe(e.Pairing().StatusTopic())
	m.refresh()
	m.showSetup(e)
}

func (m *manager) confirmExit(canceled *bool, _ walk.CloseReason) {
	active := 0
	for _, r := range m.roster.Rows(time.Now(), m.link.Connected()) {
		if r.Employee.Seen && !r.Paused && !r.Employee.Stopped {
			active++
		}
	}
	if active == 0 {
		return
	}
	text := "This PC will no longer sound the alarm after you close this program.\n\nDo you also want to pause monitoring on the employee PCs?\n\nYes: pause them, and close.\nNo: keep monitoring there, and close."
	switch walk.MsgBox(m, appName, text, walk.MsgBoxYesNoCancel|walk.MsgBoxIconQuestion) {
	case win.IDCANCEL:
		*canceled = true
	case win.IDYES:
		for _, e := range m.roster.Employees {
			m.check(m.roster.SetPaused(time.Now(), e, true))
		}
	}
}

const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`

func startsWithWindows() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	_, _, err = k.GetStringValue("RustDeskGuardManager")
	return err == nil
}

func setStartsWithWindows(on bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !on {
		if err := k.DeleteValue("RustDeskGuardManager"); err != registry.ErrNotExist {
			return err
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return k.SetStringValue("RustDeskGuardManager", `"`+exe+`"`)
}
