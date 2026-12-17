import { runInBackground } from '../runtime/work.js';
import { productReport, reportSettings, reportConnections } from './productReport.js';
import { fail } from '../db/systemVersions.js';
import { exec } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  compileRsiBlueprint,
  hasCronSchedule,
  normalizeCronPreset,
  type Routine,
  type RunRecord,
  type SavedCheckSeries,
  type SavedCheckEntry,
  type ReportSnapshot,
  type ServerWsMessage,
  type SoloSession,
} from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { SessionOrchestrator } from '../orchestrator/sessionOrchestrator.js';

function execShell(
  cmd: string,
  cwd: string,
  timeoutMs = 30_000
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    exec(cmd, { cwd, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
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

interface GhWorkflowRunItem {
  databaseId: number;
  name: string;
  headBranch: string;
  headSha: string;
  conclusion: string | null;
  status: string;
  url: string;
}

export class RoutineEngine {
  private cronTimer?: NodeJS.Timeout;
  private pollTimer?: NodeJS.Timeout;
  private initialCron?: NodeJS.Timeout;
  private initialPoll?: NodeJS.Timeout;
  private pollingInFlight = false;
  private schedulesInFlight = false;

  constructor(
    private db: RodeoDb,
    private orchestrator: SessionOrchestrator,
    private broadcast: (msg: ServerWsMessage) => void
  ) {}

  public start() {
    // 1. Check cron schedules (including wake catch-up!) on startup and every 30s
    const schedule = () => runInBackground(this.db.activity, 'Scheduled routines', this.tickSchedules());
    this.initialCron = setTimeout(schedule, 4_000);
    this.initialCron.unref();
    this.cronTimer = setInterval(schedule, 30_000);
    this.cronTimer.unref();

    // 2. Poll GitHub CI events & periodic health checks every 2 minutes
    const poll = () => runInBackground(this.db.activity, 'Routine checks', this.tickEventsAndChecks());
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
    if (!hasCronSchedule(rt))
      fail('Only routines with a cron schedule have a schedule switch.', 422);
    const nextEnabled = !rt.enabled;
    const updated: Routine = {
      ...rt,
      enabled: nextEnabled,
      // Don't catch up on time slots that passed while the schedule was off.
      lastScheduledSlot: nextEnabled ? formatMinuteSlot(new Date()) : rt.lastScheduledSlot,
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

      for (const rt of this.db.listRoutines()) {
        if (!rt.enabled || !rt.cronExpr || !hasCronSchedule(rt)) continue;
        if (this.db.getRoutine(rt.id)?.updatedAt !== rt.updatedAt) continue;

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
              await this.invokeRoutine(rt.id, { scheduledSlot: currentSlot, origin: 'routine_cron' });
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
            await this.invokeRoutine(rt.id, {
              scheduledSlot: dueSlot,
              origin: 'routine_cron',
            });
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

  private async tickEventsAndChecks() {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;
    try {
      for (const rt of this.db.listRoutines()) {
        if (!rt.enabled || this.db.getRoutine(rt.id)?.updatedAt !== rt.updatedAt) continue;
        try {
          if (rt.triggerKind === 'event' && rt.eventType === 'github_ci_failure') {
            await this.pollGithubCiRoutine(rt);
          } else if (rt.triggerKind === 'check' && rt.checkCommand) {
            await this.evaluateCheckRoutine(rt);
          }
        } catch (err) {
          this.db.activity.record(
            'Scheduler',
            `Routine check "${rt.title}" failed: ${err instanceof Error ? err.message : String(err)}`,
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
    const repoArg = project?.githubRemote ? `--repo ${project.githubRemote}` : '';

    const res = await execShell(
      `gh run list ${repoArg} --limit 6 --json databaseId,name,headBranch,headSha,conclusion,status,url`,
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
    const newFailures = items
      .filter(
        (i) =>
          i.status === 'completed' &&
          i.conclusion === 'failure' &&
          Number(i.databaseId) > lastSeenId
      )
      .sort((a, b) => a.databaseId - b.databaseId);

    if (newFailures.length === 0) {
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

    const failing = newFailures[newFailures.length - 1];
    // Update cursor immediately before dispatch so concurrent ticks never double-fire
    this.db.upsertRoutine({
      ...rt,
      dedupeCursor: String(Math.max(maxId, failing.databaseId)),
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

    const logRes = await execShell(
      `gh run view ${failing.databaseId} ${repoArg} --log-failed`,
      cwd,
      25_000
    );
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

  private async evaluateCheckRoutine(rt: Routine) {
    if (!rt.checkCommand) return;
    const cwd = this.resolveTargetRepo(rt);
    const res = await execShell(rt.checkCommand, cwd, 35_000);
    if (this.db.getRoutine(rt.id)?.updatedAt !== rt.updatedAt) return;
    const now = new Date().toISOString();

    if (res.code === 0) {
      this.db.upsertRoutine({
        ...rt,
        lastStatus: `Healthy (${new Date().toLocaleTimeString()})`,
        updatedAt: now,
      });
      return;
    }

    const outHash = crypto
      .createHash('sha1')
      .update(res.output.slice(0, 1200))
      .digest('hex')
      .slice(0, 10);
    if (rt.dedupeCursor === outHash) {
      return; // Same unfixed check output — don't spam duplicate runs
    }

    this.db.upsertRoutine({
      ...rt,
      dedupeCursor: outHash,
      updatedAt: now,
    });

    await this.invokeRoutine(rt.id, {
      origin: 'routine_check',
      templateVars: {
        OUTPUT: res.output.slice(0, 4000),
      },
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
    kind: 'solo' | 'check';
    solo?: SoloSession;
    run?: RunRecord;
  }> {
    const rt = this.db.getRoutine(routineId);
    if (!rt) throw new Error('Routine not found');

    const now = new Date().toISOString();
    const targetRepo = opts?.repoOverride || this.resolveTargetRepo(rt);
    const projectId =
      rt.projectId && rt.projectId !== 'all'
        ? rt.projectId
        : this.db.matchProjectForCwd(targetRepo);

    this.db.activity.record(
      'Scheduler',
      'Starting ' +
        rt.shape.replaceAll('_', ' ') +
        ' · ' +
        (opts?.origin ?? 'routine_manual').replaceAll('_', ' '),
      'info',
      projectId
    );
    // 1. Saved Check routine: run deterministic command and persist to SavedCheckSeries!
    if (rt.shape === 'saved_check') {
      const cmd = rt.checkCommand || 'git log -n 3 --oneline && git status --short';
      const checkOut = await execShell(cmd, targetRepo, 30_000);
      const firstLine =
        checkOut.output
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 3)
          .join(' · ')
          .slice(0, 180) || 'Check completed (clean)';

      const existingSeries = this.db
        .listSavedChecks()
        .find((s) => s.routineId === rt.id && s.projectId === projectId);
      const seriesId = existingSeries?.id ?? 'chk-' + crypto.randomUUID();
      if (!existingSeries) {
        this.db.versions.commit(`Created saved check · ${rt.title}`, () =>
          this.db.upsertSavedCheckSeries({
            id: seriesId,
            projectId,
            routineId: rt.id,
            title: rt.title,
            command: cmd,
            trendSummary: firstLine,
            lastRunAt: now,
          })
        );
      }
      const status: 'ok' | 'warn' =
        checkOut.code !== 0 || /\b(fail|failure|error)\b/i.test(checkOut.output) ? 'warn' : 'ok';

      const run: RunRecord = {
        id: `run-chk-${crypto.randomUUID().slice(0, 8)}`,
        projectId,
        goalId: rt.goalId,
        routineId: rt.id,
        sessionKind: 'check',
        provider: 'shell',
        origin: opts?.origin || 'routine_cron',
        originLabel: 'Saved Check Snapshot',
        title: rt.title,
        instruction: `$ cd ${targetRepo}\n$ ${cmd}\n\n${checkOut.output}`,
        status: 'ready',
        repoPath: targetRepo,
        branchName: 'main',
        diffStat: status === 'warn' ? 'Anomaly flagged' : 'Healthy',
        outcomeSummary: firstLine,
        costUsd: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.db.upsertRun(run);

      this.db.appendSavedCheckEntry({
        id: `chke-${crypto.randomUUID().slice(0, 8)}`,
        seriesId,
        runId: run.id,
        summary: firstLine,
        status,
        rawOutput: checkOut.output.slice(0, 4000),
        createdAt: now,
      });

      this.db.activity.record(
        'Checks',
        status === 'warn' ? 'Routine check flagged an anomaly' : 'Routine check passed',
        status === 'warn' ? 'warning' : 'info',
        projectId,
        Date.now() - Date.parse(now)
      );
      if (status === 'warn') {
        this.db.createInboxItem({
          projectId,
          routineId: rt.id,
          runId: run.id,
          kind: 'check_digest',
          categoryLabel: 'Saved Check Anomaly',
          title: rt.title,
          summary: firstLine,
          primaryAction: 'spawn_fix_run',
          primaryLabel: 'Spawn Fix Run',
          repoPath: targetRepo,
        });
      }

      this.recordInvocation(
        rt,
        `Saved snapshot (${new Date().toLocaleTimeString()})`,
        now,
        opts?.scheduledSlot
      );
      this.broadcast({ type: 'state.updated' });
      return { kind: 'check', run };
    }

    // 2. Multi-step routines ran as swarms, which were removed. Pipelines replace them.
    if (rt.shape === 'pipeline' && rt.steps && rt.steps.length > 1) {
      throw new Error('Multi-step routines are no longer supported. Create a Pipeline instead.');
    }

    // 3. Blueprint or Single Solo Prompt Routine
    let prompt = rt.promptTemplate;
    if (rt.shape === 'blueprint' && rt.blueprint) {
      const priorLedger = this.db.buildGoalLedgerPromptContext(rt.goalId);
      prompt = compileRsiBlueprint(
        { title: rt.title, targetRepo },
        rt.blueprint,
        opts?.focusOverride,
        priorLedger
      );
    } else if (opts?.templateVars) {
      for (const [k, v] of Object.entries(opts.templateVars)) {
        prompt = prompt.replaceAll(`{{${k}}}`, v);
      }
    } else {
      prompt = prompt.replace(
        '{{OUTPUT}}',
        '(Invoked manually on demand — inspect current workspace, git diff, and recent logs)'
      );
    }

    const origin =
      opts?.origin ||
      (rt.triggerKind === 'event'
        ? 'routine_ci'
        : rt.triggerKind === 'schedule'
          ? 'routine_cron'
          : rt.triggerKind === 'check'
            ? 'routine_check'
            : 'routine_manual');

    const originLabel =
      origin === 'routine_ci'
        ? `CI Event${opts?.externalEventId ? ` · ${opts.externalEventId}` : ''}`
        : origin === 'routine_cron'
          ? 'Scheduled Routine'
          : origin === 'routine_check'
            ? 'Check Trigger'
            : rt.goalId
              ? 'Goal Cycle'
              : 'Manual Routine';

    const solo = await this.orchestrator.dispatchSolo({
      provider: rt.provider,
      title: opts?.titleOverride || rt.title,
      prompt,
      repoPath: targetRepo,
      useWorktree: rt.workspaceMode === 'worktree',
      autonomyMode: 'autonomous',
      projectId,
      goalId: rt.goalId,
      routineId: rt.id,
      runOrigin: origin,
      runOriginLabel: originLabel,
      gateMode: rt.gateMode,
      externalEventId: opts?.externalEventId,
    });

    this.recordInvocation(
      rt,
      `Dispatched → ${solo.branchName || solo.id}`,
      now,
      opts?.scheduledSlot
    );
    this.broadcast({ type: 'state.updated' });

    return { kind: 'solo', solo, run: this.db.getRun(solo.id) };
  }

  // Clue refresh must never fall through to a command or dispatch a linked routine.
  async refreshReport(series: SavedCheckSeries) {
    if (!series.reportSources?.length || series.command || series.routineId)
      fail('Choose a standalone metrics report.', 409);
    return this.runStandalone(series);
  }

  private async runStandalone(series: SavedCheckSeries) {
    const proj = this.db.getProject(series.projectId);
    if (!proj) fail('Check project is unavailable.', 409);
    const createdAt = new Date().toISOString();
    let measurements: ReportSnapshot | undefined;
    let summary: string, status: 'ok' | 'warn', rawOutput: string;
    if (series.reportSources) {
      const settings = reportSettings(series.projectId, proj);
      const connections = reportConnections(settings);
      const providers = new Set(
        series.reportSources
          .map((s) => (s === 'chatSessions' ? connections.ga4 : connections[s]))
          .filter(Boolean)
      );
      this.db.activity.record(
        'Checks',
        'Collecting metrics · ' + ([...providers].join(', ') || 'No connections configured'),
        'info',
        proj.id
      );
      const report = await productReport(series.reportSources, {
        ...settings,
        period: series.reportPeriod,
      });
      measurements = report.snapshot;
      summary = rawOutput = report.summary;
      status = report.status;
    } else {
      if (!series.command) fail('This check needs a command or reporting sources.', 409);
      const root = series.targetRepo ?? proj.primaryRepo;
      if (!proj.repos.includes(root))
        fail('The saved check repository no longer belongs to this project.', 409);
      this.db.activity.record('Checks', 'Running saved command', 'info', proj.id);
      const out = await execShell(series.command, root, 25000);
      status = out.code === 0 ? 'ok' : 'warn';
      rawOutput = out.output.slice(0, 4000);
      summary =
        rawOutput
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 3)
          .join(' · ')
          .slice(0, 180) || (status === 'ok' ? 'Clean' : 'Command failed');
    }
    this.db.activity.record(
      'Checks',
      status === 'warn'
        ? series.reportSources
          ? 'Report incomplete · check source availability'
          : 'Saved command returned a warning'
        : 'Saved check completed',
      status === 'warn' ? 'warning' : 'info',
      proj.id,
      Date.now() - Date.parse(createdAt)
    );
    const entry: SavedCheckEntry = {
      id: 'chke-' + crypto.randomUUID(),
      seriesId: series.id,
      report: measurements,
      summary,
      status,
      rawOutput,
      createdAt,
    };
    this.db.appendSavedCheckEntry(entry);
    this.broadcast({ type: 'state.updated' });
    return entry;
  }

  public async runProjectChecksNow(projectId?: string, checkId?: string): Promise<number> {
    const checks = this.db
      .listSavedChecks()
      .filter((s) => !projectId || projectId === 'all' || s.projectId === projectId);
    const routines = this.db
      .listRoutines()
      .filter(
        (r) =>
          r.shape === 'saved_check' &&
          (!projectId || projectId === 'all' || r.projectId === projectId)
      );
    if (checkId) {
      const check = checks.find((s) => s.id === checkId);
      if (!check) fail('Saved check not found.', 404);
      const linked = routines.find(
        (r) =>
          r.id === check.routineId && (r.projectId === check.projectId || r.projectId === 'all')
      );
      if (linked) await this.invokeRoutine(linked.id, { origin: 'routine_manual' });
      else await this.runStandalone(check);
      return 1;
    }
    let count = 0;
    for (const routine of routines) {
      await this.invokeRoutine(routine.id, { origin: 'routine_manual' });
      count++;
    }
    for (const check of checks) {
      if (check.routineId && routines.some((r) => r.id === check.routineId)) continue;
      await this.runStandalone(check);
      count++;
    }
    return count;
  }
}
