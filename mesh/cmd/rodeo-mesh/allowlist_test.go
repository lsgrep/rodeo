package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testEd25519Key(t *testing.T) string {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	return "ed25519:" + base64.StdEncoding.EncodeToString(pub)
}

func TestAllowlistMissingFileDelegatesToFallback(t *testing.T) {
	home := t.TempDir()
	al, err := loadAllowlist(home)
	if err != nil {
		t.Fatalf("loadAllowlist: %v", err)
	}
	called := false
	keys, err := al.deviceKeys(func(context.Context) (map[string]string, error) {
		called = true
		return map[string]string{"sb": "ed25519:abc"}, nil
	})(context.Background())
	if err != nil || !called || keys["sb"] != "ed25519:abc" {
		t.Fatalf("expected fallback, got called=%v keys=%v err=%v", called, keys, err)
	}
}

func TestAllowlistCorruptFileFailsClosed(t *testing.T) {
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, trustedDevicesFile), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadAllowlist(home); err == nil {
		t.Fatal("expected error for corrupt trusted-devices.json")
	}
}

func TestAllowlistEnforcedNeverCallsFallbackAndFiltersExpired(t *testing.T) {
	home := t.TempDir()
	validKey := testEd25519Key(t)
	expiredKey := testEd25519Key(t)
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)

	payload := allowlistPayload{
		Version:  1,
		Enforced: true,
		Devices: []allowlistRecord{
			{DeviceID: "iphone-1", PublicKey: validKey, Role: "admin", AddedAt: now.Add(-time.Hour).Format(time.RFC3339)},
			{DeviceID: "peer-1", PublicKey: validKey, Role: "peer", ExpiresAt: now.Add(time.Hour).Format(time.RFC3339)},
			{DeviceID: "browser-1", PublicKey: validKey, Role: "browser", ExpiresAt: now.Add(time.Hour).Format(time.RFC3339)},
			{DeviceID: "expired-1", PublicKey: expiredKey, Role: "peer", ExpiresAt: now.Add(-time.Minute).Format(time.RFC3339)},
			{DeviceID: "bad-key", PublicKey: "not-a-key", Role: "admin"},
			{DeviceID: "bad-exp", PublicKey: validKey, Role: "peer", ExpiresAt: "not-a-date"},
		},
	}
	data, _ := json.Marshal(payload)
	if err := os.WriteFile(filepath.Join(home, trustedDevicesFile), data, 0o600); err != nil {
		t.Fatal(err)
	}

	al, err := loadAllowlist(home)
	if err != nil {
		t.Fatalf("loadAllowlist: %v", err)
	}
	al.now = func() time.Time { return now }

	fallbackCalled := false
	keys, err := al.deviceKeys(func(context.Context) (map[string]string, error) {
		fallbackCalled = true
		return map[string]string{"supabase-forged": validKey}, nil
	})(context.Background())
	if err != nil {
		t.Fatalf("deviceKeys: %v", err)
	}
	if fallbackCalled {
		t.Fatal("enforced allowlist must never consult Supabase fallback")
	}
	if len(keys) != 2 || keys["iphone-1"] != validKey || keys["peer-1"] != validKey {
		t.Fatalf("unexpected active keys: %+v", keys)
	}
	if _, ok := keys["browser-1"]; ok {
		t.Fatal("browser role must never be admitted as a WireGuard mesh peer")
	}
	if _, ok := keys["expired-1"]; ok {
		t.Fatal("expired device must not be active")
	}
	if _, ok := keys["bad-key"]; ok {
		t.Fatal("malformed key must not be active")
	}
	if _, ok := keys["bad-exp"]; ok {
		t.Fatal("malformed expiry must not be active")
	}
}

func TestAllowlistEnforcedEmptyReturnsNonNilEmptyMap(t *testing.T) {
	home := t.TempDir()
	data, _ := json.Marshal(allowlistPayload{Version: 1, Enforced: true, Devices: []allowlistRecord{}})
	if err := os.WriteFile(filepath.Join(home, trustedDevicesFile), data, 0o600); err != nil {
		t.Fatal(err)
	}
	al, err := loadAllowlist(home)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := al.deviceKeys(func(context.Context) (map[string]string, error) {
		t.Fatal("fallback should not be called")
		return nil, nil
	})(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if keys == nil || len(keys) != 0 {
		t.Fatalf("expected non-nil empty map, got %#v", keys)
	}
}

func TestAllowlistOptInCoexistenceMergesLocalPairedDevicesWithFallback(t *testing.T) {
	home := t.TempDir()
	phoneKey := testEd25519Key(t)
	gwKey := testEd25519Key(t)
	payload := allowlistPayload{
		Version:  1,
		Enforced: false,
		Devices:  []allowlistRecord{{DeviceID: "iphone-1", PublicKey: phoneKey, Role: "admin"}},
	}
	data, _ := json.Marshal(payload)
	if err := os.WriteFile(filepath.Join(home, trustedDevicesFile), data, 0o600); err != nil {
		t.Fatal(err)
	}
	al, err := loadAllowlist(home)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := al.deviceKeys(func(context.Context) (map[string]string, error) {
		return map[string]string{"gateway-1": gwKey}, nil
	})(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if keys["iphone-1"] != phoneKey || keys["gateway-1"] != gwKey {
		t.Fatalf("expected both locally paired phone and fallback gateway, got %+v", keys)
	}
}

func TestStdinAllowlistUpdatesLive(t *testing.T) {
	reader, writer := io.Pipe()
	tokens := newStdinTokens()
	got := make(chan allowlistPayload, 2)
	tokens.setAllowlistHandler(func(p allowlistPayload) {
		got <- p
	})
	stopped := make(chan struct{})
	go tokens.read(reader, func() { close(stopped) })

	key := testEd25519Key(t)
	msg := map[string]any{
		"allowlist": allowlistPayload{
			Version:  1,
			Enforced: true,
			Devices:  []allowlistRecord{{DeviceID: "iphone-1", PublicKey: key, Role: "admin"}},
		},
	}
	line, _ := json.Marshal(msg)
	writer.Write(append(line, '\n'))

	select {
	case p := <-got:
		if !p.Enforced || len(p.Devices) != 1 || p.Devices[0].DeviceID != "iphone-1" {
			t.Fatalf("unexpected payload: %+v", p)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for allowlist update")
	}
	writer.Close()
	<-stopped
}

func TestPinnedKeysFollowTheLocalAllowlistOnly(t *testing.T) {
	key := testEd25519Key(t)
	a, err := loadAllowlist(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := a.pinnedKeys(); len(got) != 0 {
		t.Fatalf("pinned without pairing: %v", got)
	}
	a.update(allowlistPayload{Devices: []allowlistRecord{
		{DeviceID: "phone", PublicKey: key, Role: "admin"},
		{DeviceID: "browser", PublicKey: key, Role: "browser"},
		{DeviceID: "expired", PublicKey: key, Role: "admin", ExpiresAt: "2020-01-01T00:00:00Z"},
	}})
	if got := a.pinnedKeys(); len(got) != 1 || got["phone"] != key {
		t.Fatalf("pinned %v", got)
	}
	a.update(allowlistPayload{})
	if got := a.pinnedKeys(); len(got) != 0 {
		t.Fatalf("still pinned after removal: %v", got)
	}
	if err := os.WriteFile(a.path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	a.fromStdin = false
	if got := a.pinnedKeys(); got != nil {
		t.Fatalf("pinned from a corrupt file: %v", got)
	}
}
