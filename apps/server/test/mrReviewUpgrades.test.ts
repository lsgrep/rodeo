import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { initialMrReview } from '@rodeo/protocol';
import { mrReviewSchema } from '../src/services/mrReview.js';

test('mrReviewSchema validates check IDs, unique checks, and requires at least one enabled check', () => {
  assert(mrReviewSchema.safeParse(initialMrReview).success);
  assert(
    !mrReviewSchema.safeParse({
      ...initialMrReview,
      checks: initialMrReview.checks.map((c) => ({ ...c, enabled: false })),
    }).success
  );
  assert(
    !mrReviewSchema.safeParse({
      ...initialMrReview,
      checks: [initialMrReview.checks[0], { ...initialMrReview.checks[1], id: 'correctness' }],
    }).success
  );
  assert(
    !mrReviewSchema.safeParse({
      ...initialMrReview,
      checks: [{ ...initialMrReview.checks[0], id: 'Bad Id!' }],
    }).success
  );
});

test('unmentioned MR review upgrade request matches mr_review:defaults, previews, applies, survives restart and restores', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-mr-review-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, dir);
  const { inferUpgradeScope } = await import('../src/services/upgradeScope.js');
  const { planWithEvidence } = await import('../src/services/upgradePlanner.js');
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');

  let db = new RodeoDb(dir);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Backfill older versions created before mr_review:defaults existed without creating a startup version bump.
  const v1 = db.versions.current();
  const legacy = db.versions.at(v1);
  legacy.delete('mr_review:defaults');
  db.db
    .prepare('UPDATE system_versions SET config=? WHERE version=?')
    .run(JSON.stringify([...legacy]), v1);
  db.db.close();
  db = new RodeoDb(dir);
  assert.equal(db.versions.current(), v1);
  assert.deepEqual(db.versions.mrReview(), initialMrReview);

  const userPrompt =
    'For the MR reviews, I think the check should also include the naming decisions, if the created abstraction matches the scope, is it a good fit name? If the design is simple enough? are there portions with potential side effects?';

  let scopeInput = '';
  const scopeMatch = await inferUpgradeScope(db.versions.read(), userPrompt, async (input) => {
    scopeInput = input;
    return {
      matches: [{ key: 'mr_review:defaults', reason: 'Matches shared Merge request review checks.' }],
    };
  });
  assert.match(scopeInput, /"key":"mr_review:defaults"/);
  assert.match(scopeInput, /"checks":\["Correctness","Design"\]/);
  assert.deepEqual(scopeMatch.projectIds, []);
  assert.deepEqual(scopeMatch.refs, [{ kind: 'mr_review', id: 'defaults' }]);

  const updatedChecks = [
    ...initialMrReview.checks,
    {
      id: 'naming-and-scope',
      title: 'Naming & Abstraction Scope',
      criteria:
        'do new names accurately communicate intent, does each abstraction match its actual scope, and is the design as simple as possible?',
      enabled: true,
    },
    {
      id: 'side-effects',
      title: 'Side Effects',
      criteria:
        'flag hidden state mutations, unintended I/O, shared-cache invalidation hazards, or cross-module side effects.',
      enabled: true,
    },
  ];

  registerUpgradeRoutes(
    app,
    db,
    () => {},
    (prompt, entries, contexts, required, progress, _publish, workspace) =>
      planWithEvidence(
        prompt,
        entries,
        contexts,
        required,
        async (planPrompt) => {
          if (planPrompt.startsWith('Review a proposed Rodeo upgrade')) {
            return { issues: [] };
          }
          assert.match(planPrompt, /mr_review:defaults/);
          return {
            projects: [],
            edits: [
              {
                kind: 'mr_review',
                id: 'defaults',
                patch: { checks: updatedChecks },
              },
            ],
          };
        },
        progress,
        workspace
      ),
    async () => ({
      matches: [{ key: 'mr_review:defaults', reason: 'Matches Merge request review checks.' }],
    })
  );

  const previewRes = await app.inject({
    method: 'POST',
    url: '/api/upgrades/preview',
    payload: { baseVersion: db.versions.current(), prompt: userPrompt },
  });
  assert.equal(previewRes.statusCode, 200, previewRes.body);
  const preview = previewRes.json();
  assert.equal(preview.changes.length, 1);
  assert.equal(preview.changes[0].kind, 'mr_review');
  assert.equal(preview.changes[0].label, 'Merge request review');

  const applyRes = await app.inject({
    method: 'POST',
    url: '/api/upgrades/apply',
    payload: { token: preview.token },
  });
  assert.equal(applyRes.statusCode, 200, applyRes.body);
  assert.equal(db.versions.mrReview().checks.length, 4);
  assert.equal(db.versions.mrReview().checks[2].id, 'naming-and-scope');
  assert.equal(db.versions.mrReview().checks[3].id, 'side-effects');

  // Survives restart
  const vAfter = db.versions.current();
  db.db.close();
  db = new RodeoDb(dir);
  assert.equal(db.versions.current(), vAfter);
  assert.equal(db.versions.mrReview().checks.length, 4);

  // Selective restore back to v1 restores initialMrReview cleanly even though v1 predated mr_review:defaults
  const app2 = Fastify();
  t.after(() => app2.close());
  registerUpgradeRoutes(app2, db, () => {});
  const restorePreview = await app2.inject({
    method: 'POST',
    url: '/api/upgrades/preview',
    payload: {
      baseVersion: db.versions.current(),
      restoreVersion: v1,
      scope: { kind: 'mr_review', id: 'defaults' },
    },
  });
  assert.equal(restorePreview.statusCode, 200, restorePreview.body);
  const restoreApply = await app2.inject({
    method: 'POST',
    url: '/api/upgrades/apply',
    payload: { token: restorePreview.json().token },
  });
  assert.equal(restoreApply.statusCode, 200, restoreApply.body);
  assert.deepEqual(db.versions.mrReview(), initialMrReview);
});
