import { execFileSync } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist');
const assetsDir = path.join(root, 'assets');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await mkdir(assetsDir, { recursive: true });

if (process.platform === 'darwin') {
  execFileSync('swift', [
    path.join(root, 'scripts/icons.swift'),
    path.resolve(root, '../web/public/rodeo.svg'),
    assetsDir,
  ], { stdio: 'inherit' });
}

await Promise.all([
  build({
    entryPoints: {
      main: path.join(root, 'src/main.ts'),
      'backend-runner': path.join(root, 'src/backend-runner.ts'),
    },
    outdir: out,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    external: ['electron'],
  }),
  build({
    entryPoints: [path.join(root, 'src/preload.ts')],
    outfile: path.join(out, 'preload.cjs'),
    define: { SOURCE_REF: JSON.stringify(process.env.GITHUB_SHA || 'main') },
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
  }),
]);
