import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import type { AcpConfig, PipelineStage, ServerWsMessage } from '@rodeo/protocol';

async function until(condition: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail('Expected ACP event did not arrive');
}

test('configured ACP agents in Solo and pipeline tasks', { timeout: 30000 }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'acp-test-')));
  process.env.HOME = root;
  process.env.RODEO_DATA_DIR = join(root, 'data');
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
  const repoPath = join(root, 'test repo');
  mkdirSync(repoPath);
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoPath });
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'init'],
    { cwd: repoPath }
  );
  const { RodeoDb } = await import('../src/db/database.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const { PipelineOrchestrator } = await import('../src/orchestrator/pipelineOrchestrator.js');
  const { registerAcpRoutes } = await import('../src/acpRoutes.js');
  const { registerPipelineRoutes } = await import('../src/pipelineRoutes.js');
  const { isTargetProcessActive, runHeadlessAgentTurn } = await import('../src/adapters/cliRunner.js');
  const db = new RodeoDb(repoPath);
  const git = new GitService();
  const events: ServerWsMessage[] = [];
  const broadcast = (message: ServerWsMessage) => {
    events.push(message);
  };
  const sessions = new SessionOrchestrator(db, git, broadcast);
  const pipelines = new PipelineOrchestrator(db, git, broadcast);
  const app = Fastify();
  registerAcpRoutes(app, db, () => {});
  registerPipelineRoutes(app, db, pipelines);
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const full: AcpConfig = {
    id: 'acp-one',
    command: process.execPath,
    autonomyMode: 'autonomous',
    args: [
      fileURLToPath(new URL('./fixtures/acp.mjs', import.meta.url)),
      'full',
      root,
      'space " $HOME ; exit 42',
    ],
  };
  const other: AcpConfig = {
    ...full,
    id: 'acp-two',
    args: full.args.with(1, 'basic'),
    autonomyMode: 'supervised',
  };
  const put = (payload: AcpConfig) => app.inject({ method: 'PUT', url: '/api/system/acp', payload });
  const last = (id: string) => db.listMessages(id).at(-1)!;

  await t.test(
    'test and save only compatible configurations, without exposing argv in agent summaries',
    async () => {
      assert.equal((await put({ ...full, command: './repo-script' })).statusCode, 400);
      assert.equal((await put({ ...full, command: join(root, 'missing') })).statusCode, 400);
      assert.match((await put({ ...full, args: full.args.with(1, 'old') })).body, /Requires ACP/);
      assert.deepEqual(db.acp.list(), []);
      assert.equal((await put(full)).json().image, true);
      assert.equal((await put(other)).json().loadSession, false);
      assert.deepEqual(db.acp.configs(), [full, other]);
      assert.equal(db.acp.list().length, 2);
      assert(!JSON.stringify(db.acp.list()).includes(root));
      await assert.rejects(
        sessions.dispatchSolo({ provider: other.id, prompt: 'image', repoPath, imagePaths: ['x'] }),
        /image prompts/
      );
    }
  );

  await t.test(
    'Solo streams, records tools, loads without replay and keeps the selected worktree',
    async () => {
      const image = join(root, 'test.png');
      writeFileSync(image, 'test');
      const solo = await sessions.dispatchSolo({
        provider: full.id,
        repoPath,
        prompt: 'hi',
        useWorktree: true,
        imagePaths: [image],
      });
      await sessions.waitForSolo(solo.id);
      assert.ok(solo.worktreePath);
      assert.equal(last(solo.id).text, 'full ' + solo.worktreePath + ' image/png done ✓');
      assert.match(last(solo.id).toolSummary!, /Read file · completed/);
      assert.equal(last(solo.id).steps?.at(-1)?.kind, 'tool_output');
      assert.match(last(solo.id).steps?.at(-1)?.body ?? '', /ok/);
      assert(events.some((e) => e.type === 'session.progress' && e.progress.phase === 'tool_result'));
      assert(events.filter((e) => e.type === 'message.delta').length >= 2);
      assert(events.some(e => e.type === 'session.progress' && e.progress.contextWindow?.maxTokens === 1024
        && e.progress.contextWindow.usedTokens === undefined));
      assert(events.some(e => e.type === 'session.progress' && e.progress.phase === 'done'
        && e.progress.contextWindow?.model === 'test-model' && e.progress.contextWindow.remainingTokens === 703));
      await sessions.sendSoloTurn(solo.id, 'again');
      assert.equal(last(solo.id).text, 'full ' + solo.worktreePath + ' loaded done ✓');
      assert.equal(db.getSolo(solo.id)?.status, 'completed');
    }
  );

  await t.test('Solo drains follow-ups one at a time with the latest session and the original attachments', async t => {
    const settled: unknown[] = [];
    const running: Array<string | null> = [];
    sessions.onSoloRunning = (_, provider) => running.push(provider);
    sessions.onSoloSettled = (session, stats) => {
      settled.push([session.id, session.status, stats.changedFiles, stats.queuePaused]);
    };
    const change = join(repoPath, 'sample.txt');
    t.after(() => {
      sessions.onSoloSettled = undefined;
      sessions.onSoloRunning = undefined;
      rmSync(change, { force: true });
    });
    const solo = await sessions.dispatchSolo({ provider: full.id, repoPath, prompt: 'first' });
    const done = sessions.waitForSolo(solo.id);
    writeFileSync(change, 'sample');
    const image = join(root, 'queued.png');
    writeFileSync(image, 'queued');
    await sessions.submitSoloMessage(solo, { prompt: 'second', imagePaths: [image] }, 'second');
    await sessions.submitSoloMessage(solo, { prompt: 'third', imagePaths: [] }, 'third');
    const pending = db.soloQueue.list(solo.id);
    assert.deepEqual(pending.map(m => m.text), ['second', 'third']);
    assert.equal(db.listMessages(solo.id).length, 2);
    assert.equal(sessions.isStartingSolo(solo.id), true);
    await done;
    assert.deepEqual(running, [full.id, full.id, full.id, null], 'no activity gap between queued prompts');
    assert.deepEqual(settled, [[solo.id, 'ready', 1, false]], 'one alert with the workspace state after the queue drains');
    const messages = db.listMessages(solo.id);
    assert.deepEqual(messages.map(m => m.text), [
      'first', 'full ' + repoPath + ' done ✓',
      'second', 'full ' + repoPath + ' loaded image/png done ✓',
      'third', 'full ' + repoPath + ' loaded done ✓',
    ]);
    assert.deepEqual([messages[2].id, messages[4].id], pending.map(m => m.id));
    assert.deepEqual(db.soloQueue.list(solo.id), []);
    assert.equal(sessions.isStartingSolo(solo.id), false);
  });

  await t.test('failed Inbox writes leave the durable plan gate available for retry', async () => {
    db.db.exec(`CREATE TEMP TRIGGER fail_plan BEFORE INSERT ON inbox_entries
      WHEN NEW.kind = 'plan_approval' BEGIN SELECT RAISE(ABORT, 'Inbox unavailable'); END`);
    const solo = await sessions.dispatchSolo({ provider: full.id, repoPath, prompt: 'plan', gateMode: 'plan_inbox' });
    try {
      await sessions.waitForSolo(solo.id);
      assert.equal(db.getSolo(solo.id)?.status, 'error');
      assert.equal(db.getSoloPendingGate(solo.id), 'plan_inbox');
    } finally {
      db.db.exec('DROP TRIGGER fail_plan');
    }
    await sessions.sendSoloTurn(solo.id, 'retry plan');
    assert.equal(db.getSolo(solo.id)?.status, 'awaiting_approval');
    assert.equal(db.getSoloPendingGate(solo.id), undefined);
    assert.ok(db.db.prepare("SELECT 1 FROM inbox_entries WHERE session_id=? AND kind='plan_approval'").get(solo.id));
  });

  await t.test('queued prompts cannot run past a plan gate', async () => {
    const solo = await sessions.dispatchSolo({ provider: full.id, repoPath, prompt: 'plan', gateMode: 'plan_inbox' });
    await sessions.submitSoloMessage(solo, { prompt: 'later', imagePaths: [] }, 'later');
    await sessions.waitForSolo(solo.id);
    const gated = db.getSolo(solo.id)!;
    assert.equal(gated.status, 'awaiting_approval');
    assert.equal(gated.messages?.length, 2);
    await assert.rejects(sessions.resumeSoloQueue(gated, db.soloQueue.first(solo.id)!.id), /Approve/);
    await sessions.sendSoloTurn(solo.id, 'approved');
    assert.deepEqual(db.listMessages(solo.id).filter(m => m.provider === 'user').map(m => m.text),
      ['plan', 'approved', 'later']);
  });

  await t.test('Inbox grants and denials only resolve the RPC, never execute tool descriptions', async () => {
    const solo = await sessions.dispatchSolo({
      provider: full.id,
      repoPath,
      prompt: 'permission-test',
      autonomyMode: 'supervised',
    });
    for (const allow of [false, true]) {
      const turn = allow ? sessions.sendSoloTurn(solo.id, 'permission-test') : sessions.waitForSolo(solo.id);
      await until(() => db.listPendingApprovals().length === 1);
      const pending = db.listPendingApprovals()[0];
      await sessions.executeApprovedCommand(pending.id, allow);
      await turn;
      assert.equal(last(solo.id).text, 'decision=' + (allow ? 'allow_once' : 'reject_once'));
      assert.match(last(solo.id).toolSummary!, allow ? /Allowed once/ : /Denied/);
      await assert.rejects(sessions.executeApprovedCommand(pending.id, true), /expired/);
      assert(!existsSync(join(repoPath, 'should-never-exist')));
    }
    const auto = await sessions.dispatchSolo({
      provider: full.id,
      repoPath,
      prompt: 'permission-test outside',
    });
    await sessions.waitForSolo(auto.id);
    assert.equal(last(auto.id).text, 'decision=reject_once');
    assert.match(last(auto.id).toolSummary!, /outside the workspace/);
    await sessions.sendSoloTurn(auto.id, 'permission-test');
    assert.equal(last(auto.id).text, 'decision=allow_once');
  });

  await t.test('stop sends session/cancel, clears pending permissions and permits follow-up', async () => {
    const solo = await sessions.dispatchSolo({ provider: other.id, repoPath, prompt: 'permission-test' });
    await until(() => db.listPendingApprovals().length === 1);
    await sessions.submitSoloMessage(solo, { prompt: 'follow-up', imagePaths: [] }, 'follow-up');
    sessions.stopTarget(solo.id);
    await sessions.waitForSolo(solo.id);
    assert(existsSync(join(root, 'cancelled')));
    assert.equal(db.listPendingApprovals().length, 0);
    assert.equal(db.getSolo(solo.id)?.status, 'idle');
    assert.match(last(solo.id).text, /Cancelled/);
    assert(!isTargetProcessActive(solo.id));
    const queued = db.soloQueue.first(solo.id)!;
    assert.equal(queued.prompt, 'follow-up');
    await sessions.resumeSoloQueue(db.getSolo(solo.id)!, queued.id);
    await sessions.waitForSolo(solo.id);
    assert.equal(last(solo.id).text, 'basic ' + repoPath + ' history done ✓');
    await sessions.sendSoloTurn(solo.id, 'rpc-failure');
    assert.match(last(solo.id).text, /Sign in first/);
    assert.equal(db.getRun(solo.id)?.status, 'error');
    await sessions.sendSoloTurn(solo.id, 'max-tokens');
    assert.match(last(solo.id).text, /max_tokens/);
  });

  const stage = (
    instruction: string,
    provider: AcpConfig['id'],
    workspacePolicy: PipelineStage['workspacePolicy']
  ): PipelineStage => ({
    id: 's',
    title: 'Review',
    kind: 'work',
    visibility: 'upstream',
    gate: 'auto',
    continueRule: 'all_succeeded',
    workspacePolicy,
    status: 'pending',
    tasks: [{ id: 't', label: 'Test', provider, instruction, status: 'draft' }],
  });

  await t.test(
    'a pipeline task survives disconnect with partial history and retries in the same worktree',
    async () => {
      const { pipeline } = pipelines.createDraft({
        repoPath,
        objective: 'smoke',
        pattern: 'custom',
        checkCommands: [],
      });
      const edited = await app.inject({
        method: 'PUT',
        url: '/api/pipelines/' + pipeline.id + '/plan',
        payload: { stages: [stage('fail-once', other.id, 'isolated_worktrees')] },
      });
      assert.equal(edited.statusCode, 200);
      const failed = await pipelines.execute(pipeline.id);
      const task = failed.stages[0].tasks[0];
      assert.equal(failed.status, 'error');
      assert.equal(task.status, 'failed');
      assert.match(task.error!, /disconnect/i);
      assert.match(last(task.sessionId!).text, /partial/);
      assert.equal(db.getSolo(task.sessionId!)?.leaseMode, 'idle');
      const retry = await pipelines.execute(pipeline.id);
      assert.equal(retry.status, 'completed');
      assert.equal(retry.stages[0].tasks[0].worktreePath, task.worktreePath);
      assert.equal(last(task.sessionId!).text, 'basic ' + task.worktreePath + ' done ✓');
    }
  );

  await t.test('stopping a pipeline at the permission gate leaves the task queued for resume', async () => {
    const { pipeline } = pipelines.createDraft({
      repoPath,
      objective: 'smoke',
      checkCommands: [],
      stages: [stage('permission-test', other.id, 'isolated_worktrees')],
    });
    const executing = pipelines.execute(pipeline.id);
    await until(() => !!db.listPendingApprovals().length);
    pipelines.stop(pipeline.id);
    const paused = await executing;
    assert.equal(paused.status, 'paused_at_gate');
    const task = paused.stages[0].tasks[0];
    assert.equal(task.status, 'queued');
    assert.equal(db.getSolo(task.sessionId!)?.status, 'idle');
    assert.equal(db.listPendingApprovals().length, 0);
    const resumed = pipelines.execute(pipeline.id);
    await until(() => !!db.listPendingApprovals().length);
    await sessions.executeApprovedCommand(db.listPendingApprovals()[0].id, false);
    assert.equal((await resumed).status, 'completed');
    assert.equal(last(task.sessionId!).text, 'decision=reject_once');
  });

  await t.test('read-only tasks deny edits even in autonomous mode and stalled turns time out', async () => {
    const { pipeline } = pipelines.createDraft({
      repoPath,
      objective: 'smoke',
      stages: [stage('permission-test', full.id, 'readonly')],
    });
    const result = await pipelines.execute(pipeline.id);
    assert.equal(result.stages[0].tasks[0].resultExcerpt, 'decision=reject_once');
    const turn = await runHeadlessAgentTurn({
      provider: other.id,
      cwd: repoPath,
      targetId: 'stalled',
      acp: db.acp.turn(other.id, 'stalled', repoPath, broadcast),
      prompt: 'wait-for-stop',
      inactivityTimeoutMs: 100,
    });
    assert.match(turn.text, /stopped responding/);
    assert(!isTargetProcessActive('stalled'));
  });
});
