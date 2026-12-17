import { registerGoals } from './goals/index.js';
import { createSessionHost } from './index.js';
import { runHost } from './runtime/host.js';

runHost((repoRoot, webDist) => createSessionHost(repoRoot, webDist, registerGoals)).catch(error => {
  if (!process.connected) process.exit(1);
  process.send!({ error: String(error) }, () => process.exit(1));
});
