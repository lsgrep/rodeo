import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, after } from 'node:test';
import type { Routine, ServerWsMessage } from '@rodeo/protocol';
import { RodeoDb } from '../src/db/database.js';
import { LiveService } from '../src/live/service.js';
import { prepareLiveProposal, type LiveActionHandlers } from '../src/live/commands.js';

describe('Rodeo Live proposals, confirmation, and receipts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-live-prop-'));
  const dbPath = path.join(tmpDir, 'rodeo.db');
  const db = new RodeoDb(tmpDir, dbPath);
  const broadcasts: ServerWsMessage[] = [];
  const project = db.listProjects(false)[0];
  assert.ok(project);

  const now = new Date().toISOString();
  const routine: Routine = {
    id: 'rt_live_1',
    projectId: project.id,
    title: 'Nightly tests',
    description: 'Run the test suite every night',
    enabled: true,
    triggerKind: 'schedule',
    cronExpr: '0 3 * * *',
    catchUpOnWake: false,
    onFail: 'notify',
    shape: 'solo',
    provider: 'codex',
    workspaceMode: 'worktree',
    gateMode: 'auto',
    promptTemplate: 'Run tests',
    runCount: 0,
    lastStatus: 'idle',
    createdAt: now,
    updatedAt: now,
  };
  db.upsertRoutine(routine);

  let startRunCalls = 0;
  let scheduleUpdates = 0;
  const handlers: LiveActionHandlers = {
    async startRun(input) {
      startRunCalls++;
      // Small delay to exercise concurrent double-confirm locking.
      await new Promise((r) => setTimeout(r, 25));
      return { sessionId: `solo_created_${startRunCalls}`, title: input.title };
    },
    async messageRun() {},
    async stopRun() {
      return { stopped: true };
    },
    async startPipeline() {},
    async stopPipeline() {},
    async runRoutine() {
      return { started: true };
    },
    async toggleRoutine() {},
    async updateRoutineSchedule(input) {
      scheduleUpdates++;
      const r = db.getRoutine(input.routineId)!;
      db.upsertRoutine({ ...r, cronExpr: input.cronExpr, updatedAt: new Date().toISOString() });
    },
    async createGoal(input) {
      return { goalId: 'goal_1', title: input.title };
    },
  };

  const service = new LiveService(db, tmpDir, (m) => broadcasts.push(m), fetch, handlers);

  after(() => {
    db.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects forbidden actions (merge, ship, delete, shell approvals)', () => {
    const thread = db.live.createThread({ title: 'Safety test' });
    for (const cmd of ['merge', 'ship', 'delete', 'approve_shell', 'edit_credentials']) {
      assert.throws(
        () => prepareLiveProposal(db, thread.id, { command: cmd }),
        /not available in Rodeo Live/i
      );
    }
  });

  it('shows progress for a rejected action without claiming a proposal was prepared', async () => {
    fs.writeFileSync(path.join(tmpDir, 'live.key'), 'sk-test-live-key\n');
    const events: ServerWsMessage[] = [];
    let calls = 0;
    const mockFetch: typeof fetch = async (_, init) => {
      if (++calls === 1) return Response.json({ output: [{
        type: 'function_call', call_id: 'p', name: 'propose',
        arguments: JSON.stringify({ command: 'stop_run', target_id: 'missing' }),
      }] });
      const input = JSON.parse(String(init?.body)).input;
      assert.match(JSON.parse(input.at(-1).output).error, /not found/i);
      return Response.json({ output_text: 'I could not find that run.' });
    };
    const live = new LiveService(db, tmpDir, event => events.push(event), mockFetch, handlers);
    const thread = db.live.createThread({ title: 'Missing run' });
    const { assistantItem } = await live.sendMessage(thread.id, 'Stop that run');
    assert.ok(events.some(event => event.type === 'live.activity' && event.step === 'Preparing the action'));
    assert.equal(assistantItem.cards, undefined);
    assert.equal(assistantItem.toolSummary, undefined);
    assert.equal(live.getThreadDetail(thread.id)?.items.at(-1)?.toolSummary, undefined);
  });

  it('returns a failed receipt when stopping a run did not stop anything', async () => {
    const id = db.upsertSolo({
      id: 'solo_inactive', title: 'Nightly', summary: '', provider: 'codex', cwd: tmpDir,
      projectId: project.id, origin: 'rodeo', leaseMode: 'idle', status: 'ready', diffStat: '',
      autonomyMode: 'plan', createdAt: now, updatedAt: now,
    });
    const live = new LiveService(db, tmpDir, () => {}, fetch, {
      ...handlers, async stopRun() { return { stopped: false }; },
    });
    const thread = db.live.createThread({ title: 'Already finished' });
    const { proposal } = live.createDirectProposal(thread.id, { command: 'stop_run', target_id: id });
    const result = await live.confirmProposal(proposal.id);
    assert.equal(result.proposal.state, 'failed');
    const receipt = result.receiptItem.cards?.[0];
    assert.ok(receipt?.kind === 'receipt');
    assert.equal(receipt.state, 'failed');
    assert.match(receipt.summary, /was not active/);
  });

  it('executes a confirmed proposal at most once even under concurrent double-taps', async () => {
    startRunCalls = 0;
    broadcasts.length = 0;
    const thread = db.live.createThread({ title: 'Launch test' });
    const { proposal, card } = prepareLiveProposal(db, thread.id, {
      command: 'start_run',
      target_id: project.id,
      provider: 'codex',
      text: 'Fix the nightly test failures.',
      use_worktree: true,
    });
    db.live.appendItem({
      threadId: thread.id,
      role: 'assistant',
      text: 'Confirm on screen.',
      cards: [card],
    });

    const [first, second] = await Promise.allSettled([
      service.confirmProposal(proposal.id),
      service.confirmProposal(proposal.id),
    ]);

    const fulfilled = [first, second].filter((r) => r.status === 'fulfilled');
    const rejected = [first, second].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(startRunCalls, 1);

    const result = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<LiveService['confirmProposal']>>>).value;
    assert.equal(result.proposal.state, 'succeeded');
    assert.equal(result.receiptItem.cards?.[0].kind, 'receipt');
    assert.equal(broadcasts.some((b) => b.type === 'live.item'), true);
  });

  it('rejects confirmation when the target changed after proposal creation', async () => {
    scheduleUpdates = 0;
    const thread = db.live.createThread({ title: 'Stale test' });
    const { proposal } = prepareLiveProposal(db, thread.id, {
      command: 'update_routine_schedule',
      target_id: routine.id,
      cron_expr: '0 */2 * * *',
    });

    // Simulate another screen editing the routine before confirmation.
    db.upsertRoutine({
      ...db.getRoutine(routine.id)!,
      cronExpr: '30 4 * * *',
      updatedAt: new Date(Date.now() + 5000).toISOString(),
    });

    await assert.rejects(() => service.confirmProposal(proposal.id), /changed since/i);
    assert.equal(scheduleUpdates, 0);
  });

  it('cancels a pending proposal cleanly and blocks subsequent confirmation', async () => {
    const thread = db.live.createThread({ title: 'Cancel test' });
    const { proposal } = prepareLiveProposal(db, thread.id, {
      command: 'start_run',
      target_id: project.id,
      provider: 'claude',
      text: 'Do not run this',
    });

    const cancelled = service.cancelProposal(proposal.id);
    assert.equal(cancelled.proposal.state, 'cancelled');
    assert.equal(cancelled.receiptItem.cards?.[0].kind, 'receipt');

    await assert.rejects(() => service.confirmProposal(proposal.id), /already cancelled/i);
  });

  it('marks proposals stuck in running state as unknown on host restart and never retries them', async () => {
    const thread = db.live.createThread({ title: 'Crash recovery' });
    const { proposal } = prepareLiveProposal(db, thread.id, {
      command: 'start_run',
      target_id: project.id,
      provider: 'codex',
      text: 'Interrupted run',
    });
    assert.equal(db.live.claimProposal(proposal.id), true);
    assert.equal(db.live.getProposal(proposal.id)?.state, 'running');

    // Simulate host restart reconciliation.
    const reconciled = db.live.reconcileInterruptedProposals();
    assert.equal(reconciled, 1);
    assert.equal(db.live.getProposal(proposal.id)?.state, 'unknown');

    await assert.rejects(() => service.confirmProposal(proposal.id), /Unknown, check before retrying/i);
  });
});
