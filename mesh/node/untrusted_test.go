package node

import (
	"context"
	"testing"
	"testing/synctest"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
)

func TestUntrustedWindowWakesBlockedWriterAlongsideReader(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := &Node{ctx: context.Background(), untrustedFrames: make(chan []byte, 16)}
		s := newUntrustedStream(newUntrustedHub(n), untrustedKey{}, 1, "mac", true)
		defer s.abortLocal()
		if _, err := s.Write(make([]byte, untrustedInitialWindow)); err != nil {
			t.Fatal(err)
		}
		go s.Read(make([]byte, 1))
		synctest.Wait()
		done := make(chan error, 1)
		go func() {
			_, err := s.Write([]byte("next"))
			done <- err
		}()
		synctest.Wait()
		s.onWindow(untrustedWindowStep)
		synctest.Wait()
		select {
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
		default:
			t.Fatal("writer still blocked after receiving window credit")
		}
	})
}

func TestUntrustedControlWaitsForRelay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := &Node{ctx: context.Background(), untrustedFrames: make(chan []byte)}
		h := newUntrustedHub(n)
		ctx, cancel := context.WithCancel(n.ctx)
		defer cancel()
		h.relayCtx = ctx
		done := make(chan error, 1)
		go func() { done <- h.sendControl(proto.Key{}, 1, untrustedOpFin, nil) }()
		time.Sleep(3 * time.Second)
		select {
		case <-n.untrustedFrames:
		default:
			t.Fatal("FIN lost while waiting for the relay")
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		go func() { done <- h.sendControl(proto.Key{}, 1, untrustedOpFin, nil) }()
		synctest.Wait()
		cancel()
		if err := <-done; err != context.Canceled {
			t.Fatalf("blocked control frame did not stop on disconnect: %v", err)
		}
	})
}
