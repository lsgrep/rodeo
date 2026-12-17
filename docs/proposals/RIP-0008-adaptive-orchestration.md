# RIP-0008 · Choosing the right team for each problem

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Standards |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Release 6 |
| Depends on | [Durable execution](RIP-0003-durable-execution.md) · [Candidate experiments](RIP-0004-candidate-experiments.md) · [Decision memory](RIP-0006-decision-memory.md) |

**Today.** [Task Master](../../apps/server/src/orchestrator/taskMaster.ts) routes work, [Swarm](../../apps/server/src/orchestrator/masterSupervisor.ts) evaluates stages, and [Problems](../../apps/server/src/problemRoutes.ts) hands an implementation plan to a single agent. [Quota information](../../apps/server/src/services/agentQuota.ts) is available separately. The user cannot see why an additional agent would improve a particular decision.

## Decision

Make the supervisor propose the next action with a reason, expected deliverable and stopping condition. Reuse existing execution adapters. The plan remains visible in Problems throughout. A user can inspect the proposed split, change an assignment, approve an experiment or stay with one agent.

| Situation | Next action | Stop or escalate when |
| --- | --- | --- |
| Clear fix with reliable tests | One implementer and independent verification | Required evidence passes or a new assumption fails |
| Uncertain design with measurable consequences | Independent designs, then a discriminating experiment | One qualifies, none qualify or the result is inconclusive |
| Subjective design disagreement | Two fresh reviewers score an agreed rubric with author labels hidden and order randomized | A material disagreement goes to the owner with both rationales |
| Independent components | Separate ownership and isolated workspaces, then an integration task | Conflicting edits or an interface change invalidate affected dependents |
| A required test fails | Route the failing case to its owner and preserve unrelated work | Retry allowance runs out or the same failure recurs without new evidence |
| Missing evidence or unavailable provider | Restore the measurement, wait, or offer an equally qualified substitute | No qualified option exists or expanded access is required |

## Coordination rules

A task declares inputs, allowed repositories and paths, expected artifact, acceptance checks, dependencies and retry limit. Assign one writer per edit scope. Version interface agreements before parallel work. Integrate only compatible outputs and run the full release checks against the integrated candidate. A multi-repository candidate pins every base and output, deployment order and recovery action. Approval covers that exact set.

For independent proposals, isolate drafts until submission. Preserve the original options, each review and material dissent. Voting can rank subjective preferences. A majority cannot override a hard failure. A synthesis must name the contributions and conflicts resolved, then compete as a fresh candidate.

Rank qualified agents by demonstrated quality on comparable tasks, tool access and independence from the author. Treat unknown quota as unknown. Use remaining quota, latency and cost to choose among comparable choices. Respect explicit user limits. If quality would drop, offer to wait for quota reset or ask the owner. Record the agent, model, context and rationale for each handoff.

## Acceptance and fallback

Replay quota exhaustion mid-task, conflicting edits, an interrupted reviewer, a tied vote and a hybrid that fails integration. Preserve valid work and show exactly what needs repeating. Compare against single-agent and fixed-team routes on the [product evaluation](RIP-0001-problem-solving.md). Keep automatic routing opt-in until it improves verified outcomes. The owner can return to explicit assignment at any decision point.

**Open question.** When can a task change providers without approval? Begin with a user-approved pool of equivalent reviewers. Require an explicit decision for changes to write scope, external data sharing or release authority.
