package traffic

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestBurstIsolationAndRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var counters Counters
		q := NewQueue(&counters)
		large := make([]byte, 1345)
		for range 8 {
			if !q.Try(large, nil) {
				t.Fatal("initial burst diverted")
			}
		}
		if q.Try(large, nil) || !q.Try([]byte("short"), nil) {
			t.Fatal("bulk exhausted short-frame budget")
		}
		for range 3 {
			time.Sleep(40 * time.Millisecond)
			if q.Try(large, nil) {
				t.Fatal("continuous bulk switched back too early")
			}
		}
		time.Sleep(50 * time.Millisecond)
		if !q.Try(large, nil) {
			t.Fatal("datagram path did not recover")
		}
		if got := counters.Snapshot(); got.Diverted != 4 || got.QueueFull != 0 {
			t.Fatal(got)
		}
	})
}

func TestFullAndClosedQueue(t *testing.T) {
	var counters Counters
	q := NewQueue(&counters)
	closed := make(chan struct{})
	for range cap(q.Out) {
		q.Out <- nil
	}
	if q.Try([]byte("full"), closed) {
		t.Fatal("full queue swallowed packet")
	}
	close(closed)
	<-q.Out
	if q.Try([]byte("closed"), closed) {
		t.Fatal("closed path accepted packet")
	}
	if got := counters.Snapshot(); got.QueueFull != 1 || got.Diverted != 0 {
		t.Fatal(got)
	}
}
