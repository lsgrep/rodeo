# Rodeo architecture

**Design review · 12 December 2026**

See the [product plan](proposals/RIP-0001-problem-solving.md) for release priorities and the [Rodeo Improvement Proposals](proposals/README.md) for individual design decisions.

Sections 1 and 2 describe the working tree. Problems can now require local checks and recorded outcomes alongside design and code review. Section 3 describes the longer-term design, including experiments across candidates and automatic observation.

## 1. System map today

```mermaid
flowchart TB
    UI["React workspace<br/>Problems · Runs · System"] <-->|"HTTP · NDJSON · WebSocket"| L["Loopback listener"]
    L <-->|"Unix socket"| API["Session host · Fastify"]
    API --> P["Problems<br/>Design, review, acceptance"]
    API --> U["System Upgrades<br/>Preview, apply, restore"]
    S["Schedule · CI · checks"] --> R["Routine engine"]
    API --> R
    P --> D["Planning sessions<br/>Claude or Claude + Codex"]
    P --> V["User-triggered verification<br/>Git · Make · package scripts"]
    V --> G
    P -->|"Selected design"| O["Solo execution"]
    R --> O
    R --> C["Saved checks and reports"]
    O --> CLI["CLI adapters<br/>Claude · Codex · Antigravity"]
    CLI --> G["Git checkout or worktree"]
    API -->|"Separate action"| SH["Smart Ship"] --> G
    P -.-> DB[("SQLite<br/>Problems · runs · configuration versions")]
    U -.-> DB
    O -.-> DB
```

The diagram shows the primary routes. Dotted edges show storage. Planning uses dedicated CLI calls. The workspace and database are local, and the configured agent providers can receive project excerpts. A Git worktree separates changes but does not sandbox a process.

**Problems supervisor.** The Problems supervisor gathers context, validates structured replies, streams activity and stores reviews. Its implementation path calls `dispatchSolo`. The numbered steps in a Problem are text handed to one agent.

| Responsibility | Implementation |
| --- | --- |
| UI, API, event delivery | [Problems](../apps/web/src/components/Problems.tsx) · [Server](../apps/server/src/index.ts) · [Shared types](../packages/protocol/src/index.ts) |
| Context, planning and decisions | [Repository context](../apps/server/src/services/upgradeContext.ts) · [Problem routes](../apps/server/src/problemRoutes.ts) · [Supervisor](../apps/server/src/services/problemSupervisor.ts) · [Design comparison](../apps/server/src/services/designComparison.ts) |
| Routing and execution | [Session orchestrator](../apps/server/src/orchestrator/sessionOrchestrator.ts) · [CLI runner](../apps/server/src/adapters/cliRunner.ts) |
| Operations | [Routines](../apps/server/src/services/routineEngine.ts) · [Configuration history](../apps/server/src/db/systemVersions.ts) · [Git](../apps/server/src/git/gitService.ts) · [Shipping](../apps/server/src/services/smartShipService.ts) |

### Session lifetime

[The listener](../apps/server/src/runtime/facade.ts) owns the loopback port and forwards HTTP and WebSocket traffic over a private Unix socket. A separate control connection tells [the session host](../apps/server/src/runtime/host.ts) how many listeners remain. One host per data directory holds an exclusive lock, opens the database, runs the orchestrators and keeps the PTYs and their output buffers alive. Only a cold host startup reconciles stale runs.

Losing the listener drops network connections. The host keeps working until it can save the final result. On reconnect the dashboard refreshes persisted state, receives live progress and requests a terminal replay without spawning another agent. Use `npm run test:restart` to exercise both SIGTERM and SIGKILL.

### Goal orchestration

The source and npm launchers start the same [session host](../apps/server/src/sessionHost.ts). It registers [Goals and Problems](../apps/server/src/goals/index.ts) with the [server](../apps/server/src/index.ts), including routes, snapshots and launch references. The [web entry point](../apps/web/src/main.tsx) loads [the workspace](../apps/web/src/goals/index.tsx). The extension interface lets tests boot a minimal server. Every distributed build includes Goals.

Run `npm run test:modules` to verify the module boundaries and `npm run test:cli` to exercise the installed release. See [Releasing Rodeo](releasing.md).

## 2. How a Problem becomes a decision today

```mermaid
flowchart TD
    Q["Request + one project<br/>Related definitions and excerpts from multiple repos"]
    Q --> M{"Planning mode"}
    M -->|"Single"| S["Claude proposes alternatives"]
    M -->|"Compare"| B["Claude writes one brief<br/>Shared acceptance criteria"]
    B --> A["Claude design"]
    B --> C["Codex design"]
    A --> J["Fresh Claude review<br/>Randomized A and B, names withheld"]
    C --> J
    J --> X["Per-criterion preferences<br/>A, B or optional combination"]
    S --> H{"User chooses design<br/>and implementation agent"}
    X --> H
    H --> C0["Freeze baseline commit and evidence requirements"]
    C0 --> I["One run in an isolated worktree<br/>Primary repository"]
    I --> E["Agent report + filtered diff<br/>Evidence fingerprint"]
    E --> R{"Required checks<br/>pass on this result?"}
    R -->|"Fail or stale"| F
    R -->|"Yes or none required"| V{"Fresh Claude review<br/>Pre-release criteria pass?"}
    V -->|"Fail or unknown"| F["User revises direction<br/>Same or different agent"]
    F -->|"New run, same worktree"| I
    V -->|"Pass"| T{"Required observations met?"}
    T -->|"Missing"| A["Record a source and observed outcome"] --> T
    T -->|"Missed"| F
    T -->|"Yes or none required"| K{"User accepts and<br/>evidence still matches?"}
    K -->|"Changed"| E
    K -->|"Yes"| Z["Problem closed<br/>Shipping remains separate"]
```

- **Independence has limits.** The authors do not see each other's designs. One fresh Claude session judges both. Claude also writes the brief, authors one design and reviews the result. Withholding author names reduces an obvious cue but does not establish independent judgment. No panel votes. The hybrid is written by the judge and does not face a separate contest.
- **A plan can be expanded up to three times before implementation.** The original choices remain available, while each comparison round evaluates the two new proposals. Each new proposal has its own steps. Earlier reports persist across revisions, while the worktree changes in place.
- **Evidence requirements.** Before dispatch, each criterion can require a review, a review plus local checks, or a later observation. The server freezes the baseline and rules on the problem. Each attempt keeps check runs, reviews and user observations in SQLite. [Evaluation policy](../packages/protocol/src/index.ts) combines these records for the UI and server. The server verifies the current evidence before approving any transition.
- **Local checks.** The [runner](../apps/server/src/services/problemEvaluation.ts) resolves check names from the committed root Makefile or package manifest and offers a tracked-diff whitespace check. It refuses a changed manifest. Project commands for a verification batch run inside a single disposable Apple VM copy without model credentials, installing dependencies from a committed `npm`, `pnpm`, `yarn` or `bun` lockfile first. Commands run once per verification even if several criteria use them. Each has a 120-second limit. Filtered output, timing and exit status are bound to a fingerprint of the baseline, agent report and Git-visible changes, including changed binary and untracked files. Candidate edits during execution are discarded and invalidate the batch. A rerun requires fresh review.
- **Limits of proof.** The runner executes project code in the same worktree. Dependencies, ignored files, linked environment files and network services can influence results. The fingerprint does not preserve an immutable checkout. Passing tests only establish that the commands succeeded. Review receives bounded excerpts and filtered output. Human observations record a source and verdict, with no automatic check of the deployment, sample size or time window.
- **Recovery has limits.** A listener restart preserves the current comparison. If the session host itself crashes, the next host reconciles stale sessions from SQLite. A half-finished comparison cannot resume from its last successful proposal.

## 3. Proposed architecture for difficult work

**Keep Problems as the user-facing unit.** Give the supervisor durable tasks, separate evaluation from generation and let the user decide when to take risk. A single well-understood change can still take the direct route.

```mermaid
flowchart TD
    G["Problem + project context"] --> B["Freeze baseline and success criteria<br/>Metric, threshold, evidence source, stage"]
    B --> P{"Material design uncertainty?"}
    P -->|"Yes"| D["Independent proposals<br/>Compare and optionally synthesize"]
    D --> T["Test the disputed assumption<br/>Same fixtures for A, B and hybrid"]
    T --> H{"Human design choice"}
    P -->|"No"| H
    H --> L["Durable work plan<br/>Dependencies, owners, retry limits"]
    L --> W1["Implementation task<br/>Isolated checkout"]
    L --> W2["Independent test task<br/>Held-out cases"]
    W1 --> A["Integrate a versioned candidate"]
    W2 --> V["Independent verification<br/>Tests, replay, UI checks"]
    A --> V
    V --> R{"Required evidence complete?"}
    R -->|"Failure"| F["Reopen affected task<br/>Recheck dependent work"] --> L
    R -->|"Unknown"| U["Collect missing evidence<br/>or ask the owner"] --> V
    R -->|"Pass"| S{"Human rollout approval"}
    S -->|"Approved"| O["Limited release + measurement window"]
    O --> Y{"Outcome and guardrails met?"}
    Y -->|"Insufficient data"| O
    Y -->|"Regression"| X["Pause rollout or revert<br/>Record cause"] --> L
    Y -->|"Yes"| Z["Close with measured outcome"]
```

### Decisions and ownership

| Decision | Owner | Required record |
| --- | --- | --- |
| What counts as success? | User and planner | Frozen criteria, baseline revision, dataset version, measurement window and must-pass guardrails |
| Which idea deserves a trial? | Reviewer, then user | Anonymous proposals, disagreements, assumptions and the cheapest test that can resolve each important disagreement |
| What can run concurrently? | Scheduler | A dependency graph with one writer per change, explicit inputs and outputs, checkpoints and bounded retries |
| Does the candidate meet the release criteria? | Independent runner and reviewer | Candidate hash, test versions, exit status, logs and per-criterion verdict. Subjective criteria need an identified human or reviewer |
| Should it ship? | User | Approval bound to the tested candidate, rollout scope and rollback plan |
| Did it work? | Saved checks and accountable owner | Measured result, sample size, guardrail deltas and links to source evidence |

**Storage and recovery.** Start with SQLite. Persist tasks and attempts separately from the current Problem JSON. Give a task a stable ID, dependencies, a lease, an idempotency key and an input fingerprint. Checkpoint each finished proposal. On restart, reclaim expired leases and reuse completed outputs only when inputs match. Append activity events with sequence numbers so a reconnecting UI can replay them.

**Execution and verification.** Give each candidate an immutable patch or commit and record the base for each repository. Run approved evaluators in a clean environment with scoped access and no production credentials by default. Capture measurements directly from those runners. An agent report can explain a failure but cannot turn a failed required check into a pass. Treat changes to the acceptance criteria as a new version and invalidate affected verdicts.

**Voting policy.** Let a reviewer nominate a candidate. For measurable disputes, run the smallest experiment that distinguishes the options. For subjective disputes, ask a second independent reviewer for a rubric-based assessment and surface material disagreement to the user. Treat a combined design as a new candidate with its own tests. Use quota and latency to choose among agents qualified for a task.

## 4. Worked example — Overlay memory

The saved Overlay plan proposes the thresholds below. They are draft targets, with no measured results yet.

| Stage | Decision and evidence |
| --- | --- |
| Compare designs | Replay the current implementation, selective push, on-demand recall and any hybrid on identical held-out conversations. Include cases where memory is required, irrelevant, stale or contradicted. |
| Ready for shadow mode | Check the proposed improvements of at least 15 percentage points in injection precision and a reduction of at least 30% in median injected tokens per turn. Block a recall loss greater than 2 percentage points. Retain parser, regression and rollback tests. |
| Ready for limited rollout | Observe at least 500 real turns in shadow mode. The proposed gate allows at most 3% false negatives. Define the denominator before collecting observations. Keep enforcement off until the check passes. |
| Outcome verified | Compare the two weeks after rollout with the prior two weeks. Require higher useful memory rate without an increase in corrections or dismissals. Check that at least 90% of sampled citations actually use the cited content. Prefer a concurrent holdout when feasible to distinguish rollout effects from changes in traffic. |

The important distinction is timing. A code review cannot establish a two-week product outcome before release. Track **ready for rollout**, **observing** and **verified** separately. Abstain if observations are incomplete.

## 5. Competitive assessment

The following comparisons concern published systems and experiments. They do not establish comparative performance or reveal private lab capabilities.

| Public precedent | What it establishes | Implication for Rodeo |
| --- | --- | --- |
| [Anthropic's long-running application harness](https://www.anthropic.com/research/harness-design-long-running-apps) | A planner, generator and evaluator can iterate on application work. The evaluator can exercise the running application. | Test user-visible behavior independently. A transcript alone misses interaction failures. |
| [OpenAI's harness engineering account](https://openai.com/index/harness-engineering/) and [Symphony](https://openai.com/index/open-source-codex-orchestration-symphony/) | Iterative agent review, per-task workspaces, dependencies and recovery already have public implementations. | Bridge Problems to the existing execution engine and make interrupted work recoverable. |
| [Google Research's AI co-scientist](https://research.google/blog/accelerating-scientific-breakthroughs-with-an-ai-co-scientist/) | Competing ideas, ranking and refinement have a precedent in scientific hypothesis generation. | A voting feature alone offers limited differentiation. The tasks differ from software delivery. |
| [Google DeepMind's AlphaEvolve](https://deepmind.google/blog/alphaevolve-a-gemini-powered-coding-agent-for-designing-advanced-algorithms/) | Automated evaluators can steer candidate selection on algorithmic problems with measurable objectives. | Put comparable candidates through the same tests when the outcome can be measured. |

**A defensible claim to test.** Cross-provider design review plus project-specific verification may deliver more changes that survive real use with less human rework. The current implementation demonstrates the workflow. Its advantage remains unmeasured.

### How to test the claim

1. Sample previously unseen tasks across bug fixes, feature design and product optimization. Freeze the repo state, constraints, grading fixtures and rollout criteria before any run. Keep reference solutions and held-out tests out of the agents' context.
2. Compare a strong single agent with its normal tools, Rodeo's single-planner path, the current two-designer path and the proposed verification path. Give each the same public context, implementation permissions and release constraints. Rotate models and repeat runs. Include a matched-compute comparison to isolate the effect of coordination.
3. Report the fraction of tasks passing independent checks without human repair and the rate of false acceptance. Track post-release regressions, time spent by humans, elapsed time and cost separately. For subjective work, use blinded human pairwise review with ties allowed.
4. Report paired changes and uncertainty by task class. Count timeouts and missing candidates. Track how often the hybrid beats both parents and how often the reviewer picks the candidate that later performs best.

**Next experiment**

Replay the baseline and one candidate on the same held-out fixtures in separate clean environments. Store the fixture version, measurements, thresholds and deltas. Check that the precision improvement survives the recall constraint before starting a shadow observation period.
