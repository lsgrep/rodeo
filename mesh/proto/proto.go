// Package proto defines what devices and the relay say to each other.
//
// A device opens one WebSocket to the relay. Text messages carry JSON
// coordination (challenge, hello, peer lists). Binary messages are frames:
// one type byte, the 32-byte tunnel key of the other peer, then the payload.
// The relay rewrites the key from destination to source when it forwards.
package proto

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"time"
)

const (
	// Version 2 binds the rotating key exchange to both tunnel keys.
	Version = 2
	// Path and subprotocol of the relay endpoint.
	Path             = "/v1/mesh"
	WebTransportPath = "/v1/mesh/wt"
	Subprotocol      = "rodeo-mesh.v2"
)

const (
	FramePacket       byte = 1 // an encrypted tunnel packet
	FrameControl      byte = 2 // a peer-to-peer control message, such as a key exchange
	FrameProbe        byte = 3 // a relay-echoed datagram reachability and liveness probe
	FrameProbeConfirm byte = 4 // echo only, wait for FrameProbeAck before routing
	FrameProbeAck     byte = 5 // first eight bytes of an echoed FrameProbeConfirm
	FrameUntrusted    byte = 6 // an untrusted carrier stream frame (public web assets & E2E envelopes)
)

// Key is a device's current tunnel public key. It rotates; the device key does not.
type Key [32]byte

func (k Key) String() string { return base64.StdEncoding.EncodeToString(k[:]) }

func (k Key) MarshalText() ([]byte, error) { return []byte(k.String()), nil }

func (k *Key) UnmarshalText(text []byte) error {
	raw, err := base64.StdEncoding.DecodeString(string(text))
	if err != nil || len(raw) != len(k) {
		return fmt.Errorf("invalid tunnel key")
	}
	copy(k[:], raw)
	return nil
}

func EncodeFrame(kind byte, peer Key, payload []byte) []byte {
	frame := make([]byte, 1+len(peer)+len(payload))
	frame[0] = kind
	copy(frame[1:], peer[:])
	copy(frame[1+len(peer):], payload)
	return frame
}

func DecodeFrame(frame []byte) (kind byte, peer Key, payload []byte, err error) {
	if len(frame) < 1+len(peer) {
		return 0, peer, nil, errors.New("short frame")
	}
	copy(peer[:], frame[1:])
	return frame[0], peer, frame[1+len(peer):], nil
}

// Binding is what a device signs to vouch for its tunnel key. Peers check it
// against the device key in the account, so the relay cannot inject keys.
func Binding(deviceID string, tunnel Key) []byte {
	return append([]byte("rodeo-mesh/v1 binding\x00"+deviceID+"\x00"), tunnel[:]...)
}

// Proof is what a device signs to show the relay it holds its key right now.
func Proof(nonce []byte, deviceID string) []byte {
	return append([]byte("rodeo-mesh/v1 proof\x00"+deviceID+"\x00"), nonce...)
}

// Challenge is the relay's first message.
type Challenge struct {
	Type  string `json:"type"` // "challenge"
	Nonce []byte `json:"nonce"`
}

// Hello is the device's answer to the challenge.
type Hello struct {
	Version     int    `json:"version"`
	DeviceID    string `json:"device_id"`
	DeviceKey   string `json:"device_key,omitempty"`  // optional for mobile/client peers not listed in public.devices
	DeviceName  string `json:"device_name,omitempty"` // display name for mobile/client peers
	AccessToken string `json:"access_token"`
	TunnelKey   Key    `json:"tunnel_key"`
	Binding     []byte `json:"binding"` // signature over Binding(DeviceID, TunnelKey)
	Proof       []byte `json:"proof"`   // signature over Proof(nonce, DeviceID)
}

// Auth refreshes a connected device's access token without tearing down the tunnel.
type Auth struct {
	Type        string `json:"type"` // "auth"
	AccessToken string `json:"access_token"`
}

// Peer describes another device of the same account.
type Peer struct {
	DeviceID  string `json:"device_id"`
	Name      string `json:"name"`
	DeviceKey string `json:"device_key"` // "ed25519:…"
	TunnelKey Key    `json:"tunnel_key"`
	Binding   []byte `json:"binding"`
}

// WebTransport describes an optional QUIC datagram endpoint for an active session.
type WebTransport struct {
	URL        string `json:"url"`
	CertSHA256 []byte `json:"cert_sha256,omitempty"`
	Token      string `json:"token"`
	ProbeAck   bool   `json:"probe_ack,omitempty"`
}

// Event is a relay message after the handshake: "welcome", "join", "leave" or "error".
type Event struct {
	Type         string        `json:"type"`
	Peers        []Peer        `json:"peers,omitempty"`
	Peer         *Peer         `json:"peer,omitempty"`
	Message      string        `json:"message,omitempty"`
	WebTransport *WebTransport `json:"webtransport,omitempty"`
}

// OverlayPrefix holds every device's overlay address: fd52:6f64:656f::/48.
var OverlayPrefix = netip.MustParsePrefix("fd52:6f64:656f::/48")

// OverlayAddr derives a stable overlay address from the device ID.
func OverlayAddr(deviceID string) netip.Addr {
	sum := sha256.Sum256([]byte(deviceID))
	addr := OverlayPrefix.Addr().As16()
	copy(addr[6:], sum[:10])
	return netip.AddrFrom16(addr)
}

// FormatDeviceKey encodes an Ed25519 public key as "ed25519:<b64(32B)>".
func FormatDeviceKey(pub ed25519.PublicKey) string {
	return AlgEd25519 + ":" + base64.StdEncoding.EncodeToString(pub)
}

// ParseDeviceKey reads a canonical Ed25519 algorithm-tagged device public key.
func ParseDeviceKey(s string) (ed25519.PublicKey, error) {
	encoded, ok := strings.CutPrefix(s, "ed25519:")
	if !ok {
		return nil, fmt.Errorf("unsupported device key type in %q", s)
	}
	return parseEd25519Raw(encoded)
}

// TokenExpiry extracts the Unix "exp" claim from a standard 3-segment JWT.
// Non-JWT or claimless tokens (such as synthetic test tokens) return ok == false.
func TokenExpiry(token string) (time.Time, bool) {
	first := strings.IndexByte(token, '.')
	if first <= 0 {
		return time.Time{}, false
	}
	rest := token[first+1:]
	second := strings.IndexByte(rest, '.')
	if second <= 0 || second == len(rest)-1 || strings.IndexByte(rest[second+1:], '.') >= 0 {
		return time.Time{}, false
	}
	payload, err := base64.RawURLEncoding.DecodeString(rest[:second])
	if err != nil {
		return time.Time{}, false
	}
	var claims struct {
		Exp *int64 `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil || claims.Exp == nil || *claims.Exp <= 0 {
		return time.Time{}, false
	}
	return time.Unix(*claims.Exp, 0), true
}

// TokenExpired reports whether token is a JWT whose "exp" timestamp is at or before now.
func TokenExpired(token string, now time.Time) bool {
	exp, ok := TokenExpiry(token)
	return ok && !exp.After(now)
}
