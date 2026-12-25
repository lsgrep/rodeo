import { pathToFileURL } from 'node:url';

const [serverEntry, repoRoot, webDist, hostEntry] = process.argv.slice(2);
const { startFacade } = await import(pathToFileURL(serverEntry).href);
const start = () => startFacade(repoRoot, webDist, pathToFileURL(hostEntry), false, true);

// The CLI and the desktop share the session host over its private socket.
// Each gets its own listener, so quitting the app never stops the CLI.
const listener = await start().catch((error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  process.env.PORT = '0';
  return start();
});
process.send?.(listener);
process.on('disconnect', () => process.exit(0));
