import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import type { LibraryItem } from '@rodeo/protocol';

const safe = /^[\p{L}\p{N}_. -]{1,100}$/u;
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Only inspect metadata. Never run a provider, resolve environment variables or test a connection.
export async function inspectLibrary(home: string, checkout?: string) {
  const items: LibraryItem[] = [];
  const warnings = new Set<string>();
  const end = Date.now() + 3500;
  for (const scope of ['Checkout', 'Host'] as const) {
    const root = scope === 'Host' ? home : checkout;
    if (!root) continue;
    const warn = (source: string) => warnings.add(scope + ' · ' + source);
    async function inspect<T>(source: string, read: (path: string) => Promise<T>) {
      if (items.length >= 600) {
        warn('Result limit reached');
        return;
      }
      if (Date.now() > end) {
        warn('Scan timed out');
        return;
      }
      try {
        let path = root!;
        for (const part of source.split('/')) {
          path = join(path, part);
          if ((await lstat(path)).isSymbolicLink()) throw Error();
        }
        return await read(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warn(source);
      }
    }
    async function file(source: string) {
      return inspect(source, async (path) => {
        const info = await lstat(path);
        if (!info.isFile() || info.nlink !== 1) throw Error();
        return true;
      });
    }
    async function folders(source: string, limit = 100) {
      return (
        (await inspect(source, async (path) => {
          const names: string[] = [];
          let count = 0;
          for await (const entry of await opendir(path)) {
            if (++count > limit || Date.now() > end) {
              warn(source);
              break;
            }
            if (entry.isSymbolicLink()) warn(source);
            if (entry.isDirectory() && safe.test(entry.name) && !entry.name.startsWith('.'))
              names.push(entry.name);
          }
          return names;
        })) ?? []
      );
    }
    for (const agent of ['Claude Code', 'Codex'] as const) {
      const claude = agent === 'Claude Code';
      const dir = claude ? '.claude' : '.codex';
      const instructions = claude
        ? ['.claude/CLAUDE.md', ...(scope === 'Checkout' ? ['CLAUDE.md', 'CLAUDE.local.md'] : [])]
        : ['AGENTS.md', 'AGENTS.override.md'].map((name) =>
            scope === 'Host' ? dir + '/' + name : name
          );
      for (const source of instructions)
        if (await file(source))
          items.push({
            kind: 'Instructions',
            agent,
            scope,
            name: source.split('/').pop()!,
            source,
            status: 'Found',
          });
      async function skills(folder: string, cached = false) {
        for (const name of await folders(folder)) {
          const source = folder + '/' + name + '/SKILL.md';
          if (await file(source))
            items.push({
              kind: 'Skills',
              agent,
              scope,
              name,
              source,
              status: cached ? 'Cached' : 'Found',
            });
        }
      }
      await skills(dir + '/skills');
      if (!claude) {
        await skills('.agents/skills');
        if (scope === 'Host') await skills('.codex/skills/.system');
      }
      if (scope === 'Host') {
        const cache = dir + '/plugins/cache';
        for (const vendor of await folders(cache, 20)) {
          const vendorPath = cache + '/' + vendor;
          for (const plugin of await folders(vendorPath, 40)) {
            const pluginPath = vendorPath + '/' + plugin;
            for (const version of await folders(pluginPath, 6)) {
              await skills(pluginPath + '/' + version + '/skills', true);
            }
          }
        }
      }
      const configs = claude
        ? scope === 'Host'
          ? ['.claude.json', '.claude/settings.json']
          : ['.mcp.json', '.claude/settings.json', '.claude/settings.local.json']
        : ['.codex/config.toml'];
      for (const source of configs)
        await inspect(source, async (path) => {
          const handle = await open(
            path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
          );
          try {
            const info = await handle.stat();
            if (!info.isFile() || info.nlink !== 1 || info.size > 4194304) throw Error();
            const data = Buffer.alloc(info.size);
            if ((await handle.read(data)).bytesRead !== data.length) throw Error();
            const config: unknown = claude ? JSON.parse(data.toString()) : parse(data.toString());
            if (!object(config)) throw Error();
            function collect(settings: Record<string, unknown>, location: LibraryItem['scope']) {
              const servers = settings[claude ? 'mcpServers' : 'mcp_servers'];
              if (servers === undefined) return;
              if (!object(servers)) throw Error();
              for (const [name, entry] of Object.entries(servers)) {
                if (!safe.test(name) || !object(entry)) {
                  warn(source);
                  continue;
                }
                const disabled =
                  entry.disabled === true ||
                  entry.enabled === false ||
                  (Array.isArray(settings.disabledMcpServers) &&
                    settings.disabledMcpServers.includes(name));
                const configured = [entry.command, entry.url].some(
                  (v) => typeof v === 'string' && v.trim()
                );
                items.push({
                  kind: 'MCP servers',
                  scope: location,
                  agent,
                  name,
                  source,
                  status: disabled ? 'Disabled' : configured ? 'Configured' : 'Unknown',
                });
                if (items.length >= 500) {
                  warn(source);
                  break;
                }
              }
            }
            collect(config, scope);
            if (source === '.claude.json' && checkout && object(config.projects)) {
              const local = config.projects[checkout];
              if (object(local)) {
                collect(local, 'Checkout');
                const disabled = local.disabledMcpServers;
                if (Array.isArray(disabled)) {
                  for (const item of items)
                    if (item.source === '.mcp.json' && disabled.includes(item.name))
                      item.status = 'Disabled';
                }
              }
            }
          } finally {
            await handle.close();
          }
        });
    }
  }
  return { items, warnings: [...warnings], scannedAt: new Date().toISOString() };
}
