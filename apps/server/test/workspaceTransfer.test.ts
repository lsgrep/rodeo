import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { after, test } from 'node:test';
import Fastify from 'fastify';
import { openPromise } from 'yauzl';
import yazl from 'yazl';
import type { TransferPreview } from '@rodeo/protocol';

const root = mkdtempSync(join(tmpdir(), 'rodeo-transfer-'));
const source = join(root, 'old');
const home = join(root, 'new');
const repo = join(source, 'code/project one');
const extra = join(source, 'code/extra');
const agy = '.gemini/antigravity-cli';
const rollout = '.codex/sessions/2026/01/10/rollout-2026-01-10-codex-1.jsonl';
const claude = (cwd: string) => '.claude/projects/' + cwd.replace(/[^a-zA-Z0-9]/g, '-') + '/cl1.jsonl';
const now = new Date().toISOString();
process.env.HOME = home;
process.env.RODEO_DATA_DIR = join(root, 'test-rodeo');
process.env.RODEO_SEEDS_PATH = join(root, 'seeds.json');
process.env.RODEO_WORKSPACE_ROOTS = '';
const { RodeoDb } = await import('../src/db/database.js');
const { HistoricalSearchIndexer } = await import('../src/discovery/historicalIndexer.js');
const { LocalSessionDiscovery } = await import('../src/discovery/localScanner.js');
const { registerTransferRoutes } = await import('../src/transfer/routes.js');
const { readText, withArchive } = await import('../src/transfer/archive.js');
const { importArchive } = await import('../src/transfer/import.js');
const { cloneMissing } = await import('../src/transfer/projects.js');
const db = new RodeoDb(root);
const app = Fastify();
registerTransferRoutes(app, db, () => {}, home);

function write(base: string, name: string, content: string) {
  const path = join(base, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
function post(action: string, payload: object, server = app) {
  return server.inject({ method: 'POST', url: '/api/system/transfer/' + action, payload });
}
async function success(action: string, payload: object, server = app) {
  const res = await post(action, payload, server);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
}
async function entries(file: string) {
  const zip = await openPromise(file);
  const result = new Map<string, string>();
  for await (const entry of zip.eachEntry()) result.set(entry.fileName, await readText(zip, entry));
  return result;
}
after(async () => {
  await app.close();
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});

test('agent export, preview and remapped import round trip across two homes', async () => {
  write(repo, 'private.ts', 'unrelated-source');
  mkdirSync(extra, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://me:credential@github.com/org/name.git?secret=1']);
  write(source, '.claude/settings.json', '{"model":"opus","hooks":{"unsafe":1},"env":{"SECRET":"credential"}}');
  write(source, '.claude/CLAUDE.md', 'instructions');
  write(source, '.claude/history.jsonl', JSON.stringify({ sessionId: 'cl1', project: repo, display: 'Hello', timestamp: Date.now() }));
  write(source, claude(repo), JSON.stringify({ type: 'user', cwd: repo, message: { content: 'Hello' } }));
  write(source, '.codex/config.toml', 'model="alpha"\nmodel_reasoning_effort="high"\n[mcp_servers.private]\ncommand="unsafe"');
  write(source, '.codex/auth.json', 'credential');
  write(source, '.codex/session_index.jsonl', '{"id":"codex-1"}');
  write(source, rollout, JSON.stringify({ type: 'session_meta', payload: { cwd: extra, prompt: repo } }));
  symlinkSync(join(repo, 'private.ts'), join(source, '.codex/AGENTS.md'));
  write(source, agy + '/settings.json', '{"model":"gamma","trustedWorkspaces":["unsafe"]}');
  write(source, agy + '/antigravity-oauth-token', 'credential');
  write(source, agy + '/conversations/agy1.db', 'native data');
  write(source, agy + '/brain/agy1/.system_generated/logs/transcript_full.jsonl', '{"type":"USER_INPUT","content":"sample"}');
  write(source, agy + '/brain/agy1/snapshot.ts', 'unrelated-source');
  db.db.exec('DELETE FROM projects');
  db.upsertProject({
    id: 'one', name: 'Project One', repos: [repo, extra], primaryRepo: repo, emblem: 'generic',
    githubRemote: 'org/ci', ciStatus: 'old', dataSources: ['CI'],
    shipCommands: [{ kind: 'shell', command: 'unsafe', label: 'x', icon: 'ship', id: 'shell' }],
    createdAt: now, updatedAt: now,
  });
  for (const [provider, nativeId, cwd] of [['codex', 'codex-1', extra + '/src'], ['agy', 'agy1', repo],
    ['claude', 'cl1', repo]] as const) {
    db.upsertSolo({
      id: 'disc-' + provider + '-' + nativeId, provider, nativeId, cwd, title: provider + ' test',
      summary: 'test', diffStat: '', origin: 'discovered', status: 'running', leaseMode: 'external', updatedAt: now,
    });
  }
  db.db.prepare(`INSERT INTO historical_turns_fts(entity_kind,session_id,role,created_at,content)
    VALUES ('solo','disc-codex-codex-1','assistant',?,'findme')`).run(now);
  const old = Fastify();
  registerTransferRoutes(old, db, () => {}, source);
  const options = { providers: ['claude', 'agy', 'codex'], folder: '~/Downloads', history: true };
  const { file, runs } = await success('export', options, old);
  assert.equal(runs, 3);
  write(source, 'Downloads/private.zip', 'private');
  const downloads = await old.inject({ url: '/api/system/transfer/downloads' });
  assert.deepEqual(downloads.json(), [file.replace(source, '~')]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const files = await entries(file);
  assert.equal(files.get('.claude/CLAUDE.md'), 'instructions');
  assert.match(files.get('.codex/config.toml')!, /high/);
  assert.match(files.get(agy + '/settings.json')!, /gamma/);
  assert.doesNotMatch([...files.keys(), ...files.values()].join('\n'), /credential|unsafe|secret=|unrelated-source|auth.json|private.ts/);
  const light = await success('export', { ...options, providers: [], history: false }, old);
  assert.deepEqual([...(await entries(light.file)).keys()], ['rodeo.json']);
  const settings = await success('export', { ...options, providers: ['codex'], history: false }, old);
  assert.deepEqual([...(await entries(settings.file)).keys()], ['rodeo.json', '.codex/config.toml']);
  await old.close();

  db.db.exec('DELETE FROM projects; DELETE FROM solo_sessions; DELETE FROM historical_turns_fts; DELETE FROM runs');
  write(home, '.claude/CLAUDE.md', 'existing instructions');
  write(home, '.codex/config.toml', 'model="local"\n# keep\n[projects."/trusted"]\ntrust_level="trusted"');
  write(home, agy + '/settings.json', '{"trustedWorkspaces":["/trusted"]}');
  const plan: TransferPreview = await success('preview', { file });
  assert.equal(plan.repos[0].remote, 'https://github.com/org/name');
  assert.equal(plan.repos[0].destination, join(home, 'code/project one'));
  assert.equal(plan.runs, 3);
  assert.equal(plan.historyFiles, 6);
  assert.equal(db.listProjects().length, 0);
  assert.equal(existsSync(join(home, rollout)), false);
  const target = join(home, 'custom/folder with spaces');
  write(target, 'existing', 'preserved');
  const repos = plan.repos.map((r, i) => ({ source: r.source, destination: i ? r.destination : target, clone: !i }));
  const body = { file, fingerprint: plan.fingerprint, repos };
  assert.equal((await post('import', { ...body, fingerprint: '0'.repeat(64) })).statusCode, 400);
  assert.equal((await post('import', { ...body, repos: repos.map(r => ({ ...r, destination: target })) })).statusCode, 400);
  const result = await success('import', body);
  assert.equal(result.projects, 1);
  assert.equal(result.runs, 3);
  assert.equal(result.cloned, 0);
  assert.equal(readFileSync(join(target, 'existing'), 'utf8'), 'preserved');
  assert.equal(readFileSync(join(home, '.claude/CLAUDE.md'), 'utf8'), 'existing instructions');
  assert.deepEqual(JSON.parse(readFileSync(join(home, agy + '/settings.json'), 'utf8')),
    { model: 'gamma', trustedWorkspaces: ['/trusted'] });
  const toml = readFileSync(join(home, '.codex/config.toml'), 'utf8');
  assert.match(toml, /high/);
  assert.match(toml, /model="local"\n# keep/);
  assert.doesNotMatch(toml, /alpha/);
  assert.equal(statSync(join(home, rollout)).mode & 0o777, 0o600);
  const project = db.getProject('one')!;
  assert.deepEqual(project.repos, [target, join(home, 'code/extra')]);
  assert.equal(project.primaryRepo, target);
  assert.equal(project.shipCommands[0].cwd, target);
  assert.equal(project.githubRemote, 'org/ci');
  assert.equal(JSON.parse(readFileSync(join(home, claude(target)), 'utf8')).cwd, target);
  assert.equal(JSON.parse(readFileSync(join(home, '.claude/history.jsonl'), 'utf8')).project, target);
  const sessionMeta = JSON.parse(readFileSync(join(home, rollout), 'utf8'));
  assert.equal(sessionMeta.payload.cwd, join(home, 'code/extra'));
  assert.equal(sessionMeta.payload.prompt, repo);
  assert.equal(db.getRun('disc-codex-codex-1')?.repoPath, join(home, 'code/extra/src'));
  assert.equal(db.getRun('disc-codex-codex-1')?.status, 'idle');
  const index = new HistoricalSearchIndexer(db);
  assert.equal(index.loadIndexedSessionMessages('disc-codex-codex-1', 'codex')[0].text, 'findme');
  new LocalSessionDiscovery(db, () => {}).scanAll();
  index.indexAllIncremental();
  assert.equal(db.getSolo('disc-agy-agy1')?.cwd, target);
  assert.equal(db.getSolo('disc-codex-codex-1')?.cwd, join(home, 'code/extra/src'));
  const second = await success('preview', { file });
  const retry = await success('import', { file, fingerprint: second.fingerprint,
    repos: second.repos.map((r: any) => ({ ...r, clone: false })) });
  assert.equal(retry.runs + retry.projects + retry.files, 0);
  assert.equal(db.listRuns().length, 3);
});

test('rejects non-agent paths, unsafe remotes, symlink parents and corrupt turns before publishing', async () => {
  const manifest = { format: 'rodeo-transfer-v1', home: source, remotes: {}, projects: [], runs: [] };
  async function archive(title: string, meta: object, extra: string) {
    const zip = new yazl.ZipFile();
    const file = join(root, title + '.zip');
    const done = pipeline(zip.outputStream, createWriteStream(file));
    zip.addBuffer(Buffer.from(JSON.stringify(meta)), 'rodeo.json');
    zip.addBuffer(Buffer.from('a'), '.codex/AGENTS.md');
    zip.addBuffer(Buffer.from('bad'), extra);
    zip.end();
    await done;
    return file;
  }
  const badPath = await archive('badpath', manifest, '.ssh/config');
  assert.equal((await post('preview', { file: badPath })).statusCode, 400);
  const unsafe = await archive('remote', { ...manifest, remotes: { [repo]: 'ext::command' } }, 'turns.jsonl');
  assert.equal((await post('preview', { file: unsafe })).statusCode, 400);
  const file = await archive('corrupt', manifest, 'turns.jsonl');
  const { fingerprint } = await success('preview', { file });
  assert.equal((await post('import', { file, fingerprint, repos: [] })).statusCode, 400);
  assert.equal(existsSync(join(home, '.codex/AGENTS.md')), false);
  const other = join(root, 'elsewhere');
  mkdirSync(other);
  symlinkSync(root, join(other, '.codex'));
  await assert.rejects(withArchive(db, other, file, a => importArchive(db, other, a, {
    file, fingerprint: a.preview.fingerprint, repos: [],
  })), /symbolic/);
  assert.equal(existsSync(join(root, 'AGENTS.md')), false);
});

test('cloning uses git argv and a destination with spaces only when missing', async () => {
  const bin = join(root, 'bin');
  const git = join(bin, 'git');
  mkdirSync(bin);
  writeFileSync(git, '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/git-args"\n', { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = bin + ':' + path;
  try {
    const destination = join(home, 'new projects/checkout');
    const remote = 'https://gitlab.com/group/team/project';
    assert.equal(await cloneMissing({ remote, destination }), true);
    assert.deepEqual(readFileSync(join(home, 'git-args'), 'utf8').trim().split('\n').slice(-3),
      ['--', remote + '.git', destination]);
    mkdirSync(destination);
    assert.equal(await cloneMissing({ remote, destination }), false);
  } finally {
    process.env.PATH = path;
  }
});

test('transfers sessions beyond the dashboard discovery window and indexes all message batches', async () => {
  const { RunImport, exportRuns, turns } = await import('../src/transfer/runs.js');
  const incoming = new RunImport();
  const records = Array.from({ length: 710 }, (_, i) => ({
    id: 'solo-batch-' + i, provider: 'codex' as const, origin: 'rodeo' as const,
    title: 'test', summary: 'test', status: 'completed' as const, cwd: home, updatedAt: now,
  }));
  try {
    for (const r of records) {
      incoming.add(JSON.stringify({ id: r.id, at: now, role: 'user', text: 'prompt ' + r.id }));
    }
    const before = db.countRuns();
    db.versions.commit('Test', () => incoming.restore(db, records, path => path, []));
    assert.equal(db.countRuns(), before + records.length);
    const runs = exportRuns(db, ['codex']).filter(r => r.id.startsWith('solo-batch-'));
    assert.equal(runs.length, records.length);
    assert.equal([...turns(db, runs)].length, records.length);
  } finally {
    incoming.close();
  }
});
