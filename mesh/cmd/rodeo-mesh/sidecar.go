package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/lsgrep/rodeo/mesh/node"
	"github.com/lsgrep/rodeo/mesh/proto"
)

func defaultWebTransport(envVal string) bool {
	switch strings.ToLower(strings.TrimSpace(envVal)) {
	case "0", "false", "no", "off":
		return false
	default:
		return true
	}
}

// In -stdio mode the local Rodeo server runs this process as its sidecar. The
// server owns the login: it sends access tokens on stdin as JSON lines and reads
// status JSON lines from stdout. Closing stdin stops the sidecar, so it never
// outlives the server.

type stdinTokens struct {
	mu          sync.Mutex
	token       string
	expiresAt   int64
	updated     chan struct{}
	onAllowlist func(allowlistPayload)
}

func newStdinTokens() *stdinTokens { return &stdinTokens{updated: make(chan struct{})} }

func (s *stdinTokens) setAllowlistHandler(fn func(allowlistPayload)) {
	s.mu.Lock()
	s.onAllowlist = fn
	s.mu.Unlock()
}

func (s *stdinTokens) read(r io.Reader, stop func()) {
	lines := bufio.NewScanner(r)
	lines.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for lines.Scan() {
		var msg struct {
			AccessToken string            `json:"access_token"`
			ExpiresAt   int64             `json:"expires_at"`
			Allowlist   *allowlistPayload `json:"allowlist"`
		}
		if json.Unmarshal(lines.Bytes(), &msg) != nil {
			continue
		}
		if msg.Allowlist != nil {
			s.mu.Lock()
			handler := s.onAllowlist
			s.mu.Unlock()
			if handler != nil {
				handler(*msg.Allowlist)
			}
		}
		if msg.AccessToken != "" {
			expiresAt := msg.ExpiresAt
			if expiresAt <= 0 {
				if exp, ok := proto.TokenExpiry(msg.AccessToken); ok {
					expiresAt = exp.Unix()
				}
			}
			s.mu.Lock()
			s.token = msg.AccessToken
			s.expiresAt = expiresAt
			close(s.updated)
			s.updated = make(chan struct{})
			s.mu.Unlock()
		}
	}
	stop()
}

func (s *stdinTokens) available() (string, <-chan struct{}) {
	s.mu.Lock()
	tok, exp, wait := s.token, s.expiresAt, s.updated
	s.mu.Unlock()
	now := time.Now()
	if (exp > 0 && now.Unix() >= exp) || proto.TokenExpired(tok, now) {
		return "", wait
	}
	return tok, wait
}

// Peer joins resolve device keys on the relay reader. Don't park that
// reader waiting for stdin when the server is still refreshing.
func (s *stdinTokens) current(context.Context) (string, error) {
	tok, _ := s.available()
	if tok == "" {
		return "", errors.New("no current access token")
	}
	return tok, nil
}

func (s *stdinTokens) get(ctx context.Context) (string, error) {
	for {
		tok, wait := s.available()
		if tok != "" {
			return tok, nil
		}
		select {
		case <-wait:
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
}

func (s *stdinTokens) needsRefresh(now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token == "" {
		return true
	}
	if s.expiresAt > 0 {
		return time.Unix(s.expiresAt, 0).Sub(now) < 5*time.Minute
	}
	if exp, ok := proto.TokenExpiry(s.token); ok {
		return exp.Sub(now) < 5*time.Minute
	}
	return false
}

type peerStatus struct {
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	Addr     string `json:"addr"`
	Ready    bool   `json:"ready"`
	Epoch    uint64 `json:"epoch"`
}

type status struct {
	Addr         string       `json:"addr"`
	Connected    bool         `json:"connected"`
	NeedToken    bool         `json:"need_token,omitempty"`
	Relay        string       `json:"relay,omitempty"`
	WebTransport bool         `json:"webtransport,omitempty"`
	Peers        []peerStatus `json:"peers"`
}

func snapshot(n *node.Node, tokens *stdinTokens) status {
	s := status{
		Addr:         n.Addr().String(),
		Connected:    n.Connected(),
		NeedToken:    tokens != nil && tokens.needsRefresh(time.Now()),
		Relay:        n.ActiveRelay(),
		WebTransport: n.WebTransportActive(),
		Peers:        []peerStatus{},
	}
	for _, p := range n.Peers() {
		s.Peers = append(s.Peers, peerStatus{DeviceID: p.DeviceID, Name: p.Name, Addr: p.Addr.String(), Ready: p.Ready, Epoch: p.Epoch})
	}
	return s
}

func writeIfChanged(w io.Writer, s status, last *string) {
	data, err := json.Marshal(s)
	if err != nil || string(data) == *last {
		return
	}
	*last = string(data)
	fmt.Fprintln(w, *last)
}

// report writes the node's status whenever it changes.
func report(ctx context.Context, n *node.Node, tokens *stdinTokens, w io.Writer) {
	var last string
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		writeIfChanged(w, snapshot(n, tokens), &last)
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return
		}
	}
}
