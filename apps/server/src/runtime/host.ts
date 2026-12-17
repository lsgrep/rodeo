import { meshSockets } from './access.js';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { sessionPaths } from './paths.js';
import type { createSessionHost } from '../index.js';

export async function runHost(create: typeof createSessionHost) {
  const paths = sessionPaths();
  // Keep a process-scoped lock separate from rodeo.db. The OS releases it
  // after a crash. Only the winner may clean up sockets or reconcile sessions.
  const lock = new DatabaseSync(paths.lock);
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 5) throw error; // SQLITE_BUSY
    lock.close();
    process.send?.({ busy: true });
    return;
  }
  rmSync(paths.control, { force: true });
  rmSync(paths.api, { force: true });
  const [, , repoRoot, webDist] = process.argv;
  const host = await create(repoRoot, webDist);
  await host.app.listen({ path: paths.api });

  rmSync(paths.mesh, { force: true });
  const mesh = createServer(socket => {
    meshSockets.add(socket);
    host.app.server.emit('connection', socket);
  });
  mesh.listen(paths.mesh);
  await once(mesh, 'listening');

  let listeners = 0;
  let timer: NodeJS.Timeout;
  const control = createServer(socket => {
    clearTimeout(timer);
    listeners++;
    socket.on('error', () => socket.destroy());
    socket.write(JSON.stringify({ authenticated: true, repoRoot, pid: process.pid }) + '\n');
    socket.on('close', () => {
      if (--listeners === 0) timer = setTimeout(retireWhenIdle, 250);
    });
  });
  async function retireWhenIdle() {
    if (listeners) return;
    if (host.busy()) {
      timer = setTimeout(retireWhenIdle, 1000);
      return;
    }
    mesh.close();
    control.close();
    await host.close();
    lock.close();
    process.exit(0);
  }
  control.listen(paths.control);
  await once(control, 'listening');
  // Also handle a launcher disappearing during cold startup.
  timer = setTimeout(retireWhenIdle, 5000);
  if (process.connected) process.send?.({ ready: true });
}
