import { execFileSync } from 'node:child_process';
import { copyFile, cp, rm } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const cli = path.join(root, 'dist/cli');
const backend = path.join(root, 'dist/desktop-backend');

// Keep the npm package pristine. Only the Mac helper belongs in the app.
await rm(backend, { recursive: true, force: true });
await cp(cli, backend, {
  recursive: true,
  filter(source) {
    const [entry, arch] = path.relative(cli, source).split(path.sep);
    return entry !== 'node_modules' && (entry !== 'mesh' || !arch || arch === 'darwin-arm64');
  },
});

// Reuse the versions and tarballs from npm ci, pruning the other workspaces.
const lock = path.join(backend, 'package-lock.json');
await copyFile(path.join(root, 'package-lock.json'), lock);
execFileSync('npm', ['install', '--offline', '--omit=dev', '--ignore-scripts', '--workspaces=false', '--no-audit', '--no-fund'], {
  cwd: backend,
  stdio: 'inherit',
});
await rm(lock);
