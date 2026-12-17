import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// Bundling removes the dependency directories that normally carry these notices.
export async function thirdPartyNotices() {
  const notices = ['Third-party software in Rodeo\nFont licenses are in web/fonts/.'];
  async function collect(directory, label) {
    const names = await readdir(directory);
    for (const name of names.sort()) {
      if (/^(licen[sc]e|copying|notice|copyright)(\.(txt|md))?$/i.test(name)) {
        notices.push(label + '\n' + (await readFile(join(directory, name), 'utf8')).trim());
      }
    }
  }

  // Include runtime dependencies even when the bundler only inlines part of one.
  const { packages } = JSON.parse(await readFile('package-lock.json', 'utf8'));
  for (const [directory, pkg] of Object.entries(packages)) {
    if (pkg.dev || pkg.link || !directory.includes('node_modules/')) continue;
    const name = directory.split('node_modules/').at(-1);
    try {
      await collect(directory, name + ' ' + pkg.version);
    } catch (error) {
      if (!pkg.optional || error.code !== 'ENOENT') throw error;
    }
  }

  const go = (...args) => execFileSync('go', args, { cwd: 'mesh', encoding: 'utf8' }).trim();
  await collect(go('env', 'GOROOT'), 'Go');
  const modules = go('list', '-deps', '-f', '{{if .Module}}{{if not .Module.Main}}{{.Module.Path}} {{.Module.Version}}\t{{.Module.Dir}}{{end}}{{end}}', './cmd/rodeo-mesh');
  for (const entry of new Set(modules.split('\n').filter(Boolean))) {
    const [label, directory] = entry.split('\t');
    await collect(directory, label);
  }
  return notices.join('\n\n---\n\n') + '\n';
}
