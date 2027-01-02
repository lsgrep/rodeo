import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { agyLogDenied } from '../src/services/agyFailure.js';
import { launchPromptBlocks } from '@rodeo/protocol';

test('only the matching Antigravity print turn can report a denial', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-agy-log-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const logs = join(home, '.gemini/antigravity-cli/log');
  await mkdir(logs, { recursive: true });
  const file = join(logs, 'cli-20261219_142040.log');
  const start = new Date(2026, 11, 19, 14, 20, 39, 950).getTime();
  const message = 'Print mode: conversation=native-id, sending message\n';
  const denied = 'Print mode: soft-denying tool confirmation "Bash" at step 103\n';
  const check = async (content: string, id = 'native-id', time = start + 500) => {
    await writeFile(file, content);
    await utimes(file, new Date(time), new Date(time));
    return agyLogDenied(start, start + 5000, id, home);
  };
  assert.equal(await check(message + denied), true);
  assert.equal(await check(message + denied, 'unrelated'), false);
  assert.equal(await check(message + denied, 'native-id', start - 1000), false);
  assert.equal(await check(denied + message), false);
  assert.equal(await check(message + message + denied), false);
});

test('supervised Antigravity stops on a denied command even with edits and a zero exit', { timeout: 15000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-agy-permissions-'));
  const data = join(home, 'data');
  const repo = join(home, 'repo');
  Object.assign(process.env, {
    HOME: home, RODEO_DATA_DIR: data, RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, '.local/bin'), { recursive: true });
  await mkdir(join(home, '.gemini/antigravity-cli/log'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  await writeFile(join(home, '.local/bin/agy'), `#!/bin/sh
set -eu
args="$*"
hint='\n\n${launchPromptBlocks.memoryHint}'
args=\${args%"$hint"}
case "$args" in
  *"--dangerously-skip-permissions --resume native-id -p resume-auto")
    test -f theme.css
    echo '{"event":"result","result":{"status":"SUCCESS","response":"Resumed with permission."}}'
    exit 0 ;;
  *"--dangerously-skip-permissions -p launch-auto")
    git status --short > /dev/null
    echo '{"event":"result","result":{"status":"SUCCESS","response":"Ran git status."}}'
    exit 0 ;;
  *--dangerously-skip-permissions*) exit 12 ;;
  *"--mode accept-edits"*) ;;
  *) exit 13 ;;
esac
case "$args" in
  *"-p edit")
    echo 'body {}' > theme.css
    echo '{"event":"init","conversation_id":"native-id"}'
    echo '{"event":"step_update","step_update":{"text_delta":"Now testing."}}'
    echo '{"event":"result","result":{"status":"SUCCESS","response":"Now testing."}}'
    log="$HOME/.gemini/antigravity-cli/log/cli-$(date +%Y%m%d_%H%M%S).log"
    echo 'Print mode: conversation=native-id, sending message' > "$log"
    echo 'Print mode: soft-denying tool confirmation "Bash" at step 98' >> "$log" ;;
  *"--resume native-id -p merge")
    echo 'jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. private detail' >&2 ;;
  *"-p step")
    echo '{"event":"step_update","step_update":{"state":"ERROR","error":"permission check failed for private command"}}'
    echo '{"event":"result","result":{"status":"SUCCESS","response":""}}' ;;
  *"-p quota")
    echo '{"event":"result","result":{"status":"ERROR","error":{"message":"Your AI credits balance is too low to continue."}}}' ;;
  *"-p explain")
    echo '{"event":"result","result":{"status":"SUCCESS","response":"The command was auto-denied earlier."}}' ;;
  *) echo "interactive args $*" ;;
esac
`, { mode: 0o755 });

  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const { getHeadlessSlotStream } = await import('../src/adapters/cliRunner.js');
  const db = new RodeoDb(repo);
  const runner = new SessionOrchestrator(db, new GitService(), () => {});
  const { id } = await runner.dispatchSolo({ repoPath: repo, provider: 'agy', autonomyMode: 'supervised', prompt: 'edit' });
  const queued = db.soloQueue.add(id, 'merge', { prompt: 'merge', imagePaths: [] });
  await runner.waitForSolo(id);
  assert.equal(db.getSolo(id)?.status, 'error');
  assert.equal(db.getRun(id)?.status, 'error');
  assert.match(db.getRun(id)!.outcomeSummary, /needed approval/);
  assert.match(db.listMessages(id).at(-1)!.text, /Now testing\.\s+Antigravity blocked/);
  assert.equal(db.soloQueue.first(id)?.id, queued);
  assert.doesNotMatch(getHeadlessSlotStream(id)!.buffer, /Turn completed/);

  await runner.resumeSoloQueue(db.getSolo(id)!, queued);
  await runner.waitForSolo(id);
  assert.equal(db.getSolo(id)?.status, 'error');
  assert.match(db.listMessages(id).at(-1)!.text, /Live TUI/);
  assert.doesNotMatch(db.listMessages(id).at(-1)!.text, /private detail|Continue Run/);
  await runner.sendSoloTurn(id, 'step');
  assert.equal(db.getRun(id)?.status, 'error');
  assert.match(db.getRun(id)!.outcomeSummary, /needed approval/);
  assert.doesNotMatch(db.listMessages(id).at(-1)!.text, /private command/);
  await runner.sendSoloTurn(id, 'quota');
  assert.equal(db.getRun(id)?.status, 'error');
  assert.match(db.getRun(id)!.outcomeSummary, /insufficient AI credits/);
  await runner.sendSoloTurn(id, 'explain');
  assert.equal(db.getRun(id)?.status, 'ready');
  const pending = db.soloQueue.add(id, 'pending', { prompt: 'pending', imagePaths: [] });
  db.db.close();

  // A web client that still sends the old hard-coded autonomous flag must
  // resume the same session without skipping approvals.
  const { createSessionHost } = await import('../src/index.js');
  const host = await createSessionHost(repo, join(home, 'web'));
  t.after(() => host.close());
  await host.app.ready();
  const headers = { host: 'localhost', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const socket = await host.app.injectWS('/ws', { headers });
  const output = Promise.withResolvers<string>();
  const ptyKey = id + ':agent';
  let text = '';
  socket.on('message', data => {
    const event = JSON.parse(data.toString());
    if (event.ptyKey !== ptyKey) return;
    if (event.type === 'pty.output') text += event.data;
    if (event.type === 'pty.exit') output.resolve(text);
  });
  socket.send(JSON.stringify({ type: 'pty.attach', ptyKey, provider: 'agy', cwd: repo,
    nativeSessionId: 'native-id', autonomyMode: 'autonomous' }));
  const terminal = await output.promise;
  socket.terminate();
  assert.match(terminal, /interactive args --mode accept-edits --resume native-id/);
  assert.doesNotMatch(terminal, /dangerously-skip-permissions/);

  const post = (path: string, payload = {}) =>
    host.app.inject({ method: 'POST', url: '/api/solos' + path, headers, payload });
  const mode = (autonomyMode: string) => post('/' + id + '/autonomy', { autonomyMode });
  const details = async (target = id) =>
    (await host.app.inject({ url: '/api/sessions/' + target, headers })).json().solo;
  const finished = async (target: string) => {
    while ((await details(target)).status === 'running') await delay(20);
    return details(target);
  };

  assert.equal((await mode('typo')).statusCode, 400);
  assert.equal((await details()).canChangeAutonomy, false);
  assert.equal((await mode('autonomous')).statusCode, 409);
  assert.equal((await details()).autonomyMode, 'supervised');
  assert.equal((await post('/' + id + '/queue/' + pending + '/remove')).statusCode, 200);
  assert.equal((await details()).canChangeAutonomy, true);
  assert.equal((await mode('autonomous')).statusCode, 200);
  assert.equal((await post('/' + id + '/messages', { text: 'resume-auto' })).statusCode, 200);
  const resumed = await finished(id);
  assert.equal(resumed.autonomyMode, 'autonomous');
  assert.equal(resumed.nativeId, 'native-id');
  assert.equal(resumed.summary, 'Resumed with permission.');
  assert.equal((await mode('supervised')).statusCode, 200);
  assert.equal((await details()).autonomyMode, 'supervised');

  const launch = { provider: 'agy', repoPath: repo, prompt: 'launch-auto' };
  assert.equal((await post('', { ...launch, autonomyMode: 'typo' })).statusCode, 400);
  const fresh = (await post('', launch)).json().solo;
  assert.equal(fresh.autonomyMode, 'autonomous');
  assert.equal((await finished(fresh.id)).summary, 'Ran git status.');
});
