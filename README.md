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

### CLI (macOS, Linux & Windows)

Install **Node.js 24+** with npm and **Git**. Sign in to at least one agent CLI (`claude`, `codex`, or `agy`). Choose one of the two ways to install `rodeo`.

#### Install from npm

Install the [rdo.run package](https://www.npmjs.com/package/rdo.run) globally.

```sh
npm install -g rdo.run
```

#### Install from source

Install [Go 1.26 or later](https://go.dev/dl/), then build the CLI from the public repository. Start outside your project directory.

```sh
git clone https://github.com/lsgrep/rodeo.git
cd rodeo
npm ci
npm run build:cli
npm install -g --install-links ./dist/cli
```

#### Start Rodeo

After either install, open a terminal in a trusted project directory.

```sh
rodeo start
```

For a one-off run without a global install, use `npx rdo.run@latest start`. See the [CLI reference](https://rdo.run/docs/cli/) for dashboard access and configuration.

### CLI Commands

| Command | Description |
|---|---|
| `rodeo start` | Start Rodeo for the current directory |
| `rodeo status` | Show running status, workspace, and account |
| `rodeo login` | Sign in with GitHub (or `--provider google`) |
| `rodeo connect` | Connect this machine for remote access |
| `rodeo disconnect` | Disconnect this machine from remote access |
| `rodeo logout` | Sign out on this machine |

### Desktop App (macOS, Linux & Windows)

Choose your installer from [GitHub Releases](https://github.com/lsgrep/rodeo/releases/latest).

- **macOS (Apple Silicon):** Download the `.dmg`, drag **Rodeo** to **Applications**, and open it.
- **Linux (x64):** Download the `.AppImage` or `.deb` package.
- **Windows (x64):** Download the `.exe` installer or `.zip` archive.

## Develop Rodeo

To run the dashboard directly from a Rodeo checkout, run these commands at the repository root.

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
