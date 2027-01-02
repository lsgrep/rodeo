package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
)

const trustedDevicesFile = "trusted-devices.json"

type allowlistRecord struct {
	DeviceID  string `json:"device_id"`
	PublicKey string `json:"public_key"`
	Role      string `json:"role"`
	Name      string `json:"name,omitempty"`
	AddedAt   string `json:"added_at,omitempty"`
	ExpiresAt string `json:"expires_at,omitempty"`
}

type allowlistPayload struct {
	Version  int               `json:"version,omitempty"`
	Enforced bool              `json:"enforced"`
	Devices  []allowlistRecord `json:"devices"`
}

// localAllowlist holds the Mac's local trusted-device allowlist (RIP-0022).
// When Enforced is true, the Mac is the sole trust root and never falls back
// to Supabase's device directory.
type localAllowlist struct {
	mu        sync.RWMutex
	path      string
	payload   allowlistPayload
	fromStdin bool
	now       func() time.Time
}

func loadAllowlist(home string) (*localAllowlist, error) {
	a := &localAllowlist{
		path: filepath.Join(home, trustedDevicesFile),
		now:  time.Now,
	}
	if err := a.reloadFromDisk(); err != nil {
		return nil, err
	}
	return a, nil
}

func (a *localAllowlist) reloadFromDisk() error {
	data, err := os.ReadFile(a.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			a.mu.Lock()
			a.payload = allowlistPayload{}
			a.mu.Unlock()
			return nil
		}
		return fmt.Errorf("reading %s: %w", trustedDevicesFile, err)
	}
	var payload allowlistPayload
	if err := json.Unmarshal(data, &payload); err != nil {
		return fmt.Errorf("parsing %s: %w", trustedDevicesFile, err)
	}
	a.mu.Lock()
	a.payload = payload
	a.mu.Unlock()
	return nil
}

func (a *localAllowlist) update(payload allowlistPayload) {
	a.mu.Lock()
	a.payload = payload
	a.fromStdin = true
	a.mu.Unlock()
}

func (a *localAllowlist) isEnforced() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.payload.Enforced
}

func (a *localAllowlist) activeKeys() (map[string]string, bool) {
	a.mu.RLock()
	payload := a.payload
	now := a.now()
	a.mu.RUnlock()

	keys := make(map[string]string, len(payload.Devices))
	for _, d := range payload.Devices {
		if d.DeviceID == "" || d.PublicKey == "" {
			continue
		}
		// Browser WebCrypto keys authenticate E2E browser sessions only and may
		// never establish a direct WireGuard mesh tunnel.
		if d.Role != "admin" && d.Role != "peer" {
			continue
		}
		if _, err := proto.ParseDevicePublicKey(d.PublicKey); err != nil {
			continue
		}
		if d.ExpiresAt != "" {
			exp, err := time.Parse(time.RFC3339, d.ExpiresAt)
			if err != nil || !exp.After(now) {
				continue
			}
		}
		keys[d.DeviceID] = d.PublicKey
	}
	return keys, payload.Enforced
}

// pinnedKeys returns the locally paired devices, which this Mac trusts whether
// or not the account directory can be reached.
func (a *localAllowlist) pinnedKeys() map[string]string {
	a.mu.RLock()
	fromStdin := a.fromStdin
	a.mu.RUnlock()
	if !fromStdin && a.reloadFromDisk() != nil {
		return nil
	}
	keys, _ := a.activeKeys()
	return keys
}

// deviceKeys returns a DeviceKeys resolver for mesh/node.
// When local enforcement is active, it returns only non-expired local allowlist
// keys and never consults Supabase. When enforcement is off (opt-in coexistence),
// it merges locally paired devices on top of fallback so paired phones can talk
// directly over the mesh while existing browser access remains available.
func (a *localAllowlist) deviceKeys(fallback func(context.Context) (map[string]string, error)) func(context.Context) (map[string]string, error) {
	return func(ctx context.Context) (map[string]string, error) {
		a.mu.RLock()
		fromStdin := a.fromStdin
		a.mu.RUnlock()
		if !fromStdin {
			if err := a.reloadFromDisk(); err != nil {
				return nil, err
			}
		}
		local, enforced := a.activeKeys()
		if enforced {
			return local, nil
		}
		if fallback == nil {
			if len(local) == 0 {
				return nil, nil
			}
			return local, nil
		}
		remote, err := fallback(ctx)
		if err != nil {
			return nil, err
		}
		if len(local) == 0 {
			return remote, nil
		}
		merged := make(map[string]string, len(remote)+len(local))
		for k, v := range remote {
			merged[k] = v
		}
		for k, v := range local {
			merged[k] = v
		}
		return merged, nil
	}
}
