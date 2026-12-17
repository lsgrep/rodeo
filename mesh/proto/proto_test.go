package proto

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"testing"
)

func TestFrameRoundTrip(t *testing.T) {
	var peer Key
	rand.Read(peer[:])
	frame := EncodeFrame(FramePacket, peer, []byte("payload"))
	kind, got, payload, err := DecodeFrame(frame)
	if err != nil || kind != FramePacket || got != peer || string(payload) != "payload" {
		t.Fatalf("decoded %d %x %q %v", kind, got, payload, err)
	}
	if _, _, _, err := DecodeFrame(frame[:10]); err == nil {
		t.Fatal("short frame decoded")
	}
}

func TestBindingProvesDeviceOwnsTunnelKey(t *testing.T) {
	public, private, _ := ed25519.GenerateKey(nil)
	var tunnel Key
	rand.Read(tunnel[:])
	sig := ed25519.Sign(private, Binding("device-1", tunnel))
	if !ed25519.Verify(public, Binding("device-1", tunnel), sig) {
		t.Fatal("binding did not verify")
	}
	if ed25519.Verify(public, Binding("device-2", tunnel), sig) {
		t.Fatal("binding verified for another device")
	}
}

func TestOverlayAddrIsStableUniqueLocal(t *testing.T) {
	a, b := OverlayAddr("device-1"), OverlayAddr("device-2")
	if a != OverlayAddr("device-1") || a == b {
		t.Fatalf("addresses %s %s", a, b)
	}
	if !a.Is6() || !OverlayPrefix.Contains(a) {
		t.Fatalf("%s outside %s", a, OverlayPrefix)
	}
}

func TestParseDeviceKey(t *testing.T) {
	public, _, _ := ed25519.GenerateKey(nil)
	got, err := ParseDeviceKey("ed25519:" + base64.StdEncoding.EncodeToString(public))
	if err != nil || !got.Equal(public) {
		t.Fatalf("parsed %x %v", got, err)
	}
	for _, bad := range []string{"p256:AAAA", "ed25519:short", base64.StdEncoding.EncodeToString(public)} {
		if _, err := ParseDeviceKey(bad); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}
