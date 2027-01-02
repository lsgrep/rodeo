import { spawnSync } from 'node:child_process';
import { version } from './package.json';

// Match the release directory used by publish-site.sh when Git is available.
const revision = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).stdout?.trim();
export const webBuild = {
  version,
  revision,
  builtAt: new Date().toISOString(),
};
