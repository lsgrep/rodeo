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
  target: 'node22',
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
const manifest = {
  // Keep local builds private until a public release is approved.
  private: true,
  name: '@rodeo/cli',
  version: server.version,
  description: 'Run the Rodeo agent dashboard locally',
  type: 'module',
  bin: { rodeo: 'rodeo.mjs' },
  engines: { node: '>=22.13.0' },
  dependencies,
};
await writeFile(out + '/package.json', JSON.stringify(manifest, null, 2) + '\n');
