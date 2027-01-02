import { createHash } from 'node:crypto';
import { workspaceRoot } from '../services/workspaceAccess.js';
import type { AcpAgent, AcpConfig, AcpId, ServerWsMessage } from '@rodeo/protocol';
import { acpUnavailable, agentName } from '@rodeo/protocol';
import type { RodeoDb } from './database.js';

export class AcpAgents {
  private pending = new Map<string, (allow: boolean) => void>();

  constructor(private db: RodeoDb) {
    // Executables and opaque session IDs are local to this host. Keep them
    // out of system versions, transferred definitions and native CLI discovery.
    db.db.exec(`
      CREATE TABLE IF NOT EXISTS acp_agents (id TEXT PRIMARY KEY, config TEXT NOT NULL, info TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS acp_sessions (
        target TEXT PRIMARY KEY, binding TEXT NOT NULL, session TEXT, supervised INTEGER NOT NULL, readonly INTEGER NOT NULL
      );
      UPDATE approvals SET status='denied' WHERE provider LIKE 'acp-%' AND status='pending';
    `);
  }

  list(): AcpAgent[] {
    return this.db.db
      .prepare('SELECT info FROM acp_agents ORDER BY id')
      .all()
      .map((row) => JSON.parse(String(row.info)));
  }

  configs(): AcpConfig[] {
    return this.db.db
      .prepare('SELECT config FROM acp_agents ORDER BY id')
      .all()
      .map((row) => JSON.parse(String(row.config)));
  }

  save(config: AcpConfig, info: AcpAgent) {
    this.db.db
      .prepare('INSERT OR REPLACE INTO acp_agents VALUES (?, ?, ?)')
      .run(config.id, JSON.stringify(config), JSON.stringify(info));
  }

  remove(id: AcpId) {
    this.db.db.prepare('DELETE FROM acp_agents WHERE id=?').run(id);
  }

  check(id: AcpId, images: boolean) {
    const reason = acpUnavailable(
      this.list().find((a) => a.id === id),
      images
    );
    if (reason) throw Object.assign(new Error(reason), { statusCode: 400 });
  }

  turn(
    id: AcpId,
    target: string,
    cwd: string,
    broadcast: (msg: ServerWsMessage) => void,
    supervised = false,
    readonly = false
  ) {
    const row = this.db.db.prepare('SELECT config FROM acp_agents WHERE id=?').get(id);
    if (!row) throw Error('Connect ' + agentName(id) + ' in System → Overview.');
    const config: AcpConfig = JSON.parse(String(row.config));
    const root = workspaceRoot(this.db, cwd, true);
    if (!root) throw Error('Choose an available project repository or Rodeo worktree.');
    // Session IDs are opaque and only meaningful for the original command and workspace.
    const binding = createHash('sha256')
      .update(JSON.stringify([id, config.command, config.args, root]))
      .digest('hex');
    const previous = this.db.db.prepare('SELECT * FROM acp_sessions WHERE target=?').get(target);
    const sessionId =
      previous?.binding === binding && previous.session ? String(previous.session) : undefined;
    // A follow-up must never silently elevate permissions.
    supervised ||= !!previous?.supervised || config.autonomyMode === 'supervised';
    readonly ||= !!previous?.readonly;
    const saveSession = (session?: string) => {
      this.db.db
        .prepare('INSERT OR REPLACE INTO acp_sessions VALUES (?, ?, ?, ?, ?)')
        .run(target, binding, session ?? null, Number(supervised), Number(readonly));
    };
    saveSession(sessionId);
    return {
      config,
      supervised,
      readonly,
      saveSession,
      sessionId,
      ask: (description: string, signal: AbortSignal) =>
        new Promise<boolean>((resolve) => {
          if (signal.aborted) return resolve(false);
          const approval = this.db.createApproval({
            targetId: target,
            targetType: 'solo',
            provider: id,
            agentLabel: agentName(id),
            title: 'Allow once',
            command: description,
            cwd,
          });
          const cancel = () => finish(false);
          const finish = (allow: boolean) => {
            signal.removeEventListener('abort', cancel);
            this.pending.delete(approval.id);
            this.db.resolveApproval(approval.id, allow ? 'approved' : 'denied');
            resolve(allow);
            broadcast({ type: 'state.updated' });
          };
          this.pending.set(approval.id, finish);
          signal.addEventListener('abort', cancel, { once: true });
          broadcast({ type: 'state.updated' });
        }),
    };
  }

  resolve(id: string, allow: boolean) {
    const finish = this.pending.get(id);
    if (!finish) throw Object.assign(Error('This ACP request has expired.'), { statusCode: 409 });
    finish(allow);
    return allow ? 'Allowed once' : 'Denied';
  }
}
