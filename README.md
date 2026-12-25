# Rodeo

[Rodeo](https://rdo.run/) is a local dashboard for Claude Code, OpenAI Codex and Google Antigravity. Launch agents in Git worktrees, compare approaches in pipelines, and inspect transcripts and diffs. The **Goal orchestrator** can investigate a problem, propose changes, run checks and track results over time. It ships in the same CLI as the rest of Rodeo. Local use requires no Rodeo account or license key.

[Usage](docs/usage.md) · [Goal workflows](docs/goal-workflows.md) · [Product reports](docs/reporting.md) · [Architecture](docs/architecture.md) · [License](LICENSE)

## Quick start

Use macOS or Linux on arm64 or x64 with Git, npm and Node.js 24 or newer with SQLite FTS5. Interactive terminals use Python 3. Install at least one of `claude`, `codex` or `agy` on your PATH and sign in through that CLI.

From a trusted project directory run

```sh
npx rdo.run start
```

Open [the dashboard](http://127.0.0.1:4310/arena). A new workspace starts with the current directory as its first project. Choose a project and agent in **Inbox** to start a task, or open **Goals** to describe an outcome. If port 4310 is busy, use `PORT=0 npx rdo.run start` and open the printed URL at `/arena`.

### Unlock the local dashboard

On the computer running Rodeo, open the loopback URL printed by the CLI. Paste the contents of `~/.rodeo-core/auth.token` into the unlock form. Source builds use `~/.rodeo/auth.token`. If you set `RODEO_DATA_DIR`, use the `auth.token` file in that directory.

Treat this token like a password. The tab stores it for the session. Starting a new session host rotates it. Restarting the listener during a running task keeps it. The CLI authenticates through a private Unix socket automatically.

Connect only devices you trust. Each new worktree needs its own dependencies and environment configuration.

Local agents can run commands with your permissions and share project data with their providers. Provider fees and usage limits apply. Rodeo leaves CLI trust settings alone by default.

### Run a goal

Goal and problem execution requires an Apple Silicon Mac with [Apple Container](https://github.com/apple/container/releases). Build the disposable VM image once with

```sh
npx rdo.run setup:apple
```

Follow [VM setup and credentials](docs/goal-workflows.md#agent-access), then choose **Run goal**. The CLI includes the setup script and Dockerfile. Other platforms can use the dashboard, manage goals and run local agents.

### Upgrading from 2.1

Finish active runs and stop the previous listener first. The packaged CLI keeps `~/.rodeo-core` and adds goal support to the existing database on first start. Back up the directory before upgrading if you may need to return to 2.1. The older CLI refuses to open databases with goals. Source checkouts continue to use `~/.rodeo`. Set `RODEO_DATA_DIR` to choose a different workspace.

### Run from source

```sh
npm ci
npm run build
npm start
```

Use `npm run dev` for live development. For the optional Goal VM, run `npm run setup:apple` from the repository root. With Go 1.26 installed, `npm run test:cli` builds, packs, installs and tests the full package in a temporary directory. Run `node dist/cli/rodeo.mjs start` to try the build. See [release instructions](docs/releasing.md).

### macOS desktop app

On Apple Silicon, [build the app or download a test build](docs/releasing.md#desktop-for-apple-silicon). For development, run `npm ci` and `npm run dev:desktop`. Run `npm run build:mesh` first if you want to pair devices from a source checkout.

On first launch, the packaged app asks for a trusted project folder and opens the workspace automatically. It shares `~/.rodeo-core` with the installed CLI unless you set `RODEO_DATA_DIR`. It uses its own local listener and chooses a free port if the requested port is busy. Closing the window keeps Rodeo in the menu bar. **Quit Rodeo** stops its listener. Active agent sessions and a separate CLI listener can keep running.

### CLI commands

Use `npx rdo.run <command>` or install with `npm install -g rdo.run` to use the `rodeo` executable. Run `rodeo --help` for the command list or `rodeo --version` for the version. Set `NO_COLOR=1` for plain text.

| Command | What it does |
|---|---|
| `rodeo start` | Start Rodeo for the current directory |
| `rodeo setup:apple` | Build the Apple VM image for Goals |
| `rodeo status` | Show whether Rodeo is running and which account is signed in |
| `rodeo login` | Register this Mac with GitHub (default) or run `rodeo login --provider google` for Google. Starts Rodeo in the background if needed. |
| `rodeo connect` | Join your other signed-in devices and let them reach Rodeo on this Mac |
| `rodeo disconnect` | Leave the device mesh |
| `rodeo logout` | Sign out of Rodeo cloud on this Mac |

From source, run them as `npm run rodeo -- login`, and build the mesh sidecar once with `npm run build:mesh` (Go 1.26). Signing in is optional. See [Remote access](docs/usage.md#remote-access) for how to connect a device.

Each Mac installation pairs with one Rodeo account at a time. Google and GitHub logins linked to that account reuse the same device. Signing out disconnects remote access and keeps the pairing. To move the Mac to another account, first **Revoke** it on the original account’s [dashboard](https://rdo.run/dashboard). Then run `rodeo logout`, sign in with the new account and run `rodeo connect`.

### Restarting Rodeo

Ctrl+C stops the listener on http://127.0.0.1:4310. Running turns and open terminals continue under a separate session host. Start Rodeo again from the same directory with the same `RODEO_DATA_DIR`. The browser reconnects automatically on the same port, refreshes the snapshot and requests recent terminal output. Use **Stop** to cancel an agent and close any shells you want to end.

The host exits after the last listener disconnects and all work and terminals have finished. While it remains alive, its code, environment and schedules stay active. To pick up changes to the host, let it go idle and stop the listener before starting again. A machine reboot or a crash of the host itself can still interrupt an agent.

Run `npm run test:restart` to exercise listener termination and reconnection using a temporary workspace, a test CLI and a real shell.

## Inbox quick launch

In **Inbox**, type `@` or click the @ button to search by name, type or project. For example, type `@problem` to pick a problem, then `@run` to compare it with earlier work. Use the arrow keys and Enter or Tab to select. You can also paste screenshots. Launch sends a snapshot of the selected records as context, including the latest available findings for a problem. The project and agent pickers still control execution. Mentioning a goal leaves the run unassigned.

Use `@run` to share a run's saved conversation or `@pipeline` to share all current stages, tasks, results, judgments and saved task conversations. The agent gets a preview and a path to a local JSON snapshot captured at launch. The snapshot includes Rodeo messages, available tool summaries and indexed user and assistant turns. Later messages stay in the original session.

Expand a reference in the transcript to see its ID, whether the preview was shortened and what the agent can inspect. Other reference types get a snapshot file when their selected details exceed the prompt limit. Rodeo keeps these files alongside launch attachments for retries and history.

## Solving a problem

Open **Workspace → Goals**. Each goal has four views. **Problems** holds questions and findings, **Actions** tracks proposed changes through release, and **Results** shows the observation plan and dated evidence for each change. **Engine** shows the [goal graph](docs/goal-loop-design.md), including earlier checks, cited findings, and the decisions behind each run. You can start with a qualitative outcome such as “Make Overlay worth returning to” and add targets later. See [RIP-0010](docs/proposals/RIP-0010-goal-problem-sets.md) for the product proposal.

- **Find problems** uses the default agent, model and effort from **System → Overview** to rank opportunities using the goal, current measurements, earlier decisions, recent saved check summaries, project metadata and selected repository excerpts. Discovery uses the selected agent’s quota. If it fails, Rodeo reports the error without switching agents. Each suggestion explains why it matters, cites an input and describes what would disprove it.
- **Accept** adds an open problem. **Edit** changes a suggestion before acceptance. **Dismiss** can include a reason for the next discovery pass. None of these actions launches an investigation or implementation.
- **Run goal** follows the [goal workflow](docs/goal-workflows.md). Choose **Actions** to review a proposal. After you confirm deployment, **Results** accepts dated reports. Goal runs pick up new readings and revisit the relevant problem.
- **Add problem** lets you write your own statement. **New problem** also lets you pick a goal. Choose **No goal** for one-off work. **Standalone problems** appears only when the project has unassigned work or pending suggestions. Use the problem’s **…** menu to move it to another goal in that project, prioritize it or drop it with a reason. Moving preserves its evidence, plans and attempts.
- The default **Investigate** workflow saves a question without calling a model. **Quick plan** and **Compare plans** request designs immediately. The old **Run Cycle** action has been removed. Routine schedules and previous run history are preserved.

### Investigations

Investigations open on **Canvas**. Follow the checks from left to right, select a card to inspect its evidence, or switch to **Overview** for a summary.

- **Waiting for you** means Rodeo needs help. The **Your turn** prompt shows the question or missing check. **Reply to Rodeo** answers a question. **Give direction** lets you suggest another approach and resume automatic checks with the same time budget. **Add evidence** saves an observation for the next run. If a partial answer supports planning, **… → Plan next steps** is still available.

- **Overview** opens with the strongest available answer, its evidence and the next check. Edit **Success criteria** to clarify the question. Rodeo keeps previous criteria in the clue history and saves replies as constraints. Changing criteria starts a fresh evaluation while retaining dated readings.
- Expand a hypothesis to see its test and the checks that supported, narrowed or challenged it. Earlier investigations without structured hypotheses show their saved checks grouped by source. **Evidence** links to the original readings and separates failed reads. The planner carries up to 16 readings into a step, prioritizing citations and measurements. The full history stays available.
- The **Canvas** view follows Rodeo’s investigation as it runs. Each row connects the question, action and result. Select a card for its reasoning, evidence or verification. Drag to pan, use the zoom percentage to fit the entire investigation, or use **Follow latest step** to return to the active check. Selecting an earlier Rodeo step in **History** opens its saved sequence.
- Open **… → Investigation options → Automatic → Investigate automatically**. The default agent gets a VM shell, a project snapshot, proxied public HTTPS and the investigation’s scoped tools. An optional time budget applies per start. By default there is no step or time limit. Runs consume provider quota.
- **Claude and Antigravity** support browser sign-in for goal runs. Open [System → Agent defaults](http://localhost:4310/#system) and choose **Connect in VM**. A short [connection test](docs/goal-workflows.md#sign-in-for-goal-runs) uses your account quota.
- **Apple VM** covers goal discovery, investigation, design, implementation and review, including scheduled goals. Rodeo also isolates browser sessions and project test scripts. A missing VM stops the task. Inbox runs, interactive terminals and routine commands still run locally with your account’s permissions.
- An investigator can use Rodeo's built-in reads or return observations with reproducible references from its own tools. A fresh reviewer checks the cited sources before they can support an answer. A recheck needs a current observation. Estimates stay separate from observations. A partial answer preserves the supported result and the remaining gap. For design and repair questions the investigator can request a separate proposal comparison. If an owner decision is essential, use **Reply and continue**.
- The investigation continues if you leave the page. **Stop**, changed inputs or an optional deadline end the session and keep completed checks in **History → Rodeo steps**. Identical requests within a session reuse their reading. A new session can recheck time-sensitive data. If independent verification is unavailable the finding stays unverified.
- For direct control, select **Single step**. **Let Rodeo choose** plans one step, or pick **Search code**, **Check GA4**, **Refresh report**, **Verify a claim**, **Compare approaches** or **Clarify a question**. **Ask Rodeo** drafts that step for approval. For proposals, pick **Auto** or choose how many installed agents to use.
- **Search tracked files** looks for a literal in up to 500 eligible working tree files. The automatic investigator can follow a match with a filtered excerpt using a tracked source path and line number such as `src/activity.ts#L42`. **Refresh saved report** adds an entry to a project metrics check. **Read daily users** uses the local Google Analytics MCP connection to count daily GA4 users for one event or page path prefix over 14 completed days. Missing dates remain unknown. Each read stores a snapshot in **History → Rodeo steps**.
- **Built-in reports** use the configured Google Analytics and Search Console MCP servers. These adapters provide repeatable aggregate reads alongside the agent’s own tools. GA4 can list up to 50 events on a path and compare sessions by User-ID, page views, event and missing hostname. Search Console compares site and path performance with up to 20 reported queries. The path performance and session attribution reports accept up to 28 days. A linked Supabase Auth connection can read the current account count without passing account records to agents.
- **Browser checks** load a public page in a fresh, signed-out Chromium session. Rodeo can compare a normal load with a run that blocks a named download locally, including retries. Open a reading on the canvas to see the observed progress, errors, static resources and analytics event names. The browser intercepts GA collection requests locally. Only the public page, same-origin static assets and the Google tag script can load. Redirects, application APIs and external assets are excluded, so the page can behave differently from a normal visit. These checks cannot measure real-user failure rates or confirm GA ingestion.
- **Interactive browser checks** work inside an automatic agent session. Ask Rodeo to test a public workflow, for example “Open the landing page, try the search field with sample text, then check where the main button takes you.” Rodeo keeps one signed-out tab while the agent clicks visible controls, types synthetic text, selects options, scrolls and follows same-site links. Each step stores a screenshot in the local investigation history. Click its thumbnail on the canvas to inspect the evidence or open the full image. Image-capable MCP clients receive the screenshot along with text and numbered controls. Text-only clients receive the page description and controls. Use public pages and non-sensitive test values only. Native form submission and POST requests are blocked. Server-backed search, checkout, login and other flows that require APIs cannot be verified this way. Independent load and failure checks use separate tabs.
- **PostgreSQL** looks for date or timestamp fields alongside ID columns and single-column foreign keys in readable public tables. Automatic investigations can compare daily distinct IDs across two sources for up to 28 completed UTC days. The inventory identifies the field used, such as `visits.occurred:member_id` or `GameRounds.startedAt:playerId`. The shorter `table.timestamp` form uses `user_id`. A single integer counter ending in `_count` or `Count` also gives a count of IDs with positive values. Verify what each ID represents before treating counts as people. Agents see eligible columns and aggregate counts only. Coverage and activity definitions still need verification. When an existing plan asks for evidence and database settings are available, select **Next action → Check PostgreSQL**. A failed connection keeps the plan intact. A successful connection resumes automatic investigation and keeps the previous plan in History.
- **Evidence check** shows how the reviewer compared the measurements and which snapshots it used. Unresolved conflicts and gaps in session attribution prevent a verified answer. When an unavailable database query, live observation or session export is indispensable, Rodeo saves the partial result and pauses with the missing check. Open the step in History to inspect the evidence.
- **Verify claim** sends the question, claim and source snapshots to a fresh session, preferring another installed CLI. This checks the interpretation of the evidence. Two CLIs can use the same underlying model. Attach a result as a clue or use **Mark answered** when verification supports the entire measurement or diagnosis. Record the effect separately in Goals. Later steps use previous decisions, results and reported effects as context. Changing inputs supersedes pending steps and keeps their history.
- Select a step to open the right-hand drawer. Switch steps from the graph or use the drawer’s step picker and arrows. On desktop, drag its left edge to resize it or double-click to reset the width. Press Escape to close it. Work plans and results have a separate reading view.
- **Clues** lets you generate a clue, regenerate one, or re-evaluate one or all active clues. Choose an agent and optionally refresh a project metrics report. **Refresh report** alone collects dated totals without using an agent. Refreshing records a saved check entry. The investigation changes only when you accept the result. Agent analysis stays separate from original observations. **History → Clue runs** keeps past results, sources and activity.
- **Proposals only** stops before review. Select an agent node to run that agent alone, then use **Run review** when ready.
- **Directions** saves an angle for everyone, one agent, or just the reviewer. Clues and directions added during a run apply to the next run.
- **History** opens a read-only run at `#problems/<id>/runs/<number>`. Select an agent to rerun its proposal and the review, or select **Review** to reconsider the saved proposals. A full rerun revisits the earlier drafts. Each rerun uses current inputs and creates a new entry. Retiring a clue or changing an agent’s direction can require regenerating proposals.

- Start with a hunch or add observations, constraints and questions with their sources. **Attach saved check** copies dated numeric totals and notices from a report for this project. Raw command output stays out of the investigation. Retire an incorrect clue to exclude it from new rounds. History retains the earlier evidence.
- **Run investigation → Start run** sends the question, active clues, project definitions and selected repository excerpts to the chosen local CLI agents. Include only material you intend to share with the configured providers. The agents receive recent prior conclusions, including recent decisions in other investigations for this project and repository and linked work plan reviews and observations. For current measurements, ask Rodeo or attach a fresh report before starting the round.
- Open **Agents** to select any combination of VM-configured Claude, Codex and Antigravity (`agy`) CLIs. Each proposes independently using its system model and effort settings. Choose a separate reviewer or let Rodeo select a successful participant. Review runs in a fresh session with anonymous proposals. A full rerun can change the team. Partial reruns keep other proposals and let you change the reviewer. A review may suggest a combined approach or ask for more evidence. The activity timeline names the participants and records failures. Rounds continue when leaving the page or restarting the listener. If the session host itself fails, completed proposals are retained.
- **Record decision** preserves the reason for choosing, pausing or rejecting a direction. **Create work plan** makes a linked prototype plan without dispatching an implementation. New evidence or another round supersedes the earlier handoff and blocks starting new work from it. Already running agents continue. Add findings and revisit the decision in another round. History keeps earlier inputs and decisions available.
- Use the trash icon in a problem’s **…** menu or an open investigation or work plan to move an item to **Trash**. Restore it there to recover its history, or delete it permanently (`DELETE /api/problem-trash/:id` or `DELETE /api/problem-trash`) to remove its record along with any isolated `rodeo/*` worktree and branch. Linked plans remain visible while their investigation is in Trash. Restore the investigation before starting new work from those plans.
- Investigations live in the local Rodeo SQLite database alongside work plans. Open a saved investigation with its `#problems/<id>` link.

### Work plans

**Create plan** asks Claude Code to compare designs, outline deliverables and define acceptance criteria using project metadata and selected repository excerpts. No implementation starts until you choose a design and select **Start work**.

- Choose **Compare plans** for independent designs, or select **Compare agent designs** on an existing plan before starting work. Both agents receive the same brief and project excerpts, then work in parallel. A fresh Claude session reviews the proposals in random order without author labels. It compares them against each criterion, recommends a design and can propose a combination. The review predicts tradeoffs. The separate result review checks the implementation.
- Select a design to see its implementation steps. **Start work** sends the chosen design and its steps to the implementation agent. Plans can be expanded up to three comparison rounds before implementation, and original choices stay available on expanded plans.
- **Rodeo activity** streams the selected repositories and files, model, draft designs or review findings, usage, validation and retries. Expand the saved timeline on the plan or a revision to revisit it. The implementation agent has a separate run transcript.
- **Work plan** shows the original request, alternatives, steps and shared criteria. Choose Claude, Codex or Antigravity for the implementation. Each implementation runs in a fresh Apple VM. Rodeo applies the successful patch to a separate Git worktree for review.
- Under **Acceptance criteria**, choose **Review only**, attach required project checks or choose **Observe after review** for real-world outcomes. Rodeo suggests checks from matching commands in the plan and flags likely post-release criteria. Verify the suggestions before starting. **Start work** locks these choices and the baseline commit for all revisions.
- **Result → Run checks** executes all project scripts for a verification batch inside one fresh disposable VM with public HTTPS access, installing dependencies from a committed `npm`, `pnpm`, `yarn` or `bun` lockfile before running the commands. A check that changes the candidate invalidates the result. Rodeo discards test edits. Each command has a two-minute timeout. Expand its result for timing, exit code and filtered output. A changed verification manifest, failed check or stale result blocks review.
- **Review result** starts a fresh agent on a snapshot of the implementation worktree with the report, source excerpts and available check output. Review-only criteria depend on this assessment. Inspect the transcript and diff before accepting.
- **Record observation** lets you log a source, actual result and whether a target was met after review. This is a manual assessment. Keep the worktree and linked run available until the problem closes.
- **Review history** keeps earlier checks, observations and findings. Add direction and start another revision with the same or a different agent. Each revision has its own run and shares the worktree.
- **Accept** closes a problem after the required checks, review and observations pass for the current result. Shipping remains separate. Problems are operational records in the local database and are independent of System Upgrades.

## Creating goals and routines

Choose **New Goal** or **New Routine**, pick a project, then describe the outcome or task. For example, “Reduce build time from 15 minutes to 5 while keeping all tests” or “Every weekday at 9 AM, have Codex review open PRs and summarize blockers.” Use `@` to select a project or link a routine to a goal.

One goal can have several targets. Try “Reach 1,500 registered users and 50 DAU” and use **Advanced settings** to name the goal, change directions or add metrics. Each target has its own trend. **Log values** updates just the measurements you enter. If you omit a baseline, the first reading establishes it. Non-isolated linked routine runs can also report `RODEO_METRIC:` values by metric name (tagged `source: "agent"` so self-reported agent output never satisfies goal target gates or post-release action results; isolated prototype runs never write to the goal ledger). Keep metric labels stable when editing targets in System Upgrades so their readings stay linked.

**Preview** handles simple lists of count targets locally and sends other descriptions to the default agent with tools disabled. Review the proposed settings, expand **Advanced settings** to adjust them, then choose **Create** to save one version. Editing the description requires a fresh preview. For manual setup, leave the prompt empty and expand **Advanced settings**. **Use text directly** copies a description into the manual form without generating a preview.

The trash icon on a goal removes the goal and unlinks its routines. Its problems appear under **Standalone problems** in the same project. Their schedules and past runs stay intact. Restore the previous configuration from **System → Upgrades** to recover the goal and its ledger.

Only routines with a valid cron expression show a **Schedule on** or **Schedule off** switch. **Run Now** works either way. Turning the schedule back on skips runs missed while it was off. Use **Edit** to change a CI or health check trigger.

## System

Open **System → Overview** to see the remaining quota and reset times each installed CLI reports, plus configuration, scheduler, inbox and history index status across projects. Rodeo checks account usage without sending model prompts. Quota checks refresh every two minutes while the page is visible. Manual refresh reuses results for up to 15 seconds. Disabled windows and unavailable data are labeled separately. If Claude Code returns no percentages, check `/usage` in Claude Code.

Open **System → Usage** to compare token counts and estimated USD costs across agents. Filter by date and agent or drill down from months to days and hours. Estimates use standard API rates. Your actual charges may differ. See [Token usage and costs](docs/usage.md#token-usage-and-costs) for how Rodeo calculates them.

Under **System → Overview → Agent defaults**, click an agent’s header to choose it for previews, Find problems, Quick Launch, new routines and inbox fixes. Choose a model and reasoning effort for each agent or select **CLI default** to leave that option unset. Claude offers common aliases, Codex uses its local model cache and Antigravity uses `agy models`. **Custom model ID** accepts an exact ID. Availability and supported effort levels depend on your CLI and account.

Selections apply immediately and create a system version. Custom IDs apply on Enter or when the field loses focus. Press Escape to cancel. **Undo** restores the last selection. You can also mention **@System · Agent defaults** in Upgrades and restore just these settings from history. Explicit agent choices and existing routine assignments take precedence. Changes apply to new sessions. Use the model menu in a Solo conversation to change the model and reasoning effort for its next turn. Other chats keep their settings. Specialized pipeline roles keep their agents. Goal, routine and System Upgrade previews use the selected agent’s model and effort with tools disabled. A preview keeps the same agent through project matching, planning and completeness review, even when proposing a change to the default.

**Local environment** on Overview lists skill directories containing `SKILL.md`, MCP servers from agent and project settings, and common command-line tools such as Git. Filter by name, source or status. Use **Refresh** to scan again. The scan looks at the standard Claude, Codex, Gemini, Antigravity and shared skill locations, local plugin caches, project repositories, PATH and common binary directories. Cached plugins can be inactive. The scan never launches a server or tool and never returns MCP arguments, headers, environment values or URLs. A configured server may still require authentication.

**System → Logs** shows the 500 most recent events, including server restarts, scheduler and run activity, checks, configuration changes and upgrade planning. Logs persist in local SQLite. Search and filter by project, source or severity. Pause freezes the display while recording continues. Switching between pages in the System sidebar section preserves an upgrade draft. The activity log excludes prompts, raw command output and request bodies.

## System Upgrades

In **System → Upgrades**, describe what should change. The default agent matches the request against a workspace catalogue of project names, repositories, domains, data sources, reporting capabilities and definition metadata. It can identify multiple projects and shared items. The timeline shows the matches before collecting full context, and the preview explains each match. Ambiguous requests can return a clarifying question. Use `@` to pin an item while matching other projects from the request. For example, mention a saved check and write “do the same for Segue” to use the check as a template. The planner receives a directory of project names and IDs. Only matched and pinned items receive full context. Manual project filters limit automatic matching and preserve pinned items.

**Preview changes** sends the request, scoped configuration, related item names and bounded repository excerpts to the selected agent’s CLI. These can include AGENTS.md, CLAUDE.md, README files, package scripts, Make targets, documentation and tracked source files. Rodeo excludes dotfiles, filters likely secret lines and supplies excerpts from the selected repositories. Rodeo shares the names of locally configured report connections. The planner can request two rounds of additional local excerpts. Rodeo checks requests against each repository’s tracked files, skips unavailable files and keeps valid excerpts. The planner cannot call tools or access MCP credentials. Multi-project and complex proposals get a separate completeness review, which can use additional model calls. An unresolved review or missing project outcome stops the preview.

**Upgrade activity** streams live to the requesting page. Expand a step to inspect the scoped definitions, file names and detected reporting connections. The timeline includes the selected agent’s user-facing proposal summaries, review passes, warnings, token counts when available and validation results. Draft text can change during review. Only a completed, validated proposal can be applied.

Review each project’s evidence, command, source requirements and changed fields. **Apply** saves the complete proposal as one version in SQLite. A preview expires after 15 minutes or when the configuration changes. Creating a check does not run it.

Version 1 records the configuration when version tracking starts. Expanding a version shows its changes and individual restore actions. **Restore v…** previews a full configuration rollback. Applying a restore creates another version and preserves runs, metrics and previous versions. Shared rules need a separate sync to change files. Restoring configuration cannot undo commands that already ran or change Rodeo's source code.

## Saved checks and product reports

Use **Saved Checks → New Check** or describe the check in System Upgrades. Command checks run in the selected repository. The command for a new check must come from the request or a discovered package script or Make target in that repository. Inspect scripts before running them. Choose **Run check** for one snapshot or **Run Project Checks** for all matching checks.

Ask for “current product status, Supabase users, latest visitors, Google Search clicks and sessions with chat.” Rodeo uses seven completed calendar days for recent activity and the previous Monday through Sunday for “last week.” Existing weekly reports keep their original period. The account total is current. Each provider uses its own reporting timezone and recent search data may be preliminary.

Each new product snapshot stores weekly totals separately from daily measurements. Select a metric to explore each day, switch between bars, lines, table and summary, or choose an earlier snapshot. A dash indicates a missing daily value. Unique users are counted separately for the whole week. Summaries collected before daily reporting remain available. Run the check again to collect chart data.

The view buttons change the current display. To save a default layout, use **Edit Check** and ask for a line chart, bar chart, table or summary. Review the layout with the latest snapshot before applying. Restoring a version preserves the check’s measurement history.

Rodeo detects connections from the primary repository and local settings. Preview describes the selected connections. **Run check** queries them and saves aggregate counts. Missing or unavailable metrics are labeled separately from measured zeros.

- **Supabase** reads the account count header when the repository’s linked project reference matches the server’s `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` is available. A configured PostgreSQL service takes precedence and adds signup counts for the period. It needs read access to `auth.users` through `psql`. Signup dates use UTC.
- **Google Analytics** uses the local `google-analytics` stdio MCP server in `~/.claude.json`. It matches a unique GA4 property by live domain or project name and reports total users and sessions. Chat engagement counts sessions containing at least one `chat_message_sent` event. Rodeo looks for that event in the project’s analytics module. Set `chatEvent` for other event names or layouts.
- **Google Search Console** uses the local `search-console` stdio MCP server to report clicks and impressions. Rodeo matches the live domain against the connected sites. Domain discovery reads the Live URL or Production URL in the primary repository’s AGENTS.md.

To specify a property, site, event or PostgreSQL service, set only the needed fields in `reporting.json` in your data directory, keyed by project ID. Without a local Google MCP server, explicit Google IDs use `gcloud auth application-default print-access-token` with read access to the respective APIs. Keep secrets out of this file and prompts.

```json
{
  "example-project": { "pgService": "product_readonly" },
  "another-project": { "ga4Property": "987654321", "searchSite": "sc-domain:example.com", "chatEvent": "message_sent" }
}
```

The Apple VM image includes Chromium. Run `RODEO_REQUIRE_BROWSER=1 node --import tsx --test apps/server/test/browserEvidence.test.ts` to check the installation with a simulated site. Rodeo uses the single Search Console domain registered in the project’s data sources. To select a different public HTTPS host or enable checks without Search Console, set `"browserHost": "app.example.com"` in the project’s reporting settings above. Set `"browserHost": false` to disable checks. Repository text cannot set the browser host.

PostgreSQL investigation reads require `psql` on the Rodeo host. Prefer a named `pgService` with a read-only role, verified TLS and an approved network path to the intended database. Without a service, Rodeo checks the primary repository’s Git-ignored `.env.local` and then `.env` for a simple `DATABASE_URL`. If the primary repository has no database setting, Rodeo can use a single unambiguous connection from the project’s other registered repositories. Conflicting secondary databases require a named service or an explicit application connection. Rodeo parses ignored files locally without running shell commands. Use a service for private hosts or custom certificates. Set `"postgres": false` for a project to disable activity reads. Saved Supabase account counts are separate from these activity reports.

For a private database reachable from a deployed Docker app, configure the project’s `postgresApp` in that same local file. This takes precedence over service and repository settings for activity reads. Use a trusted SSH host with a known host key, noninteractive access to Docker, and a container with Python and psycopg 3. The app’s `DATABASE_URL` stays inside the container. Its host must match `dbHost` and use `sslmode=verify-full`. Rodeo verifies the read-only transaction and rolls it back. The optional `postgresSurfaces` list enables exact filters on a text `surface` column, such as `events.created_at@chat_completion`. Use `postgresBreakdowns` to allow exact filters on specific tables and text columns, such as `events.created_at@origin=user`. These labels are configured locally and their presence in the inventory does not imply matching activity.

```json
{
  "example-project": {
    "postgresApp": {
      "host": "reports@app.example.org",
      "container": "service",
      "python": "/app/.venv/bin/python",
      "dbHost": "private-db"
    },
    "postgresSurfaces": ["chat_completion"],
    "postgresBreakdowns": [{ "table": "events", "column": "origin", "values": ["user", "import"] }]
  }
}
```

## Local data

Rodeo stores `rodeo.db`, worktrees, account credentials and configuration under the [data directory](docs/usage.md#local-configuration). Keep it private. Set `RODEO_SEEDS_PATH` to load your own definitions. Set `RODEO_AUTO_TRUST=1` only if you want Rodeo to trust discovered workspaces in your agent profiles and disable Claude Code auto-updates.

## License

Copyright © 2026 lsgrep and Rodeo contributors. The public Rodeo CLI, dashboard and local runtime are licensed under the [GNU Affero General Public License version 3 only](LICENSE) (AGPL-3.0-only). Commercial use is allowed. If you offer a modified version over a network, offer its users the corresponding source under the same license. Third-party dependencies and fonts retain their respective licenses. The license does not grant rights to use the Rodeo name or logo to imply endorsement.
