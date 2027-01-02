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
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	mrand "math/rand/v2"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/lsgrep/rodeo/mesh/pq"
	"github.com/lsgrep/rodeo/mesh/proto"
	"github.com/lsgrep/rodeo/mesh/traffic"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun/netstack"
)

const (
	mtu          = 1280
	offerTimeout = 3 * time.Second
	writeTimeout = 10 * time.Second
	maxMessage   = 64 << 10

	// Check gives a silent relay connection this long to answer.
	checkTimeout    = 3 * time.Second
	trustRetryEvery = 5 * time.Second
	// Demand can skip the reconnect delay, but never dial more often than this.
	minDialInterval = 500 * time.Millisecond
	// Requests are rejected once this many were answered, because forgetting
	// one would let the relay replay it.
	maxPairRequests = 1 << 16
)

// The relay allows 10 seconds for its own part, and reports why it refused.
var handshakeTimeout = 12 * time.Second

type Config struct {
	RelayURL string
	// RelayDirectoryURL optionally points to a dynamic relay directory (e.g. https://api.rdo.run/v1/relays).
	RelayDirectoryURL string
	// Relays optionally lists candidate relays (e.g. self-hosted relays from ~/.rodeo/relays.json).
	Relays []RelayEndpoint
	// RelayProvider optionally supplies candidate relays dynamically on refresh/failover.
	RelayProvider func(ctx context.Context) ([]RelayEndpoint, error)
	DeviceID      string
	DeviceName    string
	// PublicKey optionally advertises this peer's algorithm-tagged public key in
	// proto.Hello for mobile/client peers that are not host rows in public.devices.
	PublicKey string
	DeviceKey ed25519.PrivateKey
	// Sign overrides DeviceKey signing so nodes can use non-Ed25519 keys.
	Sign        func(message []byte) []byte
	AccessToken func(ctx context.Context) (string, error)
	// DeviceKeys returns the account's device keys by device ID from the
	// account system. When set, a peer the relay describes with any other key is ignored.
	DeviceKeys func(ctx context.Context) (map[string]string, error)
	// PinnedKeys returns keys this device trusts on its own authority, such as
	// phones paired in person. They join without waiting for DeviceKeys. It must
	// not block, and DeviceKeys must include the same keys.
	PinnedKeys  func() map[string]string
	PairHandler func(ctx context.Context, req PairRequest) PairResponse
	RotateEvery time.Duration // defaults to two minutes
	// TrustCheckEvery controls how often maintain() rechecks DeviceKeys.
	// Defaults to max(RotateEvery, 1s).
	TrustCheckEvery time.Duration
	// WebTransport enables the optional QUIC datagram fast-path when the relay
	// advertises one, keeping WebSocket active for control and instant fallback.
	WebTransport bool
	// WebTransportDialAddr overrides only the UDP destination for a co-located
	// relay. The advertised URL still determines HTTP authority and TLS identity.
	WebTransportDialAddr string
	Logf                 func(format string, args ...any)
}

// PairRequest carries a direct admin pairing claim or status check over FrameControl
// so an unpaired phone can complete `rodeo pair` even when `rodeo devices enforce on`
// blocks the browser gateway.
type PairRequest struct {
	RequestID string          `json:"request_id"`
	Action    string          `json:"action"` // "claim" or "status"
	SessionID string          `json:"session_id,omitempty"`
	Body      json.RawMessage `json:"body,omitempty"`
}

type PairResponse struct {
	RequestID string          `json:"request_id"`
	Status    int             `json:"status"`
	Body      json.RawMessage `json:"body,omitempty"`
	Error     string          `json:"error,omitempty"`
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
	key       *proto.DevicePublicKey
	addr      netip.Addr
	initiator bool
	ready     bool
	epoch     uint64 // last applied key exchange
	offered   uint64 // last epoch offered, as initiator
	keyedAt   time.Time
	pending   *pq.Initiator
	offeredAt time.Time
}

// pairEnvelope carries an end-to-end encrypted and signed pairing request or
// response over FrameControl so the relay cannot read, modify, or forge it.
type pairEnvelope struct {
	RequestID  string `json:"request_id"`
	EphPub     []byte `json:"eph_pub,omitempty"`
	Ciphertext []byte `json:"ciphertext"`
	Sig        []byte `json:"sig"`
}

type pairWaiter struct {
	ch             chan PairResponse
	from           proto.Key
	targetPub      *proto.DevicePublicKey
	targetDeviceID string
	ephPub         []byte
	resKey         []byte
}

type control struct {
	Offer   *pq.Offer     `json:"offer,omitempty"`
	Reply   *pq.Reply     `json:"reply,omitempty"`
	PairReq *pairEnvelope `json:"pair_req,omitempty"`
	PairRes *pairEnvelope `json:"pair_res,omitempty"`
	Evict   bool          `json:"evict,omitempty"`
}

type Node struct {
	stats           traffic.Counters
	cfg             Config
	addr            netip.Addr
	private         *ecdh.PrivateKey
	public          proto.Key
	dev             *device.Device
	net             *netstack.Net
	bind            *relayBind
	frames          chan []byte
	untrustedFrames chan []byte
	controlFrames   chan []byte
	pairSlots       chan struct{}
	untrusted       *untrustedHub
	ctx             context.Context
	cancel          context.CancelFunc
	online          atomic.Bool
	selector        *relaySelector
	activeRelay     atomic.Value // string

	wake     chan struct{} // ends the delay before the next relay connection
	checking atomic.Bool
	// trustStale asks maintain to repeat a failed trust lookup soon.
	trustStale atomic.Bool
	linkMu     sync.Mutex
	link       *relayLink

	wtMu   sync.RWMutex
	wt     *nodeWT
	wtFast atomic.Bool

	mu          sync.Mutex
	peers       map[proto.Key]*peer
	seen        map[proto.Key]proto.Peer
	pairWaiters map[string]pairWaiter
	pairSeen    map[[32]byte]struct{}
	exposed     map[netip.Addr]map[net.Conn]struct{} // open connections to and from each peer
}

// relayLink is one attempt at a relay connection, and then the connection.
type relayLink struct {
	cancel context.CancelFunc
	heard  atomic.Int64 // messages received

	mu   sync.Mutex
	conn *websocket.Conn // set once the relay welcomed this device
}

func (l *relayLink) welcomed(conn *websocket.Conn) {
	l.mu.Lock()
	l.conn = conn
	l.mu.Unlock()
}

func (l *relayLink) current() *websocket.Conn {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.conn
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
		cfg:             cfg,
		addr:            addr,
		private:         private,
		public:          proto.Key(private.PublicKey().Bytes()),
		net:             tnet,
		frames:          make(chan []byte, 4096),
		untrustedFrames: make(chan []byte, 1024),
		controlFrames:   make(chan []byte, 256),
		pairSlots:       make(chan struct{}, 4),
		ctx:             ctx,
		cancel:          cancel,
		selector:        newRelaySelector(cfg),
		peers:           map[proto.Key]*peer{},
		seen:            map[proto.Key]proto.Peer{},
		pairWaiters:     map[string]pairWaiter{},
		pairSeen:        map[[32]byte]struct{}{},
		wake:            make(chan struct{}, 1),
		exposed:         map[netip.Addr]map[net.Conn]struct{}{},
	}
	n.untrusted = newUntrustedHub(n)
	n.activeRelay.Store(cfg.RelayURL)
	n.bind = &relayBind{send: n.sendPacket, stats: &n.stats}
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

// Dial opens a connection that ends as soon as the peer's tunnel does. The peer
// closes its side then too, so waiting for a timeout would only hide the loss.
func (n *Node) Dial(ctx context.Context, addr netip.Addr, port uint16) (net.Conn, error) {
	conn, err := n.net.DialContextTCPAddrPort(ctx, netip.AddrPortFrom(addr, port))
	if err != nil {
		return nil, err
	}
	return &dialedConn{Conn: conn, untrack: n.trackConn(conn)}, nil
}

type dialedConn struct {
	net.Conn
	untrack func()
}

func (c *dialedConn) Close() error {
	c.untrack()
	return c.Conn.Close()
}

func (n *Node) Listen(port uint16) (net.Listener, error) {
	return n.net.ListenTCPAddrPort(netip.AddrPortFrom(n.addr, port))
}

// Connected reports whether the relay connection is up.
func (n *Node) Connected() bool { return n.online.Load() }

// ActiveRelay reports the relay URL currently in use.
func (n *Node) ActiveRelay() string {
	v, _ := n.activeRelay.Load().(string)
	return v
}

// WebTransportActive reports whether the verified datagram path is available.
func (n *Node) WebTransportActive() bool { return n.wtFast.Load() }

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
				go func() {
					defer func() { <-slots }()
					untrack := n.trackConn(peer)
					defer untrack()
					n.proxy(peer, target)
				}()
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
	type halfCloser interface{ CloseWrite() error }
	halfClose := func(c net.Conn) {
		if hc, ok := c.(halfCloser); ok {
			_ = hc.CloseWrite()
		}
	}
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(local, peer)
		halfClose(local)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(peer, local)
		halfClose(peer)
		done <- struct{}{}
	}()
	<-done
	_ = peer.SetDeadline(time.Now().Add(15 * time.Second))
	_ = local.SetDeadline(time.Now().Add(15 * time.Second))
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

func (n *Node) trackConn(conn net.Conn) func() {
	var addr netip.Addr
	if ta, ok := conn.RemoteAddr().(*net.TCPAddr); ok {
		addr, _ = netip.AddrFromSlice(ta.IP)
		addr = addr.Unmap()
	} else if ap, err := netip.ParseAddrPort(conn.RemoteAddr().String()); err == nil {
		addr = ap.Addr().Unmap()
	}
	if !addr.IsValid() {
		return func() {}
	}
	n.mu.Lock()
	set := n.exposed[addr]
	if set == nil {
		set = make(map[net.Conn]struct{})
		n.exposed[addr] = set
	}
	set[conn] = struct{}{}
	n.mu.Unlock()
	return func() {
		n.mu.Lock()
		if cur := n.exposed[addr]; cur != nil {
			delete(cur, conn)
			if len(cur) == 0 {
				delete(n.exposed, addr)
			}
		}
		n.mu.Unlock()
	}
}

func (n *Node) Close() {
	n.cancel()
	if n.untrusted != nil {
		n.untrusted.closeAll()
	}
	n.dev.Close()
}

func (n *Node) sign(message []byte) []byte {
	if n.cfg.Sign != nil {
		return n.cfg.Sign(message)
	}
	return ed25519.Sign(n.cfg.DeviceKey, message)
}

// enqueue sends a frame to the relay, dropping it while disconnected or busy.
func (n *Node) enqueue(frame []byte) {
	select {
	case n.frames <- frame:
	default:
		n.stats.SocketDrops.Add(1)
	}
}

func jitteredBackoff(d time.Duration) time.Duration {
	// Spread reconnects across [0.75d, 1.25d] to avoid thundering-herd spikes after relay deploys.
	factor := 0.75 + mrand.Float64()*0.5
	return time.Duration(float64(d) * factor)
}

var errAccessTokenExpired = errors.New("access token expired")

// Wake starts the next relay connection now if the node is waiting to retry.
func (n *Node) Wake() {
	select {
	case n.wake <- struct{}{}:
	default:
	}
}

// Reconnect replaces the relay connection. Call it when the network changed,
// since connections made over the previous one can hang instead of failing.
func (n *Node) Reconnect() {
	n.linkMu.Lock()
	link := n.link
	n.linkMu.Unlock()
	n.Wake()
	if link != nil {
		link.cancel()
	}
}

// Check replaces the relay connection unless it proves to be alive. Call it
// after a suspension, when a dead connection would otherwise go unnoticed until
// the next keepalive. It returns immediately.
func (n *Node) Check() {
	n.linkMu.Lock()
	link := n.link
	n.linkMu.Unlock()
	if link == nil {
		n.Wake()
		return
	}
	if !n.checking.CompareAndSwap(false, true) {
		return
	}
	// Datagrams can't be checked from here. Use the WebSocket until a new
	// datagram path has been verified.
	n.resetWT()
	go func() {
		defer n.checking.Store(false)
		ctx, cancel := context.WithTimeout(n.ctx, checkTimeout)
		defer cancel()
		heard := link.heard.Load()
		if conn := link.current(); conn != nil {
			if conn.Ping(ctx) == nil {
				return
			}
		} else {
			<-ctx.Done() // let a connection attempt finish
			if link.current() != nil {
				return
			}
		}
		// A busy connection can delay the answer, but it still receives.
		if link.heard.Load() != heard {
			return
		}
		n.linkMu.Lock()
		same := n.link == link
		n.linkMu.Unlock()
		if same {
			n.cfg.Logf("mesh: relay connection did not answer, replacing it")
			n.Wake()
			link.cancel()
		}
	}()
}

// run keeps one relay connection open, reconnecting with backoff and failing over
// across healthy relays when dynamic relay discovery is configured.
func (n *Node) run() {
	wait := time.Second
	for n.ctx.Err() == nil {
		began := time.Now()
		relayURL := n.selector.pick(n.ctx)
		n.activeRelay.Store(relayURL)
		err := n.session(relayURL, 30*time.Second)
		if n.ctx.Err() != nil {
			return
		}
		n.cfg.Logf("mesh: relay connection ended (%s): %v", relayURL, err)
		lasted := time.Since(began)
		if lasted > 10*time.Second {
			wait = time.Second
		}
		if lasted <= time.Minute && n.selector.isDynamic() && !errors.Is(err, errAccessTokenExpired) {
			n.selector.markFailed(relayURL)
		}
		delay := time.NewTimer(jitteredBackoff(wait))
		select {
		case <-delay.C:
			wait = min(wait*2, 30*time.Second)
		case <-n.wake:
			delay.Stop()
			wait = time.Second
			select {
			case <-time.After(minDialInterval - time.Since(began)):
			case <-n.ctx.Done():
				return
			}
		case <-n.ctx.Done():
			delay.Stop()
			return
		}
	}
}

func (n *Node) accessToken(ctx context.Context) (string, error) {
	token, err := n.cfg.AccessToken(ctx)
	if err != nil {
		return "", err
	}
	if token == "" || proto.TokenExpired(token, time.Now()) {
		return "", errAccessTokenExpired
	}
	return token, nil
}

func (n *Node) session(relayURL string, pingEvery time.Duration) error {
	ctx, cancel := context.WithCancel(n.ctx)
	defer cancel()
	link := &relayLink{cancel: cancel}
	n.linkMu.Lock()
	n.link = link
	n.linkMu.Unlock()
	defer func() {
		n.linkMu.Lock()
		n.link = nil
		n.linkMu.Unlock()
	}()
	// Wait for usable credentials before opening a relay connection.
	if _, err := n.accessToken(ctx); err != nil {
		return err
	}
	// Until the relay answers, nothing else would notice a dead network.
	handshake := time.AfterFunc(handshakeTimeout, cancel)
	defer handshake.Stop()
	conn, _, err := websocket.Dial(ctx, relayURL, &websocket.DialOptions{Subprotocols: []string{proto.Subprotocol}})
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
		Version:    proto.Version,
		DeviceID:   n.cfg.DeviceID,
		DeviceKey:  n.cfg.PublicKey,
		DeviceName: n.cfg.DeviceName,
		TunnelKey:  n.public,
		Binding:    n.sign(proto.Binding(n.cfg.DeviceID, n.public)),
		Proof:      n.sign(proto.Proof(challenge.Nonce, n.cfg.DeviceID)),
	}
	// A token can rotate or expire during dial, challenge or signing. Bound
	// the second lookup so we never park an open handshake awaiting refresh.
	authCtx, done := context.WithTimeout(ctx, 5*time.Second)
	hello.AccessToken, err = n.accessToken(authCtx)
	done()
	if errors.Is(err, context.DeadlineExceeded) {
		return errAccessTokenExpired
	}
	if err != nil {
		return err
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
	if !handshake.Stop() {
		return errors.New("relay handshake timed out")
	}
	trusted, err := n.trustedKeys(ctx)
	if err != nil {
		if trusted = n.pinnedKeys(); len(trusted) == 0 {
			return err
		}
		n.trustStale.Store(true)
	}
	n.clearPeers()
	defer n.clearPeers()
	n.untrusted.mu.Lock()
	n.untrusted.relayCtx = ctx
	n.untrusted.mu.Unlock()
	n.replacePeers(welcome.Peers, trusted)
	link.welcomed(conn)
	defer n.resetWT()
	n.online.Store(true)
	defer n.online.Store(false)
	n.cfg.Logf("mesh: connected as %s with %d peers", n.addr, len(welcome.Peers))
	if n.cfg.WebTransport && welcome.WebTransport != nil && welcome.WebTransport.URL != "" && welcome.WebTransport.Token != "" {
		go n.runWebTransport(ctx, *welcome.WebTransport)
	}

	go n.keepAlive(ctx, cancel, conn, hello.AccessToken, pingEvery)
	go n.write(ctx, cancel, conn)
	for {
		kind, data, err := conn.Read(ctx)
		if err != nil {
			return err
		}
		link.heard.Add(1)
		if kind == websocket.MessageText {
			var event proto.Event
			if json.Unmarshal(data, &event) != nil || event.Peer == nil {
				continue
			}
			switch event.Type {
			case "join":
				n.recordSeen(*event.Peer)
				// Looking up account keys blocks every peer's traffic and can fail.
				pins := n.pinnedKeys()
				if pin, ok := pins[event.Peer.DeviceID]; ok && pin == event.Peer.DeviceKey {
					n.addPeer(*event.Peer, pins)
					continue
				}
				if n.cfg.DeviceKeys != nil {
					refreshed, rerr := n.trustedKeys(ctx)
					if rerr != nil {
						// Ending the session would disconnect every other device.
						// Unknown devices stay out until a lookup succeeds.
						n.cfg.Logf("mesh: looking up device keys: %v", rerr)
						n.trustStale.Store(true)
						if trusted == nil {
							continue // nil admits everyone
						}
					} else if refreshed != nil {
						trusted = refreshed
						n.evictUntrusted(trusted)
					}
				}
				n.addPeer(*event.Peer, trusted)
			case "leave":
				n.removeSeen(event.Peer.TunnelKey)
				n.removePeer(event.Peer.TunnelKey)
				n.untrusted.closeForPeer(event.Peer.TunnelKey)
			}
			continue
		}
		frame, from, payload, err := proto.DecodeFrame(data)
		if err != nil {
			continue
		}
		switch frame {
		case proto.FramePacket:
			n.bind.deliver(from, payload, time.Millisecond)
		case proto.FrameControl:
			n.handleControl(from, payload)
		case proto.FrameUntrusted:
			n.untrusted.handleFrame(from, payload)
		}
	}
}

// Keep relay health checks and credential refresh off the packet writer.
// A slow token provider must not stall control frames or tunnel traffic.
func (n *Node) keepAlive(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn, lastToken string, interval time.Duration) {
	ping := time.NewTicker(interval)
	defer ping.Stop()
	defer cancel()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ping.C:
		}
		check, done := context.WithTimeout(ctx, writeTimeout)
		err := conn.Ping(check)
		done()
		if err != nil {
			return
		}
		actx, adone := context.WithTimeout(ctx, 5*time.Second)
		tok, err := n.accessToken(actx)
		adone()
		if err != nil || tok == lastToken {
			continue
		}
		wctx, done := context.WithTimeout(ctx, writeTimeout)
		err = wsjson.Write(wctx, conn, proto.Auth{Type: "auth", AccessToken: tok})
		done()
		if err != nil {
			return
		}
		lastToken = tok
	}
}

func (n *Node) write(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn) {
	for {
		// Prioritize PQ key-exchange FrameControl messages ahead of bulk tunnel packets.
		select {
		case ctrl := <-n.controlFrames:
			wctx, done := context.WithTimeout(ctx, writeTimeout)
			err := conn.Write(wctx, websocket.MessageBinary, ctrl)
			done()
			if err != nil {
				cancel()
				return
			}
			continue
		default:
		}
		select {
		case ctrl := <-n.controlFrames:
			wctx, done := context.WithTimeout(ctx, writeTimeout)
			err := conn.Write(wctx, websocket.MessageBinary, ctrl)
			done()
			if err != nil {
				cancel()
				return
			}
		case frame := <-n.untrustedFrames:
			wctx, done := context.WithTimeout(ctx, writeTimeout)
			err := conn.Write(wctx, websocket.MessageBinary, frame)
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

func (n *Node) pinnedKeys() map[string]string {
	if n.cfg.PinnedKeys == nil {
		return nil
	}
	return n.cfg.PinnedKeys()
}

func (n *Node) clearPeers() {
	n.mu.Lock()
	clear(n.seen)
	for key := range n.peers {
		n.dropLocked(key)
	}
	n.mu.Unlock()
	n.untrusted.closeAll()
}

func (n *Node) recordSeen(info proto.Peer) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for old, p := range n.seen {
		if old == info.TunnelKey || p.DeviceID == info.DeviceID {
			delete(n.seen, old)
		}
	}
	n.seen[info.TunnelKey] = info
}

func (n *Node) removeSeen(key proto.Key) {
	n.mu.Lock()
	defer n.mu.Unlock()
	delete(n.seen, key)
}

func (n *Node) replacePeers(list []proto.Peer, trusted map[string]string) {
	keep := map[proto.Key]bool{}
	for _, p := range list {
		keep[p.TunnelKey] = true
	}
	n.mu.Lock()
	clear(n.seen)
	for _, p := range list {
		n.seen[p.TunnelKey] = p
	}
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

// RefreshTrust re-evaluates DeviceKeys immediately, evicting revoked peers and
// admitting any currently connected relay peers that are now trusted.
func (n *Node) RefreshTrust(ctx context.Context) error {
	if n.cfg.DeviceKeys == nil {
		return nil
	}
	trusted, err := n.trustedKeys(ctx)
	if err != nil {
		// Pinned devices don't depend on the account directory. Never evict
		// on this partial list.
		if trusted = n.pinnedKeys(); len(trusted) == 0 {
			return err
		}
	} else if trusted != nil {
		n.evictUntrusted(trusted)
	}
	n.mu.Lock()
	var candidates []proto.Peer
	for key, info := range n.seen {
		if _, exists := n.peers[key]; !exists {
			candidates = append(candidates, info)
		}
	}
	n.mu.Unlock()
	for _, info := range candidates {
		n.admitPeer(info, trusted, true)
	}
	return err
}

// addPeer accepts a peer that just joined, replacing what was known about it.
func (n *Node) addPeer(info proto.Peer, trusted map[string]string) {
	n.admitPeer(info, trusted, false)
}

// admitPeer accepts a peer only if its own device key signed its tunnel key.
func (n *Node) admitPeer(info proto.Peer, trusted map[string]string, onlyMissing bool) {
	key, err := proto.ParseDevicePublicKey(info.DeviceKey)
	if err != nil {
		n.cfg.Logf("mesh: ignoring %s: %v", info.DeviceID, err)
		return
	}
	if trusted != nil && trusted[info.DeviceID] != info.DeviceKey {
		n.cfg.Logf("mesh: ignoring %s: device key is not trusted", info.DeviceID)
		return
	}
	if !key.Verify(proto.Binding(info.DeviceID, info.TunnelKey), info.Binding) {
		n.cfg.Logf("mesh: ignoring %s: tunnel key is not signed by its device", info.DeviceID)
		return
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if onlyMissing {
		// The relay reader may have added or removed it in the meantime. A
		// second copy would discard a key the other side keeps using.
		_, present := n.seen[info.TunnelKey]
		if n.peers[info.TunnelKey] != nil || !present {
			return
		}
	}
	// A peer joining the relay (even with the same tunnel key after a half-open
	// disconnect) starts a fresh epoch, so reset any cached state for that device.
	for old, p := range n.peers {
		if old == info.TunnelKey || p.info.DeviceID == info.DeviceID {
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
	if p.ready && n.ctx.Err() == nil {
		n.dev.IpcSet("public_key=" + hex.EncodeToString(key[:]) + "\nremove=true\n")
	}
	if conns := n.exposed[p.addr]; len(conns) > 0 {
		delete(n.exposed, p.addr)
		for conn := range conns {
			_ = conn.Close()
		}
	}
}

func (n *Node) sendControl(to proto.Key, msg control) {
	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	frame := proto.EncodeFrame(proto.FrameControl, to, data)
	select {
	case n.controlFrames <- frame:
	default:
		// Evict oldest stale control frame so the newest PQ-PSK Offer/Reply is never dropped.
		select {
		case <-n.controlFrames:
		default:
		}
		select {
		case n.controlFrames <- frame:
		default:
		}
	}
}

// Include both signed tunnel bindings in the identities used by the exchange.
func (n *Node) exchangeIDs(p *peer) (string, string) {
	return n.cfg.DeviceID + ":" + n.public.String(), p.info.DeviceID + ":" + p.info.TunnelKey.String()
}

func (n *Node) offerLocked(p *peer) {
	nowEpoch := uint64(max(1, time.Now().UnixMilli()))
	epoch := max(max(p.epoch, p.offered)+1, nowEpoch)
	self, other := n.exchangeIDs(p)
	init, offer, err := pq.Start(self, other, epoch, n.sign)
	if err != nil {
		n.cfg.Logf("mesh: key exchange with %s: %v", p.info.DeviceID, err)
		return
	}
	p.pending, p.offered, p.offeredAt = init, epoch, time.Now()
	n.sendControl(p.info.TunnelKey, control{Offer: &offer})
}

func keyFingerprint(publicKey string) string {
	sum := sha256.Sum256([]byte(publicKey))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func (n *Node) seenPeerByDeviceID(deviceID string) (proto.Peer, bool) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for _, info := range n.seen {
		if info.DeviceID == deviceID {
			return info, true
		}
	}
	return proto.Peer{}, false
}

func pairDeriveKeys(sharedSecret, ephPub, targetTunnel []byte, fromID, toID, requestID string) (reqKey, resKey []byte, err error) {
	h := sha256.New()
	h.Write(ephPub)
	h.Write(targetTunnel)
	h.Write([]byte(fromID))
	h.Write([]byte{0})
	h.Write([]byte(toID))
	h.Write([]byte{0})
	h.Write([]byte(requestID))
	salt := h.Sum(nil)
	reqKey, err = hkdf.Key(sha256.New, sharedSecret, salt, "rodeo-mesh/v1 pair req", 32)
	if err != nil {
		return nil, nil, err
	}
	resKey, err = hkdf.Key(sha256.New, sharedSecret, salt, "rodeo-mesh/v1 pair res", 32)
	if err != nil {
		return nil, nil, err
	}
	return reqKey, resKey, nil
}

func pairTranscript(domain, requestID, fromID, toID string, ephPub, payload []byte) []byte {
	h := sha256.New()
	h.Write([]byte(domain))
	h.Write([]byte{0})
	h.Write([]byte(requestID))
	h.Write([]byte{0})
	h.Write([]byte(fromID))
	h.Write([]byte{0})
	h.Write([]byte(toID))
	h.Write([]byte{0})
	h.Write(ephPub)
	h.Write(payload)
	return h.Sum(nil)
}

func pairSeal(key, plaintext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	var nonce [12]byte
	return aead.Seal(nil, nonce[:], plaintext, aad), nil
}

func pairOpen(key, ciphertext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	var nonce [12]byte
	return aead.Open(nil, nonce[:], ciphertext, aad)
}

// PairExchange sends a bounded pairing claim or status request to targetDeviceID
// over FrameControl, verifying the target peer's signed tunnel binding (and optional
// QR key fingerprint) before transmitting.
func (n *Node) PairExchange(ctx context.Context, targetDeviceID, expectedFingerprint string, req PairRequest) (PairResponse, error) {
	if targetDeviceID == "" {
		return PairResponse{}, errors.New("target device ID is required")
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
			return PairResponse{}, errors.New("Mac is not reachable on the Rodeo relay; make sure Rodeo is running and connected")
		case <-time.After(25 * time.Millisecond):
		}
	}
	pub, err := proto.ParseDevicePublicKey(target.DeviceKey)
	if err != nil || !pub.Verify(proto.Binding(target.DeviceID, target.TunnelKey), target.Binding) {
		return PairResponse{}, errors.New("target Mac tunnel binding verification failed")
	}
	if expectedFingerprint != "" && keyFingerprint(target.DeviceKey) != expectedFingerprint {
		return PairResponse{}, errors.New("Mac public key does not match the scanned QR fingerprint")
	}
	targetX25519, err := ecdh.X25519().NewPublicKey(target.TunnelKey[:])
	if err != nil {
		return PairResponse{}, errors.New("invalid target Mac tunnel key")
	}
	ephPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return PairResponse{}, err
	}
	ephPub := ephPriv.PublicKey().Bytes()
	shared, err := ephPriv.ECDH(targetX25519)
	if err != nil {
		return PairResponse{}, err
	}
	var idBytes [16]byte
	_, _ = rand.Read(idBytes[:])
	req.RequestID = hex.EncodeToString(idBytes[:])
	reqKey, resKey, err := pairDeriveKeys(shared, ephPub, target.TunnelKey[:], n.cfg.DeviceID, target.DeviceID, req.RequestID)
	if err != nil {
		return PairResponse{}, err
	}
	plain, err := json.Marshal(req)
	if err != nil {
		return PairResponse{}, err
	}
	reqAAD := pairTranscript("rodeo-mesh/v1 pair req aad", req.RequestID, n.cfg.DeviceID, target.DeviceID, ephPub, nil)
	ct, err := pairSeal(reqKey, plain, reqAAD)
	if err != nil {
		return PairResponse{}, err
	}
	sig := n.sign(pairTranscript("rodeo-mesh/v1 pair req", req.RequestID, n.cfg.DeviceID, target.DeviceID, ephPub, ct))
	ch := make(chan PairResponse, 1)
	n.mu.Lock()
	n.pairWaiters[req.RequestID] = pairWaiter{
		ch:             ch,
		from:           target.TunnelKey,
		targetPub:      pub,
		targetDeviceID: target.DeviceID,
		ephPub:         ephPub,
		resKey:         resKey,
	}
	n.mu.Unlock()
	defer func() {
		n.mu.Lock()
		delete(n.pairWaiters, req.RequestID)
		n.mu.Unlock()
	}()
	n.sendControl(target.TunnelKey, control{PairReq: &pairEnvelope{
		RequestID:  req.RequestID,
		EphPub:     ephPub,
		Ciphertext: ct,
		Sig:        sig,
	}})
	select {
	case res := <-ch:
		return res, nil
	case <-ctx.Done():
		return PairResponse{}, errors.New("the Mac did not answer the pairing request; try again")
	}
}

// firstPairRequest reports whether a request is new. Each one derives a single
// response key, so answering a replay would encrypt two messages with it.
func (n *Node) firstPairRequest(deviceID string, env pairEnvelope) bool {
	h := sha256.New()
	h.Write(env.EphPub)
	h.Write([]byte(deviceID))
	h.Write([]byte{0})
	h.Write([]byte(env.RequestID))
	id := [32]byte(h.Sum(nil))
	n.mu.Lock()
	defer n.mu.Unlock()
	if _, seen := n.pairSeen[id]; seen || len(n.pairSeen) >= maxPairRequests {
		return false
	}
	n.pairSeen[id] = struct{}{}
	return true
}

func (n *Node) handleControl(from proto.Key, payload []byte) {
	if len(payload) > 16<<10 {
		return
	}
	var msg control
	if json.Unmarshal(payload, &msg) != nil {
		return
	}
	if msg.PairRes != nil && msg.PairRes.RequestID != "" {
		n.mu.Lock()
		w, ok := n.pairWaiters[msg.PairRes.RequestID]
		n.mu.Unlock()
		if !ok || w.from != from {
			return
		}
		resSigMsg := pairTranscript("rodeo-mesh/v1 pair res", msg.PairRes.RequestID, w.targetDeviceID, n.cfg.DeviceID, w.ephPub, msg.PairRes.Ciphertext)
		if !w.targetPub.Verify(resSigMsg, msg.PairRes.Sig) {
			return
		}
		resAAD := pairTranscript("rodeo-mesh/v1 pair res aad", msg.PairRes.RequestID, w.targetDeviceID, n.cfg.DeviceID, w.ephPub, nil)
		plain, err := pairOpen(w.resKey, msg.PairRes.Ciphertext, resAAD)
		if err != nil {
			return
		}
		var res PairResponse
		if json.Unmarshal(plain, &res) != nil || res.RequestID != msg.PairRes.RequestID {
			return
		}
		select {
		case w.ch <- res:
		default:
		}
		return
	}
	if msg.PairReq != nil {
		env := *msg.PairReq
		if n.cfg.PairHandler == nil || env.RequestID == "" || len(env.EphPub) != 32 || len(env.Ciphertext) == 0 || len(env.Sig) == 0 {
			return
		}
		n.mu.Lock()
		sender, seen := n.seen[from]
		n.mu.Unlock()
		if !seen {
			return
		}
		pub, err := proto.ParseDevicePublicKey(sender.DeviceKey)
		if err != nil || !pub.Verify(proto.Binding(sender.DeviceID, sender.TunnelKey), sender.Binding) {
			return
		}
		reqSigMsg := pairTranscript("rodeo-mesh/v1 pair req", env.RequestID, sender.DeviceID, n.cfg.DeviceID, env.EphPub, env.Ciphertext)
		if !pub.Verify(reqSigMsg, env.Sig) {
			return
		}
		ephPub, err := ecdh.X25519().NewPublicKey(env.EphPub)
		if err != nil {
			return
		}
		shared, err := n.private.ECDH(ephPub)
		if err != nil {
			return
		}
		reqKey, resKey, err := pairDeriveKeys(shared, env.EphPub, n.public[:], sender.DeviceID, n.cfg.DeviceID, env.RequestID)
		if err != nil {
			return
		}
		reqAAD := pairTranscript("rodeo-mesh/v1 pair req aad", env.RequestID, sender.DeviceID, n.cfg.DeviceID, env.EphPub, nil)
		plain, err := pairOpen(reqKey, env.Ciphertext, reqAAD)
		if err != nil {
			return
		}
		var req PairRequest
		if json.Unmarshal(plain, &req) != nil || req.RequestID != env.RequestID || (req.Action != "claim" && req.Action != "status") {
			return
		}
		select {
		case n.pairSlots <- struct{}{}:
			if !n.firstPairRequest(sender.DeviceID, env) {
				<-n.pairSlots
				return
			}
			go func() {
				defer func() { <-n.pairSlots }()
				pctx, cancel := context.WithTimeout(n.ctx, 5*time.Second)
				defer cancel()
				res := n.cfg.PairHandler(pctx, req)
				res.RequestID = req.RequestID
				resPlain, err := json.Marshal(res)
				if err != nil {
					return
				}
				resAAD := pairTranscript("rodeo-mesh/v1 pair res aad", req.RequestID, n.cfg.DeviceID, sender.DeviceID, env.EphPub, nil)
				resCT, err := pairSeal(resKey, resPlain, resAAD)
				if err != nil {
					return
				}
				resSig := n.sign(pairTranscript("rodeo-mesh/v1 pair res", req.RequestID, n.cfg.DeviceID, sender.DeviceID, env.EphPub, resCT))
				n.sendControl(from, control{PairRes: &pairEnvelope{
					RequestID:  req.RequestID,
					Ciphertext: resCT,
					Sig:        resSig,
				}})
			}()
		default:
		}
		return
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	p := n.peers[from]
	if p == nil {
		return
	}
	if msg.Evict {
		if p.ready && n.ctx.Err() == nil {
			n.dev.IpcSet("public_key=" + hex.EncodeToString(from[:]) + "\nremove=true\n")
		}
		p.ready, p.pending = false, nil
		if conns := n.exposed[p.addr]; len(conns) > 0 {
			delete(n.exposed, p.addr)
			for conn := range conns {
				_ = conn.Close()
			}
		}
		return
	}
	switch {
	case msg.Offer != nil && !p.initiator && msg.Offer.Epoch > p.epoch:
		self, other := n.exchangeIDs(p)
		reply, key, err := pq.Respond(self, other, *msg.Offer, p.key.Verify, n.sign)
		if err != nil {
			n.cfg.Logf("mesh: rejected key offer from %s: %v", p.info.DeviceID, err)
			return
		}
		n.sendControl(from, control{Reply: &reply})
		n.applyLocked(p, msg.Offer.Epoch, key)
	case msg.Reply != nil && p.initiator && p.pending != nil && msg.Reply.Epoch == p.pending.Epoch():
		key, err := p.pending.Finish(*msg.Reply, p.key.Verify)
		if err != nil {
			n.cfg.Logf("mesh: rejected key reply from %s: %v", p.info.DeviceID, err)
			return
		}
		p.pending = nil
		n.applyLocked(p, msg.Reply.Epoch, key)
	}
}

// applyLocked installs a new pre-shared key. The first one also adds the peer,
// so no tunnel traffic ever flows without a quantum-resistant key.
func (n *Node) applyLocked(p *peer, epoch uint64, key [32]byte) {
	if n.ctx.Err() != nil {
		return
	}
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

func (n *Node) evictUntrusted(trusted map[string]string) {
	if trusted == nil {
		return
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	for key, p := range n.peers {
		if trusted[p.info.DeviceID] != p.info.DeviceKey {
			n.cfg.Logf("mesh: evicting revoked or rotated peer %s", p.info.DeviceID)
			n.dropLocked(key)
			n.sendControl(key, control{Evict: true})
		}
	}
}

// maintain retries lost offers, rechecks trusted device keys, and rotates keys on schedule.
func (n *Node) maintain() {
	ticker := time.NewTicker(min(n.cfg.RotateEvery/2, time.Second))
	defer ticker.Stop()
	lastTrustCheck := time.Now()
	for {
		select {
		case <-ticker.C:
		case <-n.ctx.Done():
			return
		}
		n.mu.Lock()
		rotateEvery := n.cfg.RotateEvery
		trustInterval := n.cfg.TrustCheckEvery
		n.mu.Unlock()
		if trustInterval <= 0 {
			trustInterval = max(rotateEvery, time.Second)
		}
		if n.trustStale.Load() {
			trustInterval = min(trustInterval, trustRetryEvery)
		}
		if n.cfg.DeviceKeys != nil && time.Since(lastTrustCheck) >= trustInterval {
			lastTrustCheck = time.Now()
			n.trustStale.Store(false)
			tctx, cancel := context.WithTimeout(n.ctx, 5*time.Second)
			if n.RefreshTrust(tctx) != nil {
				n.trustStale.Store(true)
			}
			cancel()
		}
		n.mu.Lock()
		rotateEvery = n.cfg.RotateEvery
		for _, p := range n.peers {
			if !p.initiator || (p.pending != nil && time.Since(p.offeredAt) < offerTimeout) {
				continue
			}
			if !p.ready || time.Since(p.keyedAt) >= rotateEvery {
				n.offerLocked(p)
			}
		}
		n.mu.Unlock()
	}
}
