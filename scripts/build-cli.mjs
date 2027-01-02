import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { thirdPartyNotices } from './notices.mjs';

const out = 'dist/cli';
const server = JSON.parse(await readFile('apps/server/package.json', 'utf8'));
const cli = JSON.parse(await readFile('apps/cli/package.json', 'utf8'));
const dependencies = { ...server.dependencies };
delete dependencies['@rodeo/protocol'];
// Semantic memory matching needs about 450 MB and a model download. Without it, recall matches words.
const external = Object.keys(dependencies);
delete dependencies['@huggingface/transformers'];

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: {
    server: 'apps/server/src/runtime/facade.ts',
    sessionHost: 'apps/server/src/sessionHost.ts',
    cli: 'apps/cli/src/main.ts',
  },
  outdir: out,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  alias: {
    '@rodeo/protocol/pro': resolve('packages/protocol/src/pro.ts'),
    '@rodeo/protocol': resolve('packages/protocol/src/index.ts'),
  },
  external,
});

// The bundled PTY and Apple launchers resolve helpers relative to import.meta.url.
await copyFile('apps/server/src/pty/pty_bridge.py', out + '/pty_bridge.py');
for (const file of await readdir('apps/server/src/apple')) {
  if (file.endsWith('.cjs')) await copyFile('apps/server/src/apple/' + file, out + '/' + file);
}
await cp('apps/web/dist', out + '/web', { recursive: true });
await mkdir(out + '/apple');
for (const file of ['Dockerfile', 'setup.sh']) {
  await copyFile('apps/server/apple/' + file, out + '/apple/' + file);
}

// One tarball serves both architectures on macOS, Linux, and Windows.
const os = ['darwin', 'linux', 'win32'];
const cpu = ['arm64', 'x64'];
for (const platform of os) {
  const goos = platform === 'win32' ? 'windows' : platform;
  const binName = platform === 'win32' ? 'rodeo-mesh.exe' : 'rodeo-mesh';
  for (const arch of cpu) {
    const binary = resolve(out, 'mesh', platform + '-' + arch, binName);
    execFileSync('go', ['build', '-buildvcs=false', '-trimpath', '-ldflags=-s -w', '-o', binary, './cmd/rodeo-mesh'], {
      cwd: 'mesh', stdio: 'inherit',
      env: { ...process.env, GOOS: goos, GOARCH: arch === 'x64' ? 'amd64' : arch, CGO_ENABLED: '0' },
    });
  }
}

await copyFile('scripts/rodeo.mjs', out + '/rodeo.mjs');
await copyFile('LICENSE', out + '/LICENSE');
await writeFile(out + '/THIRD_PARTY_NOTICES.txt', await thirdPartyNotices());
const repo = 'https://github.com/lsgrep/rodeo';
const readme = await readFile('README.md', 'utf8');
const source = repo + '/tree/v' + cli.version;
await writeFile(out + '/README.md', readme
  .replace('# Rodeo\n', `# Rodeo\n\n[Source code for v${cli.version}](${source})\n`)
  .replace(/\]\((docs\/|LICENSE)/g, '](' + repo + '/blob/v' + cli.version + '/$1'));
const manifest = {
  name: 'rdo.run',
  version: cli.version,
  license: cli.license,
  description: 'Run Claude Code, Codex and Antigravity locally with Rodeo Goals, investigations and pipelines',
  homepage: 'https://rdo.run/',
  repository: { type: 'git', url: 'git+' + repo + '.git' },
  bugs: { url: repo + '/issues' },
  publishConfig: { access: 'public' },
  files: ['THIRD_PARTY_NOTICES.txt', 'rodeo.mjs', 'cli.js', 'server.js', 'sessionHost.js', 'pty_bridge.py', '*.cjs', 'apple', 'mesh', 'web'],
  type: 'module',
  bin: { rodeo: 'rodeo.mjs' },
  engines: { node: '>=24' },
  os, cpu,
  dependencies,
};
await writeFile(out + '/package.json', JSON.stringify(manifest, null, 2) + '\n');
