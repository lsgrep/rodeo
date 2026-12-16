import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('discoverRepoIcon finds valid repo icons and blocks symlink escapes, scripts, and wide banners', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-icons-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { discoverRepoIcon } = await import('../src/services/projectIcons.js');

  const outside = join(root, 'outside.svg');
  writeFileSync(outside, '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');

  const repo = join(root, 'web-app');
  mkdirSync(join(repo, 'public'), { recursive: true });

  // 1. Symlink escaping repo root is rejected
  symlinkSync(outside, join(repo, 'public', 'favicon.svg'));
  assert.equal(discoverRepoIcon([repo]), undefined);
  unlinkSync(join(repo, 'public', 'favicon.svg'));

  // 2. SVG containing <script> is rejected
  writeFileSync(
    join(repo, 'public', 'favicon.svg'),
    '<svg viewBox="0 0 16 16"><script>alert(1)</script><circle cx="8" cy="8" r="5"/></svg>'
  );
  assert.equal(discoverRepoIcon([repo]), undefined);

  // 3. Wide horizontal banner SVG (aspect ratio > 1.85) is rejected
  writeFileSync(
    join(repo, 'public', 'favicon.svg'),
    '<svg viewBox="0 0 320 40"><rect width="320" height="40"/></svg>'
  );
  assert.equal(discoverRepoIcon([repo]), undefined);

  // 4. Clean square SVG icon is discovered as data URL
  writeFileSync(
    join(repo, 'public', 'favicon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/></svg>'
  );
  const found = discoverRepoIcon([repo]);
  assert.equal(found?.kind, 'image');
  assert.equal(found?.source, 'repo');
  assert.equal(found?.relPath, 'public/favicon.svg');
  assert.match(found?.dataUrl ?? '', /^data:image\/svg\+xml;base64,/);
});

test('syncProjectIcons discovers repo icons, generates distinct vector icons, upgrades via AI, and preserves systemVersion', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-icon-sync-'));
  process.env.HOME = dir;
  process.env.RODEO_DATA_DIR = dir;
  process.env.RODEO_SEEDS_PATH = join(dir, 'seeds.json');
  const { RodeoDb } = await import('../src/db/database.js');
  const { designProjectIconsWithAi, syncProjectIcons } = await import('../src/services/projectIcons.js');

  const db = new RodeoDb(dir);
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const now = new Date().toISOString();
  const repoA = join(dir, 'fraud-shield');
  const repoB = join(dir, 'feature-store');
  const repoC = join(dir, 'portal-ui');
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  mkdirSync(join(repoC, 'public'), { recursive: true });
  writeFileSync(
    join(repoC, 'public', 'icon.svg'),
    '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="3"/></svg>'
  );

  for (const [id, name, repo] of [
    ['fraud-shield', 'fraud-shield', repoA],
    ['feature-store', 'feature-store', repoB],
    ['portal-ui', 'portal-ui', repoC],
  ] as const) {
    db.versions.commit('add ' + id, () =>
      db.upsertProject({
        id,
        name,
        emblem: 'generic',
        repos: [repo],
        primaryRepo: repo,
        ciBranches: ['main'],
        ciStatus: 'Armed',
        dataSources: [],
        shipCommands: [],
        createdAt: now,
        updatedAt: now,
      })
    );
  }

  const versionBefore = db.versions.current();
  const firstSync = syncProjectIcons(db);
  assert.ok(firstSync.updated >= 3);
  // Rescan icon sync must never create spurious SystemVersions bumps
  assert.equal(db.versions.current(), versionBefore);

  const projA = db.getProject('fraud-shield')!;
  const projB = db.getProject('feature-store')!;
  const projC = db.getProject('portal-ui')!;

  assert.equal(projC.icon?.kind, 'image');
  assert.equal(projC.icon?.source, 'repo');
  assert.equal(projA.icon?.kind, 'vector');
  assert.equal(projB.icon?.kind, 'vector');
  if (projA.icon?.kind === 'vector' && projB.icon?.kind === 'vector') {
    assert.notEqual(projA.icon.color, projB.icon.color);
  }

  // Metadata upsert without icon field preserves existing icon_json
  db.upsertProject({ ...projA, icon: undefined, ciStatus: 'Passing' });
  assert.deepEqual(db.getProject('fraud-shield')?.icon, projA.icon);

  // Batch AI designer validates valid vector icons and ignores invalid shapes/IDs
  const designed = await designProjectIconsWithAi(
    [projA, projB],
    async () => ({
      icons: [
        {
          id: 'fraud-shield',
          color: '#38bdf8',
          shapes: [
            { kind: 'circle', cx: 8, cy: 8, r: 5.2, fill: true, fillOpacity: 0.2, stroke: true },
            { kind: 'path', d: 'M5.5 8.2 7.3 10 10.6 6.4', stroke: true },
          ],
        },
        {
          id: 'feature-store',
          color: 'not-a-hex',
          shapes: [{ kind: 'path', d: '<script>bad()</script>' }],
        },
        {
          id: 'unknown-project',
          color: '#34d399',
          shapes: [{ kind: 'circle', cx: 8, cy: 8, r: 4 }],
        },
      ],
    })
  );
  assert.equal(designed.size, 1);
  assert.equal(designed.get('fraud-shield')?.source, 'ai');
  db.setProjectIcon('fraud-shield', designed.get('fraud-shield')!);
  assert.equal(db.getProject('fraud-shield')?.icon?.source, 'ai');

  // If repoA later adds a real icon file in git, rescan upgrades it to source: 'repo'
  writeFileSync(
    join(repoA, 'favicon.svg'),
    '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'
  );
  syncProjectIcons(db);
  assert.equal(db.getProject('fraud-shield')?.icon?.source, 'repo');
});
