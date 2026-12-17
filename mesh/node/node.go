// Package node joins this device to the account's mesh.
//
// Each node runs a userspace tunnel on an in-process network stack, so it needs
// no root, no virtual interface and no VPN profile. Packets travel through the
// relay as opaque frames. A peer is only added to the tunnel once a
// quantum-resistant pre-shared key has been agreed, and the key rotates.
package node

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/lsgrep/rodeo/mesh/pq"
	"github.com/lsgrep/rodeo/mesh/proto"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

const (
	mtu          = 1280
	offerTimeout = 3 * time.Second
	writeTimeout = 10 * time.Second
	maxMessage   = 64 << 10
)

type Config struct {
	RelayURL    string
	DeviceID    string
	DeviceKey   ed25519.PrivateKey
	AccessToken func(ctx context.Context) (string, error)
	// DeviceKeys returns the account's device keys by device ID from the
	// account system. When set, a peer the relay describes with any other key is ignored.
	DeviceKeys  func(ctx context.Context) (map[string]string, error)
	RotateEvery time.Duration // defaults to two minutes
	Logf        func(format string, args ...any)
}

type PeerStatus struct {
	DeviceID string
	Name     string
	Addr     netip.Addr
	Ready    bool   // a key is agreed and the tunnel accepts traffic
	Epoch    uint64 // completed key exchanges
}

type peer struct {
	info      proto.Peer
	key       ed25519.PublicKey
	addr      netip.Addr
	initiator bool
	ready     bool
	epoch     uint64 // last applied key exchange
	offered   uint64 // last epoch offered, as initiator
	keyedAt   time.Time
	pending   *pq.Initiator
	offeredAt time.Time
}

type control struct {
	Offer *pq.Offer `json:"offer,omitempty"`
	Reply *pq.Reply `json:"reply,omitempty"`
}

type Node struct {
	cfg    Config
	addr   netip.Addr
	public proto.Key
	dev    *device.Device
	net    *netstack.Net
	bind   *relayBind
	frames chan []byte
	ctx    context.Context
	cancel context.CancelFunc
	online atomic.Bool

	mu    sync.Mutex
	peers map[proto.Key]*peer
}

func Start(ctx context.Context, cfg Config) (*Node, error) {
	if cfg.RotateEvery == 0 {
		cfg.RotateEvery = 2 * time.Minute
	}
	if cfg.Logf == nil {
		cfg.Logf = func(string, ...any) {}
	}
	private, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	addr := proto.OverlayAddr(cfg.DeviceID)
	tun, tnet, err := netstack.CreateNetTUN([]netip.Addr{addr}, nil, mtu)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	n := &Node{
		cfg:    cfg,
		addr:   addr,
		public: proto.Key(private.PublicKey().Bytes()),
		net:    tnet,
		frames: make(chan []byte, 1024),
		ctx:    ctx,
		cancel: cancel,
		peers:  map[proto.Key]*peer{},
	}
	n.bind = &relayBind{send: n.enqueue}
	logger := &device.Logger{
		Verbosef: device.DiscardLogf,
		Errorf:   func(format string, args ...any) { cfg.Logf("tunnel: "+format, args...) },
	}
	n.dev = device.NewDevice(tun, n.bind, logger)
	if err := n.dev.IpcSet("private_key=" + hex.EncodeToString(private.Bytes()) + "\n"); err != nil {
		n.Close()
		return nil, err
	}
	if err := n.dev.Up(); err != nil {
		n.Close()
		return nil, err
	}
	go n.run()
	go n.maintain()
	return n, nil
}

// Addr is this device's overlay address.
func (n *Node) Addr() netip.Addr { return n.addr }

func (n *Node) Dial(ctx context.Context, addr netip.Addr, port uint16) (net.Conn, error) {
	return n.net.DialContextTCPAddrPort(ctx, netip.AddrPortFrom(addr, port))
}

func (n *Node) Listen(port uint16) (net.Listener, error) {
	return n.net.ListenTCPAddrPort(netip.AddrPortFrom(n.addr, port))
}

// Connected reports whether the relay connection is up.
func (n *Node) Connected() bool { return n.online.Load() }

// Expose serves a local TCP service, such as Rodeo on 127.0.0.1:4310, on this
// device's overlay address, so the account's other devices can reach it.
func (n *Node) Expose(port uint16, target string) error {
	listener, err := n.Listen(port)
	if err != nil {
		return err
	}
	go func() {
		<-n.ctx.Done()
		listener.Close()
	}()
	slots := make(chan struct{}, 128)
	go func() {
		for {
			peer, err := listener.Accept()
			if err != nil {
				return
			}
			select {
			case slots <- struct{}{}:
				go func() { defer func() { <-slots }(); n.proxy(peer, target) }()
			default:
				peer.Close()
			}
		}
	}()
	return nil
}

func (n *Node) proxy(peer net.Conn, target string) {
	defer peer.Close()
	network := "tcp"
	if len(target) > 5 && target[:5] == "unix:" {
		network, target = "unix", target[5:]
	}
	local, err := net.DialTimeout(network, target, 5*time.Second)
	if err != nil {
		n.cfg.Logf("mesh: reaching %s: %v", target, err)
		return
	}
	defer local.Close()
	done := make(chan struct{}, 2)
	go func() { io.Copy(local, peer); done <- struct{}{} }()
	go func() { io.Copy(peer, local); done <- struct{}{} }()
	<-done
}

func (n *Node) Peers() []PeerStatus {
	n.mu.Lock()
	defer n.mu.Unlock()
	var out []PeerStatus
	for _, p := range n.peers {
		out = append(out, PeerStatus{DeviceID: p.info.DeviceID, Name: p.info.Name, Addr: p.addr, Ready: p.ready, Epoch: p.epoch})
	}
	return out
}

func (n *Node) Close() {
	n.cancel()
	n.dev.Close()
}

func (n *Node) sign(message []byte) []byte { return ed25519.Sign(n.cfg.DeviceKey, message) }

// enqueue sends a frame to the relay, dropping it while disconnected or busy.
func (n *Node) enqueue(frame []byte) {
	select {
	case n.frames <- frame:
	default:
	}
}

// run keeps one relay connection open, reconnecting with backoff.
func (n *Node) run() {
	wait := time.Second
	for n.ctx.Err() == nil {
		began := time.Now()
		err := n.session()
		if n.ctx.Err() != nil {
			return
		}
		n.cfg.Logf("mesh: relay connection ended: %v", err)
		if time.Since(began) > time.Minute {
			wait = time.Second
		}
		select {
		case <-time.After(wait):
		case <-n.ctx.Done():
			return
		}
		wait = min(wait*2, 30*time.Second)
	}
}

func (n *Node) session() error {
	ctx, cancel := context.WithCancel(n.ctx)
	defer cancel()
	token, err := n.cfg.AccessToken(ctx)
	if err != nil {
		return err
	}
	conn, _, err := websocket.Dial(ctx, n.cfg.RelayURL, &websocket.DialOptions{Subprotocols: []string{proto.Subprotocol}})
	if err != nil {
		return err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(maxMessage)

	var challenge proto.Challenge
	if err := wsjson.Read(ctx, conn, &challenge); err != nil {
		return err
	}
	hello := proto.Hello{
		Version:     proto.Version,
		DeviceID:    n.cfg.DeviceID,
		AccessToken: token,
		TunnelKey:   n.public,
		Binding:     n.sign(proto.Binding(n.cfg.DeviceID, n.public)),
		Proof:       n.sign(proto.Proof(challenge.Nonce, n.cfg.DeviceID)),
	}
	if err := wsjson.Write(ctx, conn, hello); err != nil {
		return err
	}
	var welcome proto.Event
	if err := wsjson.Read(ctx, conn, &welcome); err != nil {
		return err
	}
	if welcome.Type != "welcome" {
		return fmt.Errorf("relay refused: %s", welcome.Message)
	}
	trusted, err := n.trustedKeys(ctx)
	if err != nil {
		return err
	}
	n.replacePeers(welcome.Peers, trusted)
	n.online.Store(true)
	defer n.online.Store(false)
	n.cfg.Logf("mesh: connected as %s with %d peers", n.addr, len(welcome.Peers))

	go n.write(ctx, cancel, conn)
	for {
		kind, data, err := conn.Read(ctx)
		if err != nil {
			return err
		}
		if kind == websocket.MessageText {
			var event proto.Event
			if json.Unmarshal(data, &event) != nil || event.Peer == nil {
				continue
			}
			switch event.Type {
			case "join":
				if trusted != nil && trusted[event.Peer.DeviceID] == "" {
					if trusted, err = n.trustedKeys(ctx); err != nil {
						return err
					}
				}
				n.addPeer(*event.Peer, trusted)
			case "leave":
				n.removePeer(event.Peer.TunnelKey)
			}
			continue
		}
		frame, from, payload, err := proto.DecodeFrame(data)
		if err != nil {
			continue
		}
		switch frame {
		case proto.FramePacket:
			n.bind.deliver(from, payload)
		case proto.FrameControl:
			n.handleControl(from, payload)
		}
	}
}

func (n *Node) write(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn) {
	ping := time.NewTicker(30 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-ping.C:
			check, done := context.WithTimeout(ctx, writeTimeout)
			err := conn.Ping(check)
			done()
			if err != nil {
				cancel()
				return
			}
		case frame := <-n.frames:
			wctx, done := context.WithTimeout(ctx, writeTimeout)
			err := conn.Write(wctx, websocket.MessageBinary, frame)
			done()
			if err != nil {
				cancel()
				return
			}
		case <-ctx.Done():
			return
		}
	}
}

func (n *Node) trustedKeys(ctx context.Context) (map[string]string, error) {
	if n.cfg.DeviceKeys == nil {
		return nil, nil
	}
	return n.cfg.DeviceKeys(ctx)
}

func (n *Node) replacePeers(list []proto.Peer, trusted map[string]string) {
	keep := map[proto.Key]bool{}
	for _, p := range list {
		keep[p.TunnelKey] = true
	}
	n.mu.Lock()
	for key := range n.peers {
		if !keep[key] {
			n.dropLocked(key)
		}
	}
	n.mu.Unlock()
	for _, p := range list {
		n.addPeer(p, trusted)
	}
}

// addPeer accepts a peer only if its own device key signed its tunnel key.
func (n *Node) addPeer(info proto.Peer, trusted map[string]string) {
	key, err := proto.ParseDeviceKey(info.DeviceKey)
	if err != nil {
		n.cfg.Logf("mesh: ignoring %s: %v", info.DeviceID, err)
		return
	}
	if trusted != nil && trusted[info.DeviceID] != info.DeviceKey {
		n.cfg.Logf("mesh: ignoring %s: device key differs from the account", info.DeviceID)
		return
	}
	if !ed25519.Verify(key, proto.Binding(info.DeviceID, info.TunnelKey), info.Binding) {
		n.cfg.Logf("mesh: ignoring %s: tunnel key is not signed by its device", info.DeviceID)
		return
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if _, ok := n.peers[info.TunnelKey]; ok {
		return
	}
	for old, p := range n.peers {
		if p.info.DeviceID == info.DeviceID {
			n.dropLocked(old)
		}
	}
	p := &peer{
		info:      info,
		key:       key,
		addr:      proto.OverlayAddr(info.DeviceID),
		initiator: bytes.Compare(n.public[:], info.TunnelKey[:]) < 0,
	}
	n.peers[info.TunnelKey] = p
	if p.initiator {
		n.offerLocked(p)
	}
}

func (n *Node) removePeer(key proto.Key) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.dropLocked(key)
}

func (n *Node) dropLocked(key proto.Key) {
	p := n.peers[key]
	if p == nil {
		return
	}
	delete(n.peers, key)
	if p.ready {
		n.dev.IpcSet("public_key=" + hex.EncodeToString(key[:]) + "\nremove=true\n")
	}
}

func (n *Node) sendControl(to proto.Key, msg control) {
	data, err := json.Marshal(msg)
	if err == nil {
		n.enqueue(proto.EncodeFrame(proto.FrameControl, to, data))
	}
}

// Include both signed tunnel bindings in the identities used by the exchange.
func (n *Node) exchangeIDs(p *peer) (string, string) {
	return n.cfg.DeviceID + ":" + n.public.String(), p.info.DeviceID + ":" + p.info.TunnelKey.String()
}

func (n *Node) offerLocked(p *peer) {
	epoch := max(p.epoch, p.offered) + 1
	self, other := n.exchangeIDs(p)
	init, offer, err := pq.Start(self, other, epoch, n.sign)
	if err != nil {
		n.cfg.Logf("mesh: key exchange with %s: %v", p.info.DeviceID, err)
		return
	}
	p.pending, p.offered, p.offeredAt = init, epoch, time.Now()
	n.sendControl(p.info.TunnelKey, control{Offer: &offer})
}

func (n *Node) handleControl(from proto.Key, payload []byte) {
	var msg control
	if json.Unmarshal(payload, &msg) != nil {
		return
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	p := n.peers[from]
	if p == nil {
		return
	}
	switch {
	case msg.Offer != nil && !p.initiator && msg.Offer.Epoch > p.epoch:
		self, other := n.exchangeIDs(p)
		reply, key, err := pq.Respond(self, other, *msg.Offer, p.key, n.sign)
		if err != nil {
			n.cfg.Logf("mesh: rejected key offer from %s: %v", p.info.DeviceID, err)
			return
		}
		n.sendControl(from, control{Reply: &reply})
		n.applyLocked(p, msg.Offer.Epoch, key)
	case msg.Reply != nil && p.initiator && p.pending != nil && msg.Reply.Epoch == p.pending.Epoch():
		key, err := p.pending.Finish(*msg.Reply, p.key)
		p.pending = nil
		if err != nil {
			n.cfg.Logf("mesh: rejected key reply from %s: %v", p.info.DeviceID, err)
			return
		}
		n.applyLocked(p, msg.Reply.Epoch, key)
	}
}

// applyLocked installs a new pre-shared key. The first one also adds the peer,
// so no tunnel traffic ever flows without a quantum-resistant key.
func (n *Node) applyLocked(p *peer, epoch uint64, key [32]byte) {
	config := "public_key=" + hex.EncodeToString(p.info.TunnelKey[:]) + "\n"
	config += "preshared_key=" + hex.EncodeToString(key[:]) + "\n"
	if !p.ready {
		config += "endpoint=" + hex.EncodeToString(p.info.TunnelKey[:]) + "\n" +
			"allowed_ip=" + netip.PrefixFrom(p.addr, 128).String() + "\n"
	}
	if err := n.dev.IpcSet(config); err != nil {
		n.cfg.Logf("mesh: installing key for %s: %v", p.info.DeviceID, err)
		return
	}
	p.ready, p.epoch, p.keyedAt = true, epoch, time.Now()
}

// maintain retries lost offers and rotates keys on schedule.
func (n *Node) maintain() {
	ticker := time.NewTicker(min(n.cfg.RotateEvery/2, time.Second))
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
		case <-n.ctx.Done():
			return
		}
		n.mu.Lock()
		for _, p := range n.peers {
			if !p.initiator || (p.pending != nil && time.Since(p.offeredAt) < offerTimeout) {
				continue
			}
			if !p.ready || time.Since(p.keyedAt) >= n.cfg.RotateEvery {
				n.offerLocked(p)
			}
		}
		n.mu.Unlock()
	}
}
