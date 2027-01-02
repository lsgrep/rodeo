import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  rmSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import Fastify from 'fastify';
import { protectHost } from '../src/runtime/access.js';
import { inspectLibrary } from '../src/services/library.js';
import { launchRepository, type Project } from '@rodeo/protocol';

const home = mkdtempSync(join(tmpdir(), 'library-'));
process.env.RODEO_DATA_DIR = home;
process.env.HOME = home;
const { RodeoDb, WORKTREES_ROOT } = await import('../src/db/database.js');
const { registerLibrary } = await import('../src/libraryRoutes.js');
after(() => rmSync(home, { recursive: true, force: true }));
function fixture(file: string, body = 'private') {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

test('scans are local, read-only and distinguish cached and duplicate sources', async () => {
  const repo = join(home, 'repo');
  fixture(join(repo, 'AGENTS.md'));
  fixture(
    join(repo, '.mcp.json'),
    JSON.stringify({ mcpServers: { issues: { command: 'touch private', env: { TOKEN: 'secret' } } } })
  );
  fixture(
    join(home, '.claude.json'),
    JSON.stringify({ projects: { [repo]: { disabledMcpServers: ['issues'] } } })
  );
  fixture(join(repo, '.codex/config.toml'), '[mcp_servers.issues]\nurl="https://secret"');
  fixture(join(home, '.codex/plugins/cache/vendor/plugin/1/skills/review/SKILL.md'));
  fixture(join(home, '.codex/skills/review/SKILL.md'));
  const before = () => readdirSync(repo, { recursive: true, encoding: 'utf8' }).sort();
  const files = before();
  const result = await inspectLibrary(home, repo);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.items
      .filter((i) => i.name === 'review')
      .map((i) => i.status)
      .sort(),
    ['Cached', 'Found']
  );
  assert.deepEqual(
    result.items.filter((i) => i.name === 'issues').map((i) => i.status),
    ['Disabled', 'Configured']
  );
  assert.doesNotMatch(JSON.stringify(result), /private|secret|TOKEN|https:/);
  assert.deepEqual(before(), files);
  assert.equal(readFileSync(join(repo, 'AGENTS.md'), 'utf8'), 'private');
  assert.ok((await inspectLibrary(home)).items.every((i) => i.scope === 'Host'));
});

test('skips symlinked directories and reports invalid config without raw errors', async () => {
  const repo = join(home, 'bad');
  fixture(join(repo, '.mcp.json'), 'broken secret');
  symlinkSync(join(home, '.codex'), join(repo, '.codex'), 'dir');
  const result = await inspectLibrary(home, repo);
  assert.ok(result.warnings.length >= 2);
  assert.ok(result.items.every((i) => i.scope === 'Host'));
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('protected API resolves only registered targets and isolates worktrees', async (t) => {
  const repo = join(home, 'main');
  const checkout = join(WORKTREES_ROOT, 'review');
  fixture(join(repo, 'CLAUDE.md'));
  fixture(join(checkout, 'AGENTS.md'));
  const db = new RodeoDb(repo);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
  });
  db.db
    .prepare(
      "INSERT INTO projects(id,name,repos_json,primary_repo,created_at,updated_at) VALUES ('alpha','alpha',?,?,'','')"
    )
    .run(JSON.stringify([repo]), repo);
  db.worktrees.track({
    projectId: 'alpha',
    repoPath: repo,
    worktreePath: checkout,
    sessionId: 'abc',
    branchName: 'review',
    baseBranch: 'main',
  });
  const token = 'a'.repeat(64);
  protectHost(app, token);
  registerLibrary(app, db);
  const inspect = (payload: object, authorization = 'Bearer ' + token) =>
    app.inject({
      method: 'POST',
      url: '/api/library/inspect',
      headers: { host: 'localhost', authorization },
      payload,
    });
  const input = { projectId: 'alpha', repo: 0 };
  assert.equal((await inspect(input, '')).statusCode, 401);
  assert.equal((await inspect({ ...input, path: home })).statusCode, 400);
  assert.equal((await inspect({ ...input, repo: 1 })).statusCode, 404);
  assert.equal((await inspect({ ...input, tree: token })).statusCode, 409);
  const main = await inspect(input);
  assert.equal(main.statusCode, 200);
  assert.match(main.body, /CLAUDE.md/);
  assert.doesNotMatch(main.body, /AGENTS.md/);
  const tree = await inspect({ ...input, tree: main.json().trees[0].id });
  assert.match(tree.body, /AGENTS.md/);
  assert.doesNotMatch(tree.body, /CLAUDE.md/);
  assert.equal(tree.headers['cache-control'], 'no-store');
});

test('draft and launch resolve the same repository without matching mentions', () => {
  const project = { repos: ['/app/web', '/app/cli'], primaryRepo: '/app/web' } as Project;
  assert.equal(launchRepository(project, 'improve cli'), '/app/cli');
  assert.equal(launchRepository(project, 'review @[cli]'), '/app/web');
});
