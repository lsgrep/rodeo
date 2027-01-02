// Package livegrant defines signed, single-use spending grants and client
// proof-of-possession shared between the account gateway (issuer) and the
// isolated Rodeo Live service (verifier).
//
// Grants deliberately carry zero user content, workspace identifiers, thread
// IDs, or SDP offers so the gateway remains blind to Live traffic.
package livegrant

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

type Mode string

const (
	ModeAsk  Mode = "ask"
	ModeTalk Mode = "talk"
)

// Pricing constants in microdollars ($1.00 = 1,000,000 microdollars).
const (
	TalkActiveMicrodollarsPerMin  int64 = 50_000  // $0.05/min
	TalkStandbyMicrodollarsPerMin int64 = 20_000  // $0.02/min
	AskInputMicrodollarsPerMTok   int64 = 100_000 // $0.10 / 1M input tokens
	AskOutputMicrodollarsPerMTok  int64 = 500_000 // $0.50 / 1M output tokens
)

// Payload is the signed body of a single-use Live spending grant.
type Payload struct {
	GrantID             string `json:"grant_id"`
	Mode                Mode   `json:"mode"`
	ClientPub           string `json:"client_pub"`
	MaxDurationS        int    `json:"max_duration_s,omitempty"`
	MaxInputTokens      int    `json:"max_input_tokens,omitempty"`
	MaxOutputTokens     int    `json:"max_output_tokens,omitempty"`
	MaxToolRounds       int    `json:"max_tool_rounds,omitempty"`
	MaxCostMicrodollars int64  `json:"max_cost_microdollars"`
	IssuedAt            int64  `json:"iat"`
	ExpiresAt           int64  `json:"exp"`
}

// ReconcileReport is sent from the isolated Live service to gateway accounting
// once a turn or call completes, times out, or is terminated.
type ReconcileReport struct {
	Model              string      `json:"model,omitempty"`
	StartedAt          int64       `json:"started_at,omitempty"`
	EndedAt            int64       `json:"ended_at,omitempty"`
	Source             string      `json:"source,omitempty"`
	ActiveSeconds      *int        `json:"active_seconds,omitempty"`
	CachedTokens       int         `json:"cached_tokens,omitempty"`
	Delegation         *Delegation `json:"delegation,omitempty"`
	DelegationModel    string      `json:"delegation_model,omitempty"`
	DelegationEstimate int64       `json:"delegation_estimate,omitempty"`
	Pricing            string      `json:"pricing,omitempty"`
	GrantID            string      `json:"grant_id"`
	Mode               Mode        `json:"mode"`
	Status             string      `json:"status"`
	CloseReason        string      `json:"close_reason,omitempty"`
	TalkSeconds        int         `json:"talk_seconds,omitempty"`
	StandbySeconds     int         `json:"standby_seconds,omitempty"`
	AskInputTokens     int         `json:"ask_input_tokens,omitempty"`
	AskOutputTokens    int         `json:"ask_output_tokens,omitempty"`
	CostMicrodollars   int64       `json:"cost_microdollars"`
}

// Sign encodes and signs a Payload with the gateway's Ed25519 private key.
func Sign(priv ed25519.PrivateKey, p Payload) (string, error) {
	if len(priv) != ed25519.PrivateKeySize {
		return "", errors.New("livegrant: invalid signing key")
	}
	if p.GrantID == "" || (p.Mode != ModeAsk && p.Mode != ModeTalk) || p.ClientPub == "" {
		return "", errors.New("livegrant: incomplete grant payload")
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	sig := ed25519.Sign(priv, []byte(encoded))
	return encoded + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

// Verify checks the Ed25519 signature and expiry of a signed grant string.
func Verify(pub ed25519.PublicKey, token string, now time.Time) (Payload, error) {
	var p Payload
	if len(pub) != ed25519.PublicKeySize {
		return p, errors.New("livegrant: invalid verifier key")
	}
	encoded, sigB64, ok := strings.Cut(token, ".")
	if !ok || encoded == "" || sigB64 == "" {
		return p, errors.New("livegrant: malformed grant")
	}
	sig, err := base64.RawURLEncoding.DecodeString(sigB64)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return p, errors.New("livegrant: malformed signature")
	}
	if !ed25519.Verify(pub, []byte(encoded), sig) {
		return p, errors.New("livegrant: invalid grant signature")
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return p, errors.New("livegrant: invalid payload encoding")
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, errors.New("livegrant: invalid payload json")
	}
	if p.GrantID == "" || (p.Mode != ModeAsk && p.Mode != ModeTalk) || p.ClientPub == "" {
		return p, errors.New("livegrant: missing required fields")
	}
	if now.Unix() > p.ExpiresAt {
		return p, errors.New("livegrant: grant expired")
	}
	return p, nil
}

// ProofMessage constructs the canonical message signed by a client's ephemeral
// Ed25519 key to prove possession when redeeming a grant or closing a session.
func ProofMessage(grantID, action string, body []byte) []byte {
	sum := sha256.Sum256(body)
	return []byte(fmt.Sprintf("rodeo-live-proof-v1:%s:%s:%s", grantID, action, hex.EncodeToString(sum[:])))
}

// SignProof signs a request proof with the client's Ed25519 private key.
func SignProof(priv ed25519.PrivateKey, grantID, action string, body []byte) string {
	sig := ed25519.Sign(priv, ProofMessage(grantID, action, body))
	return base64.RawURLEncoding.EncodeToString(sig)
}

// VerifyProof validates a client proof against a base64url Ed25519 public key.
func VerifyProof(clientPubB64, proofB64, grantID, action string, body []byte) error {
	pub, err := base64.RawURLEncoding.DecodeString(clientPubB64)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return errors.New("livegrant: invalid client public key")
	}
	sig, err := base64.RawURLEncoding.DecodeString(proofB64)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return errors.New("livegrant: invalid proof signature")
	}
	if !ed25519.Verify(ed25519.PublicKey(pub), ProofMessage(grantID, action, body), sig) {
		return errors.New("livegrant: client proof verification failed")
	}
	return nil
}

// TalkCostMicrodollars computes active + standby voice cost in microdollars.
func TalkCostMicrodollars(activeSeconds, standbySeconds int) int64 {
	if activeSeconds < 0 {
		activeSeconds = 0
	}
	if standbySeconds < 0 {
		standbySeconds = 0
	}
	// Round up per second so partial seconds never under-bill.
	active := (int64(activeSeconds)*TalkActiveMicrodollarsPerMin + 59) / 60
	standby := (int64(standbySeconds)*TalkStandbyMicrodollarsPerMin + 59) / 60
	return active + standby
}

// AskCostMicrodollars computes backend reasoning token cost in microdollars.
func AskCostMicrodollars(inputTokens, outputTokens int) int64 {
	if inputTokens < 0 {
		inputTokens = 0
	}
	if outputTokens < 0 {
		outputTokens = 0
	}
	inCost := (int64(inputTokens)*AskInputMicrodollarsPerMTok + 999_999) / 1_000_000
	outCost := (int64(outputTokens)*AskOutputMicrodollarsPerMTok + 999_999) / 1_000_000
	return inCost + outCost
}

// Delegation contains only client-observed counters. Never use it to release quota.
type Delegation struct {
	Input     int `json:"input"`
	Cached    int `json:"cached"`
	Output    int `json:"output"`
	Responses int `json:"responses"`
}

func CachedAskCost(input, cached, output int) int64 {
	return AskCostMicrodollars(input-cached, output) + (int64(cached)*10_000+999_999)/1_000_000
}
