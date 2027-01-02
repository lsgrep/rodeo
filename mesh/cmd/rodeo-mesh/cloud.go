package main

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/lsgrep/rodeo/mesh/proto"
)

// Public values, the same ones rdo.run ships.
const (
	supabaseURL    = "https://kmiutwomiikkibyknaui.supabase.co"
	publishableKey = "sb_publishable_iav_i_-aANXJU2t88m0_Lg_vRoe6jAK"
)

type cloud struct {
	home, local string
}

type session struct {
	AccessToken string `json:"access_token"`
	ExpiresAt   int64  `json:"expires_at"`
}

type device struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// read loads what `rodeo login` stored in cloud.json.
func (c cloud) read() (session, device, error) {
	var stored map[string]string
	data, err := os.ReadFile(filepath.Join(c.home, "cloud.json"))
	if err != nil {
		return session{}, device{}, errors.New("not signed in: run `rodeo login`")
	}
	if err := json.Unmarshal(data, &stored); err != nil {
		return session{}, device{}, err
	}
	var s session
	var d device
	if json.Unmarshal([]byte(stored["rodeo-cloud"]), &s) != nil || s.AccessToken == "" {
		return session{}, device{}, errors.New("not signed in: run `rodeo login`")
	}
	if json.Unmarshal([]byte(stored["rodeo-device"]), &d) != nil || d.ID == "" {
		return session{}, device{}, errors.New("this Mac is not registered: run `rodeo login`")
	}
	return s, d, nil
}

func (s session) expiry() (time.Time, bool) {
	if s.ExpiresAt > 0 {
		return time.Unix(s.ExpiresAt, 0), true
	}
	return proto.TokenExpiry(s.AccessToken)
}

// accessToken returns a current token. The local server owns refreshing, so an
// expiring token is renewed by asking it for the account status.
func (c cloud) accessToken(ctx context.Context) (string, error) {
	s, _, err := c.read()
	if err == nil {
		if exp, ok := s.expiry(); !ok || time.Until(exp) > time.Minute {
			return s.AccessToken, nil
		}
	}
	c.refresh(ctx)
	if s, _, err = c.read(); err != nil {
		return "", err
	}
	if exp, ok := s.expiry(); ok && time.Until(exp) <= 0 {
		return "", errors.New("the sign-in expired and Rodeo is not running to renew it: run `rodeo start`")
	}
	return s.AccessToken, nil
}

// deviceKeys lists the account's devices straight from Supabase under
// row-level security, so the relay cannot vouch for keys of its own.
func deviceKeys(token func(context.Context) (string, error)) func(context.Context) (map[string]string, error) {
	return func(ctx context.Context) (map[string]string, error) {
		return listDeviceKeys(ctx, token)
	}
}

func listDeviceKeys(ctx context.Context, tokenFor func(context.Context) (string, error)) (map[string]string, error) {
	token, err := tokenFor(ctx)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	userReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, supabaseURL+"/auth/v1/user", nil)
	userReq.Header.Set("apikey", publishableKey)
	userReq.Header.Set("Authorization", "Bearer "+token)
	userRes, err := http.DefaultClient.Do(userReq)
	if err != nil {
		return nil, err
	}
	defer userRes.Body.Close()
	var owner struct {
		ID string `json:"id"`
	}
	if userRes.StatusCode != http.StatusOK || json.NewDecoder(userRes.Body).Decode(&owner) != nil || owner.ID == "" {
		return nil, errors.New("cannot verify device owner")
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet,
		supabaseURL+"/rest/v1/devices?select=id,public_key&revoked_at=is.null&owner_id=eq."+url.QueryEscape(owner.ID), nil)
	req.Header.Set("apikey", publishableKey)
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("listing devices: %s", res.Status)
	}
	var rows []struct {
		ID        string `json:"id"`
		PublicKey string `json:"public_key"`
	}
	if err := json.NewDecoder(res.Body).Decode(&rows); err != nil {
		return nil, err
	}
	keys := map[string]string{}
	for _, r := range rows {
		keys[r.ID] = r.PublicKey
	}
	return keys, nil
}

func loadDeviceKey(home string) (ed25519.PrivateKey, error) {
	data, err := os.ReadFile(filepath.Join(home, "device.key"))
	if err != nil {
		return nil, errors.New("no device key: run `rodeo login`")
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, errors.New("device.key is not PEM")
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	private, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("device.key is not an Ed25519 key")
	}
	return private, nil
}

// Match runtime/paths.ts. Never send local credentials to an arbitrary TCP listener.
func (c cloud) refresh(ctx context.Context) {
	home, err := filepath.Abs(c.home)
	if err != nil {
		return
	}
	home, err = filepath.EvalSymlinks(home)
	if err != nil {
		return
	}
	id := sha256.Sum256([]byte(home))
	dir := fmt.Sprintf("/tmp/rodeo-%d-%x", os.Getuid(), id[:16])
	stat, err := os.Lstat(dir)
	if err != nil || !isOwnedPrivateDir(stat) {
		return
	}
	token, err := os.ReadFile(filepath.Join(home, "auth.token"))
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.local+"/api/cloud/status", nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var d net.Dialer
		return d.DialContext(ctx, "unix", filepath.Join(dir, "api"))
	}}
	if res, err := transport.RoundTrip(req); err == nil {
		res.Body.Close()
	}
}
