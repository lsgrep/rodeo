# RIP-0005 · Release outcomes and regression handling

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Standards |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Release 3 |
| Depends on | [Candidate identity](RIP-0004-candidate-experiments.md) |

**Today.** [Shipping](../../apps/server/src/services/smartShipService.ts), [Saved Checks](../../apps/server/src/services/routineEngine.ts) and [manual observations](../../apps/web/src/components/ProblemEvidence.tsx) are separate. A commit or push alone cannot establish which code served a user.

## Decision

Give a Problem an **Outcome** view that survives worktree cleanup. Show the actual deployment, eligible sample count, time remaining, last successful read, guardrail trend, accountable owner and the next decision. Allow owners to link a release performed outside Rodeo.

| State | Entry condition | Owner action |
| --- | --- | --- |
| Ready for rollout | Required pre-release evidence passes | Review scope, recovery plan and candidate digest |
| Awaiting deployment | Owner approves an exact candidate and cohort | Link deployment or revoke approval |
| Observing | Deployment identity and exposure match the approved scope | Inspect progress or pause further exposure |
| Inconclusive | Window closes with missing, contaminated or insufficient data | Extend explicitly, investigate or close unverified |
| Regressed | Required guardrail fails | Stop further promotion, inspect evidence and decide on rollback |
| Verified | Required outcome and guardrails pass for the full window | Accept and record the result |

## Measurement rules

Version the metric query, cohort, comparison population, timezone, start event, minimum sample, window and acceptable data delay. Ingest read-only measurements through Saved Checks or a scoped adapter. Deduplicate by deployment, source, window and metric version. Keep raw evidence references. A source outage is missing data. Never substitute zero.

For Overlay, require at least 500 eligible shadow turns and a false-negative rate at or below 3% before enabling enforcement. Define its denominator independently of total traffic. After rollout compare two weeks of useful memory rate and corrections against the prior two weeks, with a concurrent holdout where possible. Require a sampled citation audit at or above 90% under a declared sampling plan. Report uncontrolled comparisons as observational.

## Acceptance and recovery

Replay a release with a mismatched digest, duplicate events, late data, low volume and a guardrail breach. The wrong deployment never earns credit. One incident produces one actionable Inbox item with the last known good version and recovery steps. Confirm recovery through a fresh measurement. Reopen the affected Problem on a later confirmed regression while preserving its historical verdict.

**Open question.** Should Rodeo ever revert automatically? The proposed first release pauses promotion and requires explicit owner approval for external changes. Restoring a System Upgrades version only restores configuration.
