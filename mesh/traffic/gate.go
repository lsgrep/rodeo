// Package traffic controls admission to the mesh's optional datagram path.
package traffic

import (
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/time/rate"
)

// Counters accumulate across transport upgrades. A diversion is an attempt
// to use the baseline socket, not a dropped frame.
type Counters struct {
	Sent, Received, Diverted, QueueFull, SendErrors, SocketDrops, TunnelDrops atomic.Uint64
}

// Stats reports local observations. A successful QUIC send does not imply
// delivery. Compare Sent and Received across a quiet link to estimate loss.
type Stats struct {
	Sent, Received, Diverted, QueueFull, SendErrors, SocketDrops, TunnelDrops uint64
}

func (c *Counters) Snapshot() Stats {
	return Stats{
		Sent: c.Sent.Load(), Received: c.Received.Load(),
		Diverted: c.Diverted.Load(), QueueFull: c.QueueFull.Load(),
		SendErrors: c.SendErrors.Load(), SocketDrops: c.SocketDrops.Load(), TunnelDrops: c.TunnelDrops.Load(),
	}
}

// Queue is per sending session. Independent budgets reserve space for short
// frames (often interactive traffic or ACKs) during full-MTU transfers.
// Together they allow an immediate burst of half quic-go v0.66's 32-entry
// HTTP/3 receive queue. This limits admission, not end-to-end packet loss.
type Queue struct {
	Out      chan []byte
	stats    *Counters
	small    *rate.Limiter
	mu       sync.Mutex
	large    *rate.Limiter
	lastBulk time.Time
}

func NewQueue(stats *Counters) *Queue {
	const burst = 8
	// Refill each class over one millisecond, with no timer or waiting sender.
	const perSecond = burst * 1000
	return &Queue{
		Out: make(chan []byte, 2*burst), stats: stats,
		small: rate.NewLimiter(perSecond, burst),
		large: rate.NewLimiter(perSecond, burst),
	}
}

// Try returns false to send on WebSocket instead. Never block a relay reader
// on a slow destination or put another copy on both paths.
func (q *Queue) Try(frame []byte, closed <-chan struct{}) bool {
	select {
	case <-closed:
		return false
	default:
	}
	if !q.allow(len(frame)) {
		q.stats.Diverted.Add(1)
		return false
	}
	select {
	case q.Out <- frame:
		return true
	case <-closed:
		return false
	default:
		q.stats.QueueFull.Add(1)
		return false
	}
}

func (q *Queue) allow(size int) bool {
	if size < 1024 {
		return q.small.Allow()
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.allowLarge(time.Now())
}

// After a burst keep large frames on the reliable path until a quiet gap.
// Switching back on every token refill would reorder a continuous download.
func (q *Queue) allowLarge(now time.Time) bool {
	if now.Sub(q.lastBulk) < 50*time.Millisecond || !q.large.AllowN(now, 1) {
		q.lastBulk = now
		return false
	}
	return true
}
