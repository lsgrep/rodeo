import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const out = 'dist/cli';
const server = JSON.parse(await readFile('apps/server/package.json', 'utf8'));
const dependencies = { ...server.dependencies };
delete dependencies['@rodeo/protocol'];

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: { server: 'apps/server/src/runtime/facade.ts', core: 'apps/server/src/core.ts' },
  outdir: out,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  alias: { '@rodeo/protocol': resolve('packages/protocol/src/index.ts') },
  external: Object.keys(dependencies),
});

// The bundled PTY and Apple launchers resolve helpers relative to import.meta.url.
await copyFile('apps/server/src/pty/pty_bridge.py', out + '/pty_bridge.py');
for (const file of await readdir('apps/server/src/apple')) {
  if (file.endsWith('.cjs')) await copyFile('apps/server/src/apple/' + file, out + '/' + file);
}
await cp('apps/web/dist', out + '/web', { recursive: true });
await copyFile('scripts/rodeo.mjs', out + '/rodeo.mjs');
const repo = 'https://github.com/lsgrep/rodeo';
const readme = await readFile('README.md', 'utf8');
await writeFile(out + '/README.md', readme.replaceAll('](docs/', '](' + repo + '/blob/main/docs/'));
const manifest = {
  name: 'rdo.run',
  version: server.version,
  description: 'A local dashboard for Claude Code, Codex, and Antigravity',
  homepage: 'https://rdo.run/',
  repository: { type: 'git', url: 'git+' + repo + '.git' },
  bugs: { url: repo + '/issues' },
  publishConfig: { access: 'public' },
  files: ['rodeo.mjs', 'server.js', 'core.js', 'pty_bridge.py', '*.cjs', 'web'],
  type: 'module',
  bin: { rodeo: 'rodeo.mjs' },
  engines: { node: '>=24' },
  os: ['darwin', 'linux'],
  dependencies,
};
await writeFile(out + '/package.json', JSON.stringify(manifest, null, 2) + '\n');
