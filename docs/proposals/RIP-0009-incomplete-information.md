# RIP-0009 · Working with incomplete information

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Product |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · First pilot |

**Today.** The [interactive sketch](http://127.0.0.1:4310/workbench.html) demonstrates a correction using simulated project evidence, four scripted directions and local state. Real context gathering, dependency tracking and agent execution remain proposed.

## Why

The owner can recognize an irrelevant solution before they can articulate the right problem. A request for a success metric at that point encourages false precision. The difficult product behavior is making an early interpretation cheap to disprove and a later correction cheap to act on.

## Decision

Make the first deliverable something the owner can react to. It could be a replay of a confusing interaction, a proposed change with a working control, a failing example, or a draft decision with an unresolved tradeoff. Start with the smallest one that would produce a meaningfully different next step if it were wrong.

| Available evidence | Appropriate work | Claim to avoid |
| --- | --- | --- |
| A hunch alone | Show a hypothetical case and a plausible alternative. Let the owner reject both. | The diagnosis is established. |
| One actual complaint | Reconstruct that path. Identify where the account ends and inference begins. | Most users experience this. |
| A contradictory clue | Locate dependent work, explain what expires and revise the artifact. | The new clue explains every case. |
| A reproducible failure | Preserve the example and verify a scoped fix. | The fix improves the whole product. |
| A defined outcome with a credible signal | Offer [formal evaluation](RIP-0002-evaluation-contracts.md) and [observation](RIP-0005-release-outcomes.md). | A clean replay proves a live outcome. |

## What the supervisor keeps

For each revision, retain the original request, source references with scope and freshness, tentative assumptions, owner instructions, artifacts and which assumptions each artifact relies on. Keep the distinction between a user preference and a claim about other users. A pinned preference remains visible even if it conflicts with a new clue. Surface the conflict before applying it.

When corrected, preserve old artifacts for inspection, mark incompatible work obsolete, cancel dependent work that has yet to start and recheck any reused outputs. An agent already working on an obsolete premise may return its result for the record. It cannot replace the current draft. An unrelated correction should leave completed work alone.

Use a second agent when it can supply a missing perspective, inspect a different source or challenge a consequential assumption. Agreement alone adds no evidence. When the agents remain uncertain, show what the owner can safely do today and what would change that advice.

## Walkthrough and release test

Start with “Overlay feels dead” and withhold analytics. Let the owner try a first-visit sketch. Pin a requirement and introduce a report from the extension. The next draft should use the active page, explain the permission boundary and preserve the requirement. Try a restricted page. A paste fallback should remain available. Undo the clue and confirm the earlier draft is still usable.

Then give the pilot owner an unrelated report that the issue is getting people to return. If the team proposes a better home screen, challenge it with a user who never reopens the product. The proposal must acknowledge who it cannot help. End with a useful next action even if the owner refuses to choose a root cause.

Reject a pilot that invents missing observations, requires analytics to begin, silently drops owner constraints or promotes a sketch to live work. Keep the existing direct path for well-defined tasks.

**Open question.** How much uncertainty should be visible at once? Begin with one working interpretation and the strongest objection beside the artifact. Keep alternative explanations and the revision trail one action away.
