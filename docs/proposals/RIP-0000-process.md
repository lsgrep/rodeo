# RIP-0000 · How Rodeo Improvement Proposals work

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Meta |
| Created | 2026-12-12 |

## Why

A product decision can outlive several implementation attempts. Someone returning to a problem should be able to find the decision, the tradeoff we accepted and the evidence that would change it.

## Proposal

Use one numbered document for each decision that could be accepted or rejected separately. Use **Product** for a user experience and release plan, **Standards** for behavior shared across components and **Meta** for the process. Keep implementation tasks in the associated work item.

1. Add the next unused four-digit number to the [register](README.md). Create a file named `RIP-NNNN-short-title.md`. Proposal numbers are independent of app releases, configuration versions and Problem revisions.
2. Start in **Draft**. State current behavior, including partial implementation. Name the decision, affected user, proposed behavior, alternative, failure case, acceptance test and unresolved choices. Link dependencies and the code that exists.
3. Mark **Accepted** when the product owner records the decision, scope and date. A draft may be narrowed before acceptance. Record **Rejected** or **Withdrawn** with a reason if work stops.
4. Mark **Final** when the stated scope is available and the proposal links to verification, limitations and recovery instructions. Record a replacement as a new proposal, link both directions and mark the old one **Superseded**. Retain its number and evidence.

Update the register when status changes. Git records edits. The product UI need not parse these files.

## Review test

A reviewer can identify the intended user action, name what would block it, and locate the evidence for a claimed implementation. A proposal with unresolved release blockers stays in Draft.

## Open question

Should the register eventually appear in System? Keep it in the repository until users need to inspect product decisions while operating Rodeo. System Upgrades continues to version local configuration.
