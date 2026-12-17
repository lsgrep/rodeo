# RIP-0003 · Durable execution and recovery

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Standards |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Releases 2 and 6 |
| Depends on | [Evaluation identity](RIP-0002-evaluation-contracts.md) |

**Today.** [Problems](../../apps/server/src/problemRoutes.ts) stores completed operations in SQLite and guards concurrent changes in memory. The [orchestrator](../../apps/server/src/orchestrator/sessionOrchestrator.ts) already dispatches runs. Recovering an agent process alone cannot tell a user whether a comparison finished or a release action took effect.

## Decision

Persist the work needed to make a decision. After reconnecting, the owner should see “Baseline complete · candidate interrupted · resume candidate” with the completed evidence intact.

```mermaid
flowchart LR
    P[Approved plan] --> T[Task ready]
    T --> A[Attempt leased to worker]
    A --> E[Output validated and recorded]
    E --> D[Release dependent tasks]
    A --> U[Lease expired or connection lost]
    U --> R{Reconcile by run ID}
    R -->|Still active| A
    R -->|Output exists| E
    R -->|Safe to repeat| T
    R -->|Effect unknown| H[Ask owner to reconcile]
```

## Contract

- Start with SQLite records for tasks, attempts, artifacts and ordered events. A task declares dependencies, input fingerprint, allowed effects, retry limit and expected output. An attempt adds worker, run ID, lease generation and timestamps. Completion and release of dependents share a transaction.
- Persist dispatch intent before launching. Attach a stable operation ID to the run. Reconcile on restart before retrying. Reject completion from a superseded lease. Keep one writer per workspace and parallelize only isolated work.
- Reconnect from the last event sequence. Show assignments, public progress, evidence, blocked reasons, retries and decisions. Link to the run for details. Pause prevents new dispatch. Cancellation revokes the lease and records any unfinished cleanup.
- Never blindly retry an uncertain push, deployment or external mutation. Show the last known state and the external reference. Require reconciliation before advancing.

## Scope and acceptance

Release 2 needs just snapshot, baseline, candidate and comparison tasks. Release 6 adds general dependencies, conflict handling and selective invalidation. Reuse the local daemon and run adapters. An external queue adds operating cost before there is a second worker host.

Kill the daemon after baseline completion, during dispatch and after writing an artifact. On restart, recover completed work once, reject late duplicate completions and show one continuous timeline. Changing only the candidate must preserve the baseline. Disable new task dispatch to fall back to existing single runs while keeping history.

**Open question.** How long should large artifacts persist? Pin evidence for open decisions. Show storage use and affected decisions before pruning anything required for replay.
