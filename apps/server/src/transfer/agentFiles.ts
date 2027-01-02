import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'smol-toml';
import type { ProviderId } from '@rodeo/protocol';

// Keep the same allowlist on both sides. Never unpack arbitrary ZIP paths under HOME.
const settings = {
  claude: {
    file: '.claude/settings.json',
    keys: ['model', 'effortLevel', 'theme', 'language', 'verbose', 'includeCoAuthoredBy',
      'alwaysThinkingEnabled', 'cleanupPeriodDays', 'outputStyle', 'showTurnDuration', 'spinnerTipsEnabled'],
    instructions: '.claude/CLAUDE.md',
    roots: ['.claude/history.jsonl', '.claude/projects'],
    history: /^\.claude\/(?:history|projects\/[\w.-]+\/[\w-]+(?:\/subagents\/agent-[\w-]+)?)\.jsonl$/,
  },
  codex: {
    file: '.codex/config.toml',
    keys: ['model', 'model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity',
      'model_context_window', 'model_auto_compact_token_limit', 'personality', 'service_tier',
      'hide_agent_reasoning', 'show_raw_agent_reasoning', 'check_for_update_on_startup'],
    instructions: '.codex/AGENTS.md',
    roots: ['.codex/history.jsonl', '.codex/session_index.jsonl', '.codex/sessions', '.codex/archived_sessions'],
    history: /^\.codex\/(?:history|session_index|(?:sessions|archived_sessions)\/(?:\d{4}\/\d{2}\/\d{2}\/)?rollout-[\w.:-]+)\.jsonl$/,
  },
  agy: {
    file: '.gemini/antigravity-cli/settings.json',
    keys: ['model', 'theme', 'language', 'title', 'verbosity', 'color', 'notifications'],
    instructions: '.gemini/GEMINI.md',
    roots: ['.gemini/antigravity-cli/history.jsonl', '.gemini/antigravity-cli/brain',
      '.gemini/antigravity-cli/conversations'],
    history: /^\.gemini\/antigravity-cli\/(?:history\.jsonl|brain\/[\w-]+\/\.system_generated\/logs\/transcript(?:_full)?\.jsonl|conversations\/[\w-]+\.(?:db|pb))$/,
  },
};

export function agentFile(name: string) {
  if (name.split('/').some(part => !part || part === '.' || part === '..')) return;
  for (const provider of Object.keys(settings) as ProviderId[]) {
    const agent = settings[provider];
    if (name === agent.file) return { provider, kind: 'settings' } as const;
    if (name === agent.instructions) return { provider, kind: 'instructions' } as const;
    if (agent.history.test(name)) return { provider, kind: 'history' } as const;
  }
}

// Only inert preferences travel. Auth, env, hooks, shell commands, MCP servers,
// permissions and workspace trust must be configured on the destination.
export function portableSettings(provider: ProviderId, text: string, current?: string) {
  const toml = provider === 'codex';
  const decode = (value: string) => {
    const obj = !value.trim() ? {} : toml ? parse(value) : JSON.parse(value);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error('Invalid agent settings.');
    return obj;
  };
  const raw = decode(text);
  const existing = decode(current ?? '');
  const safe: Record<string, string | number | boolean> = {};
  for (const key of settings[provider].keys) {
    if (Object.hasOwn(existing, key)) continue;
    const value = raw[key];
    if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number')
      safe[key] = value;
  }
  if (current !== undefined && !Object.keys(safe).length) return current;
  // Keep comments and all local tables intact. TOML root keys go before any tables.
  if (toml) return stringify(safe) + (current ? '\n' + current : '');
  return JSON.stringify({ ...existing, ...safe }, null, 2) + '\n';
}

export const configLimit = 2 * 1024 * 1024;

export async function inspect(path: string) {
  return lstat(path).catch(error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

export async function checkParents(home: string, name: string) {
  let dir = home;
  for (const part of dirname(name).split('/')) {
    dir = join(dir, part);
    const stat = await inspect(dir);
    if (!stat) break;
    if (!stat.isDirectory()) throw Error('Expected a directory without symbolic links at ' + dir);
  }
}

export async function collectFiles(home: string, providers: ProviderId[], history: boolean) {
  const files: { name: string; size: number; mtime: Date; content?: Buffer }[] = [];
  const skipped: string[] = [];
  async function visit(name: string, depth = 0) {
    const path = join(home, name);
    const stat = await inspect(path);
    if (!stat || stat.isSymbolicLink()) return;
    if (stat.isDirectory() && depth < 4) {
      for (const child of await readdir(path, { withFileTypes: true })) {
        const next = name + '/' + child.name;
        if (child.isDirectory()) {
          if (name.startsWith('.gemini/') && depth && !['.system_generated', 'logs'].includes(child.name)) continue;
          if (name.startsWith('.claude/') && depth === 2 && child.name !== 'subagents') continue;
        } else if (!agentFile(next)) continue;
        await visit(next, depth + 1);
      }
      return;
    }
    const spec = agentFile(name);
    if (!spec || !stat.isFile() || stat.nlink !== 1) return;
    const { size, mtime } = stat;
    if (spec.kind === 'history') {
      if (!history) return;
      if (name.endsWith('.db') && (await inspect(path + '-wal'))?.size) {
        skipped.push(name + ' (in use)');
        return;
      }
      files.push({ name, size, mtime });
      return;
    }
    if (size > configLimit) throw Error('Configuration file too large: ' + name);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const raw = await file.readFile('utf8');
      const content = spec.kind === 'settings' ? portableSettings(spec.provider, raw) : raw;
      files.push({ name, size, mtime, content: Buffer.from(content) });
    } catch {
      throw Error('Could not read settings in ' + name);
    } finally {
      await file.close();
    }
  }
  for (const provider of new Set(providers)) {
    const spec = settings[provider];
    for (const name of [spec.file, spec.instructions, ...(history ? spec.roots : [])]) {
      await checkParents(home, name);
      await visit(name);
    }
  }
  return { files, skipped };
}
