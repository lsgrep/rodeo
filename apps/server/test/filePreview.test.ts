import assert from 'node:assert/strict';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import Fastify from 'fastify';
import type { RodeoDb } from '../src/db/database.js';
import { registerSessionFileRoute } from '../src/services/filePreview.js';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-file-preview-'));
  const repo = join(root, 'repo');
  const worktree = join(root, 'worktree');
  const sibling = join(root, 'repo-docs');
  const outside = join(root, 'repo-other');
  for (const dir of [repo, worktree, sibling, outside]) mkdirSync(dir);
  const project = { id: 'one', primaryRepo: repo, repos: [repo, sibling] };
  const db = {
    defaultRepoPath: worktree,
    listProjects: () => [project],
    worktrees: { get: () => undefined },
    getRun: (id: string) => id === 'imported' ? { sessionId: 'solo', projectId: 'one', repoPath: worktree }
      : ['run', 'solo'].includes(id)
      ? { sessionId: 'solo', projectId: 'one', repoPath: repo }
      : undefined,
    getSolo: (id: string) => id === 'solo' ? { cwd: worktree, worktreePath: worktree }
      : id === 'nested' ? { cwd: join(repo, 'docs') }
      : id === 'unregistered' ? { cwd: outside } : undefined,
  } as unknown as RodeoDb;
  const app = Fastify();
  registerSessionFileRoute(app, db);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const get = (path: string, id = 'solo') => app.inject({
    url: '/api/sessions/' + id + '/file?path=' + encodeURIComponent(path),
  });
  return { get, worktree, repo, sibling, outside };
}

test('session previews resolve the current worktree, absolute project links and guest paths', async t => {
  const { get, worktree, repo, sibling } = fixture(t);
  const name = 'team #1.md';
  writeFileSync(join(worktree, name), '# Draft');
  writeFileSync(join(repo, name), '# Original');
  writeFileSync(join(sibling, name), '# Docs');
  for (const file of [name, './' + name, '/home/node/project/' + name, join(worktree, name)]) {
    const response = await get(file);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.json(), {
      path: name, absolutePath: join(realpathSync(worktree), name), content: '# Draft', truncated: false,
    });
  }
  assert.equal((await get(join(repo, name), 'run')).json().content, '# Original');
  assert.equal((await get(join(sibling, name))).json().content, '# Docs');
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs', name), '# Nested');
  assert.equal((await get(name, 'nested')).json().content, '# Nested');
  assert.equal((await get('../' + name, 'nested')).json().content, '# Original');
  assert.equal((await get('missing.md')).statusCode, 404);
  assert.equal((await get('a.md', 'unknown')).statusCode, 404);
});

test('imported runs check the worktree first and fall back to the project for relative links', async t => {
  const { get, worktree, repo, sibling } = fixture(t);
  writeFileSync(join(repo, 'output.md'), 'project');
  writeFileSync(join(sibling, 'other.md'), 'other');
  assert.equal((await get('output.md', 'imported')).json().content, 'project');
  writeFileSync(join(worktree, 'output.md'), 'worktree');
  assert.equal((await get('output.md', 'imported')).json().content, 'worktree');
  assert.equal((await get('other.md', 'imported')).statusCode, 404);
});

test('preview refuses traversal, private paths, symlink escapes, hard links and unregistered roots', async t => {
  const { get, worktree, outside } = fixture(t);
  const secret = join(outside, 'private.txt');
  writeFileSync(secret, 'confidential');
  writeFileSync(join(worktree, '.env.local'), 'confidential');
  symlinkSync(secret, join(worktree, 'escape'));
  symlinkSync('.env.local', join(worktree, 'alias.txt'));
  linkSync(secret, join(worktree, 'hardlink'));
  assert.equal((await get('private.txt', 'unregistered')).statusCode, 403);
  for (const path of [secret, '.env.local', '.git/config', '.ssh/id_rsa', 'escape', 'alias.txt', 'hardlink']) {
    const result = await get(path);
    assert.equal(result.statusCode, 403, path);
    assert.doesNotMatch(result.body, /confidential/);
  }
  for (const path of ['', '.', '../repo-other/private.txt', 'dir/../../test', 'nul\0.md'])
    assert.equal((await get(path)).statusCode, 400, path);
});

test('media previews require a supported extension and matching header', async t => {
  const { get, worktree } = fixture(t);
  for (const [name, signature, type] of [
    ['photo.JPEG', 'ffd8ffe0', 'image/jpeg'],
    ['icon.gif', '474946383961', 'image/gif'],
    ['still.webp', '524946461000000057454250', 'image/webp'],
    ['still.avif', '000000186674797061766966', 'image/avif'],
    ['phone.mov', '00000010667479707174202000000000', 'video/quicktime'],
    ['clip.m4v', '00000010667479704d34562000000000', 'video/mp4'],
    ['clip.webm', '1a45dfa3', 'video/webm'],
    ['other.bin', '89504e470d0a1a0a', undefined],
    ['wrong.png', 'ffd8ffe0', undefined],
  ] as const) {
    writeFileSync(join(worktree, name), Buffer.from(signature, 'hex'));
    const preview = (await get(name)).json();
    assert.equal(preview.mediaType, type, name);
    assert.equal(preview.binary, true);
    assert.equal(preview.content, '');
  }
  writeFileSync(join(worktree, 'icon.svg'), '<svg/>');
  assert.equal((await get('icon.svg')).json().content, '<svg/>');
});

test('text previews handle empty files, binary data and UTF-8 cut at the byte limit', async t => {
  const { get, worktree } = fixture(t);
  writeFileSync(join(worktree, 'empty'), '');
  assert.equal((await get('empty')).json().content, '');
  for (const data of [[0, 1], [255, 254]]) {
    writeFileSync(join(worktree, 'file.bin'), Buffer.from(data));
    const result = (await get('file.bin')).json();
    assert.equal(result.binary, true);
    assert.equal(result.content, '');
  }
  const prefix = 'a'.repeat(256 * 1024 - 1);
  writeFileSync(join(worktree, 'long.ts'), prefix + '😊');
  const result = (await get('long.ts')).json();
  assert.equal(result.truncated, true);
  assert.equal(result.content, prefix);
  writeFileSync(join(worktree, 'many.txt'), 'line\n'.repeat(20000));
  const many = (await get('many.txt')).json();
  assert.equal(many.truncated, true);
  assert.equal(many.content.split('\n').length, 10000);
});
