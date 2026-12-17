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

	writer.Write([]byte(`{"access_token":"first","expires_at":1}` + "\n"))
	writer.Write([]byte("not json\n"))
	writer.Write([]byte(`{"access_token":"second","expires_at":2}` + "\n"))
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
}
