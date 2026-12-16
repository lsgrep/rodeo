# Rodeo Core

Rodeo is a local dashboard for Claude Code, Codex, and Antigravity. Start a task in a Git worktree, follow the terminal, inspect the diff, and continue the conversation from the same place. Use pipelines to compare approaches or save recurring work as a routine.

## Run from source

Use macOS or Linux with Git, Node.js 24 with SQLite FTS5, and npm. Interactive terminals use Python 3. To run an agent, install at least one of `claude`, `codex`, or `agy` on your `PATH` and sign in through that CLI.

From the root of the checkout, run

```sh
npm ci
npm run build
RODEO_AUTO_TRUST=0 npm start
```

Open [Rodeo at 127.0.0.1:4310](http://127.0.0.1:4310/arena). A new workspace starts with the checkout as its first project. You may also see existing sessions from your local agent history.

1. In **Projects & Rules**, choose **Add Project** if you want to open another repository.
2. In **Inbox**, choose the project and a signed-in agent. Enter a task and launch it.
3. Open **Runs** to inspect the transcript, review changes, or send a follow-up.

The command above leaves CLI trust settings alone. **Without `RODEO_AUTO_TRUST=0`**, Rodeo can mark discovered repositories as trusted and disable Claude Code auto-updates. Review [local configuration](docs/usage.md#local-configuration) before enabling this behavior.

Rodeo keeps its database and worktrees under `~/.rodeo-core`. Agents run with your user permissions and may send prompts and files to their providers. Provider usage limits and costs apply.

## Start from a different repository

Build the local CLI once from the Rodeo checkout. Run it from the directory you want to open. Use a separate data directory for an independent workspace.

```sh
npm run build:cli
rodeo_cli="$PWD/dist/cli/rodeo.mjs"
cd /path/to/your/repository
RODEO_AUTO_TRUST=0 RODEO_DATA_DIR="$HOME/.rodeo-work" node "$rodeo_cli" start
```

If the first listener is still running, set `PORT=4311` on the last command and open [the second workspace](http://127.0.0.1:4311/arena).

## Guides

- [Using Rodeo](docs/usage.md) covers sign-in, session recovery, routines, checks, configuration, and local data.
- [Product reports](docs/reporting.md) explains how to connect reporting sources and read saved measurements.
- [Architecture and development](docs/architecture.md) maps the codebase and lists the development and test commands.
