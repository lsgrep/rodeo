import type { DatabaseSync } from 'node:sqlite';
import type { ProjectWorktrees, AgentOptions, AutonomyMode, RoutineGateMode, WorktreeRecipe, WorktreeSetup } from '@rodeo/protocol';

export interface WorktreeOwner {
  projectId: string;
  repoPath: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  sessionId: string;
  pipelineId?: string;
}

interface SoloLaunch {
  autonomy?: AutonomyMode;
  settings?: AgentOptions;
  imagePaths?: string[];
  filePaths?: string[];
  gateMode?: RoutineGateMode;
}

export interface ManagedWorktree extends WorktreeOwner {
  setup?: WorktreeSetup;
  launch?: SoloLaunch;
  variables?: string[];
}

// Host commands and retry parameters never enter transferable project definitions.
// Only names persist. Resolve values again at the start of each process.
export class Worktrees {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS worktree_recipes (
        project TEXT, repo TEXT, recipe TEXT NOT NULL, PRIMARY KEY (project, repo)
      );
      CREATE TABLE IF NOT EXISTS worktree_retention (
        project TEXT PRIMARY KEY, days INTEGER NOT NULL CHECK (days IN (7,14,30))
      );
      CREATE TABLE IF NOT EXISTS managed_worktrees (
        path TEXT PRIMARY KEY, project TEXT NOT NULL, body TEXT NOT NULL
      );
    `);
    for (const row of db.prepare("SELECT body FROM managed_worktrees WHERE json_extract(body, '$.setup.status')='running'").all()) {
      const tree: ManagedWorktree = JSON.parse(String(row.body));
      this.save({ ...tree, setup: { status: 'failed', message: 'Worktree setup was interrupted. Retry to continue.' } });
    }
  }

  retention(project: string): ProjectWorktrees['autoCleanupDays'] {
    const days = this.db.prepare('SELECT days FROM worktree_retention WHERE project=?').get(project)?.days;
    return days === 7 || days === 14 || days === 30 ? days : null;
  }

  setRetention(project: string, days: ProjectWorktrees['autoCleanupDays']) {
    if (days === null) this.db.prepare('DELETE FROM worktree_retention WHERE project=?').run(project);
    else this.db.prepare('INSERT OR REPLACE INTO worktree_retention VALUES (?,?)').run(project, days);
  }

  cleanupPaths() {
    return this.db.prepare(`SELECT path FROM managed_worktrees JOIN worktree_retention USING (project)
      WHERE json_extract(body, '$.pipelineId') IS NULL
        AND COALESCE(json_extract(body, '$.setup.status'), 'ready')='ready'
      ORDER BY managed_worktrees.rowid DESC`).all().map(row => String(row.path));
  }

  recipe(project: string, repo: string): WorktreeRecipe | undefined {
    const row = this.db.prepare('SELECT recipe FROM worktree_recipes WHERE project=? AND repo=?').get(project, repo);
    if (row) return JSON.parse(String(row.recipe));
  }

  configure(project: string, repo: string, recipe: WorktreeRecipe | null) {
    if (recipe) this.db.prepare('INSERT OR REPLACE INTO worktree_recipes VALUES (?,?,?)').run(project, repo, JSON.stringify(recipe));
    else this.db.prepare('DELETE FROM worktree_recipes WHERE project=? AND repo=?').run(project, repo);
  }

  track(owner: WorktreeOwner, launch?: SoloLaunch) {
    const recipe = this.recipe(owner.projectId, owner.repoPath);
    this.save(recipe ? {
      ...owner, launch, setup: { status: 'running', message: 'Preparing worktree…' },
    } : owner);
  }

  save(tree: ManagedWorktree) {
    this.db.prepare('INSERT OR REPLACE INTO managed_worktrees VALUES (?,?,?)')
      .run(tree.worktreePath, tree.projectId, JSON.stringify(tree));
  }

  get(path: string): ManagedWorktree | undefined {
    const row = this.db.prepare('SELECT body FROM managed_worktrees WHERE path=?').get(path);
    if (row) return JSON.parse(String(row.body));
  }

  list(project: string): ManagedWorktree[] {
    return this.db.prepare('SELECT body FROM managed_worktrees WHERE project=? ORDER BY rowid DESC')
      .all(project).map(row => JSON.parse(String(row.body)));
  }
}
