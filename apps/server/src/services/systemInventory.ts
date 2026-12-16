import { constants } from 'node:fs';
import { access, lstat, open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, isAbsolute, join, sep } from 'node:path';
import type { Project, SystemInventory } from '@rodeo/protocol';
import { parse } from 'smol-toml';

const tools = [
  'git',
  'gh',
  'node',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python3',
  'pip3',
  'uv',
  'docker',
  'kubectl',
  'rg',
  'jq',
  'curl',
  'wget',
  'psql',
  'sqlite3',
  'supabase',
  'gcloud',
  'aws',
  'vercel',
  'make',
  'go',
  'cargo',
  'swift',
  'java',
  'brew',
  'claude',
  'codex',
  'agy',
  'gemini',
];

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function findBinary(name: string, dirs: string[], home: string) {
  for (const dir of dirs) {
    const file = join(dir, name);
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile())
        return file.startsWith(home + sep) ? '~' + file.slice(home.length) : file;
    } catch {
      /* Keep looking along PATH. */
    }
  }
  return null;
}

async function folders(root: string, allowLinks = false) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries
    .filter(
      (e) => (e.isDirectory() || (allowLinks && e.isSymbolicLink())) && !e.name.startsWith('.')
    )
    .map((e) => e.name);
}

const validName = /^[\p{L}\p{N}_. -]{1,120}$/u;

export async function getSystemInventory(
  projects: Pick<Project, 'name' | 'repos'>[],
  home = homedir(),
  searchPath = process.env.PATH ?? ''
): Promise<SystemInventory> {
  const skills = new Map<string, SystemInventory['skills'][number]>();
  const servers = new Map<string, SystemInventory['servers'][number]>();
  const warnings = new Set<string>();
  const dirs = [
    ...new Set([
      ...searchPath.split(delimiter).filter(isAbsolute),
      join(home, '.local/bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]),
  ];
  const binaries = Promise.all(
    tools.map(async (name) => ({ name, path: await findBinary(name, dirs, home) }))
  );

  // Only read bounded, regular configuration files. Never expose raw errors or config values.
  async function config(file: string, source: string, userFile = false) {
    try {
      const handle = await open(
        file,
        constants.O_RDONLY | (userFile ? 0 : constants.O_NOFOLLOW) | constants.O_NONBLOCK
      );
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error();
        const buffer = Buffer.alloc(info.size);
        const { bytesRead } = await handle.read(buffer);
        const text = buffer.toString('utf8', 0, bytesRead);
        if (!text.trim()) return {};
        return record(file.endsWith('.toml') ? parse(text) : JSON.parse(text));
      } finally {
        await handle.close();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        warnings.add(source + ' · Could not read ' + basename(file));
      return {};
    }
  }

  function addServers(value: unknown, source: string, cached = false, disabled: unknown = []) {
    for (const [name, settings] of Object.entries(record(value))) {
      if (!validName.test(name) || !settings || typeof settings !== 'object') continue;
      const entry = record(settings);
      const off =
        entry.disabled === true ||
        entry.enabled === false ||
        (Array.isArray(disabled) && disabled.includes(name));
      servers.set(source + '/' + name, {
        name,
        source,
        transport: entry.command
          ? 'Local'
          : entry.url || entry.httpUrl || entry.serverUrl
            ? 'Remote'
            : 'Unknown',
        status: off ? 'Disabled' : cached ? 'Cached' : 'Configured',
      });
    }
  }

  async function scanSkills(root: string, source: string, cached = false, userSkills = false) {
    for (const name of await folders(root, userSkills)) {
      if (!validName.test(name)) continue;
      const file = await (userSkills ? stat : lstat)(join(root, name, 'SKILL.md')).catch(
        () => null
      );
      if (file?.isFile() && !(cached && skills.has(source + '/' + name)))
        skills.set(source + '/' + name, { name, source, status: cached ? 'Cached' : 'Installed' });
    }
  }

  async function scanPlugins(root: string, agent: string, plugins: Record<string, unknown>) {
    for (const vendor of await folders(root)) {
      for (const plugin of await folders(join(root, vendor))) {
        if (!validName.test(plugin)) continue;
        const source = agent + ' · ' + plugin;
        const dir = join(root, vendor, plugin);
        const setting = plugins[plugin + '@' + vendor];
        const enabled = setting === true || record(setting).enabled === true;
        const versions = await folders(dir);
        // A cache with multiple versions cannot tell us which release is active.
        const cached = !enabled || versions.length !== 1;
        for (const version of versions) {
          const location = join(dir, version);
          await scanSkills(join(location, 'skills'), source, cached);
          const mcp = await config(join(location, '.mcp.json'), source);
          addServers(mcp.mcpServers ?? mcp, source, cached);
        }
      }
    }
  }

  const claude = await config(join(home, '.claude.json'), 'Claude', true);
  addServers(claude.mcpServers, 'Claude', false, claude.disabledMcpServers);
  const roots = [
    ['.claude', 'Claude'],
    ['.codex', 'Codex'],
    ['.agents', 'Shared'],
    ['.gemini', 'Gemini'],
    ['.gemini/antigravity', 'Antigravity'],
  ] as const;
  async function scanRoot(root: string, project?: string) {
    for (const [folder, agent] of roots) {
      const dir = join(root, folder);
      const source = project ? agent + ' · ' + project : agent;
      if (project) {
        if (
          agent === 'Antigravity' &&
          !(await lstat(join(root, '.gemini')).catch(() => null))?.isDirectory()
        )
          continue;
        if (!(await lstat(dir).catch(() => null))?.isDirectory()) continue;
      }
      const skillsDir = join(dir, 'skills');
      if (!project || (await lstat(skillsDir).catch(() => null))?.isDirectory())
        await scanSkills(skillsDir, source, false, !project);
      if (agent === 'Codex') {
        const codex = await config(join(dir, 'config.toml'), source, !project);
        addServers(codex.mcp_servers, source);
        if (!project) await scanPlugins(join(dir, 'plugins/cache'), agent, record(codex.plugins));
      } else if (agent === 'Gemini' || agent === 'Antigravity' || agent === 'Claude') {
        const file = agent === 'Antigravity' ? 'mcp_config.json' : 'settings.json';
        const settings = await config(join(dir, file), source, !project);
        addServers(settings.mcpServers, source, false, settings.disabledMcpServers);
        if (!project && agent === 'Claude')
          await scanPlugins(join(dir, 'plugins/cache'), agent, record(settings.enabledPlugins));
      }
    }
    if (project) {
      const local = record(record(claude.projects)[root]);
      addServers(local.mcpServers, 'Claude · ' + project, false, local.disabledMcpServers);
      const mcp = await config(join(root, '.mcp.json'), project);
      addServers(mcp.mcpServers, project, false, local.disabledMcpServers);
    }
  }
  await scanRoot(home);
  await scanSkills(join(home, '.codex/skills/.system'), 'Codex · System');
  const synced = join(home, '.claude/skills/synced');
  for (const id of await folders(synced)) await scanSkills(join(synced, id), 'Claude · Synced');
  for (const p of projects) {
    for (const repo of p.repos) {
      if (isAbsolute(repo))
        await scanRoot(repo, p.repos.length > 1 ? p.name + ' · ' + basename(repo) : p.name);
    }
  }
  const order = (a: { name: string; status: string }, b: { name: string; status: string }) =>
    ['Installed', 'Configured', 'Disabled', 'Cached'].indexOf(a.status) -
      ['Installed', 'Configured', 'Disabled', 'Cached'].indexOf(b.status) ||
    a.name.localeCompare(b.name);
  return {
    skills: [...skills.values()].sort(order),
    servers: [...servers.values()].sort(order),
    tools: await binaries,
    warnings: [...warnings],
  };
}
