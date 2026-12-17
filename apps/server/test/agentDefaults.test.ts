import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { initialAgents } from '@rodeo/protocol';
import {
  agentSchema,
  launchAgentOptionsSchema,
  launchOptionsSchema,
  modelArgs,
  withDefaults,
} from '../src/services/agentDefaults.js';
import { draftDefinition } from '../src/services/definitionDraft.js';

test('model arguments are provider-specific and CLI defaults produce no overrides', () => {
  const opts = { model: 'example-model', effort: 'high' };
  for (const provider of ['claude', 'codex', 'agy'] as const) {
    assert.deepEqual(modelArgs(provider, initialAgents[provider]), []);
    assert.deepEqual(modelArgs(provider, opts), [
      '--model',
      opts.model,
      ...(provider === 'codex' ? ['-c', 'model_reasoning_effort="high"'] : ['--effort', 'high']),
    ]);
  }
  assert.deepEqual(modelArgs('agy', opts, 'low'), ['--model', opts.model, '--effort', 'low']);
  for (const model of ['--help', 'bad model', 'model; echo test', 'x'.repeat(129)]) {
    assert(!agentSchema.safeParse({ ...initialAgents, claude: { ...opts, model } }).success);
  }
  assert(!agentSchema.safeParse({ ...initialAgents, provider: 'unknown' }).success);
  assert(!agentSchema.safeParse({ ...initialAgents, agy: { ...opts, effort: 'invalid' } }).success);
});

test('a launch picks its own model and effort within what the agent supports', () => {
  const saved = { model: 'opus', effort: 'high' };
  assert.deepEqual(withDefaults('claude', saved), saved);
  assert.deepEqual(withDefaults('claude', saved, { model: '', effort: '' }), saved);
  assert.deepEqual(withDefaults('claude', saved, { model: 'haiku', effort: '' }), { model: 'haiku', effort: 'high' });
  assert.deepEqual(withDefaults('claude', saved, { model: '', effort: 'max' }), { model: 'opus', effort: 'max' });
  const agy = { model: 'gemini-4-neon-medium', effort: 'medium' };
  assert.deepEqual(withDefaults('agy', agy), agy);
  assert.deepEqual(withDefaults('agy', agy, { model: 'gemini-4-carbon-high', effort: '' }), {
    model: 'gemini-4-carbon-high',
    effort: '',
  });

  assert(launchOptionsSchema('codex').safeParse({ model: '', effort: 'ultra' }).success);
  assert(!launchOptionsSchema('claude').safeParse({ model: '', effort: 'ultra' }).success);
  assert(!launchOptionsSchema('claude').safeParse({ model: '--help', effort: '' }).success);
  assert(!launchOptionsSchema('claude').safeParse({ model: 'opus' }).success);

  assert(launchAgentOptionsSchema.safeParse({}).success);
  assert(launchAgentOptionsSchema.safeParse({ agy: { model: '', effort: 'none' } }).success);
  assert(!launchAgentOptionsSchema.safeParse({ claude: { model: '', effort: 'none' } }).success);
  assert(!launchAgentOptionsSchema.safeParse({ unknown: { model: '', effort: '' } }).success);
});

test('new routines inherit the selected agent unless the draft specifies one', async () => {
  const request = { kind: 'routine', prompt: 'Run a daily review' };
  const routine = {
    title: 'Review',
    triggerKind: 'manual',
    promptTemplate: 'Review the latest updates.',
  };
  const implicit = await draftDefinition(request, async () => routine, 'codex');
  const explicit = await draftDefinition(
    request,
    async () => ({ ...routine, provider: 'agy' }),
    'codex'
  );
  assert.equal(implicit.kind === 'routine' && implicit.provider, 'codex');
  assert.equal(explicit.kind === 'routine' && explicit.provider, 'agy');
});

test('agent settings survive restart and support selective version restore on pre-settings databases', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-defaults-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, dir);
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  let db = new RodeoDb(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const original = db.versions.current();
  const old = db.versions.at(original);
  old.delete('agent:defaults');
  db.db
    .prepare('UPDATE system_versions SET config=? WHERE version=?')
    .run(JSON.stringify([...old]), original);
  db.db.close();
  db = new RodeoDb(dir);
  assert.equal(db.versions.current(), original);
  const settings = agentSchema.parse({
    ...initialAgents,
    provider: 'codex',
    codex: { model: 'test-1', effort: 'medium' },
  });
  db.versions.commit('Set defaults', () => db.versions.writeAgents(settings), original);
  assert.throws(
    () => db.versions.commit('Stale', () => db.versions.writeAgents(initialAgents), original),
    /changed/
  );
  db.db.close();
  db = new RodeoDb(dir);
  assert.equal(db.versions.current(), original + 1);
  assert.deepEqual(db.versions.agents(), settings);
  const ref = { kind: 'agent', id: 'defaults' };
  registerUpgradeRoutes(
    app,
    db,
    () => {},
    async () => ({ edits: [{ ...ref, patch: { provider: 'agy' } }] }),
    async () => ({ matches: [] })
  );
  async function previewApply(payload: object) {
    const preview = await app.inject({
      method: 'POST',
      url: '/api/upgrades/preview',
      payload: { baseVersion: db.versions.current(), ...payload },
    });
    assert.equal(preview.statusCode, 200, preview.body);
    const { changes, token } = preview.json();
    assert.deepEqual(
      changes.map((c: { kind: string }) => c.kind),
      ['agent']
    );
    const apply = await app.inject({
      method: 'POST',
      url: '/api/upgrades/apply',
      payload: { token },
    });
    assert.equal(apply.statusCode, 200, apply.body);
  }
  await previewApply({ prompt: 'Use Antigravity by default', mentions: [ref] });
  assert.deepEqual(db.versions.agents(), { ...settings, provider: 'agy' });
  await previewApply({ restoreVersion: original, scope: ref });
  assert.deepEqual(db.versions.agents(), initialAgents);
});
