# Goal workflows

Open **Goals**, choose a goal and select a run under **Runs**. Saving the workflow changes future runs of that goal, including scheduled runs. It does not start work. **Run goal** starts a cycle. **Check again** on a problem only refreshes that investigation.

## How a goal run works

Choose **1–8 moves** beside **Run goal**. The default is four. The same limit applies to the next manual or scheduled run. One move ranks new questions, investigates one question, prepares an action, or continues work on an existing action. Preparing an action can include several agent calls for proposals, review, an isolated build and evaluation. Tokens and elapsed time can vary per move.

After each move, Rodeo reads the updated findings, open actions, release records and results. The configured agent compares the remaining choices against the target, methodology and cost. It can leave one proposal waiting for approval while it prepares another. A run can pursue multiple independent actions in sequence. Select a move in **Timeline** to see why Rodeo chose it.

A run ends when it reaches the target, uses its budget, runs out of eligible work, or the agent identifies a reason to wait. Stopping the run cancels the active agent or VM turn immediately. Editing the goal's status, project, title, brief, target definitions or workflow also ends an in-flight run, whereas routine run logs, new metric readings and checklist edits do not interrupt it. A failed move consumes budget. A provider error during selection stops the run without guessing a choice. Manual **Run goal** cycles preserve the existing schedule's next anchored run time. **Check again** still checks one question and **Monitor** only gathers findings.

## Inspect a run

Choose a run or individual recheck in **Run history**. On narrower screens, use the run picker. The **Problems**, **Actions** and **Results** below the run number show the records referenced by that run. An item can appear in several runs. Opening a problem or action takes you to its current record.

Use **All work** to manage every problem, action and result for the goal, including work created outside a run. **Goal details** shows current metrics and items waiting on you, even when you inspect an older run.

- Read the stop reason and budget first. **Run settings** contains the approach, method, routing rules and a permanent local link for that run.
- Select a move to compare the outcome with the original reason, expected impact and estimated effort. **Alternatives** lists the other options offered to the agent. Rodeo requests short comparisons for up to six other options. Unrated options stay visible.
- **Decision details and activity** shows the configured agent and model, time to choose, available context and recorded work. **Workflow decisions** includes the target check, holds and review gates. A hold records when an action is awaiting review or a problem is waiting on owner input.
- Open **Evidence** and choose **Evidence graph** to inspect the underlying work or **Decision log** for the full history of recorded decisions.

Older runs may lack effort estimates and alternative comparisons. For those runs the inspector uses dated findings and activity from the move’s time window. A recheck never supplies a replacement answer for a past move.

## Acting with an incomplete baseline

For an improvement goal, **Independent levers** can use a partial finding with primary evidence to prepare a reversible experiment. Discovery asks what could move the outcome, which assumption matters, and when the choice would change. A measurement task can remain open while Rodeo considers an independent experiment on a later run. A run can pursue another independent action while budget remains. Explicit measurement and diagnosis goals still get their own questions.

The decision engine shows the working assumption separately from the finding. Open **Source for this estimate** to check the underlying report. For example, 40 daily visitors at an assumed 5–20% participation rate suggests 2–8 participants that day. It does not establish actual users, incremental lift or future results. Use daily observations for daily scenarios. Without a suitable reading, discuss the assumption qualitatively.

Rodeo records estimates as planning context. Only primary observations can support a finding, and only verified dated readings (`manual`, `probe` or `report`) can satisfy a target—self-reported `RODEO_METRIC:` values from agent output (`source: "agent"`) are recorded for visibility on non-isolated runs but never satisfy a target gate or post-release result, and isolated prototype worktrees do not write metric readings to the goal ledger. Rodeo can draft a trial before the owner decides whether to launch it. A missing decision that affects the draft itself still pauses preparation. Independent review, owner approval for launch and post-release measurement still apply.

## Goal structure and stages

Every approach requires a testable claim, a way to disprove it and a bound on the potential effect.

- **Independent levers (`Y = Σ Xᵢ or Π Xᵢ`)** breaks the target into non-overlapping MECE drivers, bounds each lever's theoretical ceiling on the goal, and compares code alongside non-code options.
- **Bottleneck analysis (`Y = min(C₁, C₂, …)`)** maps sequential pipeline or funnel capacity caps, steers discovery toward `measure` and `diagnose` questions first, holds partial clues in `recheck` until the binding choke point is verified, rejects local tweaks at non-limiting steps, and records where the constraint shifted after release.
- **Root-cause diagnosis (`ΔY < 0 · Rival causes`)** enumerates mutually exclusive causal mechanisms for an unexplained gap or regression, prioritizes `measure` and `diagnose` checks so findings can verify before design, holds partial clues in `recheck` to falsify rival explanations first, and allows technical diagnostic probes without forcing non-code `materials` deliverables.

Alongside your chosen topology, the supervisor shifts automatically across four **epistemic gears** (`01 Map the goal` → `02 Falsify Rivals` → `03 Choose a test` → `04 Attribute & Shift`) based on whether baseline metrics, verified findings, or post-release readings exist.

Choose **Save as new** to give your method a name and describe the reasoning. Select **Use approach**, tune the phases, then **Save workflow**. This saves the description and six instructions in the local library for reuse across goals. Keep project-specific context under **Problems → Directions for this goal**. Applying an approach replaces the instructions and keeps the destination goal’s directions, routing, schedule, evidence window and permissions. Edits to a goal leave the library copy and other goals unchanged.

## Choose the starting point and stopping point

**Start with** lets you prioritize existing problems, rank new questions first, or restrict investigation to existing problems. Target checks and new results take priority. With new questions first, Rodeo stops if it cannot rank a fresh question.

| Stop after | What Rodeo does |
| --- | --- |
| Findings | Check evidence and save findings. No action is created. |
| Recommendation | Compare options and wait for you to choose after review. This is the default for new goals. |
| Draft or prototype | Prepare an eligible draft or build an isolated software prototype for your approval. You control launch. |

The stop setting reflects the routes for verified and partial findings and the handoff after review. Earlier measurement-only schedules stop at findings. **Run history** includes archived runs. **Evidence** shows the [goal graph and decision log](goal-loop-design.md), including the version of the approach behind each recorded decision.

## Tune a phase

Open any phase to see the rules and instructions. Use **Edit** to tune the reasoning and **Reset** to restore that instruction. Select **Done** to return to the overview and **Save workflow** to apply the changes.

- **Problems** defines how to break the target into drivers, rank questions and investigate competing hypotheses. Choose existing problems, existing problems plus discovery, or a fresh search first. Fresh search can explore another driver while an older action is awaiting review. It keeps the old action intact and uses the new ranking. Target checks and new results still take priority.
- **Actions** controls the response to each finding type, which approaches to consider and how many to compare. Open mode lets the agent consider software and non-code options. Even one designer can choose among several alternatives. **Action options** shows the mechanism and first test for each option.
- **Review** sets the selection criteria, who chooses and what to prepare. A non-code proposal includes the actual draft, such as an invitation, facilitator guide or process change. An independent review can recommend another investigation. A selected draft stays in the action. **Accept draft** records approval. **Confirm launch** records a real use of the draft, with a reference, date and scope. Neither button publishes content, contacts anyone or spends money.
- **Results** defines the measurement and guardrails. Configure whether new observations should trigger another check or wait for review. An accepted draft or passing build alone supplies no evidence of impact.

For example, for a daily usage target, distinguish new users, returning users and reactivated users without overlapping counts. Estimate which change could plausibly close the gap. A question about visibility among current visitors can lead to a test of distribution to a new audience. To compare those approaches, choose **Include non-code options**, specify the drivers under **Break down the goal** and put a decision rule under **Choose between options**. Record comparable measurements before drawing conclusions.

## Problems → Actions → Results

The three tabs show which phase is active, which checks finished, and when a decision is yours. Open a goal to follow each handoff automatically. Choosing a tab keeps it open for that cycle. On the action canvas the **Results** link opens the measurement plan until the first reading arrives. The plan does not count as a result.

**Problems** are questions. Their canvases show checks, evidence and findings. Use **Check again** to take another reading without changing a pending decision.

**Actions** are changes to try for the goal. Each action has its own URL, history and canvas for proposals, verification, implementation and release. The source link opens the original problem. The action retains the dated evidence and its uncertainty even when the problem is rechecked. Approval of a prototype does not resolve a measurement or establish that the goal moved.

The design route creates a separate action automatically. To start one manually, choose **All work → Actions → New action** on the goal, pick a dated finding and select **Create and compare**. You can also use **Create action** from the problem menu. A cycle skips an existing action on the same reading and avoids creating a second active action for the same problem. It can still check other problems.

**Results** tracks what happened after release. Open **View plan** to see the measurement and decision rule before launch. Confirm a real launch in the action after accepting the work. The release date, reference and matched goal metric (matching secondary targets in `additionalMetrics` from the action's measurement plan, or falling back to the primary goal metric) are captured at confirmation; if the action built a clean isolated prototype worktree, Rodeo removes the disposable worktree automatically once release is confirmed. Use **Add result** to record dates in UTC, a report source, evidence, impact and a conclusion. Include a numeric reading and baseline when available. Each measurement window stays in History. Missing baselines remain unknown. The same metric, source and window cannot be submitted twice for one plan.

On a manual or scheduled goal run, Rodeo captures verified dated goal readings (including formatted numeric strings such as `240ms`, `1,250` or `18%`) for active, non-dropped actions within a 90-day post-release window when they match the action's tracked or planned metrics and have not been captured before. Self-reported agent readings (`source: "agent"`) are excluded. A reading is a point observation. It stays inconclusive about impact, even if the target was met. A report can cover a longer window. Reports do not overwrite the goal metric. A new result normally triggers a fresh check of the source problem before another action can be designed. If every target has a verified dated reading that meets it, design workflows stop proposing changes. Workflows that stop at findings and explicit problem checks remain available.

The snapshot exposes `problems`, `goalActions` and `goalResults`. Each action pins a source problem and pass in `actionOrigin`. The planner can link additional findings from eligible problems under the same goal. Each result links back to the action, plan, release, accepted work and original finding. Select a result on the action canvas or open `#results/<actionId>/<resultId>`. An archived action's results remain available. Reports use `POST /api/actions/:id/results` with the [ResultInput](../packages/protocol/src/goalResults.ts) fields.

## Express a workflow

Send a JSON body to `POST /api/goals/:id/check`. This example explores one solution for a verified finding and refreshes partial findings.

```json
{
  "action": "workflow",
  "workflow": {
    "version": 1,
    "approach": {
      "name": "Test the biggest constraint",
      "methodology": "Find the largest drop in usage and test the cheapest explanation first."
    },
    "verified": "design",
    "partial": "recheck",
    "proposals": "single",
    "reviewed": "approval",
    "reuseHours": 24,
    "discover": true,
    "focus": "Reduce the time it takes a first-time visitor to succeed.",
    "entry": "fresh",
    "scope": "open",
    "alternatives": 4,
    "method": {
      "discovery": "Separate reach, first use and repeat use. Rank the largest plausible constraints.",
      "review": "Prefer a reversible test that can disprove an assumption in a week."
    }
  }
}
```

To save a new library entry with the workflow, include `"saveApproach": true` alongside `"action": "workflow"`. The name must be unique. `GET /api/goal-approaches` returns saved entries. Built-in approaches are part of the protocol. Each cycle records its effective method.

Send `{"action":"run"}` to start with the saved rules. Read `goalChecks[id]` from `GET /api/snapshot` for progress. Send `{"action":"stop"}` to cancel the active agent or VM turn and end the run. Restarting the listener leaves the run active. After a session host failure, the next host reconciles interrupted runs and preserves completed work without replaying interrupted stages.

| Field | Values | Behavior |
| --- | --- | --- |
| `workBudget` | Integer from 1 to 8, default 4 | Maximum moves per action-capable run. |
| `topology` | `levers`, `bottleneck`, `triage`, optional | Structural causal model for the goal (`Independent levers`, `Bottleneck analysis`, or `Root-cause diagnosis`). |
| `entry` | `existing` (default) or `fresh` | With discovery enabled, continue from prior work or rank new questions first. |
| `scope` | `open` (default), `materials`, `software` | Compare broadly, prepare non-code deliverables only, or restrict proposals to software. |
| `alternatives` | Positive integer, optional | Set the number of distinct mechanisms to compare. When omitted, the planner chooses how many to include and aims for three. |
| `approach` | Optional object | The name (1–60 characters) and methodology (1–500 characters) guide agents alongside phase instructions. |
| `method` | Optional object | Override any of `discovery`, `investigation`, `options`, `review`, `delivery`, `results`. Each field accepts 1–1200 characters. The cycle saves the effective instructions. |
| `verified`, `partial` | `design`, `recheck`, `pause` | Route a recent finding to design, another reading or a pause. A recheck runs once per problem per cycle. |
| `proposals` | `parallel` or `single` | Reserve a reviewer and use the remaining available designers, or one designer. |
| `reviewed` | `approval` or `prototype` | Control the handoff to implementation. |
| `afterResult` | `recheck` or `pause` | Revisit the source problem after new evidence, or wait until you choose **Check again**. |
| `reuseHours` | Integer from 1 to 168 | Age of the investigation pass that can supply a design. Older evidence requires a fresh check. |
| `discover` | Boolean | Enable discovery. If an automatically suggested problem yields no new evidence in any design workflow (`verified: "design"` or `partial: "design"`), Rodeo skips ahead to the remaining suggestions from that batch. |
| `focus` | Up to 800 characters | Guide the experiment without changing the goal or the evidence. |

## What can advance

The [routing rules](../packages/protocol/src/goalWorkflow.ts) determine what is eligible. The [goal director](../apps/server/src/services/goalDirector.ts) chooses among those options and checks that the underlying records still match before dispatch. Each run can discover one batch of new questions. New results take priority over reusing the previous finding. `sketch` and `fix` problems whose primary premises are verified advance through the `verified` route into action design without prematurely marking the problem `Solved`, and partial `sketch`/`fix` findings whose remaining gap is a proposal comparison (`needs: "comparison"`) also advance to design rather than looping in investigation. Automatic goal problem checks disable legacy non-action `explore` rounds so goal work always flows through reviewed Actions. Any other partial finding must have a reviewed assessment that adds information and cites primary evidence. Conflicts require another reading and owner questions record a hold while waiting for input.

Rodeo can retry an empty automatic draft on the same finding once, resume eligible action steps, and evaluate the latest completed attempt on an automatic prototype. A failed implementation or failed checks can receive one automatic correction per handoff. Set-aside work remains available in Actions. Choosing a replacement skips further work on that action for this run and passes the reason to discovery. The next run can reconsider the decision. Stopped plans, owner choices, acceptance, publication and release stay under owner control.

The [action planner](../apps/server/src/services/findingActions.ts) builds a dependency graph from the evidence. The reviewer can request additional reads and reconsider the proposals. A request for more investigation, a missing or self-authored review, or a proposal without a primary source cannot trigger an automatic build.

## Agent access

Goal discovery, investigation, proposals, review and implementation use a fresh Apple Container VM per agent turn, including scheduled goal runs. Project checks and signed-out Chromium sessions get separate VMs. When isolation is unavailable the task stops. Local Inbox runs, interactive terminals, routine commands, saved report adapters and explicitly invoked shipping tools retain host access.

### Setup

On Apple Silicon, install [Apple Container](https://github.com/apple/container/releases) and run `npx rdo.run setup:apple` (or `npm run setup:apple` from a source checkout). Rodeo checks `~/.local/share/rodeo/apple-container/bin/container`, `/usr/local/bin/container` and `/opt/homebrew/bin/container`. Setup starts the service, builds `rodeo-agent:v1` from the dedicated [build directory](../apps/server/apple) and checks the CLI versions. Rebuild after changing the Dockerfile. If the builder cannot resolve registry names, set `RODEO_BUILD_DNS` to a reachable DNS resolver for setup. Runtime guests have no network interface beyond loopback.

### Sign in for goal runs

Open [System → Agent defaults](http://localhost:4310/#system). Choose **Connect in VM** for Claude Code or Antigravity. Approve the provider's sign-in in the browser on this Mac. No long-lived token or API key is required for this path.

Rodeo gives the official CLI five minutes to complete sign-in. It then starts a fresh pair of VMs and uses a short model prompt to read a random value from a disposable test repository. This uses account quota. **Connected** means the CLI passed that check. **Test connection** repeats it. If sign-in expires, choose **Reconnect**. **Disconnect** runs the CLI's logout command and removes the VM profile. Your Mac CLI session is independent.

The browser can show success while the CLI is still saving its session. Antigravity tests the model selected in Agent defaults. If it reports **Quota exhausted**, Rodeo keeps the signed-in VM profile. Choose **Test connection** when quota returns or after selecting a model with available quota. **Mac quota** shows usage for the CLI on this Mac, which may use a different account from the VM.

The provider CLI manages its own login in a dedicated [Apple volume](https://github.com/apple/container/blob/main/docs/volumes.md). The volume can also retain native CLI configuration and history. Treat it as private. Rodeo serializes turns for each profile so only one CLI can update it at a time. Cancelling a new login removes the unfinished profile. Cancelling a connection test leaves the profile disabled until it passes.

- **Claude Code** uses [Claude's login](https://code.claude.com/docs/en/authentication). The server no longer forwards a manual Claude subscription token. An existing server-side `ANTHROPIC_API_KEY` still supports the separate API mode.
- **Antigravity** uses [Google sign-in](https://antigravity.google/docs/install/?tab=cli). Use the separate signed-in account VM. The raw Gemini API-key fallback has been removed. Verification tasks run without public HTTPS access.
- **Codex** uses the local Codex file login or `OPENAI_API_KEY`. Renew an expired login using the Mac CLI.

**Configured** indicates existing server credentials. For Claude and Antigravity, remove the corresponding server API variable and [restart the session host once idle](../README.md#restarting-rodeo) to switch from that configuration to browser sign-in. A disabled or expired VM profile never selects API billing as a fallback.

### Account isolation

Browser-connected runs use two VMs when repository tools are needed. The signed-in CLI runs without the project directory, with its built-in project tools disabled and network access limited to provider services. A separate project VM receives the snapshot and runs shell commands via a private MCP connection. It has no account mount, provider token, or Mac home directory. The model can still request project files and receive tool output. Prompt-only structured selections that need no repository access (such as ranking already-summarized goal suggestions) run in a single signed-in account VM with tools disabled and skip repository snapshotting and the project VM. The built-in investigation read endpoint is available to the signed-in CLI only when requested by that investigation. VM turns enforce wall-clock deadlines (5 minutes for workspace-free decisions, 15 minutes for structured turns, 30 minutes for agent sessions, and 45 minutes waiting on a busy profile lock) and terminate guest containers on timeout or cancellation.

### What crosses the VM boundary

The non-root project guest receives a read-only snapshot and works on a private copy. Snapshots include current tracked files and non-ignored additions in linked worktrees. They omit Git history, symlinks, dependency directories and common credential filenames. Keep secrets out of source files. When a snapshot exceeds 1 GiB, the guest links image, audio and video assets to their read-only copies in the snapshot. The remaining files must fit in 1 GiB. The whole snapshot can contain up to 8 GiB and 50,000 files. Patches are limited to 16 MiB.

Rodeo provides the project VM a public HTTPS proxy on port 443. The guest has no direct route to the Mac, private network or SSH agent. Public HTTPS allows outbound data transfer and real external actions. Only use projects and tools appropriate for that access. Model calls use your provider quota.

Rodeo keeps the original Git checkout and its own database on the Mac. Read-only structured turns skip in-guest Git commit and diff extraction. Implementation turns return a patch to a linked review worktree. The host rejects excluded paths, symlinks and conflicts. Failed and cancelled turns do not import work. A follow-up starts from the worktree and recent transcript in a new VM. The live terminal for these runs mirrors output only. Project test scripts run all commands for a verification batch inside one disposable VM copy without model credentials, installing dependencies from a committed `npm`, `pnpm`, `yarn` or `bun` lockfile first while enforcing each command's two-minute timeout and candidate-immutability check. Git bookkeeping and the built-in Git whitespace check remain on the Mac.

Rodeo’s report adapters remain available alongside native tools. For research outside those adapters, the investigator records the observation and a reference such as a public URL or a file location. A fresh reviewer must corroborate a native observation to cite it. Rodeo prefers a different configured provider. A single provider can investigate and review in separate sessions. An author review still leaves the proposal decision to you.

Automatic software prototypes use your default provider. Failed or stale checks stop progress. A fresh reviewer examines the candidate. Acceptance, release confirmation and judgments about impact remain explicit workflow decisions.
