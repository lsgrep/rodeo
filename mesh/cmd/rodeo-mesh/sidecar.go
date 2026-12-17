package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sync"
	"time"

	"github.com/lsgrep/rodeo/mesh/node"
)

// In -stdio mode the local Rodeo server runs this process as its sidecar. The
// server owns the login: it sends access tokens on stdin as JSON lines and reads
// status JSON lines from stdout. Closing stdin stops the sidecar, so it never
// outlives the server.

type stdinTokens struct {
	mu    sync.Mutex
	token string
	ready chan struct{}
	once  sync.Once
}

func newStdinTokens() *stdinTokens { return &stdinTokens{ready: make(chan struct{})} }

func (s *stdinTokens) read(r io.Reader, stop func()) {
	lines := bufio.NewScanner(r)
	for lines.Scan() {
		var msg struct {
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(lines.Bytes(), &msg) != nil || msg.AccessToken == "" {
			continue
		}
		s.mu.Lock()
		s.token = msg.AccessToken
		s.mu.Unlock()
		s.once.Do(func() { close(s.ready) })
	}
	stop()
}

func (s *stdinTokens) get(ctx context.Context) (string, error) {
	select {
	case <-s.ready:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.token, nil
}

type peerStatus struct {
	DeviceID string `json:"device_id"`
	Name     string `json:"name"`
	Addr     string `json:"addr"`
	Ready    bool   `json:"ready"`
	Epoch    uint64 `json:"epoch"`
}

type status struct {
	Addr      string       `json:"addr"`
	Connected bool         `json:"connected"`
	Peers     []peerStatus `json:"peers"`
}

func snapshot(n *node.Node) status {
	s := status{Addr: n.Addr().String(), Connected: n.Connected(), Peers: []peerStatus{}}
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
func report(ctx context.Context, n *node.Node, w io.Writer) {
	var last string
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		writeIfChanged(w, snapshot(n), &last)
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return
		}
	}
}
