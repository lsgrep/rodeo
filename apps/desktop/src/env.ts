import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Parse NUL-delimited `env -0` output into a key-value map.
 */
export function parseNullSeparatedEnv(output: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of output.split('\0')) {
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    result[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return result;
}

/**
 * GUI apps on macOS/Linux don't inherit the user's login shell PATH or env vars.
 * Resolve them once at startup so spawned agents and pty_bridge.py find tools.
 */
export async function hydrateShellEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<NodeJS.ProcessEnv> {
  if (platform === 'win32') return { ...baseEnv };

  const shell = baseEnv.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  try {
    const { stdout } = await execFileAsync(shell, ['-ilc', 'env -0'], {
      timeout: 5_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...baseEnv, DISABLE_AUTO_UPDATE: 'true' },
    });
    const parsed = parseNullSeparatedEnv(stdout);
    if (Object.keys(parsed).length === 0) return { ...baseEnv };
    return { ...baseEnv, ...parsed };
  } catch {
    return { ...baseEnv };
  }
}
