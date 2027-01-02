import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'rodeo-versions-'));
process.env.RODEO_DATA_DIR = home;
process.env.RODEO_SEEDS_PATH = join(import.meta.dirname, 'fixtures/seeds.json');
process.env.RODEO_WORKSPACE_ROOTS = '';
after(() => rmSync(home, { recursive: true, force: true }));
const { RodeoDb } = await import('../src/db/database.js');

test('a new install takes its starter routines from the seed file', () => {
  const db = new RodeoDb(home, join(home, 'new.db'));
  const commands = db.listRoutines().filter((r) => r.shape === 'command');
  assert.deepEqual(commands.map((r) => [r.triggerKind, r.cronExpr, r.onFail]), [['schedule', '0 9 * * *', 'inbox']]);
  assert.deepEqual(db.listReadings(commands[0].id), []);
  db.db.close();
});

test('versions leave out definitions that Rodeo no longer has', () => {
  const file = join(home, 'old.db');
  const db = new RodeoDb(home, file);
  const { version, config } = db.db.prepare('SELECT version, config FROM system_versions').get() as { version: number; config: string };
  const entries = JSON.parse(config) as [string, { kind: string; id: string; values: Record<string, unknown> }][];
  const routine = entries.find(([key]) => key.startsWith('routine:'))![1];
  const add = (kind: string, id: string, values: Record<string, unknown>) => entries.push([kind + ':' + id, { kind, id, values }]);
  add('check', 'gone', { title: 'Lint', command: 'npm run lint' });
  add('routine', 'odd', { ...routine.values, title: 'Lint every day', shape: 'saved_check' });
  const changes = [['check', 'gone'], ['routine', routine.id]].map(([kind, id]) => ({ kind, id, label: id, action: 'added', fields: [] }));
  db.db.prepare('UPDATE system_versions SET config = ?, changes = ?').run(JSON.stringify(entries), JSON.stringify(changes));
  db.db.close();

  const again = new RodeoDb(home, file);
  assert.equal(again.versions.current(), version, 'opening it is not a change');
  assert.deepEqual([...again.versions.at(version).keys()], [...again.versions.read().keys()]);
  assert.deepEqual(again.versions.history()[0].changes.map((c) => c.id), [routine.id]);
  again.db.close();
});
