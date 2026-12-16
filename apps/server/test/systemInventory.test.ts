import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { getSystemInventory } from '../src/services/systemInventory.js';

test('inventory reports local and project metadata without exposing configuration or running commands', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'inventory-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  function fixture(path: string, text: string, mode = 0o600) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text, { mode });
  }
  const repo = join(home, 'web');
  const command = join(home, 'bin/git');
  fixture('bin/git', '#!/bin/sh\ntouch "' + home + '/unexpected"\n', 0o755);
  fixture(
    '.claude.json',
    JSON.stringify({
      mcpServers: {
        analytics: { command, args: ['private-token'], env: { TOKEN: 'private-token' } },
      },
      projects: {
        [repo]: { mcpServers: { browser: { command } }, disabledMcpServers: ['browser'] },
        '/unrelated': { mcpServers: { other: { command } } },
      },
    })
  );
  fixture(
    '.codex/config.toml',
    '[mcp_servers."demo.tool"]\nurl = "https://private-token"\n[mcp_servers."demo.tool".http_headers]\nAuthorization = "private-token"'
  );
  fixture(
    '.gemini/settings.json',
    '{"mcpServers":{"offline":{"enabled":false,"command":"private-token"}}}'
  );
  fixture(
    'web/.mcp.json',
    JSON.stringify({ mcpServers: { hosting: { url: 'https://private-token' } } })
  );
  fixture('.codex/skills/.system/create/SKILL.md', 'private-token');
  fixture('.claude/skills/synced/id/review/SKILL.md', 'private-token');
  fixture('.claude/skills/.trash/hidden/SKILL.md', '');
  fixture('web/.agents/skills/ship/SKILL.md', 'private-token');
  fixture('web/.agents/skills/empty/notes.md', '');
  for (const v of ['1', '2']) {
    fixture(
      '.codex/plugins/cache/vendor/myplugin/' + v + '/skills/build/SKILL.md',
      'private-token'
    );
    fixture(
      '.codex/plugins/cache/vendor/myplugin/' + v + '/.mcp.json',
      JSON.stringify({ mcpServers: { plugin: { command } } })
    );
  }
  const result = await getSystemInventory(
    [{ name: 'Site', repos: [repo] }],
    home,
    join(home, 'bin')
  );
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.skills.map((s) => s.name),
    ['create', 'review', 'ship', 'build']
  );
  assert.equal(result.skills.at(-1)?.status, 'Cached');
  assert.equal(result.skills[2].source, 'Shared · Site');
  assert.deepEqual(
    result.servers.map((s) => [s.name, s.status, s.transport]),
    [
      ['analytics', 'Configured', 'Local'],
      ['demo.tool', 'Configured', 'Remote'],
      ['hosting', 'Configured', 'Remote'],
      ['browser', 'Disabled', 'Local'],
      ['offline', 'Disabled', 'Local'],
      ['plugin', 'Cached', 'Local'],
    ]
  );
  assert.equal(result.tools.find((t) => t.name === 'git')?.path, '~/bin/git');
  assert(!JSON.stringify(result).includes('private-token'));
  assert(!existsSync(join(home, 'unexpected')));
});

test('invalid files and project symlinks are isolated from the rest of the inventory', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'inventory-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'web');
  mkdirSync(repo);
  writeFileSync(join(home, '.claude.json'), 'broken-private-token');
  writeFileSync(join(home, 'other.json'), '{"mcpServers":{"outside":{"command":"something"}}}');
  symlinkSync(join(home, 'other.json'), join(repo, '.mcp.json'));
  const result = await getSystemInventory([{ name: 'Site', repos: [repo] }], home, '');
  assert.equal(result.warnings.length, 2);
  assert(!JSON.stringify(result).includes('private-token'));
  assert.deepEqual(result.servers, []);
  assert(result.tools.length);
});

test('enabled plugin skills and linked user skills appear separately from cached copies', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'inventory-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cache = join(home, '.codex/plugins/cache/vendor');
  for (const name of ['active', 'inactive']) {
    const skill = join(cache, name, '1/skills', name);
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), '');
  }
  writeFileSync(join(home, '.codex/config.toml'), '[plugins."active@vendor"]\nenabled=true');
  mkdirSync(join(home, '.agents/skills'), { recursive: true });
  symlinkSync(join(cache, 'active/1/skills/active'), join(home, '.agents/skills/linked'));
  const result = await getSystemInventory([], home, '');
  assert.deepEqual(
    result.skills.map((s) => [s.name, s.status]),
    [
      ['active', 'Installed'],
      ['linked', 'Installed'],
      ['inactive', 'Cached'],
    ]
  );
});
