// Package link sends and receives messages through several relay servers at
// once. A message counts as delivered when any one of them delivers it, so
// receivers must tolerate duplicates.
package link

import (
	"crypto/rand"
	"sync"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

type Link struct {
	clients   []mqtt.Client
	onMessage func(topic string, payload []byte)
	onConnect func()

	mu     sync.Mutex
	topics map[string]bool
}

// Open starts connecting in the background and keeps reconnecting until Close.
// Both callbacks may run on any goroutine.
func Open(brokers []string, onMessage func(topic string, payload []byte), onConnect func()) *Link {
	l := &Link{onMessage: onMessage, onConnect: onConnect, topics: map[string]bool{}}
	for _, broker := range brokers {
		o := mqtt.NewClientOptions().
			AddBroker(broker).
			SetClientID("rdg" + rand.Text()[:18]).
			SetKeepAlive(15 * time.Second).
			SetPingTimeout(8 * time.Second).
			SetConnectTimeout(10 * time.Second).
			SetWriteTimeout(8 * time.Second).
			SetConnectRetry(true).
			SetConnectRetryInterval(5 * time.Second).
			SetMaxReconnectInterval(10 * time.Second).
			SetOrderMatters(false).
			SetOnConnectHandler(l.connected)
		c := mqtt.NewClient(o)
		l.clients = append(l.clients, c)
	}
	for _, c := range l.clients {
		c.Connect()
	}
	return l
}

func (l *Link) connected(c mqtt.Client) {
	l.mu.Lock()
	topics := make([]string, 0, len(l.topics))
	for t := range l.topics {
		topics = append(topics, t)
	}
	l.mu.Unlock()
	for _, t := range topics {
		l.subscribe(c, t)
	}
	if l.onConnect != nil {
		l.onConnect()
	}
}

func (l *Link) subscribe(c mqtt.Client, topic string) {
	c.Subscribe(topic, 1, func(_ mqtt.Client, m mqtt.Message) { l.onMessage(m.Topic(), m.Payload()) })
}

func (l *Link) Subscribe(topic string) {
	l.mu.Lock()
	l.topics[topic] = true
	l.mu.Unlock()
	for _, c := range l.clients {
		if c.IsConnectionOpen() {
			l.subscribe(c, topic)
		}
	}
}

func (l *Link) Unsubscribe(topic string) {
	l.mu.Lock()
	delete(l.topics, topic)
	l.mu.Unlock()
	for _, c := range l.clients {
		if c.IsConnectionOpen() {
			c.Unsubscribe(topic)
		}
	}
}

// Publish drops the message on relays that are not connected: every message
// here is a snapshot, so a late one is worse than none.
func (l *Link) Publish(topic string, payload []byte, retain bool) {
	var qos byte
	if retain {
		qos = 1
	}
	for _, c := range l.clients {
		if c.IsConnectionOpen() {
			c.Publish(topic, qos, retain, payload)
		}
	}
}

func (l *Link) Connected() bool {
	for _, c := range l.clients {
		if c.IsConnectionOpen() {
			return true
		}
	}
	return false
}

// Close gives messages in flight a moment to leave.
func (l *Link) Close() {
	var wg sync.WaitGroup
	for _, c := range l.clients {
		wg.Go(func() { c.Disconnect(500) })
	}
	wg.Wait()
}
