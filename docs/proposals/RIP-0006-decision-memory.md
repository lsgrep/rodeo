# RIP-0006 · Decision memory with supporting evidence

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Standards |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Release 4 |
| Depends on | [Evaluation contracts](RIP-0002-evaluation-contracts.md) · [Release outcomes](RIP-0005-release-outcomes.md) |

**Today.** The [Goal ledger](../../packages/protocol/src/index.ts) records previous runs and measurements. [Project context](../../apps/server/src/services/upgradeContext.ts) supplies definitions and repository excerpts. A future planner still has to reconstruct why an approach lost and whether the reason applies now.

## Decision

Show **Relevant decisions** beneath a new Problem brief. Each entry answers what was tried, what happened, what evidence supports the conclusion and what would justify another attempt. Let the owner inspect, exclude or challenge it before handing context to an agent.

> Example using the hypothetical Overlay replay. Filtering saved 35% of injected tokens but lost 4 points of recall. Reconsider it if the change specifically recovers missed memory-seeking turns. Evidence is offline only.

## Contract

- Record the project, linked Goal and Problem, alternatives, assumptions, chosen action, rejected options, decision maker, contract version, candidate digests, outcome and evidence links. Preserve abstentions and failed approaches. Keep operational failures distinct from evidence against an idea.
- Start retrieval with explicit project, component, metric version and failure type. Prefer comparable measurements over reviewer forecasts. Show why each record matched, its age and what differs. Use search over transcripts only to locate supporting material.
- Attach later outcomes as new events. A regression qualifies an earlier success. A changed evaluator or population marks the conclusion for revalidation. Keep contradictory records visible together.
- Keep records local and project-scoped by default. Require explicit scope to share between projects. Pass short, attributed excerpts as untrusted reference material. A prior recommendation cannot silently become a shared rule. Rule changes go through the existing versioned preview and approval flow.

## Acceptance and recovery

Test relevant, unrelated, stale, contradicted and excluded decisions on held-out follow-up problems. Compare repeated failed approaches, missed viable alternatives and verified outcomes with retrieval enabled and disabled. Removing a source must remove its excerpt from future prompts. Owners can disable retrieval without deleting run history.

**Open question.** When is semantic search useful? Measure missed matches with explicit metadata first. Add broader retrieval only if it improves the next decision without increasing irrelevant or stale guidance.
