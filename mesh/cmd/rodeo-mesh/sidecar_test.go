package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"
)

func TestTokensArriveOnStdinAndEndWithIt(t *testing.T) {
	reader, writer := io.Pipe()
	tokens := newStdinTokens()
	stopped := make(chan struct{})
	go tokens.read(reader, func() { close(stopped) })

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	if _, err := tokens.get(ctx); err == nil {
		t.Fatal("returned a token before the server sent one")
	}
	cancel()

	future1 := time.Now().Add(time.Hour).Unix()
	future2 := time.Now().Add(2 * time.Hour).Unix()
	writer.Write([]byte(`{"access_token":"first","expires_at":` + jsonNumber(future1) + `}` + "\n"))
	writer.Write([]byte("not json\n"))
	writer.Write([]byte(`{"access_token":"second","expires_at":` + jsonNumber(future2) + `}` + "\n"))
	deadline := time.Now().Add(time.Second)
	for {
		token, _ := tokens.get(context.Background())
		if token == "second" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("latest token is %q", token)
		}
		time.Sleep(10 * time.Millisecond)
	}
	writer.Close()
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("closing stdin did not stop the sidecar")
	}
}

func TestStatusLinesAreWrittenOnlyWhenTheyChange(t *testing.T) {
	var out bytes.Buffer
	var last string
	s := status{Addr: "fd52::1", Connected: true, Peers: []peerStatus{{DeviceID: "b", Name: "B", Addr: "fd52::2", Ready: true, Epoch: 1}}}
	writeIfChanged(&out, s, &last)
	writeIfChanged(&out, s, &last)
	s.Peers[0].Epoch = 2
	writeIfChanged(&out, s, &last)
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("wrote %d lines: %q", len(lines), out.String())
	}
	var decoded status
	if err := json.Unmarshal([]byte(lines[1]), &decoded); err != nil || decoded.Peers[0].Epoch != 2 || !decoded.Connected {
		t.Fatalf("decoded %+v %v", decoded, err)
	}
	if strings.Contains(lines[0], "webtransport") {
		t.Fatalf("expected webtransport omitted when inactive: %s", lines[0])
	}
	s.WebTransport = true
	writeIfChanged(&out, s, &last)
	lines = strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 3 || !strings.Contains(lines[2], `"webtransport":true`) {
		t.Fatalf("expected webtransport reported when active: %q", out.String())
	}
}

func TestDefaultWebTransport(t *testing.T) {
	for _, tc := range []struct {
		env  string
		want bool
	}{
		{"", true},
		{"1", true},
		{"true", true},
		{"0", false},
		{"false", false},
		{"FALSE", false},
		{"off", false},
		{"no", false},
	} {
		if got := defaultWebTransport(tc.env); got != tc.want {
			t.Fatalf("defaultWebTransport(%q) = %v, want %v", tc.env, got, tc.want)
		}
	}
}

func jsonNumber(v int64) string {
	raw, _ := json.Marshal(v)
	return string(raw)
}

func TestExpiredStdinTokenWaitsForRefresh(t *testing.T) {
	reader, writer := io.Pipe()
	defer writer.Close()
	tokens := newStdinTokens()
	go tokens.read(reader, func() {})

	past := time.Now().Add(-10 * time.Minute).Unix()
	writer.Write([]byte(`{"access_token":"stale-pre-sleep","expires_at":` + jsonNumber(past) + `}` + "\n"))
	time.Sleep(20 * time.Millisecond)

	if !tokens.needsRefresh(time.Now()) {
		t.Fatal("expected expired token to request refresh")
	}
	if tok, err := tokens.current(t.Context()); err == nil || tok != "" {
		t.Fatal("directory lookup received an expired token")
	}
	shortCtx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	if tok, err := tokens.get(shortCtx); err == nil {
		t.Fatalf("expected expired token to wait for refresh, got %q", tok)
	}
	cancel()

	gotCh := make(chan string, 1)
	go func() {
		tok, err := tokens.get(context.Background())
		if err == nil {
			gotCh <- tok
		}
	}()

	future := time.Now().Add(time.Hour).Unix()
	writer.Write([]byte(`{"access_token":"fresh-post-wake","expires_at":` + jsonNumber(future) + `}` + "\n"))
	select {
	case got := <-gotCh:
		if got != "fresh-post-wake" {
			t.Fatalf("got %q, want fresh-post-wake", got)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for fresh post-wake token")
	}
	if tokens.needsRefresh(time.Now()) {
		t.Fatal("fresh 1h token should not immediately request refresh")
	}
	if tok, err := tokens.current(t.Context()); err != nil || tok != "fresh-post-wake" {
		t.Fatal("directory lookup missed refreshed token")
	}
}
