# Using Rodeo

[Back to the README](../README.md)

## Start Rodeo

Open the desktop app or install the CLI [from npm](../README.md#install-from-npm) or [from source](../README.md#install-from-source). Both CLI installs provide the same `rodeo` command. Run `rodeo start` in a trusted project directory, then open the local URL it prints. See [Unlock the dashboard](https://rdo.run/docs/cli/#unlock) for the token location.

## Start a session

Open [Inbox](http://127.0.0.1:4310/arena#inbox). Choose the project, agent, and workspace mode. A Git worktree keeps changes on a separate checkout. In-place work edits the selected directory directly. Both modes allow commands to run with your account’s permissions.

Paste text or a screenshot into Quick Launch. Type `@` to find a project, routine, run, or pipeline. Select a result with Enter or Tab.

- `@run` attaches a snapshot of the selected conversation, including available tool summaries.
- `@pipeline` includes the stages, task conversations, results, and judgments available at launch.

The agent gets a preview and a path to the local snapshot. Later messages stay in the original session. Review the context before sharing it with a provider.

**Runs** shows transcripts, diffs, and live terminals. **History** searches locally indexed CLI conversations, including sessions started outside Rodeo.

## Sign-in and agent defaults

Sign in through the agent CLI in a terminal under the same OS account that starts Rodeo. If a run says “Not logged in”, open that CLI in the project and complete sign-in. For Claude Code, use `/login`. Keep your regular `HOME` when changing Rodeo’s data directory. Retry the run after sign-in.

In **System → Overview**, check which agents are installed and which quotas their CLIs report. An unavailable reading means the CLI supplied no usable value. Under **Agent defaults**, select the provider, model, and reasoning effort for new work. Choose **CLI default** to leave an option to the provider. Existing sessions and assigned routines keep their selections.

Open a Solo conversation under **Runs** and use the model menu next to **Run** to switch models or reasoning effort. Changes apply to the next turn in that chat. Antigravity includes effort in its model names. Select **CLI default** to let the agent decide.

## Token usage and costs

Open [System → Usage](http://127.0.0.1:4310/arena#usage) to see token counts and estimated USD costs for Claude Code, Codex and Antigravity. Select an agent or a date range to filter the chart and daily totals. Select a month to see days or a day to see hours in the host computer's time zone. Hover over a bar or use the arrow keys to inspect the totals.

Rodeo reads local CLI logs across projects, including work outside Rodeo. It refreshes every two minutes while the page is visible. Counts, recognized model IDs and identifiers used to remove duplicates stay in a local index even after the original logs are removed. Total tokens include input and output. Input includes cache reads.

Rodeo uses the [standard rates bundled with the CLI](../apps/server/src/discovery/tokenPricing.ts) to estimate each response's cost, accounting for cache reads, reported cache writes and output. Subscriptions, discounts, tool fees and service tiers can change your actual bill. An asterisk marks a subtotal that excludes tokens without known pricing. A dash means no estimate is available.

## Remote access

Local work, including Goals, works without a Rodeo account. For optional remote access, run `rodeo login` on each Mac to sign in with GitHub, or `rodeo login --provider google` to use Google. Run `rodeo connect` to share the local dashboard with devices on your account. Check `rodeo status` to see connected devices.

**Connected devices can use this Mac’s agents and terminals.** Open a Mac from [Devices](https://rdo.run/dashboard) to enable browser access. The hosted browser gateway can read traffic for that session. Turn off browser access in Devices when you no longer need it.

Rodeo stores the session and device key in the [data directory](#local-configuration). It reconnects on startup until you run `rodeo disconnect` or `rodeo logout`. Signing out leaves the Mac registered until you revoke it in Devices.

## Restart or stop

Ctrl+C stops the listener. A separate host keeps running agents, terminals, and schedules alive while work remains. Start Rodeo again with the same data directory and port to reconnect. Use **Stop** in the run and close open terminals to end work deliberately.

Once the last listener disconnects and work finishes, the host exits. To load a change to host code or environment, let the host exit before restarting. A reboot or host crash can still interrupt a turn. Check **System → Logs** for recent events.

## Routines and checks

- In **Routines → New Routine**, choose a project, trigger, agent, and approval settings. Review the command or prompt. Schedules use local time. Check the wake catch-up setting before enabling a recurring task.
- To run a command, choose **Command** as the routine type. Rodeo records each result, and a failure can reach your Inbox or go to an agent for a fix. Saved checks from earlier versions become command routines.
- **Briefings** collects the reports your scheduled agents write.

## Memory and Agent Library

Rodeo can remember corrections and project facts, then give each new run the ones that fit. Open **Memory** to edit, pin or archive an entry, or to switch learning to review first.

**Agent Library** compares the rules, skills and MCP servers Claude Code and Codex have in a project. Preview a change before you write it, and undo it later.

## Pair an iPhone

The iPhone app is in preview. On a signed-in computer, run `rodeo pair`, scan the code in the app and confirm the six digits. Traffic between the two is then encrypted end to end. Run `rodeo devices enforce on` to require approval from a paired iPhone for each new browser.

## Change workspace settings

In **System → Upgrades**, describe the change and use `@` to select specific items. **Preview changes** can share your request, project names, relevant configuration, connection names, and repository excerpts with the selected agent. Additional review steps can make more model calls.

Review the affected projects, commands, and changes before selecting **Apply**. A preview expires after 15 minutes or a configuration change. Applying a proposal creates a version. You can preview a restore for one item or a full configuration. A restore creates another version and retains run history and measurements. It cannot undo a command that already ran.

Under **Projects & Rules**, review shared rules before syncing them to agent instruction files. Restoring a rule in Rodeo requires another sync to update those files.

## Local configuration

| Variable | Behavior |
| --- | --- |
| `RODEO_DATA_DIR` | Stores SQLite, worktrees, attachments, and local configuration. Defaults to `~/.rodeo-core` for both CLI installs and npx, or `~/.rodeo` for `npm start` in a development checkout. Use an absolute path. |
| `PORT` | Sets the loopback listener port. Defaults to `4310`. |
| `RODEO_AUTO_TRUST` | Trust settings stay unchanged unless set to `1`. Enabling auto-trust can trust discovered workspaces in Claude Code, Codex, and Antigravity and disable Claude Code auto-updates. |
| `RODEO_WORKSPACE_ROOTS` | Adds directories for repository discovery alongside `~/code`. Separate paths with commas or colons. |
| `RODEO_SEEDS_PATH` | Selects an optional JSON file with user-defined `workspaceRoots`, `playbooks`, `rsiLoops`, and `learnedRules`. Defaults to `seeds.json` in the data directory. |

To run a separate local workspace from the same build, use

```sh
PORT=4311 RODEO_AUTO_TRUST=0 RODEO_DATA_DIR="$HOME/.rodeo-core-test" npm start
```

Each data directory has its own configuration and session host. Workspaces under the same OS account can still read the same native CLI transcripts and use the same provider accounts. Treat the data directory as private.
