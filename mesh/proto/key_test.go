package proto

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"testing"
)

func TestDevicePublicKeyVerifyAndCanonicalBase64(t *testing.T) {
	msg := []byte("rodeo-mesh/v1 binding\x00dev-1\x00payload")

	// 1. Ed25519
	edPub, edPriv, _ := ed25519.GenerateKey(rand.Reader)
	edText := FormatDeviceKey(edPub)
	edKey, err := ParseDevicePublicKey(edText)
	if err != nil || edKey.Algorithm() != AlgEd25519 {
		t.Fatalf("ed25519 parse: %v %+v", err, edKey)
	}
	edSig := ed25519.Sign(edPriv, msg)
	if !edKey.Verify(msg, edSig) {
		t.Fatal("ed25519 verify failed")
	}

	// Non-canonical trailing bytes or non-zero padding bits must be rejected.
	if _, err := ParseDevicePublicKey(edText + "$$$"); err == nil {
		t.Fatal("accepted non-canonical base64 suffix")
	}

	// 2. P-256 (WebCrypto / Secure Enclave)
	p256Priv, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	p256Key, err := ParseDevicePublicKey(FormatP256PublicKey(&p256Priv.PublicKey))
	if err != nil || p256Key.Algorithm() != AlgP256 {
		t.Fatalf("p256 parse: %v", err)
	}
	p256Sig, err := SignP256Raw(p256Priv, msg)
	if err != nil || !p256Key.Verify(msg, p256Sig) {
		t.Fatalf("p256 verify failed: %v", err)
	}
	bad := append([]byte(nil), p256Sig...)
	bad[0] ^= 0xff
	if p256Key.Verify(msg, bad) {
		t.Fatal("p256 accepted corrupted signature")
	}
}
