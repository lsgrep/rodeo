import { createSessionHost } from './index.js';
import { runHost } from './runtime/host.js';

runHost(createSessionHost).catch(error => {
  if (!process.connected) process.exit(1);
  process.send!({ error: String(error) }, () => process.exit(1));
});
