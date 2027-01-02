import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import type { LibraryReport, ProjectMcpReport } from '@rodeo/protocol';

test('project MCP assignments reach only the selected local Solo turns', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'rodeo-mcp-'));
  const bin = join(home, '.local/bin');
  const alpha = join(home, 'alpha');
  const beta = join(home, 'beta');
  Object.assign(process.env, {
    HOME: home,
    RODEO_DATA_DIR: join(home, 'data'),
    RODEO_AUTO_TRUST: '1',
    RODEO_SEEDS_PATH: join(home, 'seeds.json'),
    PATH: '/usr/bin:/bin',
  });
  fs.mkdirSync(bin, { recursive: true });
  for (const repo of [alpha, beta]) execFileSync('git', ['init', '-q', repo]);
  // Exercise the real spawn path without accessing a provider account or an MCP endpoint.
  for (const name of ['claude', 'codex'])
    fs.writeFileSync(
      join(bin, name),
      `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/argv"
echo '{"type":"result","result":"ok","is_error":false}'
`,
      { mode: 0o700 }
    );
  execFileSync('git', [
    '-C',
    alpha,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'init',
  ]);
  const { RodeoDb } = await import('../src/db/database.js');
  const { registerLibrary } = await import('../src/libraryRoutes.js');
  const { protectHost } = await import('../src/runtime/access.js');
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const { GitService } = await import('../src/git/gitService.js');
  const { ensureWorkspacesTrusted } = await import('../src/adapters/agentBootstrap.js');
  const db = new RodeoDb(alpha);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  for (const [id, dir] of [
    ['a', alpha],
    ['b', beta],
  ])
    db.db
      .prepare(
        "INSERT INTO projects(id,name,repos_json,primary_repo,created_at,updated_at) VALUES (?,?,?,?,'','')"
      )
      .run(id, id, JSON.stringify([dir]), dir);
  const token = 'c'.repeat(64);
  protectHost(app, token);
  registerLibrary(app, db);
  const post = (method: string, payload: object, auth = true) =>
    app.inject({
      method: 'POST',
      url: '/api/library/' + method,
      headers: { host: 'localhost', authorization: auth ? 'Bearer ' + token : '' },
      payload,
    });
  const target = { projectId: 'a', repo: 0 };
  const inspect = async () => (await post('inspect', target)).json<LibraryReport>().mcp!;
  ensureWorkspacesTrusted([alpha, beta]);
  const native = () =>
    ['.claude.json', '.codex/config.toml'].map((file) => fs.readFileSync(join(home, file), 'utf8'));
  const before = native();
  const initial = await inspect();
  const add = { provider: 'codex', port: 3845 };
  const body = { target, revision: initial.revision, change: { add } };
  assert.equal((await post('mcp', body, false)).statusCode, 401);
  for (const entry of [
    { ...add, token: 'secret' },
    { ...add, url: 'http://untrusted' },
    { ...add, command: 'bad' },
    { ...add, port: 65536 },
    { ...add, provider: 'agy' },
  ]) {
    const result = await post('mcp', { ...body, change: { add: entry } });
    assert.equal(result.statusCode, 400);
    assert.doesNotMatch(result.body, /secret|untrusted/);
  }
  const saved = await post('mcp', body);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal((await post('mcp', body)).statusCode, 409);
  const settings = saved.json<ProjectMcpReport>();
  assert.deepEqual((await inspect()).servers, settings.servers);
  assert.deepEqual(db.projectMcp.report('b').servers, []);
  const runner = new SessionOrchestrator(db, new GitService(), () => {});
  const argv = () => fs.readFileSync(join(home, 'argv'), 'utf8');
  async function launch(projectId: string, provider: 'codex' | 'claude', useWorktree = false) {
    fs.rmSync(join(home, 'argv'), { force: true });
    const session = await runner.dispatchSolo({
      provider,
      projectId,
      repoPath: projectId === 'a' ? alpha : beta,
      prompt: 'Hello',
      useWorktree,
    });
    await runner.waitForSolo(session.id);
    assert.ok(fs.existsSync(join(home, 'argv')), db.listMessages(session.id).at(-1)?.text);
    return session;
  }
  const codex = await launch('a', 'codex');
  assert.match(argv(), /mcp_servers\.rodeo_[a-f0-9]+\.url="http:\/\/127\.0\.0\.1:3845\/mcp"/);
  assert.deepEqual(db.projectMcp.begin(codex, beta), []);
  assert.deepEqual(db.projectMcp.report('a').running, []);
  await launch('b', 'codex');
  assert.doesNotMatch(argv(), /3845/);
  await launch('a', 'claude');
  assert.doesNotMatch(argv(), /3845/);
  const assigned = await post('mcp', {
    ...body,
    revision: settings.revision,
    change: { add: { provider: 'claude', port: 4321 } },
  });
  assert.equal(assigned.statusCode, 200);
  await launch('a', 'claude');
  assert.match(argv(), /--mcp-config\n.*http:\/\/127\.0\.0\.1:4321\/mcp.*\n--output-format/);
  assert.doesNotMatch(argv(), /3845/);
  assert.deepEqual(native(), before);
  db.projectMcp.begin(codex, alpha);
  const remove = await post('mcp', {
    target,
    revision: (await inspect()).revision,
    change: { remove: settings.servers[0].id },
  });
  assert.equal(remove.statusCode, 200);
  assert.equal(remove.json<ProjectMcpReport>().running[0].sessionId, codex.id);
  db.projectMcp.finish(codex.id);
  await runner.sendSoloTurn(codex.id, 'Follow up');
  assert.doesNotMatch(argv(), /3845|4321/);
  assert.equal((await inspect()).running.length, 0);
  const tree = await launch('a', 'claude', true);
  assert.ok(tree.worktreePath);
  assert.match(argv(), /4321/);
  const project = db.getProject('a')!;
  db.upsertProject({ ...project, repos: [alpha, beta] });
  db.upsertProject(project);
  assert.deepEqual((await inspect()).servers, []);
});
