import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import type {
  Project,
  ProjectMcpChange,
  ProjectMcpReport,
  ProjectMcpServer,
  SoloSession,
} from '@rodeo/protocol';
import type { RodeoDb } from './database.js';
import { digest, conflict } from '../services/libraryFiles.js';

// An endpoint is always a fixed path on the execution host. No free-form URL,
// executable, headers, environment or auth material can enter a launch override.
const endpoint = z
  .object({
    provider: z.enum(['codex', 'claude']),
    port: z.number().int().min(1024).max(65535),
  })
  .strict();
export const mcpChange = z.union([
  z.object({ add: endpoint }).strict(),
  z.object({ remove: z.string().uuid() }).strict(),
]);
const server = endpoint.extend({ id: z.string().uuid() }).strict();

function sameDirectory(left: string, right: string) {
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return false;
  }
}

function scope(project: Project) {
  return digest([project.id, project.createdAt, [...project.repos].sort()]);
}

export class ProjectMcp {
  private running = new Map<string, { projectId: string; title: string; servers: ProjectMcpServer[] }>();
  constructor(private host: RodeoDb) {
    host.db.exec(`CREATE TABLE IF NOT EXISTS project_mcp (
      project_id TEXT NOT NULL, scope TEXT NOT NULL, id TEXT PRIMARY KEY, provider TEXT NOT NULL, port INTEGER NOT NULL,
      UNIQUE(scope,provider,port)
    );
    CREATE TRIGGER IF NOT EXISTS project_mcp_cleanup AFTER DELETE ON projects
    BEGIN DELETE FROM project_mcp WHERE project_id=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS project_mcp_retarget AFTER UPDATE OF repos_json ON projects
    WHEN NEW.repos_json IS NOT OLD.repos_json
    BEGIN DELETE FROM project_mcp WHERE project_id=OLD.id; END;`);
  }

  private list(key: string) {
    return this.host.db
      .prepare('SELECT id,provider,port FROM project_mcp WHERE scope=? ORDER BY rowid')
      .all(key)
      .map((row) => server.parse(row));
  }

  report(projectId: string): ProjectMcpReport {
    const project = this.host.getProject(projectId);
    if (!project) conflict('Project unavailable.');
    const key = scope(project);
    const servers = this.list(key);
    const running = [...this.running].flatMap(([sessionId, turn]) =>
      turn.projectId === projectId
        ? turn.servers.map((item) => ({ ...item, sessionId, title: turn.title }))
        : []
    );
    return { project: project.name, revision: digest([key, servers]), servers, running };
  }

  change(projectId: string, revision: string, change: ProjectMcpChange) {
    const project = this.host.getProject(projectId);
    if (!project) conflict('Project unavailable.');
    const key = scope(project);
    const current = this.report(projectId);
    if (current.revision !== revision)
      conflict('Project or MCP assignments changed. Refresh and review again.');
    if ('add' in change) {
      const { provider, port } = endpoint.parse(change.add);
      if (current.servers.length >= 16) conflict('Remove an assignment before adding another.');
      if (current.servers.some((s) => s.provider === provider && s.port === port))
        conflict('Already assigned to this agent.');
      this.host.db
        .prepare('INSERT INTO project_mcp(project_id,scope,id,provider,port) VALUES(?,?,?,?,?)')
        .run(projectId, key, randomUUID(), provider, port);
    } else {
      if (
        !this.host.db.prepare('DELETE FROM project_mcp WHERE scope=? AND id=?').run(key, change.remove)
          .changes
      )
        conflict();
    }
    return this.report(projectId);
  }

  // Resolve at spawn, including resumed turns. A transcript's cwd or a client
  // supplied project ID alone never establishes the project for tool access.
  begin(solo: SoloSession, cwd: string): ProjectMcpServer[] {
    if (solo.origin !== 'rodeo' || solo.isInternalSubrun || !['claude', 'codex'].includes(solo.provider))
      return [];
    const run = this.host.getRun(solo.id);
    if (
      !run ||
      run.origin !== 'quick_launch' ||
      run.sessionKind !== 'solo' ||
      run.sessionId !== solo.id ||
      run.routineId ||
      run.goalId ||
      run.provider !== solo.provider ||
      run.worktreePath !== solo.worktreePath ||
      (run.worktreePath || run.repoPath) !== cwd ||
      solo.cwd !== cwd
    )
      return [];
    const project = this.host.getProject(run.projectId);
    if (!project || !project.repos.some((repo) => sameDirectory(repo, run.repoPath))) return [];
    const key = scope(project);
    const servers = this.list(key).filter((s) => s.provider === solo.provider);
    if (!servers.length) return [];
    if (run.worktreePath) {
      const tree = this.host.worktrees.get(cwd);
      if (
        !tree ||
        tree.projectId !== run.projectId ||
        tree.repoPath !== run.repoPath ||
        tree.sessionId !== solo.id ||
        tree.pipelineId
      )
        return [];
    }
    if (!fs.lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return [];
    this.running.set(solo.id, { projectId: project.id, title: solo.title, servers });
    return servers;
  }

  finish(sessionId: string) {
    this.running.delete(sessionId);
  }
}

// Keep generated identifiers separate from native server names. No permission
// flags are added and neither provider's MCP configuration is rewritten.
export function projectMcpArgs(provider: string, entries: ProjectMcpServer[]) {
  if (!entries.length) return [];
  const pairs = entries.map((item) => {
    const { id, port, provider: owner } = server.parse(item);
    if (owner !== provider) throw Error('MCP provider mismatch.');
    return ['rodeo_' + id.replaceAll('-', ''), 'http://127.0.0.1:' + port + '/mcp'] as const;
  });
  if (provider === 'codex')
    return pairs.flatMap(([key, url]) => ['-c', 'mcp_servers.' + key + '.url=' + JSON.stringify(url)]);
  const mcpServers = Object.fromEntries(pairs.map(([key, url]) => [key, { type: 'http', url }]));
  return ['--mcp-config', JSON.stringify({ mcpServers })];
}
