package main

import (
	"fmt"
	"strconv"

	"rustdeskguard/internal/roster"

	"github.com/tailscale/walk"
)

func itoa(n int) string { return strconv.Itoa(n) }

type tableModel struct {
	walk.TableModelBase
	rows []roster.Row
}

func (t *tableModel) RowCount() int { return len(t.rows) }

func hms(seconds int) string {
	return fmt.Sprintf("%02d:%02d:%02d", seconds/3600, seconds/60%60, seconds%60)
}

func (t *tableModel) Value(row, col int) any {
	r := t.rows[row]
	switch col {
	case 0:
		return r.Name
	case 1:
		if !r.Live || r.Paused {
			return "-"
		}
		return fmt.Sprintf("%d s", r.IdleSec)
	case 2:
		return hms(r.WorkedSec)
	case 3:
		return hms(r.AwaySec)
	case 4:
		return hms(r.OffSec)
	case 5:
		if r.LastSeen.IsZero() {
			return "-"
		}
		return r.LastSeen.Format("15:04:05")
	}
	status := r.Status
	if r.Kills > 0 {
		status += fmt.Sprintf(" (timer force-closed %dx today)", r.Kills)
	}
	if r.Silenced {
		status += " [silenced]"
	}
	return status
}

func (t *tableModel) update(rows []roster.Row) {
	same := len(rows) == len(t.rows)
	t.rows = rows
	// A reset loses the selected row, so only do it when the list itself changed.
	if !same {
		t.PublishRowsReset()
	} else if len(rows) > 0 {
		t.PublishRowsChanged(0, len(rows)-1)
	}
}

func (t *tableModel) style(s *walk.CellStyle) {
	if s.Row() >= len(t.rows) {
		return
	}
	switch t.rows[s.Row()].Level {
	case roster.Alarm:
		s.BackgroundColor, s.TextColor = walk.RGB(254, 226, 226), walk.RGB(153, 27, 27)
	case roster.Warning:
		s.BackgroundColor = walk.RGB(254, 243, 199)
	case roster.Quiet:
		s.TextColor = walk.RGB(107, 114, 128)
	}
}
