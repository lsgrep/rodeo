import { runInBackground } from '../runtime/work.js';
import { productReport, reportSettings } from './productReport.js';
import { clip, failureKey, headline, runCommand } from './routineCommand.js';
import { fail } from '../db/systemVersions.js';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  agentNames,
  compileRsiBlueprint,
  hasCronSchedule,
  maxPipelineStages,
  normalizeCronPreset,
  parseMeasuredValue,
  savesReadings,
  type Routine,
  type RoutineReading,
  type RunRecord,
  type ServerWsMessage,
  type SoloSession,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import { autoMemoryAsync } from './memoryRecall.js';
import type { SessionOrchestrator } from '../orchestrator/sessionOrchestrator.js';

const GITHUB_REMOTE_RE = /^[a-zA-Z0-9_][\w.-]*\/[a-zA-Z0-9_][\w.-]*$/;

function execGh(
  args: string[],
  cwd: string,
  timeoutMs = 30_000
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile('gh', args, { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const combined = `${stdout}\n${stderr}`.trim();
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        output: combined,
      });
    });
  });
}

export { validCron } from '@rodeo/protocol';

function matchCronField(field: string, value: number): boolean {
  if (field === '*') return true;
  for (const part of field.split(',')) {
    const [rangePart, stepStr] = part.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    if (Number.isNaN(step) || step <= 0) continue;

    if (rangePart === '*') {
      if (value % step === 0) return true;
    } else if (rangePart.includes('-')) {
      const [lo, hi] = rangePart.split('-').map(Number);
      if (!Number.isNaN(lo) && !Number.isNaN(hi) && value >= lo && value <= hi) {
        if ((value - lo) % step === 0) return true;
      }
    } else {
      const exact = Number(rangePart);
      if (!Number.isNaN(exact) && exact === value) return true;
    }
  }
  return false;
}

export function matchesCronAtDate(rawExpr: string, d: Date): boolean {
  const expr = normalizeCronPreset(rawExpr);
  if (!expr) return false;
  const parts = expr.split(/\s+/);
  if (parts.length !== 5) return false;
  const [minF, hrF, domF, monF, dowF] = parts;
  const dow = d.getDay(); // 0=Sun..6=Sat
  const dowMatch = matchCronField(dowF, dow) || (dow === 0 && matchCronField(dowF, 7));
  return (
    matchCronField(minF, d.getMinutes()) &&
    matchCronField(hrF, d.getHours()) &&
    matchCronField(domF, d.getDate()) &&
    matchCronField(monF, d.getMonth() + 1) &&
    dowMatch
  );
}

function formatMinuteSlot(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Finds the most recent cron firing slot at or before `now` within `lookbackMinutes`.
 */
export function findLatestMatchingCronSlot(
  rawExpr: string,
  now: Date,
  lookbackMinutes = 18 * 60
): string | null {
  const cursor = new Date(now.getTime());
  cursor.setSeconds(0, 0);
  for (let i = 0; i <= lookbackMinutes; i++) {
    if (matchesCronAtDate(rawExpr, cursor)) {
      return formatMinuteSlot(cursor);
    }
    cursor.setMinutes(cursor.getMinutes() - 1);
  }
  return null;
}

export function oldestCiFailure(items: GhWorkflowRunItem[], lastSeenId: number) {
  return items
    .filter(i => i.status === 'completed' && i.conclusion === 'failure' && i.databaseId > lastSeenId)
    .sort((a, b) => a.databaseId - b.databaseId)[0];
}

interface GhWorkflowRunItem {
  databaseId: number;
  name: string;
  headBranch: string;
  headSha: string;
  conclusion: string | null;
  status: string;
  url: string;
}

/** The command or metrics a routine reads. A result only counts for the definition it came from. */
const source = (rt: Routine) =>
  JSON.stringify([rt.shape, rt.checkCommand, rt.reportSources, rt.reportPeriod, rt.targetRepo, rt.projectId]);

/** The instruction for an agent, with the output of what failed. */
export function fixPrompt(rt: Routine, reading: RoutineReading) {
  const output = reading.rawOutput || reading.summary;
  const instruction = rt.promptTemplate.trim() || 'Find the cause and fix it with the smallest safe change.';
  if (instruction.includes('{{OUTPUT}}')) return instruction.replaceAll('{{OUTPUT}}', () => output);
  const failed = rt.shape === 'metrics' ? 'This metrics report is incomplete.' : 'This command failed:\n' + rt.checkCommand;
  return instruction + '\n\n' + failed + '\n\nOutput:\n' + output;
}

interface MeasureOptions {
  slot?: string;
  /** Follow up on a failure even when it is already known. */
  force?: boolean;
  followUp?: boolean;
}

export class RoutineEngine {
  /** Commands and metrics that are running or waiting their turn. */
  private readonly active = new Map<string, Promise<RoutineReading | undefined>>();
  /** Scheduled commands run one after another, so a busy morning does not start them all at once. */
  private queue: Promise<unknown> = Promise.resolve();
  private cronTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private initialCron?: NodeJS.Timeout;
  private initialPoll?: NodeJS.Timeout;
  private pollingInFlight = false;
  private schedulesInFlight = false;

  constructor(
    private db: RodeoDb,
    private orchestrator: SessionOrchestrator,
    private broadcast: (msg: ServerWsMessage) => void,
    private pipelines?: Pick<import('../orchestrator/pipelineOrchestrator.js').PipelineOrchestrator, 'createDraft' | 'execute'>
  ) {}

  public activeSignature(): string {
    return this.active.size ? [...this.active.keys()].sort().join(',') : '';
  }

  public start() {
    // 1. Check cron schedules (including wake catch-up!) on startup and every 30s
    const schedule = () => runInBackground(this.db.activity, 'Scheduled routines', this.tickSchedules());
    this.initialCron = setTimeout(schedule, 4_000);
    this.initialCron.unref();
    this.cronTimer = setInterval(schedule, 30_000);
    this.cronTimer.unref();

    // 2. Poll GitHub CI events every 2 minutes
    const poll = () => runInBackground(this.db.activity, 'GitHub CI poll', this.tickEvents());
    this.initialPoll = setTimeout(poll, 10_000);
    this.initialPoll.unref();
    this.pollTimer = setInterval(poll, 2 * 60_000);
    this.pollTimer.unref();
  }

  public stop() {
    clearTimeout(this.initialCron);
    clearTimeout(this.initialPoll);
    if (this.cronTimer) clearInterval(this.cronTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  public toggleRoutine(id: string): Routine {
    const rt = this.db.getRoutine(id);
    if (!rt) throw new Error('Routine not found');
    const event = rt.triggerKind === 'event';
    if (!event && !hasCronSchedule(rt))
      fail('Only routines with a cron schedule or a CI trigger have a switch.', 422);
    const nextEnabled = !rt.enabled;
    const updated: Routine = {
      ...rt,
      enabled: nextEnabled,
      // Don't catch up on time slots or CI failures that passed while the routine was off.
      lastScheduledSlot: nextEnabled ? formatMinuteSlot(new Date()) : rt.lastScheduledSlot,
      dedupeCursor: event && nextEnabled ? undefined : rt.dedupeCursor,
      lastStatus: nextEnabled ? 'Schedule on' : 'Schedule off',
      updatedAt: new Date().toISOString(),
    };
    this.db.versions.commit(`${nextEnabled ? 'Enabled' : 'Disabled'} schedule · ${rt.title}`, () =>
      this.db.upsertRoutine(updated)
    );
    this.broadcast({ type: 'state.updated' });
    return updated;
  }

  private resolveTargetRepo(rt: Routine): string {
    if (rt.targetRepo && fs.existsSync(rt.targetRepo)) return rt.targetRepo;
    if (rt.projectId && rt.projectId !== 'all') {
      const proj = this.db.getProject(rt.projectId);
      if (proj && fs.existsSync(proj.primaryRepo)) return proj.primaryRepo;
    }
    return this.db.defaultRepoPath;
  }

  private async tickSchedules() {
    if (this.schedulesInFlight) return;
    this.schedulesInFlight = true;
    try {
      const now = new Date();
      const currentSlot = formatMinuteSlot(now);

      for (const { id } of this.db.listRoutines()) {
        // Starting an agent takes a while. The rest may have changed in the meantime.
        const rt = this.db.getRoutine(id);
        if (!rt?.enabled || !rt.cronExpr || !hasCronSchedule(rt)) continue;

        try {
          // On brand-new scheduled routines with no slot baseline yet, anchor `lastScheduledSlot`
          // unless the current exact minute matches, preventing unwanted retroactive runs on first seed.
          if (!rt.lastScheduledSlot) {
            if (matchesCronAtDate(rt.cronExpr, now)) {
              // Claim the slot before dispatch so slow or failing runs never re-fire every 30s (DEF-05).
              this.db.upsertRoutine({
                ...rt,
                lastScheduledSlot: currentSlot,
                updatedAt: now.toISOString(),
              });
              await this.runDue(rt, currentSlot);
            } else {
              this.db.upsertRoutine({
                ...rt,
                lastScheduledSlot: currentSlot,
                updatedAt: now.toISOString(),
              });
            }
            continue;
          }

          const lookback = rt.catchUpOnWake ? 18 * 60 : 0;
          const dueSlot = findLatestMatchingCronSlot(rt.cronExpr, now, lookback);
          if (dueSlot && dueSlot > rt.lastScheduledSlot) {
            // Claim the slot before dispatch so slow/failing routines do not duplicate or loop (DEF-05).
            this.db.upsertRoutine({
              ...rt,
              lastScheduledSlot: dueSlot,
              updatedAt: now.toISOString(),
            });
            const wasCatchUp = dueSlot !== currentSlot;
            this.broadcast({
              type: 'toast',
              message: wasCatchUp
                ? `Catch-up Cron firing missed routine: "${rt.title}"`
                : `Scheduled Routine firing: "${rt.title}"`,
              level: 'info',
            });
            await this.runDue(rt, dueSlot);
          }
        } catch (err) {
          this.db.activity.record(
            'Scheduler',
            `Scheduled routine "${rt.title}" failed: ${err instanceof Error ? err.message : String(err)}`,
            'error'
          );
        }
      }
    } finally {
      this.schedulesInFlight = false;
    }
  }

  private async runDue(rt: Routine, slot: string) {
    if (savesReadings(rt)) this.enqueue(rt, { slot });
    else await this.invokeRoutine(rt.id, { scheduledSlot: slot, origin: 'routine_cron' });
  }

  private async tickEvents() {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;
    try {
      for (const rt of this.db.listRoutines()) {
        if (!rt.enabled || this.db.getRoutine(rt.id)?.updatedAt !== rt.updatedAt) continue;
        try {
          if (rt.triggerKind === 'event' && rt.eventType === 'github_ci_failure')
            await this.pollGithubCiRoutine(rt);
        } catch (err) {
          this.db.activity.record(
            'Scheduler',
            `CI poll for "${rt.title}" failed: ${err instanceof Error ? err.message : String(err)}`,
            'error'
          );
        }
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  private async pollGithubCiRoutine(rt: Routine) {
    const cwd = this.resolveTargetRepo(rt);
    const project = rt.projectId !== 'all' ? this.db.getProject(rt.projectId) : undefined;
    const remote = project?.githubRemote?.trim();
    if (remote && !GITHUB_REMOTE_RE.test(remote)) {
      this.db.activity.record('Scheduler', 'GitHub CI poll skipped · invalid repository remote', 'warning', rt.projectId);
      return;
    }
    const repoArgs = remote ? ['--repo', remote] : [];

    const res = await execGh(
      ['run', 'list', ...repoArgs, '--limit', '6', '--json', 'databaseId,name,headBranch,headSha,conclusion,status,url'],
      cwd,
      20_000
    );
    // An edit or pause during the poll invalidates the result for the old definition.
    if (this.db.getRoutine(rt.id)?.updatedAt !== rt.updatedAt) return;
    if (project && this.db.getProject(project.id)?.updatedAt !== project.updatedAt) return;
    if (res.code !== 0 || !res.output.startsWith('[')) {
      this.db.activity.record(
        'Scheduler',
        'GitHub CI poll failed · exit ' + res.code,
        'warning',
        rt.projectId
      );
      return;
    }

    let items: GhWorkflowRunItem[] = [];
    try {
      items = JSON.parse(res.output) as GhWorkflowRunItem[];
    } catch {
      return;
    }
    if (items.length === 0) return;

    const maxId = Math.max(...items.map((i) => Number(i.databaseId) || 0));
    const latestCompleted = items.find((i) => i.status === 'completed');

    if (project && latestCompleted) {
      const nextCiStatus =
        latestCompleted.conclusion === 'failure'
          ? `${latestCompleted.headBranch} failing (#${latestCompleted.databaseId})`
          : `${latestCompleted.headBranch} passing`;
      if (project.ciStatus !== nextCiStatus) {
        this.db.upsertProject({
          ...project,
          ciStatus: nextCiStatus,
          updatedAt: new Date().toISOString(),
        });
      }
    }

    // Seed cursor on first observation so historical failures don't retro-fire on initial boot
    if (!rt.dedupeCursor) {
      this.db.upsertRoutine({
        ...rt,
        dedupeCursor: String(maxId),
        lastStatus:
          latestCompleted?.conclusion === 'failure'
            ? `Watching from #${maxId} (click Run Now to fix active failure)`
            : `Watching · Latest #${maxId} green`,
        updatedAt: new Date().toISOString(),
      });
      this.broadcast({ type: 'state.updated' });
      return;
    }

    const lastSeenId = Number(rt.dedupeCursor) || 0;
    const failing = oldestCiFailure(items, lastSeenId);
    if (!failing) {
      if (maxId > lastSeenId) {
        this.db.upsertRoutine({
          ...rt,
          dedupeCursor: String(maxId),
          lastStatus: `Healthy · Checked #${maxId}`,
          updatedAt: new Date().toISOString(),
        });
      }
      return;
    }

    // Consume one failure per poll, keeping newer failures eligible.
    this.db.upsertRoutine({
      ...rt,
      dedupeCursor: String(failing.databaseId),
      updatedAt: new Date().toISOString(),
    });

    // Skip if an active CI-fix Run already exists for this exact commit SHA
    const duplicateSha = this.db
      .listRuns(40)
      .some(
        (r) =>
          r.origin === 'routine_ci' &&
          r.status === 'running' &&
          r.externalEventId?.includes(failing.headSha.slice(0, 8))
      );
    if (duplicateSha) return;

    const runId = Number(failing.databaseId);
    if (!Number.isSafeInteger(runId) || runId <= 0) return;

    const logRes = await execGh(
      ['run', 'view', String(runId), ...repoArgs, '--log-failed'],
      cwd,
      25_000
    );
    if (!this.db.getRoutine(rt.id)) return;
    const trimmedLogs = (
      logRes.output || 'Run `gh run view --log-failed` locally to inspect.'
    ).slice(-4500);

    await this.invokeRoutine(rt.id, {
      origin: 'routine_ci',
      externalEventId: `gh-${failing.databaseId}-${failing.headSha.slice(0, 8)}`,
      titleOverride: `Fix CI #${failing.databaseId}: ${failing.name} (${failing.headBranch})`,
      templateVars: {
        RUN_ID: String(failing.databaseId),
        EVENT_SUMMARY: `run #${failing.databaseId} "${failing.name}" on branch \`${failing.headBranch}\` (${failing.url})`,
        OUTPUT: trimmedLogs,
      },
    });
  }

  public isRunning(id: string) {
    return this.active.has(id);
  }

  /** Runs a command or reads metrics now, saves the result and follows up on a failure. */
  public measure(id: string, options: MeasureOptions = {}): Promise<RoutineReading | undefined> {
    return this.active.get(id) ?? this.track(id, this.takeReading(id, options));
  }

  private enqueue({ id, title }: Routine, options: MeasureOptions = {}) {
    if (this.active.has(id)) return;
    const work = this.queue.then(() => this.takeReading(id, options));
    this.queue = work.catch(() => {});
    runInBackground(this.db.activity, `Routine "${title}"`, this.track(id, work));
  }

  private track(id: string, work: Promise<RoutineReading | undefined>) {
    const tracked = work.finally(() => {
      this.active.delete(id);
      this.broadcast({ type: 'state.updated' });
    });
    this.active.set(id, tracked);
    return tracked;
  }

  /** Starts every command or metrics routine that belongs to a project, or to all of them. */
  public runAll(projectId: string | undefined, shape: 'command' | 'metrics') {
    const due = this.db
      .listRoutines()
      .filter((r) => r.shape === shape && (!projectId || [r.projectId, projectId].includes('all') || r.projectId === projectId));
    for (const rt of due) this.enqueue(rt);
    return due.length;
  }

  private async takeReading(id: string, { slot, force, followUp = true }: MeasureOptions) {
    const rt = this.db.getRoutine(id);
    if (!rt || !savesReadings(rt) || (slot && !rt.enabled)) return;
    const started = new Date();
    const projectId = this.projectFor(rt);
    // Most commands finish at once. Only show the others as running.
    const slow = setTimeout(() => this.broadcast({ type: 'state.updated' }), 1_000);
    try {
      const result = rt.shape === 'metrics' ? await this.readMetrics(rt) : await this.readCommand(rt);
      const latest = this.db.getRoutine(id);
      if (!latest) return;
      const reading: RoutineReading = {
        id: 'rd-' + crypto.randomUUID(),
        routineId: id,
        createdAt: started.toISOString(),
        ...result,
      };
      const passed = reading.status === 'ok';
      this.db.saveReading(reading);
      this.recordInvocation(rt, passed ? 'Passed' : 'Failed', reading.createdAt, slot);
      this.db.activity.record(
        'Scheduler',
        (rt.shape === 'metrics' ? 'Metrics ' : 'Command ') +
          (passed ? 'finished' : rt.shape === 'metrics' ? 'incomplete · check the connections' : 'failed'),
        passed ? 'info' : 'warning',
        projectId,
        Date.now() - started.getTime()
      );
      if (followUp && source(latest) === source(rt)) await this.followUp(reading, force);
      return reading;
    } finally {
      clearTimeout(slow);
    }
  }

  private projectFor(rt: Routine, repo?: string) {
    return rt.projectId && rt.projectId !== 'all'
      ? rt.projectId
      : this.db.matchProjectForCwd(repo ?? this.resolveTargetRepo(rt));
  }

  private async readCommand(rt: Routine) {
    if (!rt.checkCommand) fail('This routine needs a command.', 409);
    const { ok, output } = await runCommand(rt.checkCommand, this.resolveTargetRepo(rt));
    const value = parseMeasuredValue(output);
    return {
      status: ok ? ('ok' as const) : ('warn' as const),
      summary: headline(output, ok),
      measuredValue: value === undefined ? undefined : String(value),
      rawOutput: clip(output),
    };
  }

  private async readMetrics(rt: Routine) {
    const project = this.db.getProject(rt.projectId);
    if (!project || !rt.reportSources?.length) fail('Choose a project and at least one metric.', 409);
    const { snapshot, summary, status } = await productReport(rt.reportSources, {
      ...reportSettings(project.id, project),
      period: rt.reportPeriod,
    });
    return { status, summary, rawOutput: summary, report: snapshot };
  }

  // Someone hears about a failure once: when it starts, or when it changes.
  private async followUp(reading: RoutineReading, force = false) {
    const rt = this.db.getRoutine(reading.routineId);
    if (!rt) return;
    // Each failed CI run is its own event. The CI poll keeps its position in the same field.
    const remember = (key?: string) => {
      if (rt.triggerKind !== 'event' && rt.dedupeCursor !== key) this.db.upsertRoutine({ ...rt, dedupeCursor: key });
    };
    if (reading.status === 'ok') return remember(undefined);
    const key = failureKey(reading.rawOutput || reading.summary);
    if (!force && rt.triggerKind !== 'event' && rt.dedupeCursor === key) return;
    if (rt.onFail === 'agent') {
      if (this.db.isBeingFixed(rt.id)) return;
      remember(key);
      try {
        await this.startFix(rt, reading);
      } catch (err) {
        // Nobody else would hear about it.
        this.tell(rt, { ...reading, summary: agentNames[rt.provider] + ' could not start · ' + reading.summary });
        throw err;
      }
    } else if (rt.onFail !== 'save') {
      remember(key);
      this.tell(rt, reading);
    }
  }

  private async startFix(rt: Routine, reading: RoutineReading) {
    const { solo, run } = await this.startAgent(rt, fixPrompt(rt, reading), 'routine_fix', 'Failed routine');
    this.db.saveReading({ ...reading, runId: run?.id ?? solo.id });
    return solo;
  }

  /** Asks an agent to fix the latest failure of a command, for someone who was told about it. */
  public async fix(id: string) {
    const rt = this.db.getRoutine(id);
    const failure = rt?.shape === 'command' && this.db.listReadings(id).find((r) => r.status === 'warn');
    return failure ? this.startFix(rt, failure) : undefined;
  }

  private tell(rt: Routine, reading: RoutineReading) {
    for (const item of this.db.listOpenInbox())
      if (item.routineId === rt.id && item.kind === 'routine_failed') this.db.resolveInboxItem(item.id, 'dismissed');
    const metrics = rt.shape === 'metrics';
    this.db.createInboxItem({
      projectId: this.projectFor(rt),
      routineId: rt.id,
      kind: 'routine_failed',
      categoryLabel: metrics ? 'Metrics incomplete' : 'Routine failed',
      title: rt.title,
      summary: reading.summary,
      primaryAction: metrics ? 'acknowledge' : 'spawn_fix_run',
      primaryLabel: metrics ? 'Acknowledge' : 'Ask an agent to fix it',
      repoPath: this.resolveTargetRepo(rt),
    });
  }

  private recordInvocation(rt: Routine, status: string, now: string, slot?: string) {
    // A shell command or agent launch can finish after the user edits the routine.
    const latest = this.db.getRoutine(rt.id);
    if (!latest) return;
    this.db.upsertRoutine({
      ...latest,
      runCount: latest.runCount + 1,
      lastRunAt: now,
      lastScheduledSlot:
        latest.cronExpr === rt.cronExpr && slot && slot > (latest.lastScheduledSlot ?? '')
          ? slot
          : latest.lastScheduledSlot,
      lastStatus: latest.enabled || latest.triggerKind === 'manual' ? status : latest.lastStatus,
      updatedAt: new Date().toISOString(),
    });
  }

  public async invokeRoutine(
    routineId: string,
    opts?: {
      repoOverride?: string;
      focusOverride?: string;
      scheduledSlot?: string;
      origin?: RunRecord['origin'];
      externalEventId?: string;
      titleOverride?: string;
      templateVars?: Record<string, string>;
    }
  ): Promise<{
    kind: 'solo' | 'reading' | 'pipeline';
    solo?: SoloSession;
    pipeline?: import('@rodeo/protocol').Pipeline;
    run?: RunRecord;
    reading?: RoutineReading;
  }> {
    const rt = this.db.getRoutine(routineId);
    if (!rt) throw new Error('Routine not found');
    if (savesReadings(rt)) return { kind: 'reading', reading: await this.measure(rt.id, { force: true }) };

    const now = new Date().toISOString();
    const targetRepo = opts?.repoOverride || this.resolveTargetRepo(rt);

    this.db.activity.record(
      'Scheduler',
      'Starting ' +
        rt.shape.replaceAll('_', ' ') +
        ' · ' +
        (opts?.origin ?? 'routine_manual').replaceAll('_', ' '),
      'info',
      this.projectFor(rt, targetRepo)
    );
    const origin =
      opts?.origin ||
      (rt.triggerKind === 'event'
        ? 'routine_ci'
        : rt.triggerKind === 'schedule'
          ? 'routine_cron'
          : 'routine_manual');

    const originLabel =
      origin === 'routine_ci'
        ? `CI Event${opts?.externalEventId ? ` · ${opts.externalEventId}` : ''}`
        : origin === 'routine_cron'
          ? 'Scheduled Routine'
          : rt.goalId
            ? 'Goal Cycle'
            : 'Manual Routine';

    // Substitute once so a placeholder inside CI output stays literal.
    const variables = opts?.templateVars ?? {
      OUTPUT: '(Invoked manually on demand — inspect current workspace, git diff, and recent logs)',
    };
    const expand = (text: string) => text.replace(/\{\{(\w+)\}\}/g, (token, key: string) =>
      Object.hasOwn(variables, key) ? variables[key] : token
    );

    // Older saved routines can predate the editor's stage limit.
    if (rt.shape === 'pipeline' && (rt.steps?.length ?? 0) > maxPipelineStages)
      fail(`Pipeline routines support up to ${maxPipelineStages} steps.`, 400);

    if (rt.shape === 'pipeline' && rt.steps && rt.steps.length > 1 && this.pipelines) {
      const stages: import('@rodeo/protocol').PipelineStage[] = rt.steps.map((step, idx) => ({
        id: `s${idx + 1}`,
        title: `${idx + 1}. ${step.role}`,
        kind: 'work',
        workspacePolicy: rt.workspaceMode === 'worktree' ? 'shared_worktree' : 'readonly',
        visibility: idx === 0 ? 'blinded' : 'upstream',
        gate: 'auto',
        continueRule: 'all_succeeded',
        status: 'pending',
        tasks: [
          {
            id: `s${idx + 1}-t1`,
            label: step.role,
            provider: step.provider,
            instruction: expand(step.instruction),
            status: 'queued',
          },
        ],
      }));
      const objective = expand(rt.promptTemplate || rt.description || rt.title);
      const { pipeline, run } = this.pipelines.createDraft({
        projectId: this.projectFor(rt, targetRepo),
        goalId: rt.goalId,
        title: opts?.titleOverride || rt.title,
        objective: objective + await autoMemoryAsync(this.db, this.projectFor(rt, targetRepo), targetRepo, objective),
        repoPath: targetRepo,
        pattern: 'sequential',
        stages,
        workspacePolicy: rt.workspaceMode === 'worktree' ? 'isolated_worktrees' : 'readonly',
        origin,
        originLabel,
        routineId: rt.id,
        routineGateMode: rt.gateMode,
        externalEventId: opts?.externalEventId,
      });
      if (pipeline.status === 'running') {
        runInBackground(this.db.activity, `Routine pipeline ${pipeline.id}`, this.pipelines.execute(pipeline.id));
      }
      this.recordInvocation(
        rt,
        `Pipeline → ${pipeline.id}`,
        now,
        opts?.scheduledSlot
      );
      this.broadcast({ type: 'state.updated' });
      return { kind: 'pipeline', pipeline, run: this.db.getRun(run.id) ?? run };
    }

    // 2. Blueprint, fallback step playbook, or Single Solo Prompt Routine
    let prompt =
      rt.shape === 'pipeline' && rt.steps && rt.steps.length > 1
        ? (rt.promptTemplate ? rt.promptTemplate + '\n\n' : '') +
          rt.steps.map((s, idx) => `### Step ${idx + 1} (${s.role})\n${s.instruction}`).join('\n\n')
        : rt.promptTemplate;
    if (rt.shape === 'blueprint' && rt.blueprint) {
      const priorLedger = this.db.buildGoalLedgerPromptContext(rt.goalId);
      prompt = compileRsiBlueprint(
        { title: rt.title, targetRepo },
        rt.blueprint,
        opts?.focusOverride,
        priorLedger
      );
    } else {
      prompt = expand(prompt);
    }

    const { solo, run } = await this.startAgent(rt, prompt, origin, originLabel, {
      repo: targetRepo,
      title: opts?.titleOverride,
      event: opts?.externalEventId,
    });

    this.recordInvocation(
      rt,
      `Dispatched → ${solo.branchName || solo.id}`,
      now,
      opts?.scheduledSlot
    );
    this.broadcast({ type: 'state.updated' });

    return { kind: 'solo', solo, run };
  }

  private async startAgent(
    rt: Routine,
    prompt: string,
    origin: RunRecord['origin'],
    label: string,
    options: { repo?: string; title?: string; event?: string } = {}
  ) {
    const solo = await this.orchestrator.dispatchSolo({
      provider: rt.provider,
      title: options.title || rt.title,
      prompt,
      repoPath: options.repo ?? this.resolveTargetRepo(rt),
      useWorktree: rt.workspaceMode === 'worktree',
      autonomyMode: 'autonomous',
      projectId: this.projectFor(rt, options.repo),
      goalId: rt.goalId,
      routineId: rt.id,
      runOrigin: origin,
      runOriginLabel: label,
      gateMode: rt.gateMode,
      externalEventId: options.event,
    });
    return { solo, run: this.db.getRun(solo.id) };
  }

  // A Problem reads fresh numbers. It must never run a command, send an Inbox item or start an agent.
  async refreshReport(rt: Routine) {
    if (rt.shape !== 'metrics') fail('Choose a metrics report.', 409);
    const reading = await this.measure(rt.id, { followUp: false });
    if (!reading) fail('This report is no longer available.', 409);
    return reading;
  }
}
