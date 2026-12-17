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
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"path/filepath"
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
	flag.StringVar(&home, "home", home, "Rodeo data directory, which holds device.key")
	stdio := flag.Bool("stdio", false, "run as the local server's sidecar: tokens on stdin, status on stdout")
	deviceID := flag.String("device", "", "device ID (-stdio); otherwise read from cloud.json")
	socket := flag.String("socket", "", "private Rodeo mesh socket")
	expose := flag.Uint("expose", 0, "serve this local port, such as Rodeo's 4310, on the mesh address at port 4310")
	local := flag.String("local", "http://127.0.0.1:4310", "local Rodeo server, which renews the sign-in")
	serveEcho := flag.Bool("echo", false, "answer echo requests on port 7")
	target := flag.String("ping", "", "echo against this peer, then exit")
	count := flag.Int("count", 5, "echo requests to send with -ping")
	fetch := flag.String("get", "", "fetch this URL on a peer through the mesh, then exit")
	rotate := flag.Duration("rotate", 2*time.Minute, "how often to rotate the quantum-resistant key")
	verbose := flag.Bool("v", false, "log connection details to stderr")
	flag.Parse()

	key, err := loadDeviceKey(home)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	var token func(context.Context) (string, error)
	name := ""
	if *stdio {
		if *deviceID == "" {
			log.Fatal("-stdio needs -device")
		}
		tokens := newStdinTokens()
		go tokens.read(os.Stdin, stop)
		token = tokens.get
	} else {
		c := cloud{home: home, local: *local}
		_, me, err := c.read()
		if err != nil {
			log.Fatal(err)
		}
		*deviceID, name, token = me.ID, me.Name, c.accessToken
	}
	logf := func(string, ...any) {}
	if *verbose || *stdio {
		logf = log.Printf
	}
	n, err := node.Start(ctx, node.Config{
		RelayURL:    *relayURL,
		DeviceID:    *deviceID,
		DeviceKey:   key,
		AccessToken: token,
		DeviceKeys:  deviceKeys(token),
		RotateEvery: *rotate,
		Logf:        logf,
	})
	if err != nil {
		log.Fatal(err)
	}
	defer n.Close()
	if *socket != "" {
		if err := n.Expose(meshRodeoPort, "unix:"+*socket); err != nil {
			log.Fatal(err)
		}
	} else if *expose != 0 {
		// Every device's address is its own, so peers and the gateway always find Rodeo on 4310.
		if err := n.Expose(meshRodeoPort, fmt.Sprintf("127.0.0.1:%d", *expose)); err != nil {
			log.Fatal(err)
		}
	}
	if *stdio {
		report(ctx, n, os.Stdout)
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
