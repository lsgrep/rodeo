# Rodeo Core

[Rodeo](https://rdo.run/) is a local dashboard for Claude Code, Codex, and Antigravity. Start a task in a Git worktree, follow the terminal, inspect the diff, and continue the conversation from the same place. Use pipelines to compare approaches or save recurring work as a routine.

## Quick start

Use macOS or Linux with Git, Node.js 24 or newer with SQLite FTS5, and npm. Interactive terminals use Python 3. To run an agent, install at least one of `claude`, `codex`, or `agy` on your `PATH` and sign in through that CLI.

From the project folder you want to open, run

```sh
npx rdo.run start
```

Accept the npm prompt to install [rdo.run](https://www.npmjs.com/package/rdo.run), then open [Rodeo at 127.0.0.1:4310](http://127.0.0.1:4310/arena). A new workspace starts with the current folder as its first project. You may also see existing sessions from your local agent history.

1. In **Projects & Rules**, choose **Add Project** if you want to open another repository.
2. In **Inbox**, choose the project and a signed-in agent. Enter a task and launch it.
3. Open **Runs** to inspect the transcript, review changes, or send a follow-up.

If port 4310 is busy, prefix the command with `PORT=0` and open the URL Rodeo prints. Ctrl+C stops the listener. [Running sessions can continue](docs/usage.md#restart-or-stop).

The packaged CLI leaves agent trust settings unchanged by default. Rodeo keeps its database and worktrees under `~/.rodeo-core`. Agents run with your user permissions and may send prompts and files to their providers. Provider usage limits and costs apply.

## Run from source

For development, run these commands from the root of the Rodeo checkout.

```sh
npm ci
npm run build
RODEO_AUTO_TRUST=0 npm start
```

Keep `RODEO_AUTO_TRUST=0` when starting from source to prevent changes to your CLI profiles. See [local configuration](docs/usage.md#local-configuration).

To test a local CLI build against a different repository, use a separate data directory.

```sh
npm run build:cli
rodeo_cli="$PWD/dist/cli/rodeo.mjs"
cd /path/to/your/repository
RODEO_DATA_DIR="$HOME/.rodeo-work" node "$rodeo_cli" start
```

If the first listener is still running, set `PORT=4311` on the last command and open [the second workspace](http://127.0.0.1:4311/arena).

## Guides

- [Using Rodeo](docs/usage.md) covers sign-in, session recovery, routines, checks, configuration, and local data.
- [Product reports](docs/reporting.md) explains how to connect reporting sources and read saved measurements.
- [Architecture and development](docs/architecture.md) maps the codebase and lists the development and test commands.
