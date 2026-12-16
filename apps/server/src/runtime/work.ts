import type { FastifyInstance } from 'fastify';
import type { SystemLog } from '../db/systemLog.js';

// A request may outlive its TCP connection. A background task may outlive the
// request that dispatched it. Track their promises through final persistence.
let pending = 0;

export function keepAlive<T>(work: Promise<T>): Promise<T> {
  pending++;
  return work.finally(() => { pending--; });
}

export function hasPendingWork() {
  return pending > 0;
}

// A rejected fire-and-forget task must not bring down unrelated sessions.
export function runInBackground(log: SystemLog, task: string, work: Promise<unknown>) {
  void keepAlive(work).catch(() => log.record('Server', task + ' failed', 'error'));
}

export function trackHandlers(app: FastifyInstance) {
  app.addHook('onRoute', route => {
    if (!route.url.startsWith('/api/')) return;
    const handler = route.handler;
    route.handler = function (req, reply) {
      const result = handler.call(this, req, reply);
      return result instanceof Promise ? keepAlive(result) : result;
    };
  });
}
