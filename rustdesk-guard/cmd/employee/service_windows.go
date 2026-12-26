package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"rustdeskguard/internal/agent"
	"rustdeskguard/internal/link"
	"rustdeskguard/internal/proto"
	"rustdeskguard/internal/rustdesk"

	"golang.org/x/sys/windows/svc"
)

// controlTurnOff is how the uninstaller, after checking the password, asks the
// service to stop. The service does not accept the ordinary Stop control, so
// the Services window and "net stop" cannot end it.
const controlTurnOff = svc.Cmd(200)

type config struct {
	Code     string         `json:"code"`
	Password proto.Password `json:"password"`
}

func readConfig() (c config, err error) {
	raw, err := os.ReadFile(configPath())
	if err != nil {
		return c, err
	}
	return c, json.Unmarshal(raw, &c)
}

type service struct{}

func (service) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	cfg, err := readConfig()
	if err != nil {
		return true, 1
	}
	pairing, err := proto.ParseCode(cfg.Code)
	if err != nil {
		return true, 2
	}

	screen := newScreen()
	defer screen.close()
	a := &agent.Agent{
		Pairing:   pairing,
		Password:  cfg.Password,
		StatePath: filepath.Join(dataDir(), "state.json"),
		Probe:     rustdesk.Probe,
		Screen:    screen,
		Requests:  screen.requests,
		Commands:  make(chan proto.Command, 8),
	}
	relay := link.Open(pairing.Brokers, func(topic string, payload []byte) {
		var cmd proto.Command
		if pairing.Open(topic, payload, &cmd) == nil {
			select {
			case a.Commands <- cmd:
			default:
			}
		}
	}, nil)
	defer relay.Close()
	relay.Subscribe(pairing.CommandTopic())
	a.Relay = relay

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- a.Run(ctx) }()

	running := svc.Status{State: svc.Running, Accepts: svc.AcceptShutdown}
	status <- running
	for {
		select {
		case err := <-done:
			status <- svc.Status{State: svc.StopPending}
			if errors.Is(err, agent.ErrTurnedOff) {
				return false, 0
			}
			return true, 3
		case r := <-requests:
			switch r.Cmd {
			case svc.Interrogate:
				status <- r.CurrentStatus
			case svc.Shutdown:
				cancel()
				<-done
				return false, 0
			case controlTurnOff:
				status <- svc.Status{State: svc.StopPending}
				cancel()
				<-done
				a.AnnounceStopped()
				return false, 0
			}
		}
	}
}
