export interface WorktreeRecipe {
  install?: string;
  commands: string[];
  variables: string[];
}

export interface WorktreeSetup {
  status: 'running' | 'failed' | 'ready' | 'removed';
  message: string;
}

export interface ProjectWorktrees {
  autoCleanupDays: 7 | 14 | 30 | null;
  repositories: {
    repo: string;
    lockfile?: string;
    install?: string;
    warning?: string;
    recipe?: WorktreeRecipe;
  }[];
  worktrees: {
    path: string;
    branch: string;
    title: string;
    reason?: string;
  }[];
}
