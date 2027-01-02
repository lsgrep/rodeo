// rodeo-mesh joins this device to the account's mesh.
//
//	rodeo-mesh -stdio -device ID -expose 4310   sidecar of the local Rodeo server
//	rodeo-mesh                                  stay connected and list peers
//	rodeo-mesh -echo                            also answer echo requests on port 7
//	rodeo-mesh -ping NAME                       echo against a peer by name, device ID or address
//	rodeo-mesh -get http://[ADDR]:4310/api/health  fetch from a peer through the mesh
//
// Except in -stdio mode it uses the login that `rodeo login` saved.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/lsgrep/rodeo/mesh/node"
)

const meshRodeoPort = 4310

func main() {
	home := os.Getenv("RODEO_DATA_DIR")
	if home == "" {
		dir, _ := os.UserHomeDir()
		home = filepath.Join(dir, ".rodeo")
	}
	relayURL := flag.String("relay", "wss://api.rdo.run/v1/mesh", "relay URL")
	relayDir := flag.String("relay-dir", os.Getenv("RODEO_RELAY_DIR_URL"), "optional relay directory URL for dynamic failover")
	flag.StringVar(&home, "home", home, "Rodeo data directory, which holds device.key")
	stdio := flag.Bool("stdio", false, "run as the local server's sidecar: tokens on stdin, status on stdout")
	deviceID := flag.String("device", "", "device ID (-stdio); otherwise read from cloud.json")
	socket := flag.String("socket", "", "private Rodeo mesh socket")
	e2eSocket := flag.String("e2e-socket", "", "untrusted Rodeo E2E & public static bundle socket")
	expose := flag.Uint("expose", 0, "serve this local port, such as Rodeo's 4310, on the mesh address at port 4310")
	local := flag.String("local", "http://127.0.0.1:4310", "local Rodeo server, which renews the sign-in")
	serveEcho := flag.Bool("echo", false, "answer echo requests on port 7")
	target := flag.String("ping", "", "echo against this peer, then exit")
	count := flag.Int("count", 5, "echo requests to send with -ping")
	fetch := flag.String("get", "", "fetch this URL on a peer through the mesh, then exit")
	rotate := flag.Duration("rotate", 2*time.Minute, "how often to rotate the quantum-resistant key")
	webTransport := flag.Bool("webtransport", defaultWebTransport(os.Getenv("RODEO_MESH_WEBTRANSPORT")), "enable WebTransport datagram fast-path with automatic WebSocket fallback")
	verbose := flag.Bool("v", false, "log connection details to stderr")
	flag.Parse()

	key, err := loadDeviceKey(home)
	if err != nil {
		log.Fatal(err)
	}
	allowlist, err := loadAllowlist(home)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	var token, directoryToken func(context.Context) (string, error)
	var tokens *stdinTokens
	name := ""
	if *stdio {
		if *deviceID == "" {
			log.Fatal("-stdio needs -device")
		}
		tokens = newStdinTokens()
		tokens.setAllowlistHandler(func(p allowlistPayload) {
			allowlist.update(p)
		})
		go tokens.read(os.Stdin, stop)
		token = tokens.get
		directoryToken = tokens.current
	} else {
		c := cloud{home: home, local: *local}
		_, me, err := c.read()
		if err != nil {
			log.Fatal(err)
		}
		*deviceID, name, token = me.ID, me.Name, c.accessToken
		directoryToken = c.accessToken
	}
	logf := func(string, ...any) {}
	if *verbose || *stdio {
		logf = log.Printf
	}
	localTarget := ""
	if *socket != "" {
		localTarget = "unix:" + *socket
	} else if *expose != 0 {
		localTarget = fmt.Sprintf("127.0.0.1:%d", *expose)
	}
	localRelaysPath := filepath.Join(home, "relays.json")
	n, err := node.Start(ctx, node.Config{
		RelayURL:          *relayURL,
		RelayDirectoryURL: *relayDir,
		RelayProvider: func(context.Context) ([]node.RelayEndpoint, error) {
			return node.LoadLocalRelays(localRelaysPath)
		},
		DeviceID:     *deviceID,
		DeviceKey:    key,
		AccessToken:  token,
		DeviceKeys:   allowlist.deviceKeys(deviceKeys(directoryToken)),
		PinnedKeys:   allowlist.pinnedKeys,
		PairHandler:  localPairHandler(localTarget),
		RotateEvery:  *rotate,
		WebTransport: *webTransport,
		Logf:         logf,
	})
	if err != nil {
		log.Fatal(err)
	}
	defer n.Close()
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if allowlist.isEnforced() {
					rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
					_ = n.RefreshTrust(rctx)
					cancel()
				}
			case <-ctx.Done():
				return
			}
		}
	}()
	if tokens != nil {
		tokens.setAllowlistHandler(func(p allowlistPayload) {
			allowlist.update(p)
			go func() {
				rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				_ = n.RefreshTrust(rctx)
			}()
		})
	}
	if *e2eSocket != "" {
		n.ExposeUntrusted("unix:" + *e2eSocket)
	}
	if localTarget != "" {
		// Every device's address is its own, so peers and the gateway always find Rodeo on 4310.
		if err := n.Expose(meshRodeoPort, localTarget); err != nil {
			log.Fatal(err)
		}
	}
	if *stdio {
		report(ctx, n, tokens, os.Stdout)
		return
	}
	fmt.Printf("%s is on the mesh at %s\n", name, n.Addr())
	if *serveEcho {
		if err := echo(n); err != nil {
			log.Fatal(err)
		}
	}
	if *target != "" {
		if err := ping(ctx, n, *target, *count); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *fetch != "" {
		if err := get(ctx, n, *fetch); err != nil {
			log.Fatal(err)
		}
		return
	}
	watch(ctx, n)
}

var validPairSessionID = regexp.MustCompile(`^[a-f0-9]{16,64}$`)

func localPairHandler(target string) func(context.Context, node.PairRequest) node.PairResponse {
	if target == "" {
		return nil
	}
	network, addr := "tcp", target
	if after, ok := strings.CutPrefix(target, "unix:"); ok {
		network, addr = "unix", after
	}
	return func(ctx context.Context, req node.PairRequest) node.PairResponse {
		var method, path string
		var body io.Reader
		switch req.Action {
		case "claim":
			if len(req.Body) == 0 || len(req.Body) > 8<<10 {
				return node.PairResponse{Status: http.StatusBadRequest, Error: "invalid pairing claim"}
			}
			method, path = http.MethodPost, "/api/cloud/pair/claim"
			body = bytes.NewReader(req.Body)
		case "status":
			if !validPairSessionID.MatchString(req.SessionID) {
				return node.PairResponse{Status: http.StatusBadRequest, Error: "invalid pairing session ID"}
			}
			method, path = http.MethodGet, "/api/cloud/pair/"+req.SessionID+"/status"
		default:
			return node.PairResponse{Status: http.StatusBadRequest, Error: "unsupported pairing action"}
		}
		httpReq, err := http.NewRequestWithContext(ctx, method, "http://rodeo.mesh"+path, body)
		if err != nil {
			return node.PairResponse{Status: http.StatusBadRequest, Error: err.Error()}
		}
		if body != nil {
			httpReq.Header.Set("Content-Type", "application/json")
		}
		transport := &http.Transport{
			DisableKeepAlives: true,
			DialContext: func(dctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(dctx, network, addr)
			},
		}
		res, err := transport.RoundTrip(httpReq)
		if err != nil {
			return node.PairResponse{Status: http.StatusBadGateway, Error: "local Rodeo server unavailable"}
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(res.Body, 16<<10))
		if err != nil {
			return node.PairResponse{Status: http.StatusBadGateway, Error: err.Error()}
		}
		return node.PairResponse{Status: res.StatusCode, Body: json.RawMessage(raw)}
	}
}
