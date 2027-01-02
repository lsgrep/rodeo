package node

import (
	"context"
	"crypto/ed25519"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/lsgrep/rodeo/mesh/proto"
)

func quiet(string, ...any) {}

func TestSessionRotatesDuringChallengeAndKeepsWritingDuringRefresh(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var token atomic.Value
	token.Store("original")
	refreshing := make(chan struct{})
	refreshed := make(chan struct{})
	access := func(ctx context.Context) (string, error) {
		if current := token.Load().(string); current != "" {
			return current, nil
		}
		close(refreshing)
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-refreshed:
			return token.Load().(string), nil
		}
	}
	_, key, _ := ed25519.GenerateKey(nil)
	n := &Node{
		ctx:             ctx,
		frames:          make(chan []byte, 1),
		untrustedFrames: make(chan []byte, 1),
		cfg:             Config{DeviceID: "a", DeviceKey: key, Logf: quiet, AccessToken: access},
	}
	n.untrusted = newUntrustedHub(n)

	// The relay reads continuously to handle pings while the client waits for credentials.
	got := make(chan string, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{proto.Subprotocol}})
		if err != nil {
			return
		}
		defer conn.CloseNow()
		token.Store("rotated")
		if wsjson.Write(ctx, conn, proto.Challenge{Type: "challenge", Nonce: make([]byte, 32)}) != nil {
			return
		}
		var hello proto.Hello
		if wsjson.Read(ctx, conn, &hello) != nil {
			return
		}
		got <- hello.AccessToken
		token.Store("")
		if wsjson.Write(ctx, conn, proto.Event{Type: "welcome"}) != nil {
			return
		}
		for range 2 {
			kind, frame, err := conn.Read(ctx)
			if err != nil || kind != websocket.MessageBinary {
				return
			}
			got <- string(frame)
		}
		var auth proto.Auth
		if wsjson.Read(ctx, conn, &auth) == nil {
			got <- auth.AccessToken
		}
	}))
	defer server.Close()
	ended := make(chan error, 1)
	go func() {
		ended <- n.session("ws"+strings.TrimPrefix(server.URL, "http")+proto.Path, 10*time.Millisecond)
	}()
	expect := func(want string) {
		t.Helper()
		select {
		case value := <-got:
			if value != want {
				t.Fatalf("got %q, want %q", value, want)
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for %q", want)
		}
	}
	expect("rotated")
	select {
	case <-refreshing:
	case <-ctx.Done():
		t.Fatal("refresh did not start")
	}
	n.frames <- []byte("packet")
	expect("packet")
	n.untrustedFrames <- []byte("browser")
	expect("browser")
	token.Store("renewed")
	close(refreshed)
	expect("renewed")
	select {
	case <-ended:
	case <-ctx.Done():
		t.Fatal("session did not exit")
	}
}
