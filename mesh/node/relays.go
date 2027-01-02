package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	relayProbeTimeout = 2 * time.Second
	relayFailCooldown = 30 * time.Second
	relayCacheTTL     = 5 * time.Minute
)

// RelayEndpoint describes a candidate Rodeo relay server.
type RelayEndpoint struct {
	ID     string `json:"id"`
	URL    string `json:"url"`
	Region string `json:"region,omitempty"`
	Status string `json:"status,omitempty"` // "active" (default) or "draining"
}

func (r RelayEndpoint) isDraining() bool {
	return strings.EqualFold(r.Status, "draining")
}

// FetchRelayDirectory fetches a JSON relay list from a directory endpoint.
// Accepts either {"relays":[...]} or a bare JSON array [...].
func FetchRelayDirectory(ctx context.Context, dirURL string) ([]RelayEndpoint, error) {
	pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(pctx, http.MethodGet, dirURL, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("relay directory %s: %s", dirURL, res.Status)
	}
	var raw json.RawMessage
	if err := json.NewDecoder(res.Body).Decode(&raw); err != nil {
		return nil, err
	}
	return parseRelayList(raw)
}

// LoadLocalRelays reads optional self-hosted/custom relays from a JSON file (e.g. ~/.rodeo/relays.json).
func LoadLocalRelays(path string) ([]RelayEndpoint, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	return parseRelayList(data)
}

func parseRelayList(data []byte) ([]RelayEndpoint, error) {
	var wrapped struct {
		Relays []RelayEndpoint `json:"relays"`
	}
	if err := json.Unmarshal(data, &wrapped); err == nil && wrapped.Relays != nil {
		return sanitizeRelays(wrapped.Relays), nil
	}
	var list []RelayEndpoint
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, err
	}
	return sanitizeRelays(list), nil
}

func sanitizeRelays(in []RelayEndpoint) []RelayEndpoint {
	seen := map[string]bool{}
	out := make([]RelayEndpoint, 0, len(in))
	for _, r := range in {
		u, err := url.Parse(strings.TrimSpace(r.URL))
		if err != nil || (u.Scheme != "ws" && u.Scheme != "wss") || u.Host == "" {
			continue
		}
		r.URL = u.String()
		if seen[r.URL] {
			continue
		}
		seen[r.URL] = true
		if r.ID == "" {
			r.ID = u.Host
		}
		if r.Status == "" {
			r.Status = "active"
		}
		out = append(out, r)
	}
	return out
}

// probeRelayTCP measures TCP connect RTT to a relay's host:port.
func probeRelayTCP(ctx context.Context, rawURL string) (time.Duration, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return 0, err
	}
	host := u.Host
	if _, _, err := net.SplitHostPort(host); err != nil {
		port := "443"
		if u.Scheme == "ws" {
			port = "80"
		}
		host = net.JoinHostPort(host, port)
	}
	pctx, cancel := context.WithTimeout(ctx, relayProbeTimeout)
	defer cancel()
	start := time.Now()
	var d net.Dialer
	conn, err := d.DialContext(pctx, "tcp", host)
	if err != nil {
		return 0, err
	}
	rtt := time.Since(start)
	_ = conn.Close()
	return rtt, nil
}

type relaySelector struct {
	staticURL string
	dirURL    string
	staticSet []RelayEndpoint
	provider  func(context.Context) ([]RelayEndpoint, error)
	probe     func(context.Context, string) (time.Duration, error)
	now       func() time.Time

	mu        sync.Mutex
	cached    []RelayEndpoint
	cachedAt  time.Time
	failedAt  map[string]time.Time
}

func newRelaySelector(cfg Config) *relaySelector {
	return &relaySelector{
		staticURL: cfg.RelayURL,
		dirURL:    cfg.RelayDirectoryURL,
		staticSet: sanitizeRelays(cfg.Relays),
		provider:  cfg.RelayProvider,
		probe:     probeRelayTCP,
		now:       time.Now,
		failedAt:  map[string]time.Time{},
	}
}

func (s *relaySelector) isDynamic() bool {
	return s.dirURL != "" || len(s.staticSet) > 0 || s.provider != nil
}

func (s *relaySelector) markFailed(rawURL string) {
	if rawURL == "" {
		return
	}
	s.mu.Lock()
	s.failedAt[rawURL] = s.now()
	s.mu.Unlock()
}

func (s *relaySelector) candidates(ctx context.Context) []RelayEndpoint {
	s.mu.Lock()
	fresh := len(s.cached) > 0 && s.now().Sub(s.cachedAt) < relayCacheTTL
	cached := append([]RelayEndpoint(nil), s.cached...)
	s.mu.Unlock()

	if fresh {
		return cached
	}

	var combined []RelayEndpoint
	combined = append(combined, s.staticSet...)
	if s.provider != nil {
		if list, err := s.provider(ctx); err == nil {
			combined = append(combined, list...)
		}
	}
	if s.dirURL != "" {
		if list, err := FetchRelayDirectory(ctx, s.dirURL); err == nil {
			combined = append(combined, list...)
		}
	}
	if s.staticURL != "" {
		combined = append(combined, RelayEndpoint{ID: "default", URL: s.staticURL, Status: "active"})
	}
	combined = sanitizeRelays(combined)
	if len(combined) > 0 {
		s.mu.Lock()
		s.cached = combined
		s.cachedAt = s.now()
		s.mu.Unlock()
	}
	return combined
}

// pick returns the lowest-latency healthy non-draining relay URL, automatically
// failing over past recently failed or draining relays.
func (s *relaySelector) pick(ctx context.Context) string {
	if !s.isDynamic() {
		return s.staticURL
	}
	list := s.candidates(ctx)
	if len(list) == 0 {
		return s.staticURL
	}
	if len(list) == 1 {
		return list[0].URL
	}

	now := s.now()
	s.mu.Lock()
	cooling := make(map[string]bool, len(s.failedAt))
	for u, t := range s.failedAt {
		if now.Sub(t) < relayFailCooldown {
			cooling[u] = true
		} else {
			delete(s.failedAt, u)
		}
	}
	s.mu.Unlock()

	// Prefer active, non-cooling relays; fall back to cooling or draining only if needed.
	var primary []RelayEndpoint
	for _, r := range list {
		if !r.isDraining() && !cooling[r.URL] {
			primary = append(primary, r)
		}
	}
	if len(primary) == 0 {
		for _, r := range list {
			if !r.isDraining() {
				primary = append(primary, r)
			}
		}
	}
	if len(primary) == 0 {
		primary = list
	}
	if len(primary) == 1 {
		return primary[0].URL
	}

	type probed struct {
		url string
		rtt time.Duration
		ok  bool
	}
	results := make([]probed, len(primary))
	var wg sync.WaitGroup
	for i, r := range primary {
		wg.Add(1)
		go func(idx int, ep RelayEndpoint) {
			defer wg.Done()
			rtt, err := s.probe(ctx, ep.URL)
			results[idx] = probed{url: ep.URL, rtt: rtt, ok: err == nil}
		}(i, r)
	}
	wg.Wait()

	sort.SliceStable(results, func(i, j int) bool {
		if results[i].ok != results[j].ok {
			return results[i].ok
		}
		return results[i].rtt < results[j].rtt
	})
	return results[0].url
}
