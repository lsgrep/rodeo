import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

let cache: { dir: string; expires: number; limits: Map<string, number> } | undefined;

// Claude Code keeps per-account catalogs. Read only exact model IDs and input
// limits, and skip conflicting entries instead of picking an arbitrary account.
export function claudeModelLimit(model: string): number | undefined {
  const dir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'cache/model-catalog');
  const now = Date.now();
  if (!cache || cache.dir !== dir || cache.expires <= now) {
    const limits = new Map<string, number>();
    cache = { dir, limits, expires: now + 60_000 };
    let files: string[];
    try {
      files = readdirSync(dir).filter(name => name.endsWith('-cc.json'));
    } catch {
      return;
    }
    for (const name of files) {
      try {
        const file = join(dir, name);
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 512 * 1024) continue;
        const { catalog } = JSON.parse(readFileSync(file, 'utf8'));
        if (catalog?.surface !== 'cc' || !Array.isArray(catalog.config?.models)) continue;
        for (const entry of catalog.config.models) {
          const limit = entry?.runtime?.max_input_tokens;
          if (typeof entry?.id !== 'string' || !Number.isSafeInteger(limit) || limit <= 0) continue;
          const previous = limits.get(entry.id);
          limits.set(entry.id, previous === undefined || previous === limit ? limit : 0);
        }
      } catch {
        // A partial or missing catalog must not prevent reading the prompt.
      }
    }
  }
  return cache.limits.get(model);
}
