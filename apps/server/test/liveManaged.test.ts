import { createHash, createPublicKey, verify } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RodeoDb } from '../src/db/database.js';
import { buildLiveCatalog } from '../src/live/catalog.js';
import { prepareLiveProposal, resolveLiveProvider } from '../src/live/commands.js';
import { shutdownWarmCatalogWorker } from '../src/live/queryRunner.js';
import { LiveService } from '../src/live/service.js';
import { executeLiveQueryTool, hydrateCard, readRecordDetail } from '../src/live/tools.js';

describe('RIP-0028 managed Live disclosure, provider resolution, and call-bound handles', () => {
  let tmpDir: string;
  let db: RodeoDb;
  let projA: { id: string; name: string };
  let projB: { id: string; name: string };
  let runAId: string;
  let runBId: string;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-live-rip28-'));
    db = new RodeoDb(tmpDir, path.join(tmpDir, 'rodeo.db'));

    const defaultProj = db.listProjects(false)[0]!;
    projA = {
      ...defaultProj,
      id: 'proj_alpha',
      name: 'Alpha',
      primaryRepo: '/Users/test/secret-alpha',
      repos: ['/Users/test/secret-alpha'],
    };
    projB = {
      ...defaultProj,
      id: 'proj_beta',
      name: 'Beta',
      primaryRepo: '/Users/test/secret-beta',
      repos: ['/Users/test/secret-beta'],
    };
    db.upsertProject(projA as typeof defaultProj);
    db.upsertProject(projB as typeof defaultProj);

    const now = new Date().toISOString();
    db.upsertSolo({
      id: 'solo_alpha',
      title: 'Fix Alpha build',
      summary: 'Alpha summary',
      provider: 'claude',
      cwd: '/Users/test/secret-alpha',
      projectId: projA.id,
      origin: 'rodeo',
      leaseMode: 'rodeo_active',
      status: 'completed',
      diffStat: '1 file changed',
      autonomyMode: 'plan',
      createdAt: now,
      updatedAt: now,
    });
    db.upsertRun({
      id: 'run_alpha',
      projectId: projA.id,
      sessionId: 'solo_alpha',
      sessionKind: 'solo',
      provider: 'claude',
      origin: 'manual',
      originLabel: 'Manual',
      title: 'Fix Alpha build',
      instruction: 'SECRET_ALPHA_INSTRUCTION',
      status: 'completed',
      repoPath: '/Users/test/secret-alpha',
      diffStat: '1 file changed',
      outcomeSummary: 'Alpha build green',
      createdAt: now,
      updatedAt: now,
    });
    runAId = 'run_alpha';

    db.upsertSolo({
      id: 'solo_beta',
      title: 'Fix Beta build',
      summary: 'Beta summary',
      provider: 'codex',
      cwd: '/Users/test/secret-beta',
      projectId: projB.id,
      origin: 'rodeo',
      leaseMode: 'rodeo_active',
      status: 'completed',
      diffStat: '2 files changed',
      autonomyMode: 'plan',
      createdAt: now,
      updatedAt: now,
    });
    db.upsertRun({
      id: 'run_beta',
      projectId: projB.id,
      sessionId: 'solo_beta',
      sessionKind: 'solo',
      provider: 'codex',
      origin: 'manual',
      originLabel: 'Manual',
      title: 'Fix Beta build',
      instruction: 'SECRET_BETA_INSTRUCTION',
      status: 'completed',
      repoPath: '/Users/test/secret-beta',
      diffStat: '2 files changed',
      outcomeSummary: 'Beta build green',
      createdAt: now,
      updatedAt: now,
    });
    runBId = 'run_beta';

    db.activity.record('system', 'info', 'SECRET_SYSTEM_LOG_ENTRY', projA.id);
  });

  after(() => {
    shutdownWarmCatalogWorker();
    db.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('filters excluded projects and redacts paths/logs/instructions in managed disclosure mode before SQL runs', async () => {
    const scope = { allowedProjectIds: [projA.id], managedDisclosure: true };

    const projectsRes = await executeLiveQueryTool(db, 'SELECT id, name, repo_path FROM projects', scope);
    assert.equal(projectsRes.rowCount, 1);
    assert.equal(projectsRes.rows[0]?.[0], projA.id);
    assert.equal(projectsRes.rows[0]?.[2], null, 'repo_path must be redacted in managed disclosure');

    const runsRes = await executeLiveQueryTool(db, 'SELECT id, project_id FROM runs', scope);
    assert.equal(runsRes.rowCount, 1);
    assert.equal(runsRes.rows[0]?.[0], runAId);

    const logRes = await executeLiveQueryTool(db, 'SELECT count(*) FROM system_log', scope);
    assert.equal(logRes.rows[0]?.[0], 0, 'system_log must be empty in managed disclosure');

    // Detail read blocks excluded project B.
    const blockedDetail = readRecordDetail(db, {
      kind: 'run',
      id: runBId,
      allowConversationText: false,
      scope,
    });
    assert.match(String(blockedDetail.error), /outside the active Live scope/i);

    // Detail read omits instruction when allowConversationText is false in managed disclosure.
    const allowedDetail = readRecordDetail(db, {
      kind: 'run',
      id: runAId,
      allowConversationText: false,
      scope,
    });
    assert.equal(allowedDetail.id, runAId);
    assert.equal('instruction' in allowedDetail, false, 'instruction must be omitted when conversation text is off');

    // Sanity check: unmanaged catalog includes all projects (default + alpha + beta).
    const fullCatalog = buildLiveCatalog(db);
    const fullProjects = fullCatalog.tables.find((t) => t.name === 'projects');
    assert.ok((fullProjects?.rows.length ?? 0) >= 3);
  });

  it('enforces project selection on cards and proposals before creating them', () => {
    const allowed = [projA.id];
    assert.equal(hydrateCard(db, 'run', runBId, allowed), undefined);
    assert.equal(hydrateCard(db, 'changes', runBId, allowed), undefined);
    assert.equal(hydrateCard(db, 'run', runAId, allowed)?.kind, 'run');
    const thread = db.live.createThread({ title: 'Restricted scope' });
    assert.throws(() => prepareLiveProposal(db, thread.id, {
      command: 'save_memory', target_id: projB.id, text: 'do not save',
    }, undefined, allowed), /active Live projects/);
    assert.throws(() => prepareLiveProposal(db, thread.id, {
      command: 'stop_run', target_id: runBId,
    }, undefined, allowed), /active Live projects/);
  });

  it('resolves provider without silently falling back to codex', () => {
    assert.equal(resolveLiveProvider('', { availableProviders: ['claude'] }), 'claude');
    assert.equal(
      resolveLiveProvider('', { availableProviders: ['claude', 'agy'], defaultProvider: 'agy' }),
      'agy'
    );
    assert.throws(
      () => resolveLiveProvider('', { availableProviders: ['claude', 'agy'] }),
      /Choose which agent to use: claude, agy/
    );
    assert.throws(
      () => resolveLiveProvider('codex', { availableProviders: ['claude'] }),
      /Agent "codex" is not available on this Mac\. Available agents on this Mac: claude\./
    );
  });

  it('binds voice delegations to a local call handle, deduplicates by callId, and rejects closed handles', async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    const prevLiveKey = process.env.RODEO_LIVE_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-test-host';
    delete process.env.RODEO_LIVE_API_KEY;

    let apiCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      apiCalls += 1;
      return new Response(
        JSON.stringify({
          id: `resp_${apiCalls}`,
          output_text: 'Alpha looks healthy.',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Alpha looks healthy.' }] }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    try {
      const service = new LiveService(db, tmpDir, () => {}, fakeFetch);
      const thread = db.live.createThread({ title: 'Bound call thread' });

      const bound = service.openCallHandle({
        threadId: thread.id,
        allowConversationText: false,
        allowedProjectIds: [projA.id],
      });

      const [first, duplicate] = await Promise.all([
        service.delegateCallQuestion(bound.handle, 'call-1', 'How is Alpha?'),
        service.delegateCallQuestion(bound.handle, 'call-1', 'How is Alpha?'),
      ]);
      assert.equal(duplicate.userItem.id, first.userItem.id);
      assert.equal(duplicate.deduplicated, true);
      assert.equal(first.deduplicated, false);
      assert.equal(first.assistantItem.text, 'Alpha looks healthy.');
      assert.equal(apiCalls, 1);

      const replay = await service.delegateCallQuestion(bound.handle, 'call-1', 'How is Alpha?');
      assert.equal(replay.deduplicated, true);
      assert.equal(apiCalls, 1);

      assert.equal(service.closeCallHandle(bound.handle), true);
      await assert.rejects(
        () => service.delegateCallQuestion(bound.handle, 'call-2', 'Still there?'),
        (err: unknown) => (err as { statusCode?: number }).statusCode === 410
      );
    } finally {
      if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevKey;
      if (prevLiveKey !== undefined) process.env.RODEO_LIVE_API_KEY = prevLiveKey;
    }
  });

  it('runs keyless Ask with local tools, signed continuation, private gateway traffic and quota denial', async () => {
    const prevKey = process.env.OPENAI_API_KEY;
    const prevLiveKey = process.env.RODEO_LIVE_API_KEY;
    const prevManaged = process.env.RODEO_LIVE_MANAGED_URL;
    delete process.env.OPENAI_API_KEY;
    delete process.env.RODEO_LIVE_API_KEY;
    process.env.RODEO_LIVE_MANAGED_URL = 'https://live.rdo.run';

    try {
      let pub = '';
      let rounds = 0;
      let denied = false;
      const request: typeof fetch = async (url, init) => {
        const headers = new Headers(init?.headers);
        const raw = String(init?.body ?? '');
        assert.equal(init?.redirect, 'error');
        if (String(url).startsWith('https://api.rdo.run/')) {
          assert.equal(headers.get('authorization'), 'Bearer mac-token');
          assert.doesNotMatch(raw, /private-question|Alpha|secret-alpha|live_/);
          if (String(url).endsWith('/quota')) return Response.json({
            enabled: true, eligible: true, quota_exhausted: denied, remaining_microdollars: denied ? 0 : 1234,
          });
          assert.equal(String(url), 'https://api.rdo.run/v1/live/grants');
          if (denied) return new Response(null, { status: 402 });
          const payload = JSON.parse(raw);
          assert.equal(payload.device_id, 'mac');
          assert.equal(payload.mode, 'ask');
          assert.ok(payload.device_proof);
          pub = payload.client_pub;
          return Response.json({ grant: 'signed', grant_id: 'grant-1' });
        }
        assert.equal(String(url), 'https://live.rdo.run/v1/live/ask');
        assert.equal(headers.has('authorization'), false);
        assert.doesNotMatch(raw, /secret-alpha|previous_response_id|old-private-history/);
        const { body, proof, grant, turn_handle } = JSON.parse(raw);
        const digest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
        const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: pub } });
        assert.ok(verify(null, Buffer.from('rodeo-live-proof-v1:grant-1:ask:' + digest), key, Buffer.from(proof, 'base64url')));
        if (++rounds === 1) {
          assert.equal(grant, 'signed');
          assert.match(raw, /private-question/);
          return Response.json({ id: 'resp_1', output: [{
            type: 'function_call', call_id: 'call-1', name: 'query',
            arguments: JSON.stringify({ sql: 'SELECT name, repo_path FROM projects' }),
          }] }, { headers: { 'X-Rodeo-Turn-Handle': 'turn-1' } });
        }
        assert.equal(grant, undefined);
        assert.equal(turn_handle, 'turn-1');
        assert.match(raw, /Alpha/);
        return Response.json({ output_text: 'Done.' });
      };
      const service = new LiveService(db, tmpDir, () => {}, request, undefined,
        async () => ({ access_token: 'mac-token', deviceId: 'mac' }));
      const thread = db.live.createThread({ title: 'test' });
      db.live.appendItem({ threadId: thread.id, role: 'user', text: 'old-private-history' });
      const result = await service.sendMessage(thread.id, 'private-question');
      assert.equal(result.assistantItem.text, 'Done.');
      assert.equal(rounds, 2);
      assert.equal((await service.getStatus()).quota?.remainingMicrodollars, 1234);
      denied = true;
      assert.equal((await service.getStatus()).quota?.quotaExhausted, true);
      await assert.rejects(service.sendMessage(thread.id, 'private-question'), /quota reached/);
      assert.equal(rounds, 2);

      const status = await service.getStatus();
      assert.equal(status.configured, true);
      assert.deepEqual(status.modes, ['managed']);
      assert.equal(status.policyVersion, 2);
      assert.equal(status.features.talk, true);
    } finally {
      if (prevKey !== undefined) process.env.OPENAI_API_KEY = prevKey;
      if (prevLiveKey !== undefined) process.env.RODEO_LIVE_API_KEY = prevLiveKey;
      if (prevManaged === undefined) delete process.env.RODEO_LIVE_MANAGED_URL;
      else process.env.RODEO_LIVE_MANAGED_URL = prevManaged;
    }
  });
});
