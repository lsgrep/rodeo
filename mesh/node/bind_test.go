package node

import (
	"testing"
	"testing/synctest"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
)

func TestTunnelBackpressure(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := new(Node)
		b := &relayBind{stats: &n.stats, recv: make(chan received, 1)}
		b.recv <- received{}
		go b.deliver(proto.Key{}, []byte("socket"), time.Millisecond)
		synctest.Wait()
		start := time.Now()
		b.deliver(proto.Key{}, nil, 0)
		if !time.Now().Equal(start) || n.TransportStats().TunnelDrops != 1 {
			t.Fatal("datagram should drop immediately")
		}
		<-b.recv
		synctest.Wait()
		if len(b.recv) != 1 || string((<-b.recv).data) != "socket" {
			t.Fatal("socket did not recover")
		}
		b.recv <- received{}
		b.deliver(proto.Key{}, nil, time.Millisecond)
		if time.Since(start) != time.Millisecond || n.TransportStats().TunnelDrops != 2 {
			t.Fatal("socket wait must be bounded")
		}
	})
}
