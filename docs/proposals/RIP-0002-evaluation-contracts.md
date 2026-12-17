# RIP-0002 · Evaluation contracts

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Standards |
| Created | 2026-12-12 |
| Product | [RIP-0001](RIP-0001-problem-solving.md) · Release 1 |

**Today.** [Shared types and verdicts](../../packages/protocol/src/index.ts), [Problem routes](../../apps/server/src/problemRoutes.ts) and the [local runner](../../apps/server/src/services/problemEvaluation.ts) freeze a baseline and criterion rules, store check results, and support manual observations. A successful process exit cannot establish a numeric improvement on its own.

## Decision

Let the owner freeze a readable statement of success before implementation. Keep natural language as the entry point. Show a structured preview of each measured claim and how Rodeo will decide it.

| Field | Overlay example |
| --- | --- |
| Objective and population | Improve memory injection on eligible held-out turns |
| Measurement | Change in precision, candidate minus baseline, in percentage points |
| Required threshold | At least +15 points |
| Guardrail | Recall loss at most 2 points on turns that need memory |
| Source and stage | Versioned replay evaluator and fixture set, before release |
| Validity | Same cases and label policy for both arms. Declare minimum coverage and treatment of missing labels before running. |
| Evidence | Baseline and candidate identifiers, evaluator digest, numerator, denominator, paired delta, exclusions and timestamp |

The example is a draft. The owner must still define the precision denominator, label policy and minimum coverage. Display **Needs definition** until the evaluator can compute every required quantity.

## Rules

- Give each criterion a stable ID, stage, evidence source and role. Required targets and guardrails determine eligibility. Preferences rank eligible candidates. Subjective criteria name the rubric and accountable reviewer.
- Evaluate each requirement as **Pass**, **Fail** or **Unknown**. Missing data, stale evidence, zero denominators and insufficient samples are unknown. A failed required criterion blocks advancement. Unknown pauses the decision and identifies the missing evidence.
- Store the observed values and provenance separately from interpretation. A human note may satisfy a declared human observation. It cannot overwrite a measured failure. A reviewer may identify an invalid measurement and request a rerun.
- Version criteria explicitly. Reuse raw measurements only when inputs and metric definitions match. Recompute verdicts under the new version, retain the old verdict and invalidate affected approvals. Mark changes made after seeing results as exploratory until tested on fresh cases.

## Compatibility and acceptance

Existing Problems retain their original rules and manual evidence labels. A new comparison requires an explicit conversion preview. Removing the feature leaves previous histories readable.

Test the exact threshold, values just outside it, missing samples, a changed evaluator and a reviewer who votes for a failing candidate. The displayed verdict and the server decision must agree in each case.

**Open question.** How much measurement syntax belongs in the UI? Begin with typed comparisons and project-owned evaluators. A general expression editor can wait until real metrics exceed those options.
