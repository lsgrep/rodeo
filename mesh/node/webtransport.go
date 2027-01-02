package node

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
	"github.com/lsgrep/rodeo/mesh/traffic"
	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"
)

const (
	// WireGuard transport packets add 16 header bytes + 16 AEAD tag bytes to the
	// inner IPv6 MTU (1280), so full-MTU relay frames are 1 + 32 + 1312 = 1345 bytes.
	maxTunnelPayload   = mtu + 32
	shortProbePayload  = 32
	wtInitialPacketMTU = 1400
)

var (
	wtProbeWait     = 1500 * time.Millisecond
	wtProbeRetry    = 50 * time.Millisecond
	wtProbeInterval = 4 * time.Second
	wtStallTimeout  = 12 * time.Second
)

type nodeWT struct {
	sess   *webtransport.Session
	queue  *traffic.Queue
	ready  atomic.Bool
	closed chan struct{}
	once   sync.Once
}

func newNodeWT(sess *webtransport.Session, stats *traffic.Counters) *nodeWT {
	return &nodeWT{
		sess:   sess,
		queue:  traffic.NewQueue(stats),
		closed: make(chan struct{}),
	}
}

func (w *nodeWT) enqueue(frame []byte) bool {
	if !w.ready.Load() {
		return false
	}
	return w.queue.Try(frame, w.closed)
}

func (w *nodeWT) close(reason string) {
	w.once.Do(func() {
		w.ready.Store(false)
		close(w.closed)
		w.sess.CloseWithError(0, reason)
	})
}

// sendPacket prefers the verified WebTransport datagram fast-path for tunnel
// packets and falls back immediately to the open WebSocket when unavailable.
func (n *Node) sendPacket(frame []byte) {
	if wt := n.activeWT(); wt != nil && wt.enqueue(frame) {
		return
	}
	n.enqueue(frame)
}

func (n *Node) attachWT(w *nodeWT) {
	n.wtMu.Lock()
	prev := n.wt
	n.wt = w
	n.wtFast.Store(false)
	n.wtMu.Unlock()
	if prev != nil && prev != w {
		go prev.close("replaced")
	}
}

func (n *Node) markWTReady(w *nodeWT) {
	n.wtMu.Lock()
	if n.wt == w {
		w.ready.Store(true)
		n.wtFast.Store(true)
	}
	n.wtMu.Unlock()
}

func (n *Node) clearWT(w *nodeWT) {
	n.wtMu.Lock()
	if n.wt == w {
		n.wt = nil
		n.wtFast.Store(false)
	}
	n.wtMu.Unlock()
	w.close("closed")
}

func (n *Node) resetWT() {
	n.wtMu.Lock()
	prev := n.wt
	n.wt = nil
	n.wtFast.Store(false)
	n.wtMu.Unlock()
	if prev != nil {
		prev.close("session ended")
	}
}

func (n *Node) activeWT() *nodeWT {
	if !n.wtFast.Load() {
		return nil
	}
	n.wtMu.RLock()
	w := n.wt
	n.wtMu.RUnlock()
	if w == nil || !w.ready.Load() {
		return nil
	}
	return w
}

// runWebTransport maintains an optional QUIC datagram channel alongside the
// active WebSocket session. Failures never tear down the WebSocket tunnel.
func (n *Node) runWebTransport(ctx context.Context, info proto.WebTransport) {
	wait := 250 * time.Millisecond
	for attempt := 0; ctx.Err() == nil; attempt++ {
		initialMTU := uint16(wtInitialPacketMTU)
		if attempt%2 == 1 {
			initialMTU = 0
		}
		began := time.Now()
		err := n.webTransportSession(ctx, info, initialMTU)
		if ctx.Err() != nil {
			return
		}
		n.cfg.Logf("mesh: webtransport inactive, using websocket: %v", err)
		if time.Since(began) > 30*time.Second {
			wait = 250 * time.Millisecond
		}
		select {
		case <-time.After(jitteredBackoff(wait)):
		case <-ctx.Done():
			return
		}
		wait = min(wait*2, 15*time.Second)
	}
}

func (n *Node) dialQUICLargeBuffers(ctx context.Context, addr string, tlsCfg *tls.Config, cfg *quic.Config) (*quic.Conn, error) {
	if n.cfg.WebTransportDialAddr != "" {
		addr = n.cfg.WebTransportDialAddr
	}
	udpAddr, err := net.ResolveUDPAddr("udp", addr)
	if err != nil {
		return nil, err
	}
	network := "udp4"
	if udpAddr.IP != nil && udpAddr.IP.To4() == nil {
		network = "udp6"
	}
	udpConn, err := net.ListenUDP(network, nil)
	if err != nil {
		return nil, err
	}
	_ = udpConn.SetReadBuffer(4 << 20)
	_ = udpConn.SetWriteBuffer(4 << 20)
	qconn, err := quic.DialEarly(ctx, udpConn, udpAddr, tlsCfg, cfg)
	if err != nil {
		udpConn.Close()
		return nil, err
	}
	context.AfterFunc(qconn.Context(), func() {
		_ = udpConn.Close()
	})
	return qconn, nil
}

func (n *Node) webTransportSession(ctx context.Context, info proto.WebTransport, initialPacketSize uint16) error {
	u, err := url.Parse(info.URL)
	if err != nil {
		return err
	}
	tlsConf := &tls.Config{
		NextProtos: []string{http3.NextProtoH3},
		MinVersion: tls.VersionTLS13,
	}
	if len(info.CertSHA256) == sha256.Size {
		var expected [sha256.Size]byte
		copy(expected[:], info.CertSHA256)
		tlsConf.InsecureSkipVerify = true
		tlsConf.VerifyPeerCertificate = func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			if len(rawCerts) == 0 {
				return errors.New("missing webtransport server certificate")
			}
			sum := sha256.Sum256(rawCerts[0])
			if subtle.ConstantTimeCompare(sum[:], expected[:]) != 1 {
				return errors.New("webtransport certificate pin mismatch")
			}
			return nil
		}
	} else {
		tlsConf.ServerName = u.Hostname()
	}

	tr := &webtransport.Transport{
		ApplicationProtocols: []string{proto.Subprotocol},
		TLSClientConfig:      tlsConf,
		DialAddr:             n.dialQUICLargeBuffers,
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
			HandshakeIdleTimeout:             4 * time.Second,
			MaxIdleTimeout:                   30 * time.Second,
			KeepAlivePeriod:                  10 * time.Second,
			InitialPacketSize:                initialPacketSize,
		},
	}
	dialCtx, dialCancel := context.WithTimeout(ctx, 5*time.Second)
	_, sess, err := tr.Dial(dialCtx, info.URL, http.Header{"Authorization": {"Bearer " + info.Token}})
	dialCancel()
	defer tr.Close()
	if err != nil {
		return err
	}
	wt := newNodeWT(sess, &n.stats)
	n.attachWT(wt)
	defer n.clearWT(wt)

	sctx, scancel := context.WithCancel(ctx)
	defer scancel()

	go n.writeWT(sctx, wt)

	probeKind := proto.FrameProbe
	if info.ProbeAck {
		probeKind = proto.FrameProbeConfirm
	}
	probes := make(chan [8]byte, 8)
	readErr := make(chan error, 1)

	go func() {
		for {
			data, err := sess.ReceiveDatagram(sctx)
			if err != nil {
				readErr <- err
				return
			}
			frame, from, payload, err := proto.DecodeFrame(data)
			if err != nil {
				continue
			}
			switch frame {
			case proto.FramePacket:
				n.stats.Received.Add(1)
				n.bind.deliver(from, payload, 0)
			case probeKind:
				if from == n.public && len(payload) >= 8 {
					var echo [8]byte
					copy(echo[:], payload[:8])
					select {
					case probes <- echo:
					default:
					}
				}
			}
		}
	}()

	var nonce [8]byte
	rand.Read(nonce[:])
	if err := sendProbe(sess, n.public, probeKind, nonce); err != nil {
		return err
	}
	if err := waitProbe(sctx, sess, n.public, probeKind, nonce, probes, readErr); err != nil {
		return err
	}
	ack := func() error {
		if info.ProbeAck {
			return sess.SendDatagram(proto.EncodeFrame(proto.FrameProbeAck, n.public, nonce[:]))
		}
		return nil
	}
	if err := ack(); err != nil {
		return err
	}
	lastEcho := time.Now()
	awaitingEcho := false
	n.markWTReady(wt)
	n.cfg.Logf("mesh: webtransport datagram fast-path active")

	ticker := time.NewTicker(wtProbeInterval)
	defer ticker.Stop()
	for {
		select {
		case <-sctx.Done():
			return sctx.Err()
		case err := <-readErr:
			return err
		case got := <-probes:
			if awaitingEcho && got == nonce {
				if err := ack(); err != nil {
					return err
				}
				lastEcho = time.Now()
				awaitingEcho = false
			}
		case <-ticker.C:
			if time.Since(lastEcho) > wtStallTimeout {
				n.clearWT(wt)
				return errors.New("webtransport datagram path stalled")
			}
			awaitingEcho = true
			rand.Read(nonce[:])
			if err := sendProbe(sess, n.public, probeKind, nonce); err != nil {
				n.clearWT(wt)
				return err
			}
		}
	}
}

func (n *Node) writeWT(ctx context.Context, wt *nodeWT) {
	for {
		select {
		case frame := <-wt.queue.Out:
			err := wt.sess.SendDatagram(frame)
			if err == nil {
				n.stats.Sent.Add(1)
				continue
			}
			n.stats.SendErrors.Add(1)
			var tooLarge *quic.DatagramTooLargeError
			if errors.As(err, &tooLarge) {
				n.enqueue(frame)
				continue
			}
			n.clearWT(wt)
			n.enqueue(frame)
			for {
				select {
				case queued := <-wt.queue.Out:
					n.enqueue(queued)
				default:
					return
				}
			}
		case <-wt.closed:
			return
		case <-ctx.Done():
			return
		}
	}
}

func sendProbe(sess *webtransport.Session, self proto.Key, kind byte, nonce [8]byte) error {
	payload := make([]byte, maxTunnelPayload)
	copy(payload, nonce[:])
	err := sess.SendDatagram(proto.EncodeFrame(kind, self, payload))
	if err == nil {
		return nil
	}
	var tooLarge *quic.DatagramTooLargeError
	if errors.As(err, &tooLarge) {
		return sess.SendDatagram(proto.EncodeFrame(kind, self, payload[:shortProbePayload]))
	}
	return err
}

func waitProbe(ctx context.Context, sess *webtransport.Session, self proto.Key, kind byte, nonce [8]byte, probes <-chan [8]byte, readErr <-chan error) error {
	deadline := time.NewTimer(wtProbeWait)
	defer deadline.Stop()
	retry := time.NewTicker(wtProbeRetry)
	defer retry.Stop()
	for {
		select {
		case got := <-probes:
			if got == nonce {
				return nil
			}
		case err := <-readErr:
			return err
		case <-retry.C:
			if err := sendProbe(sess, self, kind, nonce); err != nil {
				return err
			}
		case <-deadline.C:
			return errors.New("webtransport datagram probe timed out")
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// TransportStats returns cumulative local mesh transport counters.
func (n *Node) TransportStats() traffic.Stats { return n.stats.Snapshot() }
