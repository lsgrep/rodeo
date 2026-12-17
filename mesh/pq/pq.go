// Package pq derives the rotating pre-shared key that makes the tunnel
// handshake quantum-resistant.
//
// The tunnel handshake alone relies on X25519. Each exchange here combines a
// fresh ML-KEM-768 encapsulation with a fresh X25519 agreement, so the result
// stays secret unless both are broken. Both messages are signed with the
// devices' Ed25519 keys, so the relay that carries them cannot substitute its own.
package pq

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
)

// Offer is the initiator's message.
type Offer struct {
	Epoch  uint64 `json:"epoch"`
	Encap  []byte `json:"encap"`  // ML-KEM-768 encapsulation key
	X25519 []byte `json:"x25519"` // ephemeral X25519 public key
	Sig    []byte `json:"sig"`
}

// Reply is the responder's message.
type Reply struct {
	Epoch      uint64 `json:"epoch"`
	Ciphertext []byte `json:"ciphertext"`
	X25519     []byte `json:"x25519"`
	Sig        []byte `json:"sig"`
}

type Signer func(message []byte) []byte

// Initiator holds the secrets of an offer until the reply arrives.
type Initiator struct {
	self, peer string
	offer      Offer
	decap      *mlkem.DecapsulationKey768
	x25519     *ecdh.PrivateKey
}

func offerTranscript(initiator, responder string, o Offer) []byte {
	t := []byte("rodeo-mesh/v1 pq offer\x00" + initiator + "\x00" + responder + "\x00")
	t = binary.BigEndian.AppendUint64(t, o.Epoch)
	t = append(t, o.Encap...)
	return append(t, o.X25519...)
}

func replyTranscript(offer []byte, r Reply) []byte {
	t := append([]byte("rodeo-mesh/v1 pq reply\x00"), offer...)
	t = binary.BigEndian.AppendUint64(t, r.Epoch)
	t = append(t, r.Ciphertext...)
	return append(t, r.X25519...)
}

func derive(kemSecret, dhSecret, transcript []byte) ([32]byte, error) {
	var key [32]byte
	salt := sha256.Sum256(transcript)
	out, err := hkdf.Key(sha256.New, append(kemSecret, dhSecret...), salt[:], "rodeo-mesh/v1 psk", len(key))
	copy(key[:], out)
	return key, err
}

// Start creates an offer from self to peer for the given epoch.
func Start(self, peer string, epoch uint64, sign Signer) (*Initiator, Offer, error) {
	decap, err := mlkem.GenerateKey768()
	if err != nil {
		return nil, Offer{}, err
	}
	x, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, Offer{}, err
	}
	offer := Offer{Epoch: epoch, Encap: decap.EncapsulationKey().Bytes(), X25519: x.PublicKey().Bytes()}
	offer.Sig = sign(offerTranscript(self, peer, offer))
	return &Initiator{self: self, peer: peer, offer: offer, decap: decap, x25519: x}, offer, nil
}

// Respond verifies an offer from peer and returns the reply and the new key.
func Respond(self, peer string, offer Offer, peerKey ed25519.PublicKey, sign Signer) (Reply, [32]byte, error) {
	transcript := offerTranscript(peer, self, offer)
	if !ed25519.Verify(peerKey, transcript, offer.Sig) {
		return Reply{}, [32]byte{}, errors.New("offer signature does not match the peer's device key")
	}
	encap, err := mlkem.NewEncapsulationKey768(offer.Encap)
	if err != nil {
		return Reply{}, [32]byte{}, err
	}
	kemSecret, ciphertext := encap.Encapsulate()
	theirs, err := ecdh.X25519().NewPublicKey(offer.X25519)
	if err != nil {
		return Reply{}, [32]byte{}, err
	}
	mine, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return Reply{}, [32]byte{}, err
	}
	dhSecret, err := mine.ECDH(theirs)
	if err != nil {
		return Reply{}, [32]byte{}, err
	}
	reply := Reply{Epoch: offer.Epoch, Ciphertext: ciphertext, X25519: mine.PublicKey().Bytes()}
	full := replyTranscript(transcript, reply)
	reply.Sig = sign(full)
	key, err := derive(kemSecret, dhSecret, full)
	return reply, key, err
}

// Finish verifies the reply and returns the same key the responder derived.
func (i *Initiator) Finish(reply Reply, peerKey ed25519.PublicKey) ([32]byte, error) {
	if reply.Epoch != i.offer.Epoch {
		return [32]byte{}, errors.New("reply is for another epoch")
	}
	full := replyTranscript(offerTranscript(i.self, i.peer, i.offer), reply)
	if !ed25519.Verify(peerKey, full, reply.Sig) {
		return [32]byte{}, errors.New("reply signature does not match the peer's device key")
	}
	kemSecret, err := i.decap.Decapsulate(reply.Ciphertext)
	if err != nil {
		return [32]byte{}, err
	}
	theirs, err := ecdh.X25519().NewPublicKey(reply.X25519)
	if err != nil {
		return [32]byte{}, err
	}
	dhSecret, err := i.x25519.ECDH(theirs)
	if err != nil {
		return [32]byte{}, err
	}
	return derive(kemSecret, dhSecret, full)
}

// Epoch reports which rotation this initiator belongs to.
func (i *Initiator) Epoch() uint64 { return i.offer.Epoch }
