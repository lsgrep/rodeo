package proto

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"strings"
)

const (
	AlgEd25519 = "ed25519"
	AlgP256    = "p256"

	p256UncompressedSize = 65
	p256RawSigSize       = 64
)

// DevicePublicKey is a canonical algorithm-tagged public key for a Rodeo device.
// Supported formats:
//   - ed25519:<b64(32B)>
//   - p256:<b64(65B uncompressed SEC1)>
type DevicePublicKey struct {
	raw     string
	alg     string
	ed25519 ed25519.PublicKey
	p256    *ecdsa.PublicKey
}

func (k *DevicePublicKey) Algorithm() string { return k.alg }
func (k *DevicePublicKey) String() string    { return k.raw }

// Verify checks sig over message.
func (k *DevicePublicKey) Verify(message, sig []byte) bool {
	if k == nil {
		return false
	}
	switch k.alg {
	case AlgEd25519:
		return len(sig) == ed25519.SignatureSize && ed25519.Verify(k.ed25519, message, sig)
	case AlgP256:
		return verifyP256Raw(k.p256, message, sig)
	default:
		return false
	}
}

func decodeCanonicalBase64(b64 string, size int) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(raw) != size || base64.StdEncoding.EncodeToString(raw) != b64 {
		return nil, errors.New("non-canonical or invalid base64 key")
	}
	return raw, nil
}

func parseEd25519Raw(b64 string) (ed25519.PublicKey, error) {
	raw, err := decodeCanonicalBase64(b64, ed25519.PublicKeySize)
	if err != nil {
		return nil, errors.New("invalid ed25519 device key")
	}
	return ed25519.PublicKey(raw), nil
}

func parseP256Raw(b64 string) (*ecdsa.PublicKey, error) {
	raw, err := decodeCanonicalBase64(b64, p256UncompressedSize)
	if err != nil || raw[0] != 0x04 {
		return nil, errors.New("invalid p256 device key")
	}
	x := new(big.Int).SetBytes(raw[1:33])
	y := new(big.Int).SetBytes(raw[33:65])
	if !elliptic.P256().IsOnCurve(x, y) {
		return nil, errors.New("p256 point is not on curve")
	}
	return &ecdsa.PublicKey{Curve: elliptic.P256(), X: x, Y: y}, nil
}

// ParseDevicePublicKey parses any supported canonical algorithm-tagged device public key.
func ParseDevicePublicKey(s string) (*DevicePublicKey, error) {
	alg, body, ok := strings.Cut(s, ":")
	if !ok || body == "" {
		return nil, fmt.Errorf("invalid device key format")
	}
	switch alg {
	case AlgEd25519:
		pub, err := parseEd25519Raw(body)
		if err != nil {
			return nil, err
		}
		return &DevicePublicKey{raw: s, alg: alg, ed25519: pub}, nil
	case AlgP256:
		pub, err := parseP256Raw(body)
		if err != nil {
			return nil, err
		}
		return &DevicePublicKey{raw: s, alg: alg, p256: pub}, nil
	default:
		return nil, fmt.Errorf("unsupported device key type in %q", s)
	}
}

func verifyP256Raw(pub *ecdsa.PublicKey, message, sig []byte) bool {
	if pub == nil || len(sig) != p256RawSigSize {
		return false
	}
	digest := sha256.Sum256(message)
	r := new(big.Int).SetBytes(sig[:32])
	s := new(big.Int).SetBytes(sig[32:64])
	return ecdsa.Verify(pub, digest[:], r, s)
}

// SignP256Raw produces a 64-byte IEEE P1363 (R||S) ECDSA P-256 signature over SHA-256(message).
func SignP256Raw(priv *ecdsa.PrivateKey, message []byte) ([]byte, error) {
	digest := sha256.Sum256(message)
	r, s, err := ecdsa.Sign(rand.Reader, priv, digest[:])
	if err != nil {
		return nil, err
	}
	out := make([]byte, p256RawSigSize)
	r.FillBytes(out[:32])
	s.FillBytes(out[32:64])
	return out, nil
}

// FormatP256PublicKey encodes an ECDSA P-256 public key as "p256:<b64(65B)>".
func FormatP256PublicKey(pub *ecdsa.PublicKey) string {
	raw := make([]byte, p256UncompressedSize)
	raw[0] = 0x04
	pub.X.FillBytes(raw[1:33])
	pub.Y.FillBytes(raw[33:65])
	return AlgP256 + ":" + base64.StdEncoding.EncodeToString(raw)
}
