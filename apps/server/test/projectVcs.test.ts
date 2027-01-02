import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { githubProjectLinks, githubSlug, repositoryWebUrl } from '../src/services/projectVcs.js';

test('Git web links keep the host and repository without credentials or clone-only syntax', () => {
  assert.equal(repositoryWebUrl('git@github.com:org/one.git'), 'https://github.com/org/one');
  assert.equal(repositoryWebUrl('ssh://git@forge.example:2222/group/sub/two.git/'), 'https://forge.example/group/sub/two');
  assert.equal(repositoryWebUrl('https://me:pass@forge.example:8443/team/app.git?token=secret#private'), 'https://forge.example:8443/team/app');
  assert.equal(githubSlug('https://token@github.com/owner/repo.git?key=secret'), 'owner/repo');
  assert.equal(githubSlug('git@othergithub.com:owner/repo.git'), undefined);
  assert.equal(githubSlug('git@gitlab.com:group/child/repo.git'), undefined);
  for (const url of ['/private/repo.git', 'file:///private/repo.git', 'ext::command', 'javascript:alert(1)'])
    assert.equal(repositoryWebUrl(url), undefined);
});

test('project VCS follows each registered checkout independently and never changes the CI remote', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-vcs-'));
  const repo = join(root, 'main checkout');
  const subdir = join(repo, 'src');
  const worktree = join(root, 'linked');
  const missing = join(root, 'missing');
  process.env.HOME = process.env.RODEO_DATA_DIR = root;
  process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
  process.env.RODEO_WORKSPACE_ROOTS = '';
  const { RodeoDb } = await import('../src/db/database.js');
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  const db = new RodeoDb(root);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(subdir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo, encoding: 'utf8',
    }).trim();
  git('init', '-q', '-b', 'main');
  registerDefinitionRoutes(app, db, () => {});
  const created = await app.inject({
    method: 'POST', url: '/api/projects',
    payload: {
      name: 'Tools', primaryRepo: repo, repos: [repo, subdir, worktree, missing], githubRemote: 'ci/override',
    },
  });
  assert.equal(created.statusCode, 200, created.body);
  const version = db.versions.current();
  async function read() {
    const res = await app.inject({ url: '/api/projects/vcs?repoPath=/unregistered' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.doesNotMatch(res.body, /secret|unregistered/);
    return res.json();
  }

  const initial = await read();
  assert.deepEqual(initial[repo], { kind: 'git', branch: 'main' });
  assert.deepEqual(initial[subdir], initial[repo]);
  assert.deepEqual(initial[root], { kind: 'none' });
  assert.deepEqual(initial[worktree], { kind: 'unavailable' });
  assert.deepEqual(initial[missing], { kind: 'unavailable' });

  git('commit', '--allow-empty', '-qm', 'initial');
  git('remote', 'add', 'upstream', 'git@github.com:team/tools.git');
  git('worktree', 'add', '-q', '--detach', worktree);
  const commit = git('rev-parse', '--short=8', 'HEAD');
  const upstream = await read();
  const remote = { name: 'upstream', webUrl: 'https://github.com/team/tools' };
  assert.deepEqual(upstream[worktree], { kind: 'git', commit, remote });
  assert.deepEqual(upstream[repo], { kind: 'git', branch: 'main', commit, remote });
  const projects = [{ id: 'tools', githubRemote: 'CI/Override', repos: [missing, subdir, worktree] }];
  assert.deepEqual(await githubProjectLinks(projects), new Map([['ci/override', 'tools'], ['team/tools', 'tools']]));
  assert.deepEqual(await githubProjectLinks([
    ...projects, { id: 'explicit', githubRemote: 'Team/Tools', repos: [] },
  ]), new Map([['ci/override', 'tools'], ['team/tools', 'explicit']]));

  git('remote', 'add', 'origin', 'https://user:secret@gitlab.example/group/sub/tools.git?key=secret');
  git('switch', '-qc', 'feature/new');
  const changed = await read();
  assert.equal(changed[repo].branch, 'feature/new');
  assert.deepEqual(changed[repo].remote, { name: 'origin', webUrl: 'https://gitlab.example/group/sub/tools' });
  assert.deepEqual(changed[worktree].remote, changed[repo].remote);
  assert.equal(changed[worktree].branch, undefined);
  assert.deepEqual(await githubProjectLinks(projects), new Map([['ci/override', 'tools']]));
  assert.equal(db.getProject('tools')?.githubRemote, 'ci/override');
  assert.equal(db.versions.current(), version);
});
