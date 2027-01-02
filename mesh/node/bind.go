package node

import (
	"encoding/hex"
	"errors"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
	"github.com/lsgrep/rodeo/mesh/traffic"
	"golang.zx2c4.com/wireguard/conn"
)

// endpoint addresses a peer by its tunnel key instead of an IP address.
type endpoint proto.Key

func (e endpoint) ClearSrc()           {}
func (e endpoint) SrcToString() string { return "" }
func (e endpoint) DstToString() string { return hex.EncodeToString(e[:]) }
func (e endpoint) DstToBytes() []byte  { return e[:] }
func (e endpoint) DstIP() netip.Addr   { return netip.Addr{} }
func (e endpoint) SrcIP() netip.Addr   { return netip.Addr{} }

type received struct {
	from proto.Key
	data []byte
}

// relayBind carries tunnel packets as relay frames. It is the only transport
// for now; direct paths can join later as another Bind behind the same peers.
type relayBind struct {
	stats *traffic.Counters
	send  func(frame []byte)
	mu    sync.RWMutex
	recv  chan received
}

func (b *relayBind) Open(port uint16) ([]conn.ReceiveFunc, uint16, error) {
	ch := make(chan received, 1024)
	b.mu.Lock()
	b.recv = ch
	b.mu.Unlock()
	receive := func(packets [][]byte, sizes []int, eps []conn.Endpoint) (int, error) {
		r, ok := <-ch
		if !ok {
			return 0, net.ErrClosed
		}
		sizes[0] = copy(packets[0], r.data)
		eps[0] = endpoint(r.from)
		return 1, nil
	}
	return []conn.ReceiveFunc{receive}, port, nil
}

func (b *relayBind) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.recv != nil {
		close(b.recv)
		b.recv = nil
	}
	return nil
}

// Only the reliable reader can propagate backpressure. Bound its wait so a
// stalled tunnel cannot indefinitely block control traffic or Bind.Close.
// Concurrent datagram reads never wait for a slot or the socket reader.
func (b *relayBind) deliver(from proto.Key, data []byte, maxWait time.Duration) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.recv == nil {
		return
	}
	packet := received{from, append([]byte(nil), data...)}
	select {
	case b.recv <- packet:
		return
	default:
	}
	if maxWait > 0 {
		select {
		case b.recv <- packet:
			return
		case <-time.After(maxWait):
		}
	}
	b.stats.TunnelDrops.Add(1)
}

func (b *relayBind) Send(bufs [][]byte, ep conn.Endpoint) error {
	to, ok := ep.(endpoint)
	if !ok {
		return errors.New("not a relay endpoint")
	}
	for _, buf := range bufs {
		b.send(proto.EncodeFrame(proto.FramePacket, proto.Key(to), buf))
	}
	return nil
}

func (b *relayBind) ParseEndpoint(s string) (conn.Endpoint, error) {
	raw, err := hex.DecodeString(s)
	if err != nil || len(raw) != len(proto.Key{}) {
		return nil, errors.New("invalid relay endpoint")
	}
	var e endpoint
	copy(e[:], raw)
	return e, nil
}

func (b *relayBind) SetMark(uint32) error { return nil }
func (b *relayBind) BatchSize() int       { return 1 }
