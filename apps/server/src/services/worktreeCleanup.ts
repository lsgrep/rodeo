import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { isTargetProcessActive } from '../adapters/cliRunner.js';
import type { RodeoDb } from '../db/database.js';
import type { ManagedWorktree } from '../db/worktrees.js';
import { scanLiveClaudeProcesses } from '../discovery/liveSessionTelemetry.js';
import type { GitService } from '../git/gitService.js';

export class WorktreeCleanup {
  constructor(
    private db: RodeoDb,
    private git: GitService,
    private busy: (dir: string, session: string, pipeline?: string) => boolean = () => false
  ) {}

  // Include existing runs, but never infer ownership by walking the filesystem.
  // Older Solo records did not store a base branch, so check against the current
  // primary branch and keep the branch ref even after a successful removal.
  candidates(project: string) {
    const trees = new Map(this.db.worktrees.list(project).map(t => [t.worktreePath, t]));
    const rows = this.db.db.prepare(`SELECT session_id, repo_path, worktree_path, branch_name FROM runs
      WHERE project_id=? AND session_kind='solo' AND origin NOT IN ('discovered_cli','problem')
      AND worktree_path IS NOT NULL AND branch_name LIKE 'rodeo/%' AND session_id IS NOT NULL`).all(project);
    for (const row of rows) {
      const dir = String(row.worktree_path);
      if (!trees.has(dir) && fs.existsSync(dir)) trees.set(dir, {
        projectId: project, sessionId: String(row.session_id), repoPath: String(row.repo_path),
        branchName: String(row.branch_name), worktreePath: dir, baseBranch: '',
      });
    }
    for (const pipe of this.db.listPipelines(-1)) {
      if (pipe.projectId !== project) continue;
      for (const task of pipe.stages.flatMap(s => s.tasks)) {
        const dir = task.worktreePath;
        if (dir && !trees.has(dir) && task.sessionId && task.branchName && fs.existsSync(dir)) {
          trees.set(dir, {
            projectId: project, sessionId: task.sessionId, pipelineId: pipe.id, repoPath: pipe.repoPath,
            branchName: task.branchName, worktreePath: dir, baseBranch: pipe.baseBranch,
          });
        }
      }
    }
    return [...trees.values()].filter(tree => tree.setup?.status !== 'removed');
  }

  // Evaluate again on every removal, including automatic pipeline cleanup.
  // All checks through git worktree remove are synchronous with respect to launches.
  activeReason(tree: ManagedWorktree, live = scanLiveClaudeProcesses()) {
    const { worktreePath: dir, pipelineId, sessionId } = tree;
    const usesTree = (cwd: string) => cwd === dir || cwd.startsWith(dir + path.sep);
    if (tree.setup?.status === 'running' || this.busy(dir, sessionId, pipelineId) ||
        isTargetProcessActive(sessionId) || [...live.values()].some(s => usesTree(s.cwd)))
      return 'Active setup, agent or terminal.';
    const pipe = pipelineId && this.db.getPipeline(pipelineId);
    if (pipe && (!['completed', 'closed'].includes(pipe.status) ||
        pipe.stages.some(s => s.tasks.some(t => t.status === 'running'))))
      return 'Pipeline is active or waiting to resume.';
    const sessions = this.db.db.prepare(`SELECT id, status, lease_mode, native_id FROM solo_sessions
      WHERE worktree_path=? OR cwd=? OR instr(cwd, ?)=1`).all(dir, dir, dir + path.sep);
    for (const s of sessions) {
      if (this.db.soloQueue.has(String(s.id))) return 'Session has queued messages.';
      if (s.lease_mode !== 'idle' || !['completed','closed','ready','merged','error'].includes(String(s.status)) ||
          live.has(String(s.native_id)) || isTargetProcessActive(String(s.id)) || this.busy(dir, String(s.id), pipelineId))
        return 'Active or unfinished session.';
    }
    if (this.db.db.prepare(`SELECT 1 FROM runs WHERE (worktree_path=? OR repo_path=? OR instr(repo_path, ?)=1)
      AND status NOT IN ('completed','closed','ready','merged','error')`).get(dir, dir, dir + path.sep))
      return 'Active or unfinished run.';
    if (this.db.db.prepare(`SELECT 1 FROM approvals WHERE status='pending' AND (cwd=? OR instr(cwd, ?)=1)`).get(dir, dir + path.sep))
      return 'Waiting for approval.';
    if (this.db.db.prepare("SELECT 1 FROM inbox_entries WHERE status='open' AND repo_path=?").get(dir))
      return 'An open Inbox item still uses this worktree.';
    if (this.db.listProjects(false).some(p => [p.primaryRepo, ...p.repos].some(usesTree)))
      return 'Registered as a project checkout.';
  }

  async removeExpired(dir: string, now = Date.now()): Promise<boolean> {
    if (!this.expiredTree(dir, now)) return false;
    // A shell or dev server started outside Rodeo may still be using this checkout.
    if (process.platform === 'darwin') {
      const { stdout } = await promisify(execFile)('/usr/sbin/lsof', ['-nP', '-d', 'cwd', '-Fn0'], {
        timeout: 5000, maxBuffer: 4 * 1024 * 1024,
      });
      const cwd = 'n' + fs.realpathSync(dir);
      if (stdout.split('\0').some(field => field === cwd || field.startsWith(cwd + path.sep))) return false;
    }
    // Recheck ownership, policy and activity synchronously after the process scan.
    const tree = this.expiredTree(dir, now);
    return !!tree && !this.remove(tree);
  }

  private expiredTree(dir: string, now: number) {
    const tree = this.db.worktrees.get(dir);
    if (!tree || tree.worktreePath !== dir || tree.pipelineId || !tree.baseBranch ||
        (tree.setup && tree.setup.status !== 'ready')) return;
    const days = this.db.worktrees.retention(tree.projectId);
    if (!days) return;
    const cutoff = now - days * 86_400_000;
    const project = this.db.listProjects(false).find(p => p.id === tree.projectId);
    if (!project || ![project.primaryRepo, ...project.repos].includes(tree.repoPath)) return;
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || Math.max(stat.birthtimeMs, stat.mtimeMs) > cutoff) return;

    const activity = this.db.db.prepare(`
      SELECT id, status, updated_at, last_used_at FROM solo_sessions
      WHERE worktree_path=? OR cwd=? OR instr(cwd, ?)=1
      UNION ALL
      SELECT NULL, status, updated_at, NULL FROM runs
      WHERE worktree_path=? OR repo_path=? OR instr(repo_path, ?)=1
    `).all(dir, dir, dir + path.sep, dir, dir, dir + path.sep);
    if (!activity.some(row => row.id === tree.sessionId) ||
        !activity.every(row => ['completed', 'closed', 'merged'].includes(String(row.status)) &&
          Date.parse(String(row.updated_at)) <= cutoff &&
          (row.last_used_at === null || Date.parse(String(row.last_used_at)) <= cutoff))) return;
    return tree;
  }

  remove(tree: ManagedWorktree): string | undefined {
    const active = this.activeReason(tree);
    if (active) return active;
    const reason = !fs.existsSync(tree.worktreePath)
      ? this.git.pruneMissingWorktree(tree.repoPath, tree.worktreePath)
      : this.git.removeFinishedWorktree({
          ...tree, baseBranch: tree.baseBranch || this.git.getCurrentBranch(tree.repoPath),
        });
    if (reason) return reason;
    const setup = { status: 'removed' as const, message: 'Worktree removed. The Git branch and run history are still available.' };
    this.db.worktrees.save({ ...tree, launch: undefined, setup });
    const pipe = tree.pipelineId && this.db.getPipeline(tree.pipelineId);
    if (pipe) {
      for (const task of pipe.stages.flatMap(s => s.tasks)) {
        if (task.worktreePath === tree.worktreePath) task.worktreeSetup = setup;
      }
      this.db.upsertPipeline(pipe);
    }
  }
}
