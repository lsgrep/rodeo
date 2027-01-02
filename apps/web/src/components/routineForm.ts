import {
  normalizeCronPreset,
  validCron,
  type DefinitionDraft,
  type Project,
  type ProviderId,
  type ReportSource,
  type Routine,
  type RoutineOnFail,
  type RoutineTriggerKind,
  type RsiBlueprint,
} from '@rodeo/protocol';
import { kindOf, metricChoices, readSchedule, writeSchedule, type Every, type RoutineKind } from './routineText';

export interface RoutineSeed {
  title: string;
  prompt: string;
  repoPath?: string;
}

export interface RoutineForm {
  title: string;
  project: string;
  does: RoutineKind;
  command: string;
  sources: ReportSource[];
  /** What the agent does. A blueprint calls it the objective. */
  prompt: string;
  /** What an agent does about a failed command or missing metrics. */
  fix: string;
  provider: ProviderId;
  onFail: RoutineOnFail;
  when: RoutineTriggerKind;
  every: Every;
  time: string;
  /** The schedule when it is a custom one. */
  cron: string;
  catchUp: boolean;
  goal: string;
  /** Empty for the project's own repository. */
  repo: string;
  workspace: Routine['workspaceMode'];
  gate: Routine['gateMode'];
  blueprint?: RsiBlueprint;
}

export const emptyBlueprint: RsiBlueprint = {
  objective: '',
  groundTruthHarvest: '',
  traceForensics: '',
  mutationRules: '',
  fitnessGates: '',
  promotionGate:
    'Never auto-merge or auto-deploy. Push the branch, open a Draft GitHub PR (`gh pr create --draft`), and emit Before/After Scorecard.',
};

const usual = '0 9 * * 1-5';
const schedule = (cron = usual) => ({ ...readSchedule(cron), cron: normalizeCronPreset(cron) ?? '' });

export function emptyForm(project: string, provider: ProviderId): RoutineForm {
  return {
    title: '', project, does: 'command', command: '', sources: [], prompt: '', fix: '', provider, onFail: 'inbox',
    when: 'schedule', ...schedule(), catchUp: true, goal: '', repo: '', workspace: 'worktree', gate: 'worktree_inbox',
  };
}

/** The request of a run, to be repeated. It starts by hand, so saving it starts nothing. */
export function seededForm(seed: RoutineSeed, projects: Project[], form: RoutineForm): RoutineForm {
  const path = seed.repoPath ?? '';
  const inside = (repo: string) => path === repo || path.startsWith(repo + '/');
  const project = projects.find((p) => p.repos.some(inside));
  return {
    ...form,
    title: seed.title.slice(0, 60).trim(),
    does: 'agent',
    prompt: seed.prompt,
    when: 'manual',
    project: project?.id ?? form.project,
    repo: project?.repos.find(inside) ?? '',
  };
}

export function routineForm(routine: Routine): RoutineForm {
  const does = kindOf(routine);
  const blueprint = routine.shape === 'blueprint' ? routine.blueprint : undefined;
  return {
    title: routine.title,
    project: routine.projectId,
    does,
    command: routine.checkCommand ?? '',
    sources: routine.reportSources ?? [],
    prompt: does === 'agent' ? (blueprint?.objective ?? routine.promptTemplate) : '',
    fix: does === 'agent' ? '' : routine.promptTemplate,
    provider: routine.provider,
    onFail: routine.onFail ?? 'inbox',
    when: routine.triggerKind,
    ...schedule(routine.triggerKind === 'schedule' ? (routine.cronExpr ?? '') : undefined),
    catchUp: routine.catchUpOnWake,
    goal: routine.goalId ?? '',
    repo: routine.targetRepo ?? '',
    workspace: routine.workspaceMode,
    gate: routine.gateMode,
    blueprint,
  };
}

/** Fills in what someone described. The project, goal and repository stay as chosen. */
export function draftedForm(form: RoutineForm, draft: Extract<DefinitionDraft, { kind: 'routine' }>): RoutineForm {
  const does = kindOf(draft);
  return {
    ...form,
    title: draft.title,
    does,
    command: draft.checkCommand ?? '',
    sources: draft.reportSources ?? [],
    prompt: does === 'agent' ? draft.promptTemplate : '',
    fix: does === 'agent' ? '' : draft.promptTemplate,
    provider: draft.provider,
    onFail: draft.onFail ?? 'inbox',
    when: draft.triggerKind,
    ...schedule(draft.triggerKind === 'schedule' ? draft.cronExpr : undefined),
    catchUp: draft.catchUpOnWake,
    blueprint: undefined,
  };
}

const cronOf = (form: RoutineForm) =>
  form.every === 'custom' ? form.cron.trim() : writeSchedule(form.every, form.time);

export function isComplete(form: RoutineForm) {
  if (!form.title.trim() || !form.project) return false;
  if (form.when === 'schedule' && !validCron(cronOf(form))) return false;
  if (form.does === 'command') return !!form.command.trim();
  if (form.does === 'metrics') return form.sources.length > 0 && form.project !== 'all';
  return !!form.prompt.trim();
}

export function repoOf(form: RoutineForm, projects: Project[]) {
  return form.repo || (projects.find((p) => p.id === form.project) ?? projects[0])?.primaryRepo || '';
}

function about(form: RoutineForm) {
  const text = {
    agent: form.prompt,
    command: form.command,
    metrics: metricChoices.filter(([source]) => form.sources.includes(source)).map(([, name]) => name).join(', '),
  }[form.does];
  return text.trim().slice(0, 180);
}

export function routineBody(form: RoutineForm, projects: Project[], routine?: Routine) {
  const agent = form.does === 'agent';
  const scheduled = form.when === 'schedule';
  const description = about(form);
  return {
    id: routine?.id,
    title: form.title.trim(),
    projectId: form.project,
    description: routine && description === about(routineForm(routine)) ? undefined : description,
    goalId: form.goal,
    targetRepo: repoOf(form, projects),
    triggerKind: form.when,
    // A routine that starts by hand shows no switch, so nobody could tell that it was off.
    enabled: routine?.triggerKind === 'manual' && form.when !== 'manual' ? true : undefined,
    cronExpr: scheduled ? cronOf(form) : undefined,
    catchUpOnWake: scheduled ? form.catchUp : undefined,
    shape: form.does === 'agent' ? (form.blueprint ? ('blueprint' as const) : ('prompt' as const)) : form.does,
    checkCommand: form.does === 'command' ? form.command.trim() : undefined,
    reportSources: form.does === 'metrics' ? form.sources : undefined,
    onFail: agent ? undefined : form.onFail,
    provider: form.provider,
    workspaceMode: form.workspace,
    gateMode: form.gate,
    promptTemplate: (agent ? form.prompt : form.fix).trim(),
    blueprint: agent && form.blueprint ? { ...form.blueprint, objective: form.prompt.trim() } : undefined,
  };
}
