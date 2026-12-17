import path from 'node:path';
import { startFacade } from './runtime/facade.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
startFacade(repoRoot, path.join(repoRoot, 'apps/web/dist'), new URL('./sessionHost.ts', import.meta.url)).catch((err) => {
  console.error('[Rodeo Server] Fatal startup error:', err);
  process.exit(1);
});
