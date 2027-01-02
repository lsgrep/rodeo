package node

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
)

const (
	untrustedOpOpen    byte = 1
	untrustedOpOpenAck byte = 2
	untrustedOpData    byte = 3
	untrustedOpWindow  byte = 4
	untrustedOpFin     byte = 5
	untrustedOpReset   byte = 6

	untrustedHeaderLen     = 5
	untrustedMaxChunk      = 8 << 10
	untrustedInitialWindow = 64 << 10
	untrustedWindowStep    = 16 << 10
	untrustedMaxBuffered   = 256 << 10
	untrustedMaxStreams    = 64
)

type untrustedKey struct {
	peer proto.Key
	id   uint32
}

type untrustedAddr string

func (a untrustedAddr) Network() string { return "rodeo-untrusted" }
func (a untrustedAddr) String() string  { return string(a) }

type untrustedHub struct {
	node      *Node
	nextID    atomic.Uint32
	mu        sync.Mutex
	target    string
	relayCtx  context.Context
	acceptSem chan struct{}
	streams   map[untrustedKey]*untrustedStream
}

func newUntrustedHub(n *Node) *untrustedHub {
	return &untrustedHub{
		node:      n,
		relayCtx:  n.ctx,
		acceptSem: make(chan struct{}, untrustedMaxStreams),
		streams:   make(map[untrustedKey]*untrustedStream),
	}
}

func (h *untrustedHub) setTarget(target string) {
	h.mu.Lock()
	h.target = target
	h.mu.Unlock()
}

func (h *untrustedHub) remove(k untrustedKey, s *untrustedStream) {
	h.mu.Lock()
	if h.streams[k] == s {
		delete(h.streams, k)
	}
	h.mu.Unlock()
}

func (h *untrustedHub) closeForPeer(peer proto.Key) {
	h.mu.Lock()
	var victims []*untrustedStream
	for k, s := range h.streams {
		if k.peer == peer {
			delete(h.streams, k)
			victims = append(victims, s)
		}
	}
	h.mu.Unlock()
	for _, s := range victims {
		s.abortLocal()
	}
}

func (h *untrustedHub) closeAll() {
	h.mu.Lock()
	victims := make([]*untrustedStream, 0, len(h.streams))
	for k, s := range h.streams {
		delete(h.streams, k)
		victims = append(victims, s)
	}
	h.mu.Unlock()
	for _, s := range victims {
		s.abortLocal()
	}
}

func (h *untrustedHub) handleFrame(from proto.Key, payload []byte) {
	if len(payload) < untrustedHeaderLen {
		return
	}
	op := payload[0]
	id := binary.BigEndian.Uint32(payload[1:5])
	body := payload[5:]
	if id == 0 {
		return
	}

	if op == untrustedOpOpen {
		if id&0x80000000 != 0 || len(body) != 0 {
			h.sendControl(from, id, untrustedOpReset, nil)
			return
		}
		h.acceptStream(from, id)
		return
	}

	h.mu.Lock()
	s := h.streams[untrustedKey{peer: from, id: id}]
	h.mu.Unlock()
	if s == nil {
		if op != untrustedOpReset {
			// Flip high bit so the sender maps the reset back to its stream table.
			h.sendControl(from, id^0x80000000, untrustedOpReset, nil)
		}
		return
	}

	switch op {
	case untrustedOpOpenAck:
		s.onOpenAck()
	case untrustedOpData:
		if len(body) == 0 || len(body) > untrustedMaxChunk {
			s.reset()
			return
		}
		s.onData(body)
	case untrustedOpWindow:
		if len(body) != 4 {
			s.reset()
			return
		}
		delta := binary.BigEndian.Uint32(body)
		if delta == 0 || delta > untrustedMaxBuffered {
			s.reset()
			return
		}
		s.onWindow(int(delta))
	case untrustedOpFin:
		s.onFin()
	case untrustedOpReset:
		s.onReset()
	}
}

func (h *untrustedHub) acceptStream(from proto.Key, remoteID uint32) {
	localID := remoteID | 0x80000000
	h.mu.Lock()
	target := h.target
	if target == "" || len(h.streams) >= untrustedMaxStreams {
		h.mu.Unlock()
		h.sendControl(from, remoteID, untrustedOpReset, nil)
		return
	}
	// Verify sender is a relay-authenticated peer with a valid tunnel binding,
	// and only accept untrusted carrier streams from peers that are NOT admitted
	// to the WireGuard tunnel (i.e. when local Mac allowlist enforcement excludes
	// the gateway). Admitted peers always use the full PQ-WireGuard tunnel.
	h.node.mu.Lock()
	sender, seen := h.node.seen[from]
	_, isWireGuardPeer := h.node.peers[from]
	h.node.mu.Unlock()
	if !seen || isWireGuardPeer {
		h.mu.Unlock()
		h.sendControl(from, remoteID, untrustedOpReset, nil)
		return
	}
	pub, err := proto.ParseDevicePublicKey(sender.DeviceKey)
	if err != nil || !pub.Verify(proto.Binding(sender.DeviceID, sender.TunnelKey), sender.Binding) {
		h.mu.Unlock()
		h.sendControl(from, remoteID, untrustedOpReset, nil)
		return
	}

	key := untrustedKey{peer: from, id: localID}
	if _, exists := h.streams[key]; exists {
		h.mu.Unlock()
		h.sendControl(from, remoteID, untrustedOpReset, nil)
		return
	}
	select {
	case h.acceptSem <- struct{}{}:
	default:
		h.mu.Unlock()
		h.sendControl(from, remoteID, untrustedOpReset, nil)
		return
	}
	s := newUntrustedStream(h, key, remoteID, sender.DeviceID, true)
	h.streams[key] = s
	h.mu.Unlock()

	if err := h.sendControl(from, remoteID, untrustedOpOpenAck, nil); err != nil {
		s.abortLocal()
		<-h.acceptSem
		return
	}
	go func() {
		defer func() { <-h.acceptSem }()
		h.node.proxy(s, target)
	}()
}

func (h *untrustedHub) sendControl(to proto.Key, wireID uint32, op byte, body []byte) error {
	// A slow relay can back up the local queue too. Window updates and FIN
	// must wait for space or the end of this relay session. The relay writer
	// cancels its session on write failure or timeout.
	h.mu.Lock()
	ctx := h.relayCtx
	h.mu.Unlock()
	return h.sendFrame(ctx, to, wireID, op, body)
}

func (h *untrustedHub) sendFrame(ctx context.Context, to proto.Key, wireID uint32, op byte, body []byte) error {
	payload := make([]byte, untrustedHeaderLen+len(body))
	payload[0] = op
	binary.BigEndian.PutUint32(payload[1:5], wireID)
	copy(payload[5:], body)
	frame := proto.EncodeFrame(proto.FrameUntrusted, to, payload)
	select {
	case h.node.untrustedFrames <- frame:
		return nil
	case <-h.node.ctx.Done():
		return net.ErrClosed
	case <-ctx.Done():
		return ctx.Err()
	}
}

// IsPeerSeen reports whether targetDeviceID is currently connected on the relay
// with a valid signed tunnel key binding (regardless of WireGuard allowlist status).
func (n *Node) IsPeerSeen(targetDeviceID string) bool {
	if !n.Connected() || targetDeviceID == "" {
		return false
	}
	target, ok := n.seenPeerByDeviceID(targetDeviceID)
	if !ok {
		return false
	}
	pub, err := proto.ParseDevicePublicKey(target.DeviceKey)
	return err == nil && pub.Verify(proto.Binding(target.DeviceID, target.TunnelKey), target.Binding)
}

// ExposeUntrusted forwards incoming untrusted carrier streams to target (e.g.
// unix:/tmp/.../e2e). The local Rodeo server enforces strict route filtering on
// that socket so untrusted peers can only reach public assets and E2E envelopes.
func (n *Node) ExposeUntrusted(target string) {
	n.untrusted.setTarget(target)
}

// ProbeUntrusted checks in one relay round-trip whether targetDeviceID currently
// accepts untrusted E2E carrier streams (true when local allowlist enforcement is active).
func (n *Node) ProbeUntrusted(ctx context.Context, targetDeviceID string) bool {
	pctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	conn, err := n.DialUntrusted(pctx, targetDeviceID)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

// DialUntrusted opens a multiplexed untrusted carrier stream to targetDeviceID
// over the relay without requiring a WireGuard mesh tunnel handshake.
func (n *Node) DialUntrusted(ctx context.Context, targetDeviceID string) (net.Conn, error) {
	if targetDeviceID == "" {
		return nil, errors.New("target device ID is required")
	}
	var target proto.Peer
	for {
		if n.Connected() {
			if info, ok := n.seenPeerByDeviceID(targetDeviceID); ok {
				target = info
				break
			}
		}
		select {
		case <-ctx.Done():
			return nil, errors.New("target Mac is not reachable on the Rodeo relay")
		case <-n.ctx.Done():
			return nil, net.ErrClosed
		case <-time.After(25 * time.Millisecond):
		}
	}
	pub, err := proto.ParseDevicePublicKey(target.DeviceKey)
	if err != nil || !pub.Verify(proto.Binding(target.DeviceID, target.TunnelKey), target.Binding) {
		return nil, errors.New("target Mac tunnel binding verification failed")
	}

	rawID := n.untrusted.nextID.Add(1) & 0x7fffffff
	if rawID == 0 {
		rawID = n.untrusted.nextID.Add(1) & 0x7fffffff
	}
	// Responder replies with wireID = rawID | 0x80000000, which arrives in our table
	// under local key {peer: target.TunnelKey, id: rawID | 0x80000000}? Wait: let's keep
	// wire IDs explicit:
	// - Initiator sends frames with wireID = rawID | 0x80000000 (except Open which carries rawID).
	// - Responder sends frames with wireID = rawID.
	// Then initiator stores key.id = rawID, and responder stores key.id = rawID | 0x80000000!
	// Zero collision even if both sides allocate rawID == 1 simultaneously!
	key := untrustedKey{peer: target.TunnelKey, id: rawID}
	s := newUntrustedStream(n.untrusted, key, rawID|0x80000000, target.DeviceID, false)

	n.untrusted.mu.Lock()
	if len(n.untrusted.streams) >= untrustedMaxStreams {
		n.untrusted.mu.Unlock()
		return nil, errors.New("too many concurrent untrusted streams")
	}
	n.untrusted.streams[key] = s
	n.untrusted.mu.Unlock()

	if err := n.untrusted.sendFrame(ctx, target.TunnelKey, rawID, untrustedOpOpen, nil); err != nil {
		s.abortLocal()
		return nil, err
	}
	select {
	case <-s.opened:
		return s, nil
	case <-s.closed:
		return nil, errors.New("target Mac rejected or does not support untrusted E2E carrier")
	case <-ctx.Done():
		s.Close()
		return nil, ctx.Err()
	case <-n.ctx.Done():
		s.abortLocal()
		return nil, net.ErrClosed
	}
}

type untrustedStream struct {
	hub        *untrustedHub
	key        untrustedKey
	sendWireID uint32
	remoteID   string

	openOnce  sync.Once
	opened    chan struct{}
	closeOnce sync.Once
	closed    chan struct{}

	mu           sync.Mutex
	notify       chan struct{}
	buf          []byte
	consumed     int
	recvWindow   int
	sendWindow   int
	readEOF      bool
	writeClosed  bool
	resetErr     error
	readDeadline time.Time
	writeDead    time.Time
}

func newUntrustedStream(hub *untrustedHub, key untrustedKey, sendWireID uint32, remoteID string, alreadyOpen bool) *untrustedStream {
	s := &untrustedStream{
		hub:        hub,
		key:        key,
		sendWireID: sendWireID,
		remoteID:   remoteID,
		opened:     make(chan struct{}),
		closed:     make(chan struct{}),
		recvWindow: untrustedInitialWindow,
		sendWindow: untrustedInitialWindow,
	}
	if alreadyOpen {
		close(s.opened)
	}
	return s
}

// Readers and writers can wait at the same time. Broadcast a change to
// every current waiter so a reader cannot consume a writer's window update.
// Both helpers run under s.mu, together with the condition check or change.
func (s *untrustedStream) waitLocked() <-chan struct{} {
	if s.notify == nil {
		s.notify = make(chan struct{})
	}
	return s.notify
}

func (s *untrustedStream) wakeLocked() {
	if s.notify != nil {
		close(s.notify)
		s.notify = nil
	}
}

func (s *untrustedStream) onOpenAck() {
	s.openOnce.Do(func() { close(s.opened) })
}

func (s *untrustedStream) onData(chunk []byte) {
	s.mu.Lock()
	if s.readEOF || s.resetErr != nil || len(chunk) > s.recvWindow || len(s.buf)+len(chunk) > untrustedMaxBuffered {
		s.mu.Unlock()
		s.reset()
		return
	}
	s.recvWindow -= len(chunk)
	s.buf = append(s.buf, chunk...)
	s.wakeLocked()
	s.mu.Unlock()
}

func (s *untrustedStream) onWindow(delta int) {
	s.mu.Lock()
	s.sendWindow += delta
	s.wakeLocked()
	s.mu.Unlock()
}

func (s *untrustedStream) onFin() {
	s.mu.Lock()
	s.readEOF = true
	s.wakeLocked()
	s.mu.Unlock()
}

func (s *untrustedStream) onReset() {
	s.abortWithError(io.ErrUnexpectedEOF)
}

func (s *untrustedStream) abortLocal() {
	s.abortWithError(net.ErrClosed)
}

func (s *untrustedStream) abortWithError(err error) {
	s.mu.Lock()
	if s.resetErr == nil {
		s.resetErr = err
	}
	s.writeClosed = true
	s.mu.Unlock()
	s.hub.remove(s.key, s)
	s.closeOnce.Do(func() { close(s.closed) })
}

func (s *untrustedStream) reset() {
	s.hub.sendControl(s.key.peer, s.sendWireID, untrustedOpReset, nil)
	s.abortLocal()
}

func (s *untrustedStream) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	for {
		s.mu.Lock()
		if len(s.buf) > 0 {
			n := copy(p, s.buf)
			if n == len(s.buf) {
				s.buf = s.buf[:0]
			} else {
				s.buf = s.buf[n:]
			}
			s.consumed += n
			grant := 0
			if !s.readEOF && s.resetErr == nil && s.consumed >= untrustedWindowStep {
				grant = s.consumed
				s.consumed = 0
				s.recvWindow += grant
			}
			s.mu.Unlock()
			if grant > 0 {
				var body [4]byte
				binary.BigEndian.PutUint32(body[:], uint32(grant))
				s.hub.sendControl(s.key.peer, s.sendWireID, untrustedOpWindow, body[:])
			}
			return n, nil
		}
		if s.readEOF {
			s.mu.Unlock()
			return 0, io.EOF
		}
		if s.resetErr != nil {
			err := s.resetErr
			s.mu.Unlock()
			return 0, err
		}
		deadline := s.readDeadline
		changed := s.waitLocked()
		s.mu.Unlock()

		var timer *time.Timer
		var timeoutCh <-chan time.Time
		if !deadline.IsZero() {
			d := time.Until(deadline)
			if d <= 0 {
				return 0, os.ErrDeadlineExceeded
			}
			timer = time.NewTimer(d)
			timeoutCh = timer.C
		}
		select {
		case <-changed:
		case <-s.closed:
		case <-s.hub.node.ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return 0, net.ErrClosed
		case <-timeoutCh:
			return 0, os.ErrDeadlineExceeded
		}
		if timer != nil {
			timer.Stop()
		}
	}
}

func (s *untrustedStream) Write(p []byte) (int, error) {
	written := 0
	for len(p) > 0 {
		s.mu.Lock()
		if s.resetErr != nil {
			err := s.resetErr
			s.mu.Unlock()
			return written, err
		}
		if s.writeClosed {
			s.mu.Unlock()
			return written, net.ErrClosed
		}
		win := s.sendWindow
		deadline := s.writeDead
		if win > 0 {
			take := min(len(p), min(win, untrustedMaxChunk))
			s.sendWindow -= take
			s.mu.Unlock()

			var ctx context.Context
			var cancel context.CancelFunc
			if !deadline.IsZero() {
				if time.Now().After(deadline) {
					return written, os.ErrDeadlineExceeded
				}
				ctx, cancel = context.WithDeadline(s.hub.node.ctx, deadline)
			} else {
				ctx, cancel = context.WithTimeout(s.hub.node.ctx, 30*time.Second)
			}
			chunk := append([]byte(nil), p[:take]...)
			err := s.hub.sendFrame(ctx, s.key.peer, s.sendWireID, untrustedOpData, chunk)
			cancel()
			if err != nil {
				if errors.Is(err, context.DeadlineExceeded) && !deadline.IsZero() {
					return written, os.ErrDeadlineExceeded
				}
				s.abortLocal()
				return written, err
			}
			written += take
			p = p[take:]
			continue
		}
		changed := s.waitLocked()
		s.mu.Unlock()

		var timer *time.Timer
		var timeoutCh <-chan time.Time
		if !deadline.IsZero() {
			d := time.Until(deadline)
			if d <= 0 {
				return written, os.ErrDeadlineExceeded
			}
			timer = time.NewTimer(d)
			timeoutCh = timer.C
		}
		select {
		case <-changed:
		case <-s.closed:
		case <-s.hub.node.ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return written, net.ErrClosed
		case <-timeoutCh:
			return written, os.ErrDeadlineExceeded
		}
		if timer != nil {
			timer.Stop()
		}
	}
	return written, nil
}

func (s *untrustedStream) CloseWrite() error {
	s.mu.Lock()
	if s.writeClosed {
		s.mu.Unlock()
		return nil
	}
	s.writeClosed = true
	closed := s.resetErr != nil
	s.wakeLocked()
	s.mu.Unlock()
	if !closed {
		s.hub.sendControl(s.key.peer, s.sendWireID, untrustedOpFin, nil)
	}
	return nil
}

func (s *untrustedStream) Close() error {
	s.mu.Lock()
	alreadyReset := s.resetErr != nil
	alreadyFin := s.writeClosed && s.readEOF
	s.writeClosed = true
	if s.resetErr == nil {
		s.resetErr = net.ErrClosed
	}
	s.mu.Unlock()
	s.hub.remove(s.key, s)
	if !alreadyReset && !alreadyFin {
		s.hub.sendControl(s.key.peer, s.sendWireID, untrustedOpReset, nil)
	}
	s.closeOnce.Do(func() { close(s.closed) })
	return nil
}

func (s *untrustedStream) LocalAddr() net.Addr  { return untrustedAddr(s.hub.node.cfg.DeviceID) }
func (s *untrustedStream) RemoteAddr() net.Addr { return untrustedAddr(s.remoteID) }

func (s *untrustedStream) SetDeadline(t time.Time) error {
	s.mu.Lock()
	s.readDeadline = t
	s.writeDead = t
	s.wakeLocked()
	s.mu.Unlock()
	return nil
}

func (s *untrustedStream) SetReadDeadline(t time.Time) error {
	s.mu.Lock()
	s.readDeadline = t
	s.wakeLocked()
	s.mu.Unlock()
	return nil
}

func (s *untrustedStream) SetWriteDeadline(t time.Time) error {
	s.mu.Lock()
	s.writeDead = t
	s.wakeLocked()
	s.mu.Unlock()
	return nil
}
