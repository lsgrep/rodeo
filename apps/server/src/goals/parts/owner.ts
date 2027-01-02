import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  goalMetrics,
  metricTargets,
  parseMeasuredValue,
  type RunRecord,
} from '@rodeo/protocol';
import {
  claimFlowFor,
  compilePipelineToClaim,
  maxPartsLimit,
  type ClaimRunSummary,
  type GoalPartsCommand,
  type GoalPartsDiff,
  type MeasureCriterion,
} from '@rodeo/protocol/pro';
import { eligible } from '../../apple/workspace.js';
import { RODEO_HOME, type RodeoDb } from '../../db/database.js';
import { fail } from '../../db/systemVersions.js';
import type { GitService } from '../../git/gitService.js';
import type { PartAgents } from './agents.js';
import { checkOut, closeSite, deliver, diffCommits, diffPreview, openSite, putAway, type SiteOrigin, type Source } from './files.js';
import type { ClaimMemory } from './memory.js';
import { rowsOf, wholeId } from './plan.js';
import type { Build, NewEvent, Part } from './record.js';
import { isPruned, partOf, settled, total } from './rules.js';
import type { Live, PartsRunner } from './runner.js';
import type { PartsStore } from './store.js';
import { partsView } from './view.js';

// What the owner can do, turned into events.

export interface OwnerDeps {
  db: Pick<RodeoDb, 'getGoal' | 'getProject'> &
    Partial<
      Pick<
        RodeoDb,
        | 'db'
        | 'getPipeline'
        | 'recordGoalMetric'
        | 'logGoalMeasurements'
        | 'getRun'
        | 'upsertRun'
        | 'getSolo'
        | 'upsertSolo'
        | 'addMessage'
        | 'worktrees'
      >
    >;
  git: Pick<GitService, 'isGitRepo' | 'hasCommits' | 'getRepoRoot' | 'freshWorktreeBase'> &
    Partial<Pick<GitService, 'provisionWorktreeAtCommit'>>;
  agents: PartAgents;
  runner: PartsRunner;
  store?: PartsStore;
  memory?: ClaimMemory;
  legacyBusy?: (goalId: string) => boolean;
  onSettledChange?: (goalId: string) => void;
}
type Of<A extends GoalPartsCommand['action']> = Extract<GoalPartsCommand, { action: A }>;

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '') || 'goal';

function part(build: Build, id: string) {
  return build.parts.get(id) ?? fail('That part is gone. Reload and try again.', 404);
}

function answer(build: Build, { part: id, note, turns, pass, expectedKind }: Of<'answer'>): NewEvent {
  const { question } = part(build, id);
  if (!question) return fail('This question has been answered.', 409);
  if (expectedKind !== undefined && question.kind !== expectedKind) {
    fail('The pending question changed while you were reviewing it. Reload and try again.', 409);
  }
  if (question.kind === 'plan') fail('Approve the parts, or say what has to change.', 409);
  if (question.kind === 'agent' && !note) fail('Write an answer.');
  if (question.kind === 'agent' && pass) fail('Answer the question first.', 409);
  if (question.kind === 'limit' && !turns && !pass) fail('Add turns, or say that it is right as it is.');
  if (question.kind === 'effect' && pass === undefined && !note && expectedKind !== 'effect') {
    fail('Confirm or hold this external action.');
  }
  if (turns && partOf(build, build.root).limit + turns > maxPartsLimit)
    fail(`A goal can use ${maxPartsLimit} turns at most.`);
  return { t: 'answer', part: id, note, turns, pass };
}

function change(build: Build, { part: id, promise, check }: Of<'change'>): NewEvent {
  part(build, id);
  if (!promise && !check) fail('Write the new promise or the new check.');
  const code = check && createHash('sha256').update(check).digest('hex').slice(0, 8);
  return {
    ...{ t: 'change', part: id, promise },
    check: check ? { id: 'owner-' + code, text: check, source: 'owner' } : undefined,
  };
}

function observeReading(build: Build, { part: id, observed, pass, evidence }: Of<'observe'>): NewEvent {
  const target = part(build, id);
  if (target.state !== 'observing') fail('This claim is not currently waiting on an observation window.', 409);
  return { t: 'woke', part: id, observed, pass, evidence };
}

// The owner's part of the record. Starting, accepting and removing also touch files.
export function ownerEvent(
  build: Build,
  command: Exclude<GoalPartsCommand, { action: 'build' | 'accept' | 'archive' | 'remove' }>
): NewEvent {
  const whole = partOf(build, build.root);
  switch (command.action) {
    case 'approve':
    case 'replan':
      if (whole.question?.kind !== 'plan') fail('There is no plan to decide on.', 409);
      return command.action === 'approve'
        ? { t: 'split', part: build.root }
        : { t: 'answer', part: build.root, note: command.note };
    case 'stop':
      if (build.stopped || build.accepted) fail('Nothing is running.', 409);
      return { t: 'stop' };
    case 'continue':
      if (!build.stopped) fail('It is already running.', 409);
      return { t: 'continue' };
    case 'answer':
      return answer(build, command);
    case 'change':
      return change(build, command);
    case 'observe':
      return observeReading(build, command);
  }
}

function collectDeliverableLeaves(build: Build, parent: Part): (Source & { message: string })[] {
  const active = parent.children
    .map((childId) => partOf(build, childId))
    .filter((child) => child.state === 'done' && !isPruned(build, child));
  const orderedIds = rowsOf(active)?.flat() ?? active.map((c) => c.id);
  const out: (Source & { message: string })[] = [];
  for (const id of orderedIds) {
    const child = partOf(build, id);
    if (child.children.length > 0 && child.reduceMode !== 'integrate') {
      out.push(...collectDeliverableLeaves(build, child));
    } else if (child.paths.length > 0 && child.output) {
      out.push({
        commit: child.output.commit,
        paths: child.paths,
        message: child.title + '\n\n' + child.promise,
      });
    }
  }
  return out;
}

export function owner({ db, git, agents, runner, store, memory, legacyBusy, onSettledChange }: OwnerDeps) {
  const starting = new Set<string>();

  const find = (goal: string): Live =>
    runner.goals.get(goal) ?? fail('This goal is not being built in parts.', 404);

  // The project's latest commit, a snapshot of an existing non-Git folder (`artifact_snapshot`),
  // or an empty folder when there is no project directory yet.
  async function origin(projectId: string): Promise<SiteOrigin | undefined> {
    const folder = db.getProject(projectId)?.primaryRepo;
    if (!folder) return;
    if (git.isGitRepo(folder) && git.hasCommits(folder)) {
      const repo = git.getRepoRoot(folder);
      const { baseCommit } = await git.freshWorktreeBase(repo);
      return baseCommit ? { repo, commit: baseCommit } : undefined;
    }
    if (existsSync(folder)) {
      return { snapshotDir: folder };
    }
    return undefined;
  }

  function oneLine(raw: unknown, max = 220): string {
    if (typeof raw !== 'string') return '';
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    return cleaned.length <= max ? cleaned : cleaned.slice(0, max - 1).trimEnd() + '…';
  }

  // Carry verified context from earlier Claim cycles and legacy `goal_runs` into a new
  // Claim build so agents do not repeat ruled-out levers or ignore measured baselines.
  function priorGoalNotes(goalId: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    const push = (line: string) => {
      if (!line || seen.has(line) || out.length >= 6) return;
      seen.add(line);
      out.push(line);
    };
    for (const run of (store?.listRuns(goalId) ?? []).slice(0, 3)) {
      const summary = oneLine(run.summary);
      if (summary) push(`[Prior cycle · ${run.flowName ?? 'Claim Flow'} · ${run.status}] ${summary}`);
    }
    if (db.db) {
      try {
        const rows = db.db
          .prepare('SELECT body FROM goal_runs WHERE goal = ? ORDER BY started DESC LIMIT 2')
          .all(goalId);
        for (const row of rows) {
          const parsed = JSON.parse(String(row.body)) as {
            diagnosis?: { summary?: string; limitingFactor?: string };
            rankings?: { outcome?: { detail?: string } }[];
          };
          const diag = oneLine(parsed.diagnosis?.summary);
          if (diag) push(`[Prior goal run diagnosis] ${diag}`);
          const limit = oneLine(parsed.diagnosis?.limitingFactor);
          if (limit) push(`[Prior limiting factor] ${limit}`);
          for (const rank of (parsed.rankings ?? []).slice(-2)) {
            const detail = oneLine(rank.outcome?.detail);
            if (detail && detail !== diag) push(`[Prior finding] ${detail}`);
          }
        }
      } catch {
        // Ignore when `goal_runs` table does not exist in lightweight unit-test DBs.
      }
    }
    return out;
  }

  function buildArchiveRecord(id: string, live: Live) {
    const { build, site, log } = live;
    const whole = partOf(build, build.root);
    const isRefuted = whole.state === 'refuted' && settled(build, build.root);
    const gated = [whole, ...[...build.parts.values()].filter((p) => p.id !== build.root)].find(
      (p) => !!p.question
    );
    const hasFailureGate = [...build.parts.values()].some(
      (p) => p.question && ['lost', 'stuck', 'fit', 'unsure', 'limit'].includes(p.question.kind)
    );
    const status: ClaimRunSummary['status'] = isRefuted
      ? 'refuted'
      : build.accepted
        ? 'accepted'
        : hasFailureGate
          ? 'failed'
          : 'stopped';
    const goal = db.getGoal(id);
    const projectId = goal?.projectId;
    const view = partsView(live, runner.resting(), {
      pastRuns: store?.listRuns(id),
      trackRecords: projectId ? memory?.listFlowTrackRecords(projectId) : undefined,
    });
    const headCommit =
      build.accepted?.commit ?? (whole.draft ?? whole.output ?? whole.last)?.commit ?? site.start;
    const finishedAt = build.accepted?.at ?? log.at(-1)?.at ?? new Date().toISOString();
    const latestReport = (whole.output ?? whole.draft ?? whole.last)?.report?.split('\n')[0]?.slice(0, 240);
    const summary =
      status === 'accepted' || status === 'refuted'
        ? whole.output?.report?.split('\n')[0]?.slice(0, 240) ||
          (isRefuted ? 'Proved not real with positive-control check.' : whole.promise.slice(0, 240))
        : gated?.question
          ? [gated.question.text, gated.question.detail?.split('\n')[0]].filter(Boolean).join(' — ').slice(0, 240)
          : latestReport || 'Stopped before completion.';
    const runSummary: ClaimRunSummary = {
      id: 'crun-' + randomUUID().slice(0, 8),
      ...(build.flow ? { flowKey: build.flow.key, flowName: build.flow.name } : {}),
      status,
      promise: whole.promise,
      summary,
      ...(build.accepted?.branch ? { branch: build.accepted.branch } : {}),
      ...(build.accepted?.folder ? { folder: build.accepted.folder } : {}),
      ...(headCommit ? { commit: headCommit } : {}),
      turnsUsed: total(build, whole),
      startedAt: log[0]?.at ?? finishedAt,
      finishedAt,
    };
    return { runSummary, view, headCommit };
  }

  // Archive a settled (`accepted` or `refuted`), `stopped`, or gated Claim run into `goal_part_runs`
  // so the Goal retains full multi-cycle history while clearing the active slot for the next cycle.
  async function archive(id: string): Promise<ClaimRunSummary> {
    await runner.restored;
    const live = find(id);
    const { build, site } = live;
    const whole = partOf(build, build.root);
    const isRefuted = whole.state === 'refuted' && settled(build, build.root);
    const isGatedIdle = live.running.size === 0 && [...build.parts.values()].some((p) => !!p.question);
    if (!build.accepted && !isRefuted && !build.stopped && !isGatedIdle) {
      fail('Stop or finish the current cycle before archiving it.', 409);
    }
    const { runSummary, view, headCommit } = buildArchiveRecord(id, live);
    const diff =
      headCommit && headCommit !== site.start
        ? await diffCommits(site.dir, site.start, headCommit).catch(() => undefined)
        : undefined;
    store?.archiveRun(id, runSummary, view, diff);
    const removed = runner.forget(id);
    if (removed) {
      const keepFolder = removed.log.some((event) => event.t === 'accept' && event.folder);
      const turns = [...removed.running.values()].map((turn) => turn.ended);
      void Promise.all([runner.restored, ...turns])
        .then(() => closeSite(removed.site.dir, keepFolder))
        .catch((error) => console.error('Goal parts:', error));
    }
    onSettledChange?.(id);
    return runSummary;
  }

  async function begin(id: string, cmd: Of<'build'>) {
    await runner.restored;
    const goal = db.getGoal(id);
    if (goal?.status !== 'active') return fail('Choose an active goal.', 409);
    if (starting.has(id)) fail('This goal is already starting.', 409);
    if (legacyBusy?.(id)) {
      fail('Wait for the active goal check or investigation on this goal to finish first.', 409);
    }
    const existing = runner.goals.get(id);
    if (existing) {
      const existingWhole = partOf(existing.build, existing.build.root);
      const canAutoArchive =
        !!existing.build.accepted ||
        (existingWhole.state === 'refuted' && settled(existing.build, existing.build.root));
      if (canAutoArchive) {
        await archive(id);
      } else {
        fail('This goal is already being built in parts.', 409);
      }
    }
    if (!agents.connected().length) fail('Connect an agent for isolated runs in System → Agents first.', 409);

    let flowKey = cmd.flow;
    let promise = cmd.promise;
    let checks = cmd.checks;
    let candidates: number | undefined;
    let reduceMode: 'compose' | 'integrate' | 'select' | undefined;
    const initialEvents: NewEvent[] = [];

    if (cmd.pipelineId) {
      const pipeline = db.getPipeline?.(cmd.pipelineId);
      if (!pipeline) fail('Pipeline not found.', 404);
      const compiled = compilePipelineToClaim(pipeline);
      flowKey ??= compiled.flow.key;
      promise = compiled.promise || promise;
      checks = [...(checks ?? []), ...compiled.checks];
      candidates = compiled.flow.candidates;
      reduceMode = compiled.reduceMode ?? compiled.flow.reduceMode;
      if (
        compiled.parts &&
        compiled.parts.length >= 2 &&
        compiled.fits?.length &&
        compiled.parts.every((p) => p.paths.every((path) => eligible(path)))
      ) {
        initialEvents.push(
          { t: 'start', part: wholeId, turn: 'pipeline-seed', kind: 'split', cost: 0 },
          {
            t: 'planned',
            part: wholeId,
            turn: 'pipeline-seed',
            parts: compiled.parts,
            fits: compiled.fits,
            summary: `Compiled ${compiled.parts.length} isolated workstreams from pipeline “${pipeline.title}”.`,
            ...(compiled.reduceMode ? { reduceMode: compiled.reduceMode } : {}),
          },
          { t: 'start', part: wholeId, turn: 'pipeline-review', kind: 'review', cost: 0 },
          {
            t: 'reviewed',
            part: wholeId,
            turn: 'pipeline-review',
            pass: true,
            findings: 'Pre-scoped pipeline workstreams validated.',
          }
        );
      }
    }

    if (flowKey && !claimFlowFor(flowKey)) fail(`Unknown Flow “${flowKey}”.`, 400);

    // Promote owner-authored command checks to reusable Project Checks and inherit prior Project Checks.
    for (const chk of cmd.checks ?? []) {
      if (chk.source === 'owner' && chk.command?.trim()) {
        memory?.saveProjectCheck?.(goal.projectId, chk);
      }
    }
    const savedProjectChecks = memory?.listProjectChecks?.(goal.projectId) ?? [];
    if (savedProjectChecks.length > 0) {
      const existingList = checks ? [...checks] : [];
      const seenCommands = new Set(existingList.map((c) => c.command?.trim()).filter(Boolean));
      const seenIds = new Set(existingList.map((c) => c.id));
      for (const saved of savedProjectChecks) {
        if (existingList.length >= 12) break;
        const cmdText = saved.command?.trim();
        if ((cmdText && seenCommands.has(cmdText)) || seenIds.has(saved.id)) continue;
        existingList.push(saved);
        if (cmdText) seenCommands.add(cmdText);
        seenIds.add(saved.id);
      }
      checks = existingList;
    }

    const priorNotes = priorGoalNotes(id);
    const targets = goalMetrics(goal);
    const unprobedTargets = !goal.metricProbeCommand?.trim()
      ? targets.filter(
          (t) => !(cmd.measures ?? []).some((m) => m.metric.toLowerCase() === t.metricLabel.toLowerCase())
        )
      : [];
    const outcomeTarget = unprobedTargets.length
      ? unprobedTargets
          .map((t) => `${t.metricLabel}: ${t.currentValue || t.baselineValue || 'unmeasured'} → ${t.targetValue}`)
          .join(', ')
      : undefined;

    starting.add(id);
    const dir = join(RODEO_HOME, 'goal-files', slugOf(goal.title) + '-' + randomUUID().slice(0, 8));
    try {
      const from = await origin(goal.projectId);
      const start = await openSite(dir, from);
      const repoPath = from && 'repo' in from ? from.repo : undefined;

      // Freeze missing `baseline` readings on `site.start` before any agent writes code.
      let resolvedMeasures: MeasureCriterion[] | undefined = cmd.measures
        ? structuredClone(cmd.measures)
        : undefined;
      const unbaselined = resolvedMeasures?.filter((m) => m.baseline === undefined) ?? [];
      if (unbaselined.length > 0) {
        const baseTurn = 'baseline-init';
        try {
          const baseDir = await checkOut(dir, baseTurn, start);
          const runs = await agents.run(
            baseDir,
            unbaselined.map((m) => m.command),
            new AbortController().signal
          );
          unbaselined.forEach((m, idx) => {
            const run = runs[idx];
            if (run && !run.setup && run.status === 'pass') {
              const parsed = parseMeasuredValue(run.output);
              if (parsed !== undefined) m.baseline = parsed;
            }
          });
        } finally {
          await putAway(dir, baseTurn).catch(() => {});
        }
      }

      runner.begin(
        { goal: id, dir, repo: repoPath, start },
        {
          t: 'goal',
          id: wholeId,
          title: goal.title,
          promise,
          limit: cmd.limit,
          ...(flowKey ? { flow: flowKey } : {}),
          ...(cmd.gate ? { gate: cmd.gate } : {}),
          ...(cmd.maxDepth !== undefined ? { maxDepth: cmd.maxDepth } : {}),
          ...(checks?.length ? { checks } : {}),
          ...(resolvedMeasures?.length ? { measures: resolvedMeasures } : {}),
          ...(cmd.observe ? { observe: cmd.observe } : {}),
          ...(candidates ? { candidates } : {}),
          ...(reduceMode ? { reduceMode } : {}),
          ...(priorNotes.length ? { notes: priorNotes } : {}),
          ...(outcomeTarget ? { outcomeTarget } : {}),
        },
        initialEvents
      );
    } catch (error) {
      await closeSite(dir).catch(() => {});
      throw error;
    } finally {
      starting.delete(id);
    }
  }

  async function accept(id: string) {
    await runner.restored;
    const live = find(id);
    const { build, site } = live;
    const whole = partOf(build, build.root);
    if (build.accepted) fail('You accepted this result already.', 409);
    if (whole.state === 'refuted') fail('This claim was closed as not real, so there are no changes to deliver.', 409);
    if (!settled(build, build.root) || !whole.output) return fail('Every part has to be finished first.', 409);
    const checked = whole.output.commit;
    const parts = collectDeliverableLeaves(build, whole);
    const confirm = () => {
      if (runner.goals.get(id) !== live || !settled(live.build, build.root) || whole.output?.commit !== checked)
        fail('The result changed just now. Look at it again.', 409);
    };
    const result = await deliver(site.dir, site, {
      checked,
      parts,
      name: slugOf(whole.title),
      wholeMessage: whole.title + '\n\n' + whole.promise,
      confirm,
    });

    const recordAcceptance = () => {
      runner.send(live, { t: 'accept', ...result });

      // Record accepted delivery + verified measurements into the Goal's durable ledger & metric readings.
      const goal = db.getGoal(id);
      const runId = 'run-goal-' + result.commit.slice(0, 12);
      if (goal && db.upsertRun && !db.getRun?.(runId)) {
        const now = new Date().toISOString();
        try {
          db.upsertRun({
            id: runId,
            projectId: goal.projectId,
            goalId: id,
            sessionKind: 'solo',
            provider: whole.output!.by ?? 'claude',
            origin: 'quick_launch',
            originLabel: build.flow?.name ?? 'Goal Claim Flow',
            title: whole.title,
            instruction: whole.promise,
            status: 'ready',
            repoPath: site.repo ?? result.folder ?? '',
            ...(result.folder ? { worktreePath: result.folder } : {}),
            branchName: result.branch ?? 'main',
            diffStat: 'Verified delivery',
            outcomeSummary:
              whole.output!.report?.slice(0, 400) ||
              `Delivered from Goal “${whole.title}” (${result.branch ?? result.commit.slice(0, 7)})`,
            createdAt: live.log[0]?.at ?? now,
            updatedAt: now,
          });
        } catch {
          // Ignore in minimal test DB mocks
        }
      }
      if (goal && db.recordGoalMetric) {
        const targets = metricTargets(goal);
        const passedMeasures = (whole.measureVerdicts ?? []).filter(
          (mv) => mv.status === 'pass' && mv.observed !== undefined
        );
        const matched = passedMeasures.flatMap((mv) => {
          const exact = targets.find((t) => t.metricLabel.toLowerCase() === mv.metric.toLowerCase());
          const fallback = !exact && targets.length === 1 && !mv.guardrail ? targets[0] : undefined;
          const hit = exact ?? fallback;
          return hit ? [{ metricLabel: hit.metricLabel, value: String(mv.observed!) }] : [];
        });
        const primaryObserved =
          matched[0]?.value ??
          (passedMeasures.find((m) => !m.guardrail)?.observed !== undefined
            ? String(passedMeasures.find((m) => !m.guardrail)!.observed)
            : undefined);
        try {
          db.recordGoalMetric(
            id,
            {
              runId,
              title: `${whole.title}${result.branch ? ` · ${result.branch}` : ''}`,
              ...(primaryObserved !== undefined ? { measuredValue: primaryObserved } : {}),
              ...(matched.length ? { measurements: matched } : {}),
              summary:
                whole.output!.report?.split('\n')[0]?.slice(0, 280) ||
                `Verified via ${build.flow?.name ?? 'Claim Flow'} (${total(build, whole)} turns)`,
              createdAt: new Date().toISOString(),
            },
            passedMeasures.length ? 'probe' : 'agent'
          );
        } catch {
          // Ignore metric recording errors in minimal test DB mocks
        }
      }
    };

    if (db.db && !db.db.isTransaction) {
      db.db.exec('BEGIN IMMEDIATE');
      try {
        recordAcceptance();
        db.db.exec('COMMIT');
      } catch (err) {
        db.db.exec('ROLLBACK');
        throw err;
      }
    } else {
      recordAcceptance();
    }
    onSettledChange?.(id);
  }

  async function diff(id: string, runId?: string): Promise<GoalPartsDiff> {
    if (runId && store) {
      const archived = store.getRun(id, runId);
      if (!archived) fail('Archived Claim run not found.', 404);
      return (
        archived.diff ?? {
          baseCommit: '',
          headCommit: archived.summary.commit ?? '',
          stat: 'No diff stored for this run',
          files: [],
          patch: '',
        }
      );
    }
    const { site, head } = review(id);
    return diffCommits(site.dir, site.start, head);
  }

  function review(id: string) {
    const { build, site } = find(id);
    const whole = partOf(build, build.root);
    const head =
      build.accepted?.commit ??
      (whole.draft ?? whole.output ?? whole.last)?.commit ??
      site.start;
    return { site, head };
  }

  async function preview(id: string, commit: string, path: string) {
    const { site, head } = review(id);
    if (commit !== head) fail('The goal changed. Reopen the diff to refresh it.', 409);
    return diffPreview(site.dir, site.start, head, path);
  }

  async function openStudio(id: string): Promise<{ runId: string; branch?: string; worktreePath?: string }> {
    const live = find(id);
    const { build, site } = live;
    const whole = partOf(build, build.root);
    if (!build.accepted) fail('Accept the finished result first to open its branch in Studio.', 409);
    const goal = db.getGoal(id);
    if (!goal || !db.upsertRun) fail('Studio runs are unavailable for this host.', 409);
    const runId = 'run-goal-' + build.accepted.commit.slice(0, 12);
    const soloId = 'solo-goal-' + build.accepted.commit.slice(0, 12);
    const existing = db.getRun?.(runId);
    if (existing?.sessionId && existing.worktreePath && db.getSolo?.(existing.sessionId, false)) {
      return { runId: existing.id, branch: existing.branchName, worktreePath: existing.worktreePath };
    }
    const now = new Date().toISOString();
    let repoPath = site.repo ?? build.accepted.folder ?? '';
    let worktreePath = build.accepted.folder;
    let branchName = build.accepted.branch ?? 'main';
    let baseBranch = 'main';
    if (site.repo && git.provisionWorktreeAtCommit) {
      const wt = git.provisionWorktreeAtCommit(
        site.repo,
        slugOf(whole.title),
        build.accepted.commit,
        'rodeo/goal-studio'
      );
      repoPath = wt.repoPath;
      worktreePath = wt.worktreePath;
      branchName = wt.branchName;
      baseBranch = wt.baseBranch;
      if (wt.isolated && db.worktrees) {
        try {
          db.worktrees.track({
            projectId: goal.projectId,
            sessionId: soloId,
            repoPath: wt.repoPath,
            worktreePath: wt.worktreePath,
            branchName: wt.branchName,
            baseBranch,
          });
        } catch {
          // Ignore duplicate worktree tracking in tests
        }
      }
    }
    const diffSummary = await diffCommits(site.dir, site.start, build.accepted.commit).catch(() => undefined);
    const diffStat = diffSummary?.stat ?? 'Verified delivery';
    const provider = whole.output?.by ?? 'claude';
    const outcomeSummary =
      whole.output?.report?.slice(0, 400) ||
      `Delivered from Goal “${whole.title}” (${build.accepted.branch ?? build.accepted.commit.slice(0, 7)})`;
    const createdAt = live.log[0]?.at ?? now;
    if (db.upsertSolo) {
      db.upsertSolo({
        id: soloId,
        provider,
        title: whole.title,
        summary: outcomeSummary.slice(0, 140),
        origin: 'rodeo',
        cwd: worktreePath || repoPath,
        ...(worktreePath ? { worktreePath } : {}),
        branchName,
        leaseMode: 'idle',
        status: 'ready',
        diffStat,
        createdAt,
        updatedAt: now,
      });
      db.addMessage?.({
        id: `${soloId}-m1`,
        targetId: soloId,
        author: 'Owner',
        provider: 'system',
        roleKind: 'user',
        text: whole.promise,
        createdAt,
      });
      db.addMessage?.({
        id: `${soloId}-m2`,
        targetId: soloId,
        author: build.flow?.name ?? 'Goal Claim Flow',
        provider,
        roleKind: 'assistant',
        text: whole.output?.report || outcomeSummary,
        createdAt: now,
      });
    }
    const run: RunRecord = {
      id: runId,
      projectId: goal.projectId,
      goalId: id,
      ...(db.upsertSolo ? { sessionId: soloId } : {}),
      sessionKind: 'solo',
      provider,
      origin: 'quick_launch',
      originLabel: build.flow?.name ?? 'Goal Claim Flow',
      title: whole.title,
      instruction: whole.promise,
      status: 'ready',
      repoPath,
      ...(worktreePath ? { worktreePath } : {}),
      branchName,
      diffStat,
      outcomeSummary,
      createdAt,
      updatedAt: now,
    };
    db.upsertRun(run);
    onSettledChange?.(id);
    return { runId, branch: branchName, worktreePath };
  }

  // Forget the parts at once. Their files go when clean-up at start and every
  // stopped turn have ended, because both may write until then. An accepted folder
  // stays, even if building went on since. Files that cannot be deleted only take
  // up space.
  function remove(id: string, clearHistory = false) {
    if (clearHistory) {
      store?.clearRuns(id);
    } else if (store) {
      const existing = runner.goals.get(id);
      if (existing) {
        const whole = partOf(existing.build, existing.build.root);
        const isRefuted = whole.state === 'refuted' && settled(existing.build, existing.build.root);
        if (!existing.build.accepted && !isRefuted && (total(existing.build, whole) > 0 || existing.log.length > 1)) {
          const { runSummary, view } = buildArchiveRecord(id, existing);
          store.archiveRun(id, runSummary, view);
        }
      }
    }
    const live = runner.forget(id);
    if (!live) {
      onSettledChange?.(id);
      return;
    }
    const accepted = live.log.some((event) => event.t === 'accept' && event.folder);
    const turns = [...live.running.values()].map((turn) => turn.ended);
    void Promise.all([runner.restored, ...turns])
      .then(() => closeSite(live.site.dir, accepted))
      .catch((error) => console.error('Goal parts:', error));
    onSettledChange?.(id);
  }

  return {
    find,
    begin,
    accept,
    archive,
    diff,
    preview,
    openStudio,
    remove,
    send(id: string, command: Parameters<typeof ownerEvent>[1]) {
      const live = find(id);
      if ('revision' in command && command.revision !== undefined && command.revision !== live.log.length) {
        fail('This gate changed while you were reviewing it. Reload and try again.', 409);
      }
      if (!runner.send(live, ownerEvent(live.build, command))) fail('That no longer applies. Reload and try again.', 409);
      onSettledChange?.(id);
    },
  };
}
