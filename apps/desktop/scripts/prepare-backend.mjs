import { execFileSync } from 'node:child_process';
import { copyFile, cp, rm } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const cli = path.join(root, 'dist/cli');
const backend = path.join(root, 'dist/desktop-backend');
const targetPlatform = process.env.RODEO_TARGET_PLATFORM || process.platform;
const targetArch = process.env.RODEO_TARGET_ARCH || process.arch;
const targetMesh = `${targetPlatform}-${targetArch}`;

// Keep the CLI package pristine. Only the target platform's mesh binary belongs in the desktop app.
await rm(backend, { recursive: true, force: true });
await cp(cli, backend, {
  recursive: true,
  filter(source) {
    const [entry, arch] = path.relative(cli, source).split(path.sep);
    return entry !== 'node_modules' && (entry !== 'mesh' || !arch || arch === targetMesh);
  },
});

// Reuse the versions and tarballs from npm ci, pruning the other workspaces.
const lock = path.join(backend, 'package-lock.json');
await copyFile(path.join(root, 'package-lock.json'), lock);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npm, ['install', '--offline', '--omit=dev', '--ignore-scripts', '--workspaces=false', '--no-audit', '--no-fund'], {
  cwd: backend,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
await rm(lock);
