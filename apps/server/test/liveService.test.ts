import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, after } from 'node:test';
import type { ServerWsMessage } from '@rodeo/protocol';
import { RodeoDb } from '../src/db/database.js';
import { LiveService } from '../src/live/service.js';

describe('Rodeo LiveService', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rodeo-live-svc-'));
  const dbPath = path.join(tmpDir, 'rodeo.db');
  const db = new RodeoDb(tmpDir, dbPath);
  const broadcasts: ServerWsMessage[] = [];

  const project = db.listProjects(false)[0];
  assert.ok(project);
  const now = new Date().toISOString();
  const soloId = db.upsertSolo({
    id: 'solo_live_svc_1',
    title: 'Investigate checkout latency',
    summary: 'Profiling slow SQL queries',
    provider: 'claude',
    cwd: tmpDir,
    projectId: project.id,
    origin: 'rodeo',
    leaseMode: 'rodeo_active',
    status: 'running',
    diffStat: '',
    autonomyMode: 'plan',
    createdAt: now,
    updatedAt: now,
  });
  db.syncSessionsToRuns();

  after(() => {
    db.db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reports unconfigured when no key exists and configured when live.key is present', async () => {
    const prevEnv = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const service = new LiveService(db, tmpDir, (m) => broadcasts.push(m));
      const before = await service.getStatus();
      assert.equal(before.configured, false);
      assert.equal(before.features.ask, true);

      fs.writeFileSync(path.join(tmpDir, 'live.key'), 'sk-test-live-key\n', 'utf8');
      const afterKey = await service.getStatus();
      assert.equal(afterKey.configured, true);
    } finally {
      if (prevEnv !== undefined) process.env.OPENAI_API_KEY = prevEnv;
    }
  });

  function configuredService(request: typeof fetch, events: ServerWsMessage[] = []) {
    fs.writeFileSync(path.join(tmpDir, 'live.key'), 'sk-test-live-key\n', 'utf8');
    return new LiveService(db, tmpDir, (event) => events.push(event), request);
  }

  it('runs a Responses API tool loop (query -> show -> answer), hydrates cards, and broadcasts live.item', async () => {
    let callCount = 0;
    const replayed: string[][] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      callCount++;
      const reqBody = JSON.parse(String(init?.body ?? '{}'));
      assert.equal(reqBody.store, false);
      // OpenAI keeps nothing when store is false, so it rejects a reference to an earlier response.
      if (reqBody.previous_response_id) {
        return new Response(
          JSON.stringify({ error: { code: 'previous_response_not_found', param: 'previous_response_id' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      replayed.push(
        (reqBody.input as Array<{ type?: string; role?: string; call_id?: string; encrypted_content?: string }>).map(
          (item) => [item.type ?? item.role, item.call_id ?? item.encrypted_content].filter(Boolean).join(':')
        )
      );

      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            id: 'resp_1',
            output: [
              { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'sealed-1' },
              {
                type: 'function_call',
                call_id: 'call_q1',
                name: 'query',
                arguments: JSON.stringify({
                  sql: 'SELECT id, title, status FROM runs',
                  show_table: false,
                  title: '',
                  time_range: '',
                }),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (callCount === 2) {
        return new Response(
          JSON.stringify({
            id: 'resp_2',
            output: [
              {
                type: 'function_call',
                call_id: 'call_s1',
                name: 'show',
                arguments: JSON.stringify({
                  cards: [{ kind: 'run', id: soloId }],
                }),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'resp_3',
          output_text: 'You have one run investigating checkout latency.',
          output: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    broadcasts.length = 0;
    const service = configuredService(mockFetch, broadcasts);
    const detail = service.getOrCreateLatestDetail();
    assert.ok(detail.thread.id.startsWith('live_'));

    const res = await service.sendMessage(detail.thread.id, 'What runs do I have?');
    assert.equal(callCount, 3);
    // Each round carries the whole exchange so far: the model's own items, then the tool results.
    assert.deepEqual(replayed, [
      ['user'],
      ['user', 'reasoning:sealed-1', 'function_call:call_q1', 'function_call_output:call_q1'],
      [
        'user',
        'reasoning:sealed-1',
        'function_call:call_q1',
        'function_call_output:call_q1',
        'function_call:call_s1',
        'function_call_output:call_s1',
      ],
    ]);
    assert.equal(res.userItem.role, 'user');
    assert.equal(res.assistantItem.role, 'assistant');
    assert.equal(res.assistantItem.text, 'You have one run investigating checkout latency.');
    assert.equal(res.assistantItem.cards?.length, 1);
    assert.equal(res.assistantItem.cards?.[0].kind, 'run');
    assert.equal(res.assistantItem.cards?.[0].title, 'Investigate checkout latency');

    // The phone follows the turn as it happens: the question, each step, then the answer.
    assert.deepEqual(
      broadcasts.map((m) => (m.type === 'live.activity' ? m.step : m.type)),
      ['live.item', 'Thinking', 'Checking runs', 'Preparing a card', 'live.item']
    );
    assert.match(res.assistantItem.toolSummary ?? '', /^Checked runs · \d+(\.\d)?s$/);

    // Verify thread auto-title and persistence.
    const reloaded = service.getThreadDetail(detail.thread.id);
    assert.ok(reloaded);
    assert.equal(reloaded.thread.title, 'What runs do I have?');
    assert.equal(reloaded.items.length, 2);

    // Verify thread deletion.
    assert.equal(db.live.deleteThread(detail.thread.id), true);
    assert.equal(service.getThreadDetail(detail.thread.id), undefined);
  });

  it('ends a long search with the model’s answer instead of running out of tool rounds', async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async (_url, init) => {
      calls++;
      const reqBody = JSON.parse(String(init?.body ?? '{}'));
      // Without tools the model can only answer.
      if (!reqBody.tools) {
        return Response.json({ output_text: 'No nightly run failed.', output: [] });
      }
      return Response.json({
        output: [
          {
            type: 'function_call',
            call_id: `call_${calls}`,
            name: 'query',
            arguments: JSON.stringify({ sql: 'SELECT id FROM runs', show_table: false, title: '', time_range: '' }),
          },
        ],
      });
    };
    const service = configuredService(mockFetch);
    const thread = db.live.createThread({ title: 'Long search' });

    const res = await service.sendMessage(thread.id, 'Have Codex fix the nightly suite');
    assert.equal(calls, 6);
    assert.equal(res.assistantItem.text, 'No nightly run failed.');
  });

  it('reports only the provider status when a lookup fails', async () => {
    const mockFetch: typeof fetch = async () =>
      Response.json({ error: { message: 'private workspace text' } }, { status: 500 });
    const events: ServerWsMessage[] = [];
    const service = configuredService(mockFetch, events);
    const thread = db.live.createThread({ title: 'Failing lookup' });

    await assert.rejects(service.sendMessage(thread.id, 'What is running?'), {
      statusCode: 502, message: 'OpenAI Responses API error (HTTP 500)',
    });
    // A turn that ends without an answer also ends its progress on the phone.
    assert.deepEqual(events.at(-1), { type: 'live.activity', threadId: thread.id });
    const entry = db.activity.recent(0)[0];
    assert.equal(entry?.level, 'warning');
    assert.equal(entry?.message, 'Live lookup failed (provider HTTP 500)');
  });

  it('keeps unexpected exception text out of the system log', async () => {
    const service = configuredService(async () => {
      throw new Error('private transport details');
    });
    const thread = db.live.createThread({ title: 'Transport failure' });
    await assert.rejects(service.sendMessage(thread.id, 'Check the inbox'));
    assert.equal(db.activity.recent()[0]?.message, 'Live lookup failed');
  });

  it('counts only cards actually displayed and omits failed reads from the summary', async () => {
    const mockFetch: typeof fetch = async (_, init) => {
      if (JSON.parse(String(init?.body)).input.length > 1) return Response.json({ output_text: 'One run.' });
      return Response.json({ output: [
        { type: 'function_call', call_id: 'a', name: 'read', arguments: JSON.stringify({ kind: 'goal', id: 'missing' }) },
        { type: 'function_call', call_id: 'b', name: 'show', arguments: JSON.stringify({
          cards: [soloId, soloId, 'missing'].map(id => ({ kind: 'run', id })),
        }) },
      ] });
    };
    const service = configuredService(mockFetch);
    const thread = db.live.createThread({ title: 'Partial lookup' });
    const { assistantItem } = await service.sendMessage(thread.id, 'Show me the results');
    assert.equal(assistantItem.cards?.length, 1);
    assert.match(assistantItem.toolSummary ?? '', /^Prepared a card · /);
  });
});
