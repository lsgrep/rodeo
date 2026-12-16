import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buildPipelinePreset, launchPromptBlocks, type RunRecord } from '@rodeo/protocol';
import { launchReferences, resolveLaunchContext } from '../src/services/launchReferences.js';
import { prepareLaunch, readAttachment } from '../src/services/launchImages.js';
import { promptParts } from '../../web/src/components/promptParts.ts';

test('only mentioned runs and pipelines provide private snapshots of saved history at launch', async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo references-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = home;
  process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const db = new RodeoDb(home);
  t.after(async () => {
    db.db.close();
    await rm(home, { recursive: true, force: true });
  });
  const now = new Date().toISOString();
  const run: RunRecord = {
    id: 'run-a', sessionId: 'a', projectId: 'p', sessionKind: 'solo', provider: 'claude',
    origin: 'quick_launch', originLabel: 'Solo', title: 'Review', instruction: 'Review the graph',
    repoPath: home, status: 'completed', diffStat: '', outcomeSummary: 'Reviewed', createdAt: now, updatedAt: now,
  };
  db.upsertRun(run);
  const add = (targetId: string, text: string, provider: 'user' | 'claude' = 'claude') =>
    db.addMessage({ targetId, author: provider, provider, text });
  const previous = '\n\n' + launchPromptBlocks.references + launchPromptBlocks.inspection +
    '{"reference":"@[Routine · Another]","details":"prior-reference-secret"}';
  add('a', run.instruction + previous, 'user');
  for (let i = 0; i < 205; i++) add('a', 'message ' + i);
  add('a', 'Reply '.repeat(550) + 'end of reply');
  add('private', 'unrelated-secret');
  const insert = db.db.prepare(`INSERT INTO historical_turns_fts
    (entity_kind, session_id, role, turn_index, created_at, content) VALUES ('solo', ?, ?, ?, ?, ?)`);
  insert.run('a', 'user', 1, now, 'CLI follow-up');
  insert.run('private', 'user', 1, now, 'other-indexed-secret');
  const preset = buildPipelinePreset({ pattern: 'compare', objective: 'Compare layouts' });
  const first = preset.stages[0].tasks[0];
  first.sessionId = 'task-session';
  first.resultExcerpt = 'Task result';
  add(first.sessionId, 'Stage output');
  const judge = preset.stages.at(-1)!.tasks[0];
  judge.sessionId = 'judge-session';
  insert.run(judge.sessionId, 'assistant', 1, now, 'Judge transcript');
  judge.judgment = {
    judgeProvider: 'claude', blindMap: {}, scores: [], comparisonSummary: 'Judge summary',
    rationale: 'More readable', judgedAt: now, recommendation: { action: 'promote', taskId: first.id },
  };
  db.upsertPipeline({
    ...preset, id: 'pipe', projectId: 'p', title: 'Layouts', objective: 'Compare layouts',
    pattern: 'compare', planRevision: 1, repoPath: home, baseBranch: 'main', status: 'completed',
    checkCommands: [], promotedTaskId: first.id, createdAt: now, updatedAt: now,
  });
  db.upsertRun({ ...run, id: 'run-pipe', title: 'Original title', sessionKind: 'pipeline', sessionId: 'pipe' });
  const entries = launchReferences(db);
  const solo = entries.find(e => e.id === run.id)!;
  const pipeline = entries.find(e => e.kind === 'pipeline' && e.id === 'pipe')!;
  assert.equal(pipeline.token, '@[Pipeline · Layouts]');
  assert(!entries.some(e => e.id === 'run-pipe'));
  assert.doesNotMatch(JSON.stringify(entries), /CLI follow-up|Stage output|Judge summary/);
  const task = 'Compare ' + solo.token + ' with ' + pipeline.token;
  const launch = await prepareLaunch(home, task, [], ['notes'], {
    mentions: [{ ...solo, inspect: { path: '/fake' } }, pipeline], entries,
  });
  const parts = promptParts(launch.prompt);
  assert.equal(parts.request, task);
  assert.deepEqual(parts.texts, ['notes']);
  assert.deepEqual(launch.imagePaths, []);
  assert.doesNotMatch(launch.prompt, /end of reply|CLI follow-up|Stage output|fake/);
  const [a, b] = parts.references;
  assert.equal(a.truncated, true);
  assert.equal(a.id, run.id);
  assert.equal(b.kind, 'pipeline');
  assert.match(b.inspect!.contents, /stages/);
  const file = a.inspect!.path;
  assert.equal((await stat(file)).mode & 0o077, 0);
  assert.equal(await readAttachment(home, basename(dirname(file)), basename(file)), undefined);
  add('a', 'sent after launch');
  const snapshot = await readFile(file, 'utf8');
  assert.match(snapshot, /end of reply/);
  assert.match(snapshot, /CLI follow-up/);
  assert.doesNotMatch(snapshot, /secret|sent after launch|Stage output/);
  assert.equal(JSON.parse(snapshot).details.history[0].messages[0].text, run.instruction);
  const full = JSON.parse(await readFile(b.inspect!.path, 'utf8'));
  assert.deepEqual(full.details.pipeline.stages, JSON.parse(JSON.stringify(preset.stages)));
  assert.equal(full.details.pipeline.promotedTaskId, first.id);
  assert.equal(full.details.history[0].messages[0].text, 'Stage output');
  assert.equal(full.details.history[1].indexedTurns[0].text, 'Judge transcript');
  await launch.discard();
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await assert.rejects(prepareLaunch(home, task, [], [], { mentions: [solo], entries }), { statusCode: 400 });
  assert.deepEqual(await readdir(join(home, 'attachments')), []);
});

test('at the 20 reference limit, snapshots keep every detail and previews remain valid JSON', () => {
  const brief = 'quote " and slash \\ '.repeat(800) + 'end of brief';
  const rows = Array.from({ length: 20 }, (_, i) => ({
    kind: 'routine' as const, id: 'g' + i, title: 'Routine', token: '@[Routine · ' + i + ']', context: 'Test',
    resolve: () => ({ details: { brief } }),
  }));
  const snapshots: string[] = [];
  const task = 'Review ' + rows.map(r => r.token).join(' ');
  const prompt = resolveLaunchContext(task, rows, rows, json => '/local/' + snapshots.push(json));
  const lines = prompt.split(launchPromptBlocks.inspection)[1].split('\n');
  assert.equal(lines.length, 20);
  for (const [index, line] of lines.entries()) {
    assert(line.length <= 1200);
    const ref = JSON.parse(line);
    assert.equal(ref.truncated, true);
    assert.equal(ref.id, rows[index].id);
    assert.match(ref.details.brief, /…$/);
    assert.equal(ref.inspect.path, '/local/' + (index + 1));
    assert.equal(JSON.parse(snapshots[index]).details.brief, brief);
  }
});
