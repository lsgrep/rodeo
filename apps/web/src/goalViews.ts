import type { RunView } from './routing';
import type { ComponentType, ReactNode } from 'react';
import type { DashboardSnapshot, Goal, LiveRunProgress, RunRecord } from '@rodeo/protocol';

type Navigation = {
  snapshot: DashboardSnapshot;
  project: string;
  goalId?: string;
  openGoal(id?: string): void;
  openProblem(id?: string): void;
};

type RunControls = {
  refresh(): Promise<void>;
  toast(message: string): void;
};

export interface GoalViews {
  Tree: ComponentType<Navigation & { selected?: string; resultAction?: string }>;
  Page: ComponentType<Navigation & {
    view: 'goals' | 'problems' | 'results';
    problemId?: string;
    engineRun?: string;
    runView: RunView;
    goalSection?: string;
    onGoalSection(section?: string): void;
    projectFilter: ReactNode;
    progress: Record<string, LiveRunProgress>;
    refresh(): Promise<void>;
    createGoal(): void;
    editGoal(id: string): void;
    openRun(id: string, tab?: 'transcript' | 'diff'): void;
  }>;
  Metrics: ComponentType<RunControls & { runId: string; goal?: Goal }>;
  Link: ComponentType<RunControls & { run: RunRecord; goals: Goal[] }>;
}
