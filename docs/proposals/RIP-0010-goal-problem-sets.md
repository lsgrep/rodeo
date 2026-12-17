# RIP-0010 · Goals as problem sets

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Product |
| Created | 2026-12-13 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Steps 1–3 alongside Release 0, scheduled discovery in Release 5 |
| Amends | [RIP-0001 · The experience](RIP-0001-problem-solving.md#the-experience) |
| Related | [Problem discovery](RIP-0007-problem-discovery.md) · [Incomplete information](RIP-0009-incomplete-information.md) · [Decision memory](RIP-0006-decision-memory.md) |

**Today.** Goals and Problems are separate features. Each defines success, runs work and keeps history. A [Goal](../../packages/protocol/src/index.ts) has a metric, a checklist and a ledger of runs. Goals and Routines replaced the earlier RSI loops ([database](../../apps/server/src/db/database.ts)). **Run Cycle** dispatches an autonomous worktree run whose result waits in Inbox ([server](../../apps/server/src/index.ts)). It has no plan, evaluation contract or review. A Problem has all three but no link to a Goal. The [Problems view](../../apps/web/src/components/Problems.tsx) is a flat list filtered by project. Goals has its own page.

## Why

An owner cannot see which Problems serve which outcome. A measurable Problem restates its Goal's target in its own criteria. Goal cycles skip the review that Problems enforce. Rodeo cannot learn which kinds of Problems move a Goal, because nothing connects them.

## Decision

**A Goal is the outcome. Problems are the work.**

- A **Goal** states what the owner wants in their own words. "Overlay feels dead" is enough to start. Metrics, guardrails and Saved Checks are optional and can arrive once someone knows how to measure the outcome. Finding that measure can itself be a Problem.
- A **Problem** can stand alone or serve one Goal. A Problem is one workable unit: a diagnosis, sketch, fix or experiment with its own criteria and evidence. Planning, evaluation and review stay as they are.
- **Problems are the only way a Goal gets work done.** Remove Run Cycle. A Goal's history becomes the outcomes of its Problems.
- **Rodeo's main job is to grow a workable problem set for each Goal.** It proposes the next few Problems from what the Goal and its earlier Problems have shown. It does not decompose the whole Goal upfront.

Only saved Goals represent outcomes. **Standalone problems** groups one-off work by project and appears only when it has Problems or pending suggestions. Owners can link that work to a Goal later.

## The workspace

The workspace follows Project → Goal → Problem → Attempt. Standalone Problems sit directly under the Project.

Illustrative values only.

```text
Overlay
▾ Make Overlay worth returning to             2 open · 1 solved · 2 suggested
    7-day return rate        not measured yet
    ● Diagnose why first visits end in under 30s           Working
    ● Show saved memory in the extension popup             Review
    ✓ Fix blank welcome page on restricted tabs            Solved · no measurable effect
    ○ Measure return visits from extension events          Suggested   [Accept] [Edit] [Dismiss]
    ○ Interview two users who stopped after day one        Suggested   [Accept] [Edit] [Dismiss]
▸ Standalone problems                         1 open
```

- **Sidebar.** Goals for the selected project, each expandable to its Problems. Open counts and suggestions show without expanding.
- **Goal page.** The outcome statement, optional metrics, the problem set grouped by state and what solved Problems changed. Actions: **Find problems**, **Add problem**, **Schedule discovery**.
- **Problem page.** The current Problem detail with a breadcrumb to its Goal.
- **Composer.** A new request proposes the matching Goal, as in RIP-0001 step 1. The owner can pick another or create one. Choosing **No goal** keeps the Problem standalone.
- Existing `#problems/<id>` links keep working.

### Problem states within a Goal

| State | Meaning |
| --- | --- |
| Suggested | Proposed by Rodeo. No work started and no implementation quota used. |
| Open | Created or accepted by the owner. Ready to plan. |
| Working | Planning, attempts or review in progress. Groups the existing Problem states. |
| Solved | Accepted. Outcome recorded against the Goal: moved it, no measurable effect, or unknown yet. |
| Dropped | Closed without solving. The reason is kept. |

### Adjusting the problem set

Rodeo proposes and the owner decides. From the Goal page the owner can:

- Edit a Problem's title and brief before planning. After a plan exists, an edit creates a new revision as today.
- Reorder by priority. Discovery reads the order.
- Move a Problem to another Goal. Attempts and evidence move with it.
- Drop a Problem with a reason.
- Accept, edit or dismiss a suggestion, or merge it into an overlapping Problem. Dismissal asks for an optional reason.
- Promote a Problem that is too broad to plan into a new Goal. It becomes that Goal's first Problem.

Record every adjustment. These records are the data for goal-level learning later.

## Finding problems

**Find problems** asks Rodeo for up to three suggestions for one Goal.

Inputs are the Goal statement and metrics, project context, the Goal's Problems and their outcomes including dropped ones, dismissed suggestions with reasons, and recent signals such as CI failures and Saved Check results.

Each suggestion states:

- what it would resolve and why that serves the Goal
- the evidence behind it and what would disprove it
- the kind of work: diagnose, sketch, fix or measure

Prefer the Problem whose result would most change the next decision ([RIP-0009](RIP-0009-incomplete-information.md)). Early on that is usually a diagnosis or a way to measure. Later it is a fix for a confirmed cause.

The [RIP-0007](RIP-0007-problem-discovery.md) rules apply. Update an existing suggestion instead of adding a duplicate. Do not re-propose a dismissed suggestion or dropped Problem unless new evidence appears. Cap open suggestions per Goal so an unattended Goal does not pile up.

### Scheduled discovery

A Routine can run Find problems on a schedule, after a CI event or when a Saved Check changes. Its output goes to the Goal page and to Inbox as a new `problem_suggestion` item. It never starts work. The RIP-0007 metric watch becomes one trigger for this Routine.

## Recorded now, learned from later

Goal-level self-improvement is out of scope. It depends on data that is cheap to record now and impossible to reconstruct later. Record:

- For each suggestion: its inputs, whether the owner accepted, edited, merged or dismissed it, and the reason.
- For each Problem: whether Rodeo or the owner proposed it, its kind, its cost and its outcome against the Goal.
- For each Goal: metric readings over time, linked to the Problems solved before each reading.

A later proposal can use these records to learn which kinds of Problems move which Goals and to change how discovery ranks suggestions.

## Migration

- Existing Goals keep their metrics and status. The run ledger stays as read-only history.
- Remove Goal checklists. Offer to turn unchecked items into Open Problems.
- Existing Problems without a Goal remain standalone in their project. The owner can link them later.
- Routines that dispatch runs keep working, and their runs stay in the Goal's history. Converting them to discovery Routines is a separate decision.

## Release steps

| Step | What the owner gets | Exit test |
| --- | --- | --- |
| **1 · Link** | One workspace with Goals holding Problems. Standalone Problems grouped by project. Run Cycle removed. | Every existing Problem and Goal appears in the tree after migration. Old Problem links open. A one-line fix still takes one prompt. |
| **2 · Adjust** | Edit, reorder, move, drop and promote | A moved Problem keeps its attempts and evidence. Every adjustment appears in the record. |
| **3 · Find problems** | Suggestions on demand for one Goal | The acceptance test below |
| **4 · Schedule** | A discovery Routine and Inbox suggestions | A scheduled run with no new evidence creates no new suggestion. |
| **Later** | Goal-level learning | A separate proposal |

## Alternatives

- **Automatic Goal per project.** Rejected. A placeholder can look like an outcome the owner set. Discovery and outcome reporting require a saved Goal.
- **Plan the whole Goal upfront.** Rejected. It produces an epic that goes stale after the first finding. Growing the set from evidence lets a disproved diagnosis reshape the rest.
- **Nested Goals.** Deferred. Promoting a broad Problem to a Goal covers the common case without a tree of unknown depth.

## Acceptance test

Create "Make Overlay worth returning to" with no metric. Find problems returns at most three suggestions, each with evidence and a way to disprove it. At least one helps establish a measure. Accept one, edit one and dismiss one with a reason. Run Find problems again. The dismissed suggestion does not return and the accepted one is not duplicated. Solve the accepted Problem and record "no measurable effect". The Goal page shows the outcome, and the next suggestions account for it. Request a one-line fix without choosing a Goal. It appears under Standalone problems in one prompt. Moving it to a Goal removes the empty group.

Reject a release that starts work from a suggestion without owner action, loses attempts when a Problem moves or leaves an existing Problem out of the tree.

## Open questions

- **Multiple Goals per Problem?** Start with at most one. Revisit if owners duplicate Problems across Goals.
- **Cross-project Goals.** A Goal belongs to one project today. An infrastructure Goal can span repositories. Start with one project and wait for demand.
- **Related standalone Problems.** When several standalone Problems share a theme, Rodeo could suggest a new Goal. Decide after step 3.
- **Navigation label.** Name the merged workspace **Goals**. RIP-0001 calls it Problems. Confirm with the pilot owner.
