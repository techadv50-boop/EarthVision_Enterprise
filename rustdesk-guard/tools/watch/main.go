// Command watch stands in for the manager program in automated tests: it
// prints each status an employee PC reports, as JSON lines, and can send one
// command first.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

	"rustdeskguard/internal/guard"
	"rustdeskguard/internal/link"
	"rustdeskguard/internal/proto"
)

func main() {
	newCode := flag.Bool("new", false, "print a new pairing code and exit")
	code := flag.String("code", "", "pairing code")
	command := flag.String("send", "", "pause or resume")
	flag.Parse()
	if *newCode {
		fmt.Println(proto.NewPairing(nil).Code())
		return
	}
	p, err := proto.ParseCode(*code)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	var l *link.Link
	ready := make(chan struct{})
	out := json.NewEncoder(os.Stdout)
	l = link.Open(p.Brokers, func(topic string, payload []byte) {
		var st proto.Status
		if p.Open(topic, payload, &st) == nil {
			out.Encode(st)
		}
	}, func() {
		<-ready
		if *command != "" {
			topic := p.CommandTopic()
			cmd := proto.Command{Rev: time.Now().UnixMilli(), Paused: *command == "pause", Rules: guard.DefaultRules()}
			l.Publish(topic, p.Seal(topic, cmd), true)
		}
	})
	close(ready)
	l.Subscribe(p.StatusTopic())
	select {}
}
