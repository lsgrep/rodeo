# Rodeo

**[Rodeo](https://rdo.run/)** is a local-first command center for running **Claude Code**, **OpenAI Codex**, and **Google Antigravity** side by side.

[Website](https://rdo.run/) · [Releases](https://github.com/lsgrep/rodeo/releases) · [Docs](https://rdo.run/docs/)

## What Rodeo Does

- **Run agents in parallel** — Launch Claude Code, Codex, and Antigravity across isolated Git worktrees with live transcripts, inline diffs, and integrated terminals.
- **Orchestrate pipelines** — Compare multiple agent approaches on the same task, review proposals, and promote the winning diff.
- **Goals & investigations** — Define a product or engineering outcome, investigate with real evidence, compare designs, run checks, and track results over time.
- **Memory, routines & integrations** — Capture project memory across runs, schedule recurring checks, connect GitHub, GitLab, or Jira, and plug in ACP agents.
- **Access from anywhere** — Pair your computer to reach your local workspace from the web or iOS while keeping code and execution on your machine.

## Install

Download the latest packages directly from [GitHub Releases](https://github.com/lsgrep/rodeo/releases/latest).

### Desktop App (macOS, Linux & Windows)

- **macOS (Apple Silicon):** Download the `.dmg`, drag **Rodeo** to **Applications**, and open it.
- **Linux (x64):** Download the `.AppImage` or `.deb` package.
- **Windows (x64):** Download the `.exe` installer or `.zip` archive.

### CLI Package (macOS, Linux & Windows)

Requires **Node.js 24+**, **Git**, and at least one agent CLI (`claude`, `codex`, or `agy`) installed and signed in.

Run directly from a trusted project directory:

```sh
npx --package=https://github.com/lsgrep/rodeo/releases/latest/download/rdo.run.tgz -- rodeo start
```

Or install the `rodeo` command globally from the release package:

```sh
npm install -g https://github.com/lsgrep/rodeo/releases/latest/download/rdo.run.tgz
rodeo start
```

### CLI Commands

| Command | Description |
|---|---|
| `rodeo start` | Start Rodeo for the current directory |
| `rodeo status` | Show running status, workspace, and account |
| `rodeo login` | Sign in with GitHub (or `--provider google`) |
| `rodeo connect` | Connect this machine for remote access |
| `rodeo disconnect` | Disconnect this machine from remote access |
| `rodeo logout` | Sign out on this machine |

## Run from Source

```sh
npm ci
npm run build
npm start
```

For live development, run `npm run dev`. For the desktop app, run `npm run dev:desktop`.

## Documentation

- [User Guide & Docs](https://rdo.run/docs/)
- [Goal Workflows](docs/goal-workflows.md)
- [Architecture](docs/architecture.md)
