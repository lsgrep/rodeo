#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';

const [command, ...args] = process.argv.slice(2);
if (command === 'start' && !args.length) {
  // A one-off npx invocation should not edit the user's agent profiles.
  process.env.RODEO_AUTO_TRUST = process.env.RODEO_AUTO_TRUST === '1' ? '1' : '0';
  try {
    if (Number(process.versions.node.split('.')[0]) < 24) {
      throw new Error('Rodeo requires Node.js 24 or newer with SQLite FTS5. Detected ' + process.version + '.');
    }
    const { startFacade } = await import('./server.js');
    await startFacade(process.cwd(), path.join(import.meta.dirname, 'web'), new URL('./core.js', import.meta.url));
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.error('Port ' + error.port + ' is in use. Set PORT to a free port or use PORT=0 to pick one automatically.');
    } else if (/no such module: fts5/i.test(error.message)) {
      console.error('This Node.js build lacks SQLite FTS5. Install the official Node.js 24 distribution.');
    } else {
      console.error('[Rodeo Server] Fatal startup error:', error.message);
    }
    process.exit(1);
  }
} else if (!args.length && (command === '--version' || command === '-v')) {
  console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version);
} else {
  const help = !args.length && (!command || command === '--help' || command === '-h');
  const print = help ? console.log : console.error;
  print('Usage: rodeo start\nStarts Rodeo in the current folder at http://127.0.0.1:4310/arena (override with PORT).');
  if (!help) process.exitCode = 1;
}
