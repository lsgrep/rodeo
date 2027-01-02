package pq

import (
	"crypto/ed25519"
	"testing"
)

type device struct {
	id   string
	pub  ed25519.PublicKey
	priv ed25519.PrivateKey
}

func newDevice(id string) device {
	pub, priv, _ := ed25519.GenerateKey(nil)
	return device{id, pub, priv}
}

func (d device) sign(m []byte) []byte       { return ed25519.Sign(d.priv, m) }
func (d device) verify(m, sig []byte) bool { return ed25519.Verify(d.pub, m, sig) }

func TestBothSidesDeriveTheSameFreshKey(t *testing.T) {
	a, b := newDevice("a"), newDevice("b")
	init, offer, err := Start(a.id, b.id, 1, a.sign)
	if err != nil {
		t.Fatal(err)
	}
	reply, responderKey, err := Respond(b.id, a.id, offer, a.verify, b.sign)
	if err != nil {
		t.Fatal(err)
	}
	initiatorKey, err := init.Finish(reply, b.verify)
	if err != nil {
		t.Fatal(err)
	}
	if initiatorKey != responderKey || initiatorKey == ([32]byte{}) {
		t.Fatalf("keys differ: %x %x", initiatorKey, responderKey)
	}

	again, offer2, _ := Start(a.id, b.id, 2, a.sign)
	reply2, _, _ := Respond(b.id, a.id, offer2, a.verify, b.sign)
	next, err := again.Finish(reply2, b.verify)
	if err != nil || next == initiatorKey {
		t.Fatalf("rotation reused the key: %v", err)
	}
}

func TestForgedOrMisdirectedMessagesFail(t *testing.T) {
	a, b, mallory := newDevice("a"), newDevice("b"), newDevice("m")
	init, offer, _ := Start(a.id, b.id, 1, a.sign)

	if _, _, err := Respond(b.id, a.id, offer, mallory.verify, b.sign); err == nil {
		t.Fatal("accepted an offer under the wrong device key")
	}
	if _, _, err := Respond("c", a.id, offer, a.verify, b.sign); err == nil {
		t.Fatal("accepted an offer meant for another device")
	}
	forged, _, _ := Respond(b.id, a.id, offer, a.verify, mallory.sign)
	if _, err := init.Finish(forged, b.verify); err == nil {
		t.Fatal("accepted a reply signed by someone else")
	}
	reply, _, _ := Respond(b.id, a.id, offer, a.verify, b.sign)
	reply.Epoch++
	if _, err := init.Finish(reply, b.verify); err == nil {
		t.Fatal("accepted a reply for another epoch")
	}
}
