# RIP-0004 · Comparable candidate experiments

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Standards |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Releases 2 and 6 |
| Depends on | [Contracts](RIP-0002-evaluation-contracts.md) · [Recovery](RIP-0003-durable-execution.md) |

**Today.** [Design comparison](../../apps/server/src/services/designComparison.ts) compares proposals. One implementation proceeds in a mutable worktree. [Local checks](../../apps/server/src/services/problemEvaluation.ts) inspect that workspace. The user cannot replay two preserved implementations against identical inputs.

## Decision

Add **Compare with baseline** to Result. Start with the current implementation and one candidate. Show the exact version, cases, measured values, deltas and failed examples for each criterion. Keep the baseline available as a legitimate choice.

## Experiment protocol

1. Record the hypothesis and the result that would refute it. Freeze the contract and define repeat count, seeds, allowed variation, exclusions and tie policy before viewing scores.
2. Capture the baseline commit and each candidate as a reconstructable snapshot with file modes, additions and deletions. Record a digest per repository. Exclude secrets, ignored local state and unrelated files. Block execution if required inputs cannot be reconstructed.
3. Pin the evaluator, dependencies, environment and fixture version independently of candidate code. Restore each arm in a clean execution environment with scoped permissions and network off by default. Require explicit approval for additional access. Label existing worktree checks separately until this isolation exists.
4. Keep final labels and cases out of implementation prompts. Use development fixtures for diagnosis. Rerun the baseline to detect instability. Save paired per-case results and coverage. If a case fails to execute, report it for both arms and apply the declared missing-data policy.
5. Apply hard constraints first. Compare eligible candidates on the declared objective. Surface ties and uncertainty. A reviewer can recommend a follow-up experiment. A hybrid or revised implementation gets a new snapshot and a full evaluation.

## First pilot

Replay cases requiring memory, irrelevant memory, stale facts and contradictions. Require precision gain of at least 15 percentage points, median injected tokens down at least 30%, and recall loss no greater than 2 percentage points. These are proposed Overlay targets. The [example screen](RIP-0001-problem-solving.md) demonstrates why an average score could select an unsafe change.

## Acceptance and fallback

Reproduce a known pass, a recall regression, a tie, an unstable baseline and a missing fixture. Verify a changed evaluator prevents reuse, restoring a candidate reproduces its digest and a rerun cannot quietly replace an earlier failure. If isolation or fixtures are unavailable, retain ordinary local checks and label the comparison unavailable.

**Open question.** Which clean execution environment should ship first? Validate one local runtime against the pilot’s dependency and isolation needs before standardizing on a container or VM provider.
