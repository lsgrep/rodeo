import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentNames } from '@rodeo/protocol';
import {
  evaluateMeasure,
  reviewProviders,
  scoreCandidateMeasures,
  type Investigator,
  type MeasureVerdict,
  type PartCheck,
  type PartVerdict,
} from '@rodeo/protocol/pro';
import type { CommandRun, PartAgents } from './agents.js';
import {
  checkOut,
  checkOutIntegrated,
  compose,
  hold,
  ignoredPaths,
  keep,
  putAway,
  type IntegrateChildSource,
  type Source,
} from './files.js';
import { covers, probeSchema, reviewSchema, splitSchema, toSplit, verdictSchema } from './plan.js';
import {
  candidateLenses,
  checkPrompt,
  integratePrompt,
  probePrompt,
  questionMark,
  reviewPrompt,
  splitPrompt,
  workPrompt,
  wrongLessonsIn,
} from './prompts.js';
import type { Build, NewEvent, Part } from './record.js';
import { isPruned, parentOf, partOf, type Todo } from './rules.js';
import type { Site } from './store.js';

// One turn, from the record it started with to the event it ends with. The
// record here is a copy, so nothing that happens meanwhile can leak in.
export interface TurnInput {
  build: Build;
  todo: Todo;
  turn: string;
  agent?: Investigator;
  seats?: Investigator[];
  candidateBudget?: number;
  site: Pick<Site, 'dir' | 'start'>;
  agents: PartAgents;
  lessons?: string;
  signal: AbortSignal;
  progress: (headline: string) => void;
}
type Ended = Promise<NewEvent>;

function disputed(said: string) {
  const wrongLessons = wrongLessonsIn(said);
  return wrongLessons.length ? { wrongLessons } : {};
}

const own = (part: Part, commit: string): Source => ({ commit, paths: part.paths });

// Every active artifact a part stands on, all the way down.
function foundations(build: Build, part: Part): Source[] {
  const found = new Map<string, Source>();
  const add = (id: string) => {
    if (found.has(id)) return;
    const need = partOf(build, id);
    if (need.state === 'refuted' || isPruned(build, need)) return;
    need.needs.forEach(add);
    if (need.output && need.paths.length) found.set(id, own(need, need.output.commit));
  };
  for (let up: Part | undefined = part; up; up = parentOf(build, up)) up.needs.forEach(add);
  return [...found.values()];
}

const inside = (build: Build, part: Part) =>
  part.children
    .map((id) => partOf(build, id))
    .filter((child) => child.state !== 'refuted' && !isPruned(build, child))
    .flatMap((child) => (child.output && child.paths.length ? [own(child, child.output.commit)] : []));

// A turn that was stopped while its files were prepared never reaches an agent.
async function openCommit({ turn, site, signal }: TurnInput, commit: string, suffix = '') {
  const dir = await checkOut(site.dir, turn + suffix, commit);
  signal.throwIfAborted();
  return { commit, dir };
}

async function workspace(input: TurnInput, on: Source[], suffix = '') {
  const { build, todo, site } = input;
  const sources = [...foundations(build, partOf(build, todo.part)), ...on];
  return openCommit(input, await compose(site.dir, site.start, sources, 'Workspace'), suffix);
}

// Execute a planted-fault / known-bad positive control in a disposable worktree copy.
// Returns 'caught' ONLY when baseline passes AND the planted fault causes the check to fail.
async function verifyPositiveControl(
  input: TurnInput,
  baseCommit: string,
  discriminatingCommand: string,
  faultCommand: string
): Promise<{ control: 'caught' | 'missed'; baselineFailed: boolean; evidence: string }> {
  const { site, turn, agents, signal, progress } = input;
  progress('Running baseline & positive-control check');
  const cleanId = turn + '-base';
  const ctrlId = turn + '-ctrl';
  try {
    const cleanDir = await checkOut(site.dir, cleanId, baseCommit);
    const [baselineRun] = await agents.run(cleanDir, [discriminatingCommand], signal);
    signal.throwIfAborted();
    if (baselineRun.setup || baselineRun.status === 'unknown') {
      return {
        control: 'missed',
        baselineFailed: false,
        evidence: `Baseline check could not run cleanly: ${baselineRun.output.trim()}`,
      };
    }
    if (baselineRun.status === 'fail') {
      return {
        control: 'missed',
        baselineFailed: true,
        evidence: `Problem reproduced on baseline (command failed): ${baselineRun.output.trim()}`,
      };
    }

    const ctrlDir = await checkOut(site.dir, ctrlId, baseCommit);
    const [faultRun, catchRun] = await agents.run(ctrlDir, [faultCommand, discriminatingCommand], signal);
    signal.throwIfAborted();
    if (faultRun.setup || faultRun.status !== 'pass') {
      return {
        control: 'missed',
        baselineFailed: false,
        evidence: `Positive-control fault command failed to inject fault: ${faultRun.output.trim()}`,
      };
    }
    const missingTool =
      catchRun.exitCode === 127 && /(?:^|\s)([\w.+-]+): (?:command )?not found/.test(catchRun.output);
    if (!catchRun.setup && !missingTool && catchRun.status === 'fail') {
      return {
        control: 'caught',
        baselineFailed: false,
        evidence: `Baseline passed (${discriminatingCommand}); planted fault (${faultCommand}) caught with exit ${catchRun.exitCode}.`,
      };
    }
    return {
      control: 'missed',
      baselineFailed: false,
      evidence: `Positive control missed: check still passed (or could not verify) after planting fault (${faultCommand}).`,
    };
  } finally {
    await Promise.all([putAway(site.dir, cleanId).catch(() => {}), putAway(site.dir, ctrlId).catch(() => {})]);
  }
}

async function probe(input: TurnInput): Ended {
  const { build, todo, turn, agents, lessons, signal, progress } = input;
  const part = partOf(build, todo.part);
  const { commit, dir } = await workspace(input, []);
  const answer = await agents.ask(input.agent!, {
    action: 'probe',
    schema: probeSchema,
    prompt: probePrompt(build, part, lessons),
    ...{ dir, signal, progress },
  });

  const configuredControl = part.checks.find((c) => c.command && c.positiveControl);
  const selfAuthoredControl = !configuredControl;
  const discCmd = configuredControl?.command ?? answer.discriminatingCommand ?? undefined;
  const faultCmd = configuredControl?.positiveControl?.faultCommand ?? answer.plantedFaultCommand ?? undefined;

  let verdict = answer.verdict;
  let positiveControl: 'caught' | 'missed' | undefined;
  const rival = answer.rivalHypothesis?.trim();
  let report =
    rival && !answer.report.includes(rival)
      ? `${answer.report}\n\nRival hypothesis weighed: ${rival}`
      : answer.report;
  const verdicts: PartVerdict[] = [];

  if (verdict === 'refuted') {
    if (discCmd && faultCmd) {
      const ctrl = await verifyPositiveControl(input, commit, discCmd, faultCmd);
      if (ctrl.baselineFailed) {
        // Reality contradicted `refuted`: the bug reproduced on baseline!
        verdict = 'verified';
        report = `${report}\n\nBaseline reproduction caught the issue:\n${ctrl.evidence}`;
        verdicts.push({
          check: configuredControl?.id ?? 'probe-baseline',
          status: 'fail',
          evidence: ctrl.evidence.slice(-2000),
          by: 'rodeo',
        });
      } else {
        positiveControl = ctrl.control;
        report = `${report}\n\nPositive control: ${ctrl.evidence}`;
        verdicts.push({
          check: configuredControl?.id ?? 'probe-control',
          status: ctrl.control === 'caught' ? 'pass' : 'unknown',
          evidence: ctrl.evidence.slice(-2000),
          by: 'rodeo',
        });
        if (ctrl.control !== 'caught' && build.flow?.requirePositiveControl !== false) {
          verdict = 'inconclusive';
        }
      }
    } else if (build.flow?.requirePositiveControl !== false) {
      positiveControl = 'missed';
      verdict = 'inconclusive';
      report = `${report}\n\nCannot close as not-real without a passing positive control.`;
    }
  } else if (part.kind === 'finding' && part.checks.some((c) => c.command)) {
    const ran = await runCommands(input, part, dir);
    verdicts.push(...ran);
    if (ran.some((v) => v.status === 'fail') && verdict === 'verified') {
      verdict = 'inconclusive';
    }
  }

  await hold(input.site.dir, turn, commit);
  return {
    t: 'probed',
    part: part.id,
    turn,
    verdict,
    output: randomUUID(),
    commit,
    report: report.slice(-4000),
    verdicts,
    positiveControl,
    ...(verdict === 'refuted' && positiveControl === 'caught' && selfAuthoredControl
      ? {
          selfAuthoredControl: true,
          ...(discCmd && faultCmd ? { controlCommands: { check: discCmd, fault: faultCmd } } : {}),
        }
      : {}),
    reopenIf: answer.reopenIf ?? undefined,
    reframedPromise: answer.reframedPromise ?? undefined,
    ...disputed(answer.report),
  };
}

async function split(input: TurnInput): Ended {
  const { build, todo, turn, agents, lessons, signal, progress } = input;
  const part = partOf(build, todo.part);
  const { dir } = await workspace(input, inside(build, part));
  const current = part.children.map((id) => partOf(build, id));
  const taken = [...build.parts.keys()].filter((id) => !part.children.includes(id));
  const answer = await agents.ask(input.agent!, {
    action: 'split',
    schema: splitSchema({ current, within: part.paths, taken, ignored: (paths) => ignoredPaths(dir, paths) }),
    prompt: splitPrompt(build, part, lessons),
    ...{ dir, signal, progress },
  });
  const base = { part: part.id, turn };
  if (answer.question) return { t: 'ask', ...base, question: { kind: 'agent', ...answer.question } };
  return { t: 'planned', ...base, ...toSplit(answer, current) };
}

async function review(input: TurnInput): Ended {
  const { build, todo, turn, agents, signal, progress } = input;
  const part = partOf(build, todo.part);
  const { dir } = await workspace(input, inside(build, part));
  const { ok, findings } = await agents.ask(input.agent!, {
    action: 'split review',
    schema: reviewSchema,
    prompt: reviewPrompt(part),
    ...{ dir, signal, progress },
  });
  return { t: 'reviewed', part: part.id, turn, pass: ok, findings };
}

const questionSchema = z.object({
  question: z.string().trim().min(1).max(1200),
  options: z.array(z.string().trim().min(1).max(160)).max(4).default([]),
});

// A builder that needs a decision ends with one marked line.
export function questionIn(said: string) {
  const lastLine = said
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  if (!lastLine) return;
  const unwrapped = lastLine.replace(/^`+/, '').replace(/`+\s*$/, '').trim();
  if (!unwrapped.startsWith(questionMark)) return;
  const line = unwrapped.slice(questionMark.length).trim();
  try {
    const { question, options } = questionSchema.parse(JSON.parse(line));
    return { kind: 'agent' as const, text: question, options };
  } catch {
    return;
  }
}

async function runMeasures({ agents, signal, progress }: TurnInput, part: Part, dir: string): Promise<MeasureVerdict[]> {
  const measures = part.measures ?? [];
  if (!measures.length) return [];
  progress(measures.length === 1 ? 'Measuring 1 target' : `Measuring ${measures.length} targets`);
  const runs = await agents.run(
    dir,
    measures.map((m) => m.command),
    signal
  );
  signal.throwIfAborted();
  return measures.map((m, idx) => evaluateMeasure(m, runs[idx].output, runs[idx].exitCode, runs[idx].setup));
}

async function work(input: TurnInput): Ended {
  const { build, todo, turn, site, agents, lessons, signal, progress } = input;
  const part = partOf(build, todo.part);
  const unrestrictedRoot = part.id === build.root && !part.paths.length;
  const unmeasuredHillClimb =
    build.flow?.key === 'hill-climb' &&
    !(part.measures && part.measures.length > 0) &&
    !part.checks.some((c) => !!c.command);
  const rawDesired = unmeasuredHillClimb
    ? 1
    : Math.min(3, Math.max(1, part.candidates ?? build.flow?.candidates ?? 1));
  const desiredCandidates =
    input.candidateBudget !== undefined ? Math.min(rawDesired, Math.max(1, input.candidateBudget)) : rawDesired;

  // Fast single-candidate base case.
  if (desiredCandidates === 1) {
    const prior = part.last && part.paths.length ? [own(part, part.last.commit)] : [];
    const { commit: base, dir } =
      part.last && unrestrictedRoot
        ? await openCommit(input, part.last.commit)
        : await workspace(input, prior);
    const said = await agents.build(input.agent!, {
      id: turn,
      prompt: workPrompt(build, part, undefined, lessons),
      ...{ dir, signal, progress },
    });
    signal.throwIfAborted();
    const question = questionIn(said);
    const saved = await keep(site.dir, turn, base, part.paths, part.title, unrestrictedRoot);
    if (question) {
      return {
        t: 'ask',
        part: part.id,
        turn,
        question,
        ...(saved.files.length > 0
          ? {
              partial: {
                output: randomUUID(),
                commit: saved.commit,
                ...(input.agent ? { by: input.agent } : {}),
                files: saved.files,
                ...(saved.dropped.length ? { dropped: saved.dropped } : {}),
              },
            }
          : {}),
      };
    }
    return {
      t: 'made',
      part: part.id,
      turn,
      output: randomUUID(),
      report: said.slice(-4000),
      ...saved,
      ...disputed(said),
    };
  }

  // Parallel `fanout` (`compete` / `hill-climb`): run k isolated candidates across reserved vendor seats & lenses,
  // score checks + scalar Pareto measures/guardrails, and promote the strongest candidate draft.
  const roster: Investigator[] =
    input.seats && input.seats.length > 0
      ? input.seats
      : [
          input.agent!,
          ...reviewProviders(agents.connected(), input.agent!).filter((a) => a !== input.agent && !agents.taken(a)),
        ];
  const suffixes = Array.from({ length: desiredCandidates }, (_, i) => `-c${i + 1}`);
  type CandidateResult = {
    idx: number;
    seat: Investigator;
    said: string;
    question?: ReturnType<typeof questionIn>;
    saved?: Awaited<ReturnType<typeof keep>>;
    cmdsPass: boolean;
    measureVerdicts: MeasureVerdict[];
    eligible: boolean;
    score: number;
  };
  const runCandidate = async (sfx: string, idx: number): Promise<CandidateResult> => {
    const seat = roster[idx % roster.length];
    const lens = candidateLenses[idx % candidateLenses.length];
    const prior = part.last && part.paths.length ? [own(part, part.last.commit)] : [];
    const { commit: base, dir } =
      part.last && unrestrictedRoot
        ? await openCommit(input, part.last.commit, sfx)
        : await workspace(input, prior, sfx);
    const said = await agents.build(seat, {
      id: turn + sfx,
      prompt: workPrompt(build, part, lens, lessons),
      ...{ dir, signal, progress: (h) => progress(`[Candidate ${idx + 1}] ${h}`) },
    });
    signal.throwIfAborted();
    const question = questionIn(said);
    if (question) {
      return {
        idx,
        seat,
        said,
        question,
        cmdsPass: false,
        measureVerdicts: [],
        eligible: false,
        score: -1e9,
      };
    }
    const cmdVerdicts = await runCommands(input, part, dir);
    const measureVerdicts = await runMeasures(input, part, dir);
    const cmdsPass = cmdVerdicts.every((v) => v.status === 'pass');
    const mScore = scoreCandidateMeasures(part.measures ?? [], measureVerdicts);
    const saved = await keep(site.dir, turn + sfx, base, part.paths, part.title, unrestrictedRoot);
    return {
      idx,
      seat,
      said,
      saved,
      cmdsPass,
      measureVerdicts,
      eligible: cmdsPass && mScore.eligible,
      score: (cmdsPass ? 1000 : 0) + (mScore.eligible ? mScore.score : -1e6),
    };
  };

  try {
    // Respect reserved seat concurrency (`roster.length`) so single-lane vendors are never double-booked.
    const settledCandidates: PromiseSettledResult<CandidateResult>[] = [];
    const concurrency = Math.max(1, roster.length);
    for (let offset = 0; offset < suffixes.length; offset += concurrency) {
      const batch = suffixes.slice(offset, offset + concurrency);
      const batchSettled = await Promise.allSettled(batch.map((sfx, bIdx) => runCandidate(sfx, offset + bIdx)));
      settledCandidates.push(...batchSettled);
      signal.throwIfAborted();
    }
    const candidateErrors = settledCandidates.flatMap((r, idx) => {
      if (r.status !== 'rejected') return [];
      const seat = roster[idx % roster.length];
      const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
      return [`${agentNames[seat]}: ${msg.slice(0, 240)}`];
    });
    const fulfilled = settledCandidates
      .filter((r): r is PromiseFulfilledResult<CandidateResult> => r.status === 'fulfilled')
      .map((r) => r.value);
    if (!fulfilled.length) {
      const firstRejected = settledCandidates.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      throw firstRejected?.reason ?? Error('No parallel candidate completed.');
    }
    const charged = input.candidateBudget ?? desiredCandidates;
    const refund = Math.max(0, charged - fulfilled.length);
    const candidates = fulfilled.filter((c): c is CandidateResult & { saved: NonNullable<CandidateResult['saved']> } => !!c.saved);
    if (!candidates.length && fulfilled[0].question) {
      return { t: 'ask', part: part.id, turn, question: fulfilled[0].question };
    }
    candidates.sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.saved.files.length > 0) - Number(a.saved.files.length > 0) ||
        Number(!b.saved.dropped.length) - Number(!a.saved.dropped.length) ||
        a.idx - b.idx
    );
    const winner = candidates[0];
    await hold(site.dir, turn, winner.saved.commit);
    return {
      t: 'made',
      part: part.id,
      turn,
      output: randomUUID(),
      by: winner.seat,
      report: winner.said.slice(-4000),
      ...winner.saved,
      candidateCount: candidates.length,
      ...(candidateErrors.length ? { candidateErrors } : {}),
      ...(refund > 0 ? { refund } : {}),
      measureVerdicts: winner.measureVerdicts.length ? winner.measureVerdicts : undefined,
      ...disputed(winner.said),
    };
  } finally {
    await Promise.all(suffixes.map((sfx) => putAway(site.dir, turn + sfx).catch(() => {})));
  }
}

// Every file belongs to one part, so putting disjoint parts together needs no agent.
async function join({ build, todo, turn, site }: TurnInput): Ended {
  const part = partOf(build, todo.part);
  const sources = [...foundations(build, part), ...inside(build, part)];
  const commit = await compose(site.dir, site.start, sources, part.title);
  await hold(site.dir, turn, commit);
  const childAuthors = [
    ...new Set(
      part.children
        .map((id) => partOf(build, id))
        .filter((child) => child.state !== 'refuted' && !isPruned(build, child))
        .flatMap((child) => (child.output?.by ? [child.output.by] : []))
    ),
  ];
  const soleAuthor = childAuthors.length === 1 ? childAuthors[0] : undefined;
  return {
    t: 'made',
    part: part.id,
    turn,
    output: randomUUID(),
    commit,
    report: '',
    ...(soleAuthor ? { by: soleAuthor } : {}),
  };
}

// Seated `integrate` reducer when sibling parts edited overlapping files/interfaces.
async function integrate(input: TurnInput): Ended {
  const { build, todo, turn, site, agents, signal, progress } = input;
  const part = partOf(build, todo.part);
  const children: IntegrateChildSource[] = part.children
    .map((id) => partOf(build, id))
    .filter((child) => child.state !== 'refuted' && !isPruned(build, child))
    .flatMap((child) =>
      child.output && child.paths.length
        ? [{ id: child.id, title: child.title, commit: child.output.commit, paths: child.paths }]
        : []
    );
  const { commit: base, dir, patches } = await checkOutIntegrated(
    site.dir,
    turn,
    site.start,
    foundations(build, part),
    children
  );
  signal.throwIfAborted();
  const said = await agents.build(input.agent!, {
    id: turn,
    prompt: integratePrompt(build, part, patches),
    ...{ dir, signal, progress },
  });
  signal.throwIfAborted();
  const saved = await keep(site.dir, turn, base, part.paths, part.title, !part.paths.length);
  return { t: 'made', part: part.id, turn, output: randomUUID(), report: said.slice(-4000), ...saved };
}

const packages = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];

// What a command's result says about the part. A command that could not run
// says nothing, unless this part is the reason.
export function ranVerdict(part: Pick<Part, 'paths'>, check: PartCheck, run: CommandRun): PartVerdict {
  const verdict = (status: PartVerdict['status'], evidence: string): PartVerdict => ({
    ...{ check: check.id, status, evidence: evidence.trim().slice(-2000) },
    by: 'rodeo',
  });
  if (run.setup) {
    const mine =
      !part.paths.length || packages.some((file) => part.paths.some((path) => covers(path, file)));
    return verdict(mine ? 'fail' : 'unknown', 'Its packages did not install.\n' + run.output);
  }
  const missing = run.exitCode === 127 && /(?:^|\s)([\w.+-]+): (?:command )?not found/.exec(run.output)?.[1];
  if (missing && check.command?.split(/\s+/).includes(missing))
    return verdict('unknown', `The container where checks run does not have ${missing}.`);
  if (run.status === 'pass') return verdict('pass', run.output || 'It finished without an error.');
  return verdict(run.status, (run.exitCode === null ? '' : `Exit code ${run.exitCode}.\n`) + run.output);
}

async function runCommands({ agents, signal, progress }: TurnInput, part: Part, dir: string) {
  const checks = part.checks.filter((check) => check.command);
  if (!checks.length) return [];
  progress(checks.length === 1 ? 'Running 1 check' : `Running ${checks.length} checks`);
  const commands = checks.map((check) => check.command!);
  const runs = await agents.run(dir, commands, signal);
  signal.throwIfAborted();
  return checks.map((check, index) => ranVerdict(part, check, runs[index]));
}

// Commands and scalar measures first. If one fails, no agent is needed to say so.
// Otherwise an independent agent judges what is left, and nothing passes unverified.
async function check(input: TurnInput): Ended {
  const { build, todo, turn, agents, signal, progress } = input;
  const part = partOf(build, todo.part);
  const output = (part.draft ?? part.output)!;
  const auditingRefutation = output.proposedResolution === 'refuted';
  const unrestricted = (part.id === build.root && !part.paths.length) || part.reduceMode === 'integrate';
  const { dir } =
    part.id === build.root || unrestricted || part.kind === 'finding' || auditingRefutation
      ? await openCommit(input, output.commit)
      : await workspace(input, [own(part, output.commit)]);

  if (auditingRefutation) {
    const auditChecks: PartCheck[] = part.checks.filter((c) => !c.command).length
      ? part.checks.filter((c) => !c.command)
      : [{ id: part.checks[0]?.id ?? 'whole', text: part.checks[0]?.text ?? part.promise }];
    const agent = input.agent!;
    const answer = await agents.ask(agent, {
      action: 'part check',
      schema: verdictSchema(auditChecks.map((c) => c.id), []),
      prompt: checkPrompt(build, part, auditChecks, [], [], true),
      ...{ dir, signal, progress },
    });
    const verdicts = answer.checks.map(({ id, ...rest }): PartVerdict => ({ check: id, ...rest, by: agent }));
    const pass = verdicts.every((v) => v.status === 'pass');
    const wrong = verdicts.some((v) => v.status === 'fail');
    if (pass) {
      return {
        t: 'judged',
        part: part.id,
        turn,
        pass: true,
        verdicts,
        resolution: 'refuted',
        positiveControl: output.positiveControl,
        ...(output.reopenIf ? { reopenIf: output.reopenIf } : {}),
      };
    }
    return {
      t: 'judged',
      part: part.id,
      turn,
      pass: false,
      ...(wrong ? {} : { unsure: true }),
      verdicts,
    };
  }

  const ran = await runCommands(input, part, dir);
  const measureVerdicts = await runMeasures(input, part, dir);
  const base = {
    t: 'judged',
    part: part.id,
    turn,
    ...(measureVerdicts.length ? { measureVerdicts } : {}),
  } as const;
  const settledBy = new Map(ran.filter((verdict) => verdict.status !== 'unknown').map((v) => [v.check, v]));
  const open = part.checks.filter((item) => !settledBy.has(item.id));
  const failedCmd = ran.some((verdict) => verdict.status === 'fail');
  const failedMeasure = measureVerdicts.some((m) => m.status === 'fail');
  const unknownMeasure = measureVerdicts.some((m) => m.status === 'unknown');

  if ((failedCmd || failedMeasure) && !part.children.length) {
    const rest = open.map((item): PartVerdict => ({
      ...{ check: item.id, status: 'unknown', by: 'rodeo' },
      evidence: failedMeasure
        ? 'Not judged yet, because a metric target or guardrail failed first.'
        : 'Not judged yet, because a command failed first.',
    }));
    return { ...base, pass: false, verdicts: [...settledBy.values(), ...rest], refund: 1 };
  }

  if (!open.length) {
    const pass = !failedCmd && !failedMeasure && !unknownMeasure;
    return {
      ...base,
      pass,
      unsure: !pass && !failedCmd && !failedMeasure ? true : undefined,
      verdicts: part.checks.map((item) => settledBy.get(item.id)!),
      refund: 1,
    };
  }

  const agent = input.agent!;
  const activeChildIds = part.children.filter((id) => {
    const child = partOf(build, id);
    return child.state !== 'refuted' && !isPruned(build, child);
  });
  const answer = await agents.ask(agent, {
    action: 'part check',
    schema: verdictSchema(open.map((item) => item.id), activeChildIds),
    prompt: checkPrompt(build, part, open, ran, measureVerdicts, !!build.flow?.nearMissChallenge),
    ...{ dir, signal, progress },
  });
  const judged = answer.checks.map(({ id, ...rest }): PartVerdict => ({ check: id, ...rest, by: agent }));
  const verdicts = part.checks.map((item) => settledBy.get(item.id) ?? judged.find((v) => v.check === item.id)!);
  const pass = verdicts.every((verdict) => verdict.status === 'pass') && !failedMeasure && !unknownMeasure;
  const wrong = verdicts.some((verdict) => verdict.status === 'fail') || failedMeasure;
  if (pass || !wrong) return { ...base, pass, unsure: pass ? undefined : true, verdicts };
  return { ...base, pass, verdicts, blame: activeChildIds.length ? answer.blame : undefined };
}

const kinds = { split, review, probe, work, join, integrate, check };

export const takeTurn = (input: TurnInput): Ended => kinds[input.todo.kind](input);
