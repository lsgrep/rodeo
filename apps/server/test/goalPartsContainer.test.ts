import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type RequestOptions } from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { initialAgents, type Goal, type GoalPartsCommand, type GoalPartsView } from '@rodeo/protocol';
import type { RodeoDb } from '../src/db/database.js';
import { clean, git, home, makeProject } from './partsWorld.js';

// The production engine with the real Codex CLI in real containers. Only the
// model's replies are scripted, so this needs no account and uses no quota.
const skip = process.env.RODEO_TEST_RUNNER !== '1';
after(clean);

const part = (id: string, needs: string[], command: string) => ({
  ...{ id, title: id, promise: `${id}.txt says ${id}.`, needs, paths: [id + '.txt'] },
  checks: [{ text: 'It is written down.', command }],
});
const plan = {
  ...{ question: null, summary: 'Two files.', keep: [] },
  parts: [
    part('first', [], 'test "$(cat first.txt)" = first && test -f node_modules/installed'),
    // The registry is out of reach by the time a check runs.
    part('second', ['first'], 'test -f first.txt && ! curl -sfm 5 https://registry.npmjs.org/is-odd'),
  ],
  fits: [{ text: 'Both files are there.', command: 'cat first.txt second.txt', between: ['first', 'second'] }],
};

function reply(body: string) {
  const said = (text: unknown) => ({
    ...{ type: 'message', role: 'assistant' },
    content: [{ type: 'output_text', text: typeof text === 'string' ? text : JSON.stringify(text) }],
  });
  if (body.includes('Divide a large piece of work into parts')) return said(plan);
  if (body.includes('Another agent divided a large piece of work')) return said({ ok: true, findings: 'It adds up.' });
  const { input } = JSON.parse(body) as { input: { content?: { text?: string }[]; type?: string }[] };
  const prompt = input.flatMap((item) => item.content?.map(({ text = '' }) => text) ?? []).join('\n');
  if (prompt.includes('Judge each of these:')) {
    const asked = prompt.split('Judge each of these:\n')[1].split('\n\n')[0].split('\n');
    const checks = asked.map((line) => ({ id: line.slice(2).split(':')[0], status: 'pass', evidence: 'I read the files.' }));
    return said({ checks, blame: [] });
  }
  if (input.some((item) => item.type === 'function_call_output')) return said('Both the file and its text are there.');
  const id = /Your part has to deliver:\n(\w+)/.exec(prompt)![1];
  const cmd = `printf ${id} > ${id}.txt && echo mine > README.md && mkdir -p node_modules && touch node_modules/left-behind`;
  return { type: 'function_call', name: 'exec_command', call_id: 'write', arguments: JSON.stringify({ cmd }) };
}

async function scriptModel(t: TestContext) {
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { id: 'fixture' } },
      { type: 'response.output_item.done', item: reply(body) },
      { type: 'response.completed', response: { id: 'fixture', status: 'completed' } },
    ])
      res.write('data: ' + JSON.stringify(event) + '\n\n');
    res.end();
  });
  await once(model.listen(0, '127.0.0.1'), 'listening');
  const { port } = model.address() as { port: number };
  const real = https.request;
  const mock = t.mock.method(https, 'request', ((url: URL, options: RequestOptions, callback: (res: IncomingMessage) => void) =>
    // Packages still come from the real registry.
    String(url).includes('openai')
      ? request({ ...options, host: '127.0.0.1', port }, callback)
      : real(url, options, callback)) as typeof https.request);
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
    model.close();
  });
}

function npmProject() {
  const repo = makeProject('container');
  const scripts = { postinstall: 'mkdir -p node_modules && touch node_modules/installed' };
  const root = { name: 'fixture', version: '1.0.0', hasInstallScript: true };
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', scripts }));
  writeFileSync(join(repo, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': root } }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Packages');
  return repo;
}

test('a small goal goes from a split to an accepted branch in real containers', { skip, timeout: 100_000 }, async (t) => {
  // The container tool lives in the real home. Everything Rodeo saves stays in the test's own folder.
  Object.assign(process.env, { HOME: userInfo().homedir, CODEX_HOME: join(home, 'codex'), OPENAI_API_KEY: 'host-only' });
  delete process.env.ANTHROPIC_API_KEY;
  await scriptModel(t);
  const { registerGoalParts } = await import('../src/goals/parts/index.js');
  const { GitService } = await import('../src/git/gitService.js');
  const repo = npmProject();
  mkdirSync(join(home, 'data'), { recursive: true });
  const sql = new DatabaseSync(':memory:');
  const db = {
    db: sql,
    getGoal: (id: string) => ({ id, projectId: 'p', title: 'Two files', status: 'active' }) as Goal,
    getProject: () => ({ primaryRepo: repo }),
    versions: { agents: () => ({ ...initialAgents, codex: { model: 'gpt-5', effort: '' } }) },
  } as unknown as RodeoDb;
  const app = Fastify();
  registerGoalParts(app, db, new GitService(), () => {});
  t.after(async () => {
    await app.close();
    sql.close();
  });
  const url = '/api/goals/goal-1/parts';
  const send = async (payload: GoalPartsCommand) => (await app.inject({ method: 'POST', url, payload })).json() as GoalPartsView;
  const end = Date.now() + 80_000;
  const until = async (status: GoalPartsView['status']) => {
    for (;;) {
      const now = (await app.inject({ url })).json() as GoalPartsView;
      if (now.status === status) return now;
      const stuck = [now.whole, ...now.parts].find((p) => p.question && p.question.kind !== 'plan');
      const story = [now.resting, now.whole, ...now.parts].map((p) => JSON.stringify(p));
      assert.ok(!stuck && !now.resting.length && Date.now() < end, 'Waiting for ' + status + '\n' + story.join('\n'));
      await delay(200);
    }
  };

  await send({ action: 'build', promise: 'Two files that say their own name.', limit: 30 });
  await until('plan');
  await send({ action: 'approve' });
  const done = await until('ready');
  assert.deepEqual(done.parts.map((p) => [p.id, p.tries, p.files]), [['first', 1, ['first.txt']], ['second', 1, ['second.txt']]]);
  assert.ok(done.parts.every((p) => p.sameVendor), 'only one vendor is connected, and the parts say so');
  assert.ok(done.parts.every((p) => p.history.some((entry) => entry.detail?.includes('belong to other parts: README.md'))));
  assert.equal(done.whole.verdicts.find((v) => v.by === 'rodeo')?.evidence, 'firstsecond');
  const { result } = await send({ action: 'accept' });
  assert.equal(git(repo, 'show', result!.branch + ':second.txt'), 'second');
  assert.equal(git(repo, 'show', result!.branch + ':README.md'), 'Conference');
  assert.equal(git(repo, 'log', '--format=%s', 'main..' + result!.branch), 'second\nfirst');
});
