#!/usr/bin/env node
import path from 'node:path';
import { homedir } from 'node:os';

if (Number(process.versions.node.split('.')[0]) < 24) {
  console.error('Rodeo requires Node.js 24 or newer with SQLite FTS5. Detected ' + process.version + '.');
  process.exit(1);
}

// Keep npx workspaces from rdo.run 2.1, including background starts via login.
process.env.RODEO_DATA_DIR ||= path.join(homedir(), '.rodeo-core');
const { main } = await import('./cli.js');

await main(async (quiet) => {
  const { startFacade } = await import('./server.js');
  return startFacade(process.cwd(), path.join(import.meta.dirname, 'web'), new URL('./sessionHost.js', import.meta.url), quiet);
}, path.join(import.meta.dirname, 'apple/setup.sh'));
