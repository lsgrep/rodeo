#!/usr/bin/env node
import path from 'node:path';

const [command, ...args] = process.argv.slice(2);
if (command === 'start' && !args.length) {
  try {
    const { startFacade } = await import('./server.js');
    await startFacade(process.cwd(), path.join(import.meta.dirname, 'web'), new URL('./core.js', import.meta.url));
  } catch (error) {
    console.error('[Rodeo Server] Fatal startup error:', error);
    process.exit(1);
  }
} else {
  const help = !args.length && (!command || command === '--help' || command === '-h');
  const print = help ? console.log : console.error;
  print('Usage: rodeo start\nStarts Rodeo at http://127.0.0.1:4310 (override with PORT).');
  if (!help) process.exitCode = 1;
}
