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
	"errors"
	"fmt"
	"net/netip"
	"strings"
)

const (
	// Version 2 binds the rotating key exchange to both tunnel keys.
	Version = 2
	// Path and subprotocol of the relay endpoint.
	Path        = "/v1/mesh"
	Subprotocol = "rodeo-mesh.v2"
)

const (
	FramePacket  byte = 1 // an encrypted tunnel packet
	FrameControl byte = 2 // a peer-to-peer control message, such as a key exchange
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
	AccessToken string `json:"access_token"`
	TunnelKey   Key    `json:"tunnel_key"`
	Binding     []byte `json:"binding"` // signature over Binding(DeviceID, TunnelKey)
	Proof       []byte `json:"proof"`   // signature over Proof(nonce, DeviceID)
}

// Peer describes another device of the same account.
type Peer struct {
	DeviceID  string `json:"device_id"`
	Name      string `json:"name"`
	DeviceKey string `json:"device_key"` // "ed25519:…"
	TunnelKey Key    `json:"tunnel_key"`
	Binding   []byte `json:"binding"`
}

// Event is a relay message after the handshake: "welcome", "join", "leave" or "error".
type Event struct {
	Type    string `json:"type"`
	Peers   []Peer `json:"peers,omitempty"`
	Peer    *Peer  `json:"peer,omitempty"`
	Message string `json:"message,omitempty"`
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

// ParseDeviceKey reads an algorithm-tagged device public key.
func ParseDeviceKey(s string) (ed25519.PublicKey, error) {
	encoded, ok := strings.CutPrefix(s, "ed25519:")
	if !ok {
		return nil, fmt.Errorf("unsupported device key type in %q", s)
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("invalid ed25519 device key")
	}
	return ed25519.PublicKey(raw), nil
}
