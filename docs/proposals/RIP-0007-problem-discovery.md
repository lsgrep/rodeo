# RIP-0007 · Discovering problems worth solving

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Product |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Release 5 |
| Depends on | [Release outcomes](RIP-0005-release-outcomes.md) · [Decision memory](RIP-0006-decision-memory.md) |
| Related | [Goals as problem sets](RIP-0010-goal-problem-sets.md). A metric watch is one trigger for scheduled discovery. |

**Today.** [Routines](../../apps/server/src/services/routineEngine.ts) respond to schedules, CI and checks. [Goals and Inbox](../../packages/protocol/src/index.ts) can show trends and actionable items. A signal still needs an owner to determine whether it represents a real product problem.

## Decision

Start with an opt-in watch on one Goal. A sustained gap opens a single **Suggested problem** in Inbox. Existing automation keeps its current behavior. A suggestion consumes no implementation quota and starts no work.

### Example suggestion

> **Segue · Search visibility fell on previously high-traffic pages**
>
> Two complete weekly windows fell below the agreed target. Coverage is complete for the monitored pages. A change in search demand could also explain the decline. Compare impressions and click-through rate by query before changing content.
>
> **Inspect evidence** · **Create draft** · **Snooze** · **Dismiss**

This example is hypothetical. A missing data source would produce a connection issue instead of a diagnosis about the product.

## Admission and ranking

1. Check freshness, sample size, comparable periods and metric definitions. Route instrumentation problems to their owner.
2. Require a configured threshold and persistence window. Allow an explicit critical guardrail to bypass the wait. Associate a known release regression with its existing Problem.
3. Group by project, Goal, metric and affected population. Update the existing suggestion with new evidence. Respect snoozes and record the reason for dismissal. Reopen only after recovery and recurrence or a material change in severity.
4. Show observed impact, confidence in the evidence, urgency and reversibility separately. Rank confirmed guardrail breaches first, then sustained gaps. Propose a low-risk diagnostic that could disprove the leading explanation. Link relevant decisions and label hypotheses.
5. **Create draft** carries over evidence, objective and suggested scope. The owner checks the brief before requesting a plan. Keep routine edits behind System Upgrades.

## Acceptance and fallback

Run in silent mode against prior windows before exposing suggestions. Replay a genuine drop, seasonality, an outage, repeated events and a dismissed issue. Measure owner-confirmed relevance, missed known incidents, duplicate suggestions and downstream verified improvements. Disable the watch without affecting existing routines or open Problems.

**Open question.** Which signals deserve a default watch? Start with owner-selected Goals and release guardrails. Require evidence of relevance before widening the feed.
