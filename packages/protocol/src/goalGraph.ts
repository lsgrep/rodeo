import type { EvidenceSource, Investigator } from './investigation.js';

export interface WorkIdentity {
  id: string;
  projectId: string;
  goalId?: string;
  title: string;
}

export interface Problem extends WorkIdentity {
  kind?: 'measure' | 'diagnose' | 'sketch' | 'fix';
  dropReason?: string;
  investigationIds: string[];
}

export interface Investigation {
  id: string;
  problemId: string;
  startedAt: string;
  lastCheckedAt: string;
  status: 'running' | 'ready' | 'failed';
  outcome?: 'answer' | 'review' | 'input' | 'budget' | 'limit' | 'stopped' | 'changed' | 'blocked';
  reason?: string;
  passIds: string[];
  findingIds: string[];
}

export interface Finding {
  id: string;
  problemId: string;
  investigationId: string;
  passId: string;
  observedAt: string;
  answer: string;
  status: 'verified' | 'partial' | 'disputed' | 'inconclusive';
  verdict: 'supported' | 'contradicted' | 'inconclusive';
  limitations: string[];
  evidence: Pick<EvidenceSource, 'id' | 'label' | 'kind' | 'caution'>[];
}

export interface ActionOrigin {
  problemId: string;
  passId: string;
  title: string;
  checkedAt: string;
  verified: boolean;
}

export interface Action extends WorkIdentity {
  origin: ActionOrigin;
  plans: { id: string; findingIds: string[]; executionPlanIds: string[] }[];
}

export interface ApproachVersion {
  id: string;
  name: string;
  methodology: string;
}

export interface Decision {
  id: string;
  at: string;
  cycleAt: string;
  approachId: string;
  findingIds: string[];
  kind: string;
  gear?: string;
  verdict?: string;
  subject?: string;
  rule?: string;
  reason?: string;
  detail?: string;
  agent?: Investigator;
}

export interface GoalGraph {
  goalId: string;
  problems: Problem[];
  investigations: Investigation[];
  findings: Finding[];
  actions: Action[];
  results: unknown[];
  approaches: ApproachVersion[];
  decisions: Decision[];
}
