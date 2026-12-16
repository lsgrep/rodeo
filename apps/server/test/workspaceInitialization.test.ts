import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('first launch uses local scripts and explicit rules, then preserves user edits', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-initialization-'));
  const repo = join(home, 'all');
  mkdirSync(repo);
  process.env.HOME = home;
  process.env.RODEO_DATA_DIR = join(home, 'state');
  process.env.RODEO_SEEDS_PATH = join(home, 'rules.json');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
  writeFileSync(process.env.RODEO_SEEDS_PATH, JSON.stringify({
    learnedRules: [{
      id: 'build', title: 'Build', source: 'User', ruleContent: 'Build before committing.',
      targets: ['AGENTS.md'], impact: 'Check types', status: 'proposed', createdAt: new Date().toISOString(),
    }],
  }));

  const { RodeoDb } = await import('../src/db/database.js');
  let db = new RodeoDb(repo);
  t.after(() => {
    db.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const [project] = db.listProjects(false);
  assert.equal(project.name, 'all');
  assert.notEqual(project.id, 'all', 'the All projects filter is reserved');
  assert.deepEqual(project.shipCommands.filter(c => c.kind === 'shell').map(c => c.command), ['npm run build']);
  assert.deepEqual(db.listRules().map(r => r.id), ['build']);
  const rule = db.getRule('build')!;
  assert.equal(rule.targetRepo, repo);
  db.versions.commit('Edit workspace', () => {
    db.upsertRule({ ...rule, title: 'Compile' });
    db.upsertProject({ ...project, name: 'App' });
  });

  db.db.close();
  db = new RodeoDb(repo);
  assert.deepEqual(db.listProjects(false).map(p => p.name), ['App']);
  assert.deepEqual(db.listRules().map(r => r.title), ['Compile']);
  assert.deepEqual(db.listRoutines(), []);
  assert.deepEqual(db.listSavedChecks(), []);
  assert.deepEqual(db.listMonitors(), []);
});
