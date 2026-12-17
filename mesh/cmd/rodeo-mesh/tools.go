package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"time"

	"github.com/lsgrep/rodeo/mesh/node"
)

// Tools for trying the mesh by hand: an echo service, a ping and a peer list.

func echo(n *node.Node) error {
	listener, err := n.Listen(7)
	if err != nil {
		return err
	}
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				lines := bufio.NewScanner(conn)
				for lines.Scan() {
					fmt.Fprintln(conn, lines.Text())
				}
			}()
		}
	}()
	return nil
}

func find(n *node.Node, target string) (node.PeerStatus, bool) {
	for _, p := range n.Peers() {
		if p.Ready && (p.Name == target || p.DeviceID == target || p.Addr.String() == target) {
			return p, true
		}
	}
	return node.PeerStatus{}, false
}

func ping(ctx context.Context, n *node.Node, target string, count int) error {
	deadline := time.Now().Add(30 * time.Second)
	peer, ok := find(n, target)
	for ; !ok; peer, ok = find(n, target) {
		if time.Now().After(deadline) {
			return fmt.Errorf("no connected peer named %q", target)
		}
		time.Sleep(200 * time.Millisecond)
	}
	conn, err := n.Dial(ctx, peer.Addr, 7)
	if err != nil {
		return err
	}
	defer conn.Close()
	replies := bufio.NewScanner(conn)
	for i := 1; i <= count; i++ {
		began := time.Now()
		fmt.Fprintf(conn, "ping %d\n", i)
		conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		if !replies.Scan() {
			return fmt.Errorf("no reply from %s", peer.Name)
		}
		rtt := time.Since(began).Round(time.Millisecond)
		if current, ok := find(n, target); ok {
			peer = current
		}
		fmt.Printf("reply from %s (%s): seq=%d time=%v key-epoch=%d\n", peer.Name, peer.Addr, i, rtt, peer.Epoch)
		time.Sleep(time.Second)
	}
	return nil
}

// watch prints peers as they connect and leave.
func watch(ctx context.Context, n *node.Node) {
	known := map[string]bool{}
	for ctx.Err() == nil {
		now := map[string]bool{}
		for _, p := range n.Peers() {
			if !p.Ready {
				continue
			}
			now[p.DeviceID] = true
			if !known[p.DeviceID] {
				fmt.Printf("peer connected: %s (%s)\n", p.Name, p.Addr)
			}
		}
		for id := range known {
			if !now[id] {
				fmt.Printf("peer left: %s\n", id)
			}
		}
		known = now
		time.Sleep(500 * time.Millisecond)
	}
}

// get fetches a URL on a peer through the mesh, like curl, and prints the body.
func get(ctx context.Context, n *node.Node, rawURL string) error {
	target, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	addr, err := netip.ParseAddrPort(target.Host)
	if err != nil {
		return fmt.Errorf("use a mesh address such as http://[fd52:…]:4310/: %w", err)
	}
	deadline := time.Now().Add(30 * time.Second)
	for !ready(n, addr.Addr()) {
		if time.Now().After(deadline) {
			return fmt.Errorf("no connected peer at %s", addr.Addr())
		}
		time.Sleep(200 * time.Millisecond)
	}
	client := &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return n.Dial(ctx, addr.Addr(), addr.Port())
		},
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	fmt.Fprintln(os.Stderr, res.Status)
	_, err = io.Copy(os.Stdout, res.Body)
	fmt.Println()
	return err
}

func ready(n *node.Node, addr netip.Addr) bool {
	for _, p := range n.Peers() {
		if p.Ready && p.Addr == addr {
			return true
		}
	}
	return false
}
