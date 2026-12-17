# RIP-0001 · From a problem to a verified outcome

| Field | Value |
| --- | --- |
| Status | Draft |
| Type | Product |
| Created | 2026-12-12 |
| Scope | Problems, Goals, Inbox, Runs, Saved Checks and System |
| First pilot | Overlay first-use and return visits, then memory quality |
| Decision requested | Start with an unresolved user problem. Preserve useful work as the owner corrects the diagnosis. Introduce formal evaluation when a decision needs it. |

[Try the current sketch](http://127.0.0.1:4310/workbench.html) with Rodeo running locally. Choose **I don’t know yet**, use the sample quote and follow the clue. The [earlier comparison mock](http://127.0.0.1:4310/preview.html) illustrates a later decision with measurable criteria. Both use scripted examples and reset on refresh.

## Start before the question is clear

> Overlay feels dead. I don’t know why.

This could mean too few visitors, a confusing first experience, or no reason to return. A team could spend a week improving the wrong one. The first useful output should help the owner discover what they mean.

**Make the current assumption tangible.** Reconstruct one path from available project evidence. Cite what is known and identify the gap. With no usage history, an empty first screen supports a usability observation. It says nothing about how many people leave. Show one reversible sketch or an investigation that could change the next decision. If sources are unavailable, label the example hypothetical.

**Treat a correction as progress.** If the owner says people start in the extension, set aside the welcome page. Keep the sample article, follow-up task and any explicit preferences. Revisit the active tab and permission boundary. Explain what changed once. Let the owner undo the correction and inspect the earlier version. A stale claim must never become the next agent’s instruction.

**When the owner has no answer**, take a low-risk step permitted by the existing scope. Inspect an available trace, follow the product path, make a disposable example or prepare one question for an actual user. Keep unanswered questions visible. Ask the owner only when their answer changes the next action or permission is needed.

**When to measure.** A sketch can teach us what we want. A reproducible bug needs a failing example and proof of a fix. A claim about improved retention needs real exposure data. Choose evidence for the claim being made. Teams can stop with a useful diagnosis, artifact or decision while an outcome remains unknown.

## Product promise

An engineer should be able to leave Rodeo working on a hard problem, come back after an interruption, and answer three questions.

| Question | What the user should see | What Rodeo must keep |
| --- | --- | --- |
| **What is worth solving?** | A specific gap against a goal, its impact, and evidence that could disprove the diagnosis | Signal, affected population, baseline and competing explanations |
| **How will we know it worked?** | Comparable results for the current behavior and each proposed change, including regressions and unknowns | Frozen criteria, test inputs, candidate versions, deployment identity and observations |
| **What should we do differently next time?** | Prior decisions that apply here, what failed, and when to reconsider | Alternatives, supporting evidence, scope, later outcomes and contradictions |

Our product hypothesis is that preserving this history across agents, releases and repeated problems improves the quality of the next decision. We can test that claim even if every underlying model stays the same.

## Who this is for

Start with engineers who own a product over time. One example, a complaint or even a hunch is enough to begin. They already have a capable coding agent. Their hardest work involves uncertain designs, several repositories, regressions that show up late, or a second iteration weeks later.

A small, well-understood change should still take one prompt and one run. A user with a design question can stop at a recommendation. An owner who wants a measured product improvement needs a longer path with explicit opportunities to stop.

## The experience

A **Goal** describes a sustained outcome and holds the Problems that serve it. A **Problem** records one intervention or investigation and belongs to one Goal. A **Run** records one agent's attempt. A **Routine** can collect evidence across many Problems or propose new ones. The workspace is organized Goal → Problem → Run. See [Goals as problem sets](RIP-0010-goal-problem-sets.md).

1. **Describe the outcome.** Type a request or open an Inbox suggestion. Resolve project names, mentions and related goals from existing metadata. Show inferred read and write scope separately. If two projects fit equally well, ask one specific question before dispatch.
2. **Explore a concrete example.** Put a usable artifact next to the assumption it depends on. Offer a correction, a way to preserve part of it and a path for uncertainty. Introduce a plan when the owner wants to pursue the direction.
3. **Choose how far to go.** Offer one implementation by default for clear work. When alternatives predict different outcomes, show the disagreement and propose a test. A user can request independent designs or stop after comparing them.
4. **Follow the work.** At the top, show what is running, what is blocked, why and the next decision. Expand a task for its inputs, responsible agent, activity, output and transcript. Pause new work, cancel a task or retry only the failed part.
5. **Decide with evidence.** Put measured deltas and violated constraints above reviewer preferences. Show the options to revise, choose a qualifying candidate, collect more evidence or keep the baseline. A combined design gets its own trial.
6. **Follow through.** Keep release approval separate. When production evidence is required, show the deployed version, sample progress and next check. Route a regression back to the owner. Write the outcome and decision back to the Goal when resolved.

### Example decision screen

Illustrative values only. No Overlay measurements were collected for this proposal.

```text
Overlay / Memory quality                           Decision needed
Keep the baseline. Both candidates miss a required target.

Held-out replay                Baseline     A · Filter    B · Recall    Required
Injection precision               52%          70%           66%        +15 pp
Median injected tokens            800          520           540        −30%
Memory recall                     92%          88%           91%        ≥90%
Result                                         Blocked       Missed

A lost 4 points of recall. B missed precision by 1 point.
Next test   Inspect B’s irrelevant recalls on the development set.
            Keep the final evaluation set sealed.

[Revise B]   [Inspect evidence]   [Keep baseline]
```

The reviewer may prefer A. The recall constraint still blocks A. B is a plausible next experiment because it preserves recall and meets the token target. If a later candidate qualifies, the next decision is permission to observe it in shadow mode. The two-week product outcome remains open.

## How the infrastructure fits together

```mermaid
flowchart LR
    G[Goal and Saved Checks] --> S[Discovery]
    S --> I[Inbox suggestion]
    I -->|Owner opens draft| P[Problem]
    U[Direct request] --> P
    P --> H[Find a concrete example and name the unknowns]
    H --> J[Try a reversible sketch or inspect a clue]
    J -->|Correction| H
    J -->|Useful as is| M
    J -->|Commit to implementation| C[Agree on evidence for the claim]
    C --> A[Choose work and agents]
    A --> T[Durable tasks]
    T --> R[Agent runs and candidate snapshots]
    R --> E[Independent experiments]
    E --> D{Owner decision}
    D -->|Revise| T
    D -->|Keep baseline| M[Decision memory]
    D -->|Approve rollout| O[Observe deployment]
    O -->|Regression| P
    O -->|Outcome recorded| M
    M -->|Relevant prior decisions| P
    O --> G
```

**System** supplies agent defaults, availability, tools and quota information. **Runs** owns transcripts. **Problems** owns the decision and evidence. Keep these responsibilities visible in one Problem so the owner can act without reconstructing history across screens.

## Release plan

Deliver a usable workflow at each step. The first pilot tests whether an owner with incomplete information can steer useful work. Save durable execution and comparison infrastructure for tasks that reach implementation.

| Release | Product increment | Infrastructure | Exit demonstration |
| --- | --- | --- | --- |
| **0 · Find the problem** | Try a sketch, correct the premise, carry useful work forward | [Working with incomplete information](RIP-0009-incomplete-information.md) · [Goals as problem sets](RIP-0010-goal-problem-sets.md) | One missing data source and one contradictory clue change the proposed work without losing a pinned requirement. |
| **1 · Define success** | Choose evidence per criterion and preserve it across revisions | [0002](RIP-0002-evaluation-contracts.md) | Existing local checks block stale results. Add typed thresholds and independent verdicts for the pilot. |
| **2 · Compare with baseline** | One click compares the current implementation and one candidate. Resume after a restart. | Minimum [0003](RIP-0003-durable-execution.md) and [0004](RIP-0004-candidate-experiments.md) | Recover a completed baseline, rerun only the lost candidate, reproduce a guardrail failure and prevent promotion. |
| **3 · Track release outcomes** | Link a tested candidate to a rollout and follow it through a measurement window | [0005](RIP-0005-release-outcomes.md) | Late or incomplete data stays pending. A real regression reaches the owner once. |
| **4 · Reuse decisions** | Show a relevant earlier failure when planning the next change | [0006](RIP-0006-decision-memory.md) | An old conclusion is qualified or retired when evidence changes. |
| **5 · Discover problems** | Turn a persistent goal gap into a reviewable Inbox suggestion | [0007](RIP-0007-problem-discovery.md) · [0010](RIP-0010-goal-problem-sets.md) | Repeated signals update one suggestion. Dismissal starts no work. |
| **6 · Adapt the team** | Decompose work, assign specialists, test competing candidates and retry selectively | Full [0003](RIP-0003-durable-execution.md), [0004](RIP-0004-candidate-experiments.md) and [0008](RIP-0008-adaptive-orchestration.md) | On held-out tasks, the policy outperforms the best simpler workflow without more false approvals. |

**Current position.** Release 0 is a scripted prototype. Release 1 is partial. The [working implementation](../architecture.md) supports project checks, review and human observations. It lacks reproducible snapshots, machine-graded numeric targets and automated production follow-up. The release numbers above are planning milestones.

## Pilot and boundaries

Begin with the [uncertainty walkthrough](RIP-0009-incomplete-information.md). For the subsequent measurable pilot, use one repository, one fixture version, one baseline and one proposed memory policy. First reproduce the baseline twice. If it varies beyond a predeclared tolerance, resolve the measurement problem before judging a candidate. Require a deliberate failure case and an interruption test. Publish the comparison internally in the Problem even if the best decision is to keep current behavior.

Defer automatic deployment, rollback, arbitrary model-generated test commands, unrestricted cross-project memory, a separate workflow editor and a hosted worker fleet. The first pilot uses local execution with explicit trust boundaries. It can finish without production access.

### Test the experience before expanding it

Give an engineer who did not build the pilot three saved Problems with the agent names hidden. One has a convincing review and a failed guardrail, one lost a worker after completing the baseline, and one is waiting for production samples. Ask them to choose the next action and explain why. They should be able to keep the baseline, resume only the lost work, and identify the missing sample count without opening a transcript. Record mistakes and which evidence they looked for first. Fix any unsafe decision path before enabling automatic dispatch.

## How we decide whether to invest further

**For exploratory work**, ask the owner to explain what changed their mind and inspect what survived the correction. Look for unjustified claims, repeated context gathering and useful work discarded on a change of direction.

**For measurable implementation work**, among all eligible Problems started in a predeclared cohort, what fraction meet the frozen requirements without human repair and remain within guardrails through the required window? Count each Problem once. Report pending, abandoned and timed-out cases separately and keep them in the denominator. Separate offline-only tasks from production outcomes.

**Quality guardrails.** Track false approvals against independent adjudication, regressions after release, and missed viable candidates. Measure human intervention time, elapsed time, tokens and quota stalls separately. Cost breaks ties between approaches with comparable quality.

**Comparison.** Give the same unseen tasks to a strong single agent, the current design-review workflow and the proposed workflow. Match starting state and permissions, rotate providers, blind subjective reviewers, and report paired outcomes by task class with uncertainty. Include a matched-compute comparison. Reserve a second project to test whether gains transfer beyond Overlay.

**Stop rule.** If a replay cannot reproduce the baseline, fix the evaluator. If extra agents increase agreement without improving verified outcomes, keep the simpler route. If discovery produces repeated low-value alerts, return it to a silent preview. A pilot proves workflow feasibility. Broader quality claims need the paired evaluation.

## Decisions still open

| Decision | Proposed default | What would change it |
| --- | --- | --- |
| Who can revise the criteria? | The owner creates a new contract version and sees which results expire. | A demonstrated need for team approval on shared projects |
| When should Rodeo start a second implementation? | After a user approves a specific unresolved assumption and its test | Repeated measured gains for that task class under an explicit standing policy |
| What if production cannot be measured? | Allow closure as **Unverified** with a reason. Exclude it from verified successes. | A validated alternate evidence source agreed before rollout |
| When should work span repositories? | Show which repositories supply context. Start with one writable repository. | A pilot requiring coordinated changes, separate verification and a tested recovery plan |
