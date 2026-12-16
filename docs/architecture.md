# Architecture and development

[Back to the README](../README.md)

## How a session survives a restart

The [listener](../apps/server/src/runtime/facade.ts) binds to loopback. It forwards HTTP requests and WebSocket traffic to a [session host](../apps/server/src/runtime/host.ts) over a private Unix socket. A lock allows one host per data directory.

The host owns SQLite, agents, schedules, and interactive terminals. It can save results while the listener is offline. When the dashboard reconnects, it refreshes its snapshot and requests buffered terminal output. Replaying the buffer cannot start a new shell.

The host exits when the last listener disconnects and all work and terminals have finished. A host crash or reboot can interrupt an agent. See [restart and recovery](usage.md#restart-or-stop) for the user workflow.

## Code map

| Area | Entry point | Responsibility |
| --- | --- | --- |
| Startup | [Source](../apps/server/src/main.ts) and [CLI](../scripts/rodeo.mjs) | Select the initial directory and start the listener |
| Web | [React app](../apps/web/src/App.tsx) | Workspace navigation, task launch, and session views |
| API | [Fastify](../apps/server/src/index.ts) | Handle requests, host the dashboard, and stream events |
| Execution | [Orchestration](../apps/server/src/orchestrator/) | Route work, start agents, and manage approvals |
| Storage | [SQLite](../apps/server/src/db/database.ts) | Persist runs, configuration, and transcript search indexes |
| Contracts | [Protocol](../packages/protocol/src/index.ts) | Share request, snapshot, record, and event types |

On first launch, [workspace initialization](../apps/server/src/db/defaultSeeds.ts) derives the project from the starting directory, Git remote, and package scripts. The database records a configuration baseline. Subsequent launches reuse saved definitions. User-supplied imports are optional.

## Local development

After `npm ci`, stop any listener using port 4310. To develop against a separate database, run

```sh
RODEO_AUTO_TRUST=0 RODEO_DATA_DIR="$HOME/.rodeo-core-dev" npm run dev
```

Open [Vite on port 5173](http://127.0.0.1:5173/arena). Its [proxy](../apps/web/vite.config.ts) forwards `/api` and `/ws` to port 4310. A host with live sessions keeps its existing code through a listener restart.

## Public website

The [public site](https://rdo.run/) and local app render the same [homepage](../apps/web/src/components/HomePage.tsx). The [static build](../apps/web/site/build.tsx) shows the `npx rdo.run start` command. The local app links directly to Arena. Both default to Soft Daylight and Geist Mono and respect saved preferences.

To update production from a checkout with dependencies installed and Wrangler signed in, run

```sh
npm run build:site
npx wrangler pages deploy dist/site --project-name rodeo-core --branch main
```

Cloudflare Pages uses direct uploads. Pushing to GitHub alone leaves the deployed version unchanged.

## Verify changes

Run these commands from the repository root. The full server suite includes Apple Container integration tests on Apple Silicon Macs. Use `npm run setup:apple` there to prepare the local image.

```sh
npm run typecheck
npm run test:modules
npm run test:restart
npm run test:cli
npm run test:site
node --import tsx --test --test-concurrency=4 apps/server/test/*.test.ts
(cd apps/web && node --import tsx --test test/*.test.ts)
```

The module tests check dependency boundaries, the database schema, and API routes. The restart suite exercises listener shutdown, reattachment, and terminal replay. The CLI test runs the packed download with `npx` in a temporary project and checks the workspace, dashboard assets, and agent profiles. The site tests check the published start command, appearance controls, and self-hosted fonts.
