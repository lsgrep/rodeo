// Run the CLI from source: `npm run rodeo -- login`. `start` serves this checkout.
import path from 'node:path';
import { main } from './main.js';

await main(async (quiet) => {
  const { startFacade } = await import('../../server/src/runtime/facade.js');
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  return startFacade(repoRoot, path.join(repoRoot, 'apps/web/dist'), new URL('../../server/src/sessionHost.ts', import.meta.url), quiet);
}, path.resolve(import.meta.dirname, '../../server/apple/setup.sh'));
