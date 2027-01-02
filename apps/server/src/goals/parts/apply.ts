import { claimFlowFor, evaluateMeasure, type PartCheck, type PartPlan } from '@rodeo/protocol/pro';
import type { Blame, Build, NewEvent, OpenTurn, Part, PartEvent } from './record.js';
import { partRules } from './record.js';
import { free, isPruned, latest, parentOf, partOf, restingOn, total } from './rules.js';

// How each event changes the record. An event returns false when it no longer
// applies, such as a result for a turn that has already ended.

const resting = (part: Part): Part['state'] => (part.children.length ? 'inside' : 'open');

function newPart(plan: PartPlan, limit: number, parent?: string): Part {
  return {
    ...structuredClone(plan),
    kind: plan.kind ?? 'artifact',
    parent,
    children: [],
    limit,
    spent: 0,
    contract: 1,
    state: 'open',
    fails: 0,
    unsure: 0,
    lost: 0,
    misfits: 0,
    replans: 0,
    pivots: 0,
    replan: false,
    approved: false,
    notes: [],
    verdicts: [],
  };
}

function clearQuestion(part: Part) {
  if (part.state === 'owner') part.state = part.before ?? resting(part);
  part.question = undefined;
  part.before = undefined;
}

// Whatever is above a reopened part is not finished either. A turn already
// running up there can no longer count.
function reopen(build: Build, part: Part) {
  for (let up: Part | undefined = part; up; up = parentOf(build, up)) {
    up.turn = undefined;
    if (up !== part) {
      clearQuestion(up);
      if (up.children.length) up.plan = undefined;
    }
    if (up.state === 'done' || up.state === 'refuted') {
      up.state = resting(up);
      up.resolution = undefined;
    }
  }
}

// A new promise or check: earlier results no longer answer it.
function renew(build: Build, part: Part) {
  part.contract++;
  part.fails = part.unsure = part.lost = 0;
  part.lostBy = undefined;
  part.resolution = undefined;
  part.positiveControl = undefined;
  clearQuestion(part);
  reopen(build, part);
}

// The turn a result belongs to, if it is still open.
function close(build: Build, e: { part: string; turn: string; refund?: number }) {
  const part = build.parts.get(e.part);
  const turn = part?.turn;
  if (!part || !turn || turn.id !== e.turn) return;
  part.turn = undefined;
  part.spent -= Math.min(e.refund ?? 0, turn.cost);
  return { part, turn };
}

function remove(build: Build, id: string) {
  for (const child of partOf(build, id).children) remove(build, child);
  build.parts.delete(id);
}

// A finished or pruned part returns the turns it did not use to the part above.
function giveBack(build: Build, part: Part) {
  if (part.parent !== undefined) part.limit -= Math.max(0, free(build, part));
}

// Abort running turns on dependents when an upstream `finding` premise flips or reframes.
function abortFindingDependents(build: Build, findingId: string) {
  for (const depId of restingOn(build, findingId)) {
    const dep = build.parts.get(depId);
    if (!dep) continue;
    dep.turn = undefined;
  }
}

function abortSubtree(build: Build, parent: Part) {
  for (const cid of parent.children) {
    const child = build.parts.get(cid);
    if (!child) continue;
    child.turn = undefined;
    clearQuestion(child);
    abortSubtree(build, child);
  }
}
// Abort running turns and return unused budget on any nodes pruned by a refuted dependency.
function pruneDependents(build: Build) {
  for (const part of build.parts.values()) {
    if (!isPruned(build, part)) continue;
    part.turn = undefined;
    clearQuestion(part);
    giveBack(build, part);
  }
}

const planned = (checks: PartCheck[]) => checks.filter((check) => !check.source);
const contractText = (plan: PartPlan) =>
  JSON.stringify([
    plan.kind ?? 'artifact',
    plan.promise,
    [...plan.paths].sort(),
    planned(plan.checks).map((c) => [c.text, c.command]),
    (plan.measures ?? []).map((m) => [m.id, m.command, m.direction, m.target, m.minDelta, m.guardrail]),
  ]);

const sameNeeds = (a: PartPlan, b: PartPlan) =>
  JSON.stringify([...a.needs].sort()) === JSON.stringify([...b.needs].sort());

// A part that is still in the new split keeps its result unless its own
// promise, files or checks changed. Checks found along the way stay for good.
// A turn that was given other parts to stand on can no longer count.
function carryOver(build: Build, part: Part, plan: PartPlan) {
  const changed = contractText(part) !== contractText(plan);
  const found = part.checks.filter((c) => c.source && !plan.checks.some((n) => n.id === c.id));
  if (!sameNeeds(part, plan)) part.turn = undefined;
  Object.assign(part, structuredClone(plan), {
    kind: plan.kind ?? part.kind ?? 'artifact',
    checks: [...structuredClone(plan.checks), ...found],
  });
  if (changed) renew(build, part);
}

function becomeParts(build: Build, part: Part) {
  const { plan } = part;
  if (!plan) return false;
  const ownChildren = new Set(part.children);
  if (
    plan.parts.some((p) => {
      if (p.id === build.root || p.id === part.id) return true;
      const existing = build.parts.get(p.id);
      return !!existing && !ownChildren.has(p.id);
    })
  ) {
    return false;
  }
  const next = new Set(plan.parts.map((p) => p.id));
  for (const id of part.children.filter((child) => !next.has(child))) {
    part.spent += total(build, partOf(build, id));
    remove(build, id);
  }
  clearQuestion(part);
  part.children = plan.parts.map((p) => p.id);
  if (plan.reduceMode) part.reduceMode = plan.reduceMode;
  Object.assign(part, {
    approved: true,
    replan: false,
    pivotReason: undefined,
    plan: undefined,
    fails: 0,
    misfits: 0,
  });
  Object.assign(part, { state: 'inside', resolution: undefined, draft: undefined, output: undefined, last: undefined });
  const kept = part.checks.filter((c) => c.source || !c.between);
  part.checks = [...kept, ...structuredClone(plan.fits).filter((f) => !kept.some((c) => c.id === f.id))];
  for (const check of part.checks) check.between = check.between?.filter((id) => next.has(id));
  const fresh = plan.parts.filter((p) => !build.parts.has(p.id));
  part.children = part.children.filter((id) => build.parts.has(id));
  const share = Math.floor((free(build, part) * (1 - partRules.keep)) / (fresh.length || 1));
  for (const p of plan.parts) {
    const old = build.parts.get(p.id);
    if (old) carryOver(build, old, p);
    else build.parts.set(p.id, newPart(p, Math.max(0, share), part.id));
  }
  part.children = plan.parts.map((p) => p.id);
  return true;
}

// The parts are right alone and wrong together. The first time, the part at
// fault gets the failure as a new check. After that the split itself is in doubt.
function misfit(build: Build, part: Part, blame: Blame[], turn: string) {
  const inside = blame.filter((b) => part.children.includes(b.part));
  if (++part.misfits >= 2 || !inside.length) {
    part.replan = true;
    part.replans++;
    return;
  }
  for (const [index, { part: id, text }] of inside.entries()) {
    const child = partOf(build, id);
    child.checks.push({ id: ['joint', turn, index].join('-'), text, source: 'joint' });
    renew(build, child);
  }
}

function probed(build: Build, e: Extract<PartEvent, { t: 'probed' }>) {
  const open = close(build, e);
  if (!open) return false;
  const { part, turn } = open;
  part.verdicts = e.verdicts;
  part.lost = 0;
  part.lostBy = undefined;

  // Hard invariant #2: `refuted` ("not-real") requires a passing positive control
  // unless positive controls are explicitly disabled on the active Flow.
  const needsControl = build.flow?.requirePositiveControl !== false;
  if (e.verdict === 'refuted' && needsControl && e.positiveControl !== 'caught') {
    part.last = {
      id: e.output,
      commit: e.commit,
      contract: part.contract,
      from: turn.from,
      by: turn.agent,
      report: e.report,
    };
    part.positiveControl = e.positiveControl ?? 'missed';
    part.resolution = 'inconclusive';
    part.unsure++;
    return true;
  }

  if (e.verdict === 'refuted') {
    const out = {
      id: e.output,
      commit: e.commit,
      contract: part.contract,
      from: turn.from,
      by: turn.agent,
      report: e.report,
      ...(e.selfAuthoredControl
        ? {
            proposedResolution: 'refuted' as const,
            positiveControl: e.positiveControl,
            reopenIf: e.reopenIf,
            controlCommands: e.controlCommands,
          }
        : {}),
    };
    if (e.selfAuthoredControl) {
      // Non-self-grading rule (Invariant #1): when the probing agent invented its own
      // positive-control commands, hold as a draft so a second vendor audits it via `check`.
      part.draft = out;
      part.last = out;
      part.positiveControl = e.positiveControl;
      part.reopenIf = e.reopenIf;
      return true;
    }
    part.output = out;
    part.positiveControl = e.positiveControl;
    part.reopenIf = e.reopenIf;
    part.resolution = 'refuted';
    Object.assign(part, { draft: undefined, state: 'refuted', fails: 0, unsure: 0, probed: true });
    giveBack(build, part);
    pruneDependents(build);
    return true;
  }

  if (e.verdict === 'reframed' && e.reframedPromise) {
    const cap = build.flow?.maxPivots ?? 2;
    if (part.pivots >= cap) {
      part.last = {
        id: e.output,
        commit: e.commit,
        contract: part.contract,
        from: turn.from,
        by: turn.agent,
        report: e.report,
      };
      part.resolution = 'inconclusive';
      part.unsure++;
      return true;
    }
    const fromPromise = part.promise;
    part.probed = true;
    part.pivots++;
    build.pivots.push({
      at: e.at,
      part: part.id,
      fromPromise,
      toPromise: e.reframedPromise,
      reason: e.report,
    });
    if (part.id === build.root) {
      // Immutable upward contracts (Invariant #5): root reframing guides decomposition
      // without overwriting the owner's root promise.
      part.notes.push(`Reframed diagnosis (${e.reframedPromise}): ${e.report}`);
      part.unsure = 0;
      return true;
    }
    part.promise = e.reframedPromise;
    part.notes.push(`Reframed premise: ${e.report}`);
    if (part.kind === 'finding') abortFindingDependents(build, part.id);
    renew(build, part);
    return true;
  }

  if (e.verdict === 'verified') {
    part.probed = true;
    if (part.kind === 'finding') {
      // Non-self-grading rule: a finding probe produces a draft that an independent vendor checks,
      // unless deterministic commands already settled every check.
      const allDeterministic =
        part.checks.length > 0 &&
        part.checks.every((c) => !!c.command) &&
        e.verdicts.length >= part.checks.length &&
        e.verdicts.every((v) => v.status === 'pass' && v.by === 'rodeo');
      const out = {
        id: e.output,
        commit: e.commit,
        contract: part.contract,
        from: turn.from,
        by: turn.agent,
        report: e.report,
      };
      if (allDeterministic) {
        const prevId = part.output?.id;
        part.output = out;
        part.resolution = 'verified';
        Object.assign(part, { draft: undefined, state: 'done', fails: 0, unsure: 0 });
        if (prevId && prevId !== out.id) abortFindingDependents(build, part.id);
        giveBack(build, part);
      } else {
        part.draft = out;
        part.last = out;
      }
      return true;
    }
    // Root `probeFirst` confirmed premise is real -> proceed to build/split with probe report attached.
    if (e.report) part.notes.push(`Verified premise: ${e.report}`);
    part.unsure = 0;
    return true;
  }

  // inconclusive
  part.last = {
    id: e.output,
    commit: e.commit,
    contract: part.contract,
    from: turn.from,
    by: turn.agent,
    report: e.report,
  };
  part.resolution = 'inconclusive';
  part.positiveControl = e.positiveControl;
  // On a root goal with a deferred external outcome (observe/outcomeTarget), an inconclusive
  // initial premise probe (without a failed positive control) should carry its findings into
  // decomposition rather than looping into "Nobody could verify the whole."
  if (part.id === build.root && (part.observe || build.outcomeTarget) && e.positiveControl !== 'missed') {
    part.probed = true;
    part.unsure = 0;
    if (e.report) part.notes.push(`Initial probe (external outcome deferred): ${e.report}`);
    return true;
  }
  part.unsure++;
  return true;
}

function judged(build: Build, e: Extract<PartEvent, { t: 'judged' }>) {
  const open = close(build, e);
  if (!open) return false;
  const { part, turn } = open;
  const output = part.draft ?? part.output;
  if (!output) return true;
  part.verdicts = e.verdicts;
  if (e.measureVerdicts) part.measureVerdicts = e.measureVerdicts;
  if (e.positiveControl) part.positiveControl = e.positiveControl;
  if (e.reopenIf) part.reopenIf = e.reopenIf;
  part.lost = 0;
  part.lostBy = undefined;

  const needsControl = build.flow?.requirePositiveControl !== false;
  if (e.pass && e.resolution === 'refuted') {
    if (needsControl && (e.positiveControl ?? output.positiveControl) !== 'caught') {
      part.resolution = 'inconclusive';
      part.unsure++;
      return true;
    }
    const { proposedResolution: _ignored, ...cleanOutput } = output;
    part.output = { ...cleanOutput, from: turn.from, contract: part.contract, measureVerdicts: e.measureVerdicts };
    part.positiveControl = e.positiveControl ?? output.positiveControl;
    part.reopenIf = e.reopenIf ?? output.reopenIf;
    part.resolution = 'refuted';
    Object.assign(part, { draft: undefined, state: 'refuted', fails: 0, unsure: 0, misfits: 0, probed: true });
    giveBack(build, part);
    pruneDependents(build);
    return true;
  }

  if (e.pass) {
    const prevId = part.output?.id;
    part.output = {
      ...output,
      from: turn.from,
      contract: part.contract,
      measureVerdicts: e.measureVerdicts ?? output.measureVerdicts,
    };
    if (part.kind === 'finding' && prevId && prevId !== part.output.id) {
      abortFindingDependents(build, part.id);
    }
    // If this claim carries an unexecuted world-time observation window, gate on external
    // rollout approval first (if not yet approved), then park in `observing`.
    if (part.observe && part.resolution !== 'verified') {
      part.draft = undefined;
      part.fails = 0;
      part.unsure = 0;
      part.state = part.effectApproved ? 'observing' : resting(part);
      return true;
    }
    part.resolution = 'verified';
    Object.assign(part, { draft: undefined, state: 'done', fails: 0, unsure: 0, misfits: 0 });
    giveBack(build, part);
    return true;
  }
  if (e.unsure) {
    part.resolution = 'inconclusive';
    part.unsure++;
    return true;
  }
  const rejectedRefutation = output.proposedResolution === 'refuted';
  Object.assign(part, {
    draft: undefined,
    output: undefined,
    state: resting(part),
    unsure: 0,
    resolution: undefined,
    ...(rejectedRefutation ? { positiveControl: undefined, reopenIf: undefined } : {}),
  });
  part.fails++;
  if (!part.children.length) return true;
  const failed = new Set(e.verdicts.filter((v) => v.status === 'fail').map((v) => v.check));
  for (const check of part.checks) if (failed.has(check.id)) check.source ??= 'joint';
  misfit(build, part, e.blame ?? [], turn.id);
  return true;
}

function answered(build: Build, e: Extract<PartEvent, { t: 'answer' }>) {
  const part = build.parts.get(e.part);
  if (!part?.question) return false;
  const { kind, text } = part.question;
  clearQuestion(part);
  part.lost = 0;
  part.lostBy = undefined;
  if (kind === 'unsure') {
    part.unsure = 0;
    if (!e.pass && part.observe && part.output && part.effectApproved && part.resolution !== 'verified') {
      part.state = 'observing';
      return true;
    }
  } else if (kind !== 'lost' && kind !== 'limit' && kind !== 'effect') {
    part.fails = part.unsure = 0;
  }
  if (e.note) part.notes.push(kind === 'agent' ? text + ' → ' + e.note : e.note);
  if (e.turns) for (let up: Part | undefined = part; up; up = parentOf(build, up)) up.limit += e.turns;
  if (kind === 'plan') part.plan = undefined;
  if (kind === 'fit' || kind === 'stuck') {
    part.replans = 0;
    part.pivots = 0;
  }
  if (kind === 'effect') {
    if (e.pass === false) {
      build.stopped = true;
      return true;
    }
    part.effectApproved = true;
    if (part.observe && part.output) {
      part.state = 'observing';
    } else if (
      part.kind === 'effect' &&
      !part.paths.length &&
      !part.children.length &&
      !part.checks.some((c) => !!c.command)
    ) {
      part.output = {
        id: 'effect-' + part.id + '-' + part.contract,
        commit: '',
        contract: part.contract,
        from: latest(build, part),
        report: e.note || 'Approved external action.',
      };
      if (part.observe) {
        part.state = 'observing';
      } else {
        part.resolution = 'verified';
        part.state = 'done';
        giveBack(build, part);
      }
    }
    return true;
  }
  const output = part.draft ?? part.output ?? part.last;
  if (!e.pass || !output) return true;
  // The owner says it is right as it stands.
  part.output = { ...output, from: latest(build, part), contract: part.contract };
  part.resolution = 'verified';
  Object.assign(part, {
    draft: undefined,
    plan: undefined,
    state: 'done',
    fails: 0,
    unsure: 0,
    replan: false,
    misfits: 0,
  });
  part.verdicts = part.checks.map(({ id: check }) => {
    const before = part.verdicts.find((v) => v.check === check);
    return before?.status === 'pass'
      ? before
      : { check, status: 'pass', evidence: e.note || 'You said this is right.', by: 'owner' };
  });
  giveBack(build, part);
  return true;
}

function changed(build: Build, e: Extract<PartEvent, { t: 'change' }>) {
  const part = build.parts.get(e.part);
  if (!part) return false;
  if (e.promise) part.promise = e.promise;
  if (e.check) part.checks.push(structuredClone(e.check));
  renew(build, part);
  if (part.kind === 'finding') abortFindingDependents(build, part.id);
  // A different promise for something already split may need different parts.
  if (e.promise && part.children.length) Object.assign(part, { replan: true, replans: 0 });
  part.plan = undefined;
  build.accepted = undefined;
  return true;
}

type Handlers = { [K in PartEvent['t']]: (build: Build, e: Extract<PartEvent, { t: K }>) => boolean };

const on: Handlers = {
  goal(build, e) {
    const {
      id,
      title,
      promise,
      limit,
      flow: flowKey,
      gate,
      maxDepth,
      checks: extraChecks,
      measures,
      observe,
      candidates,
      reduceMode,
      notes: initialNotes,
      outcomeTarget,
    } = e;
    const resolvedFlow = flowKey ? claimFlowFor(flowKey) : undefined;
    build.flow = resolvedFlow;
    if (maxDepth !== undefined) build.maxDepth = maxDepth;
    if (outcomeTarget) build.outcomeTarget = outcomeTarget;
    // Preserve classic `pause_on_plan` when neither `gate` nor `flow` is set on legacy events.
    build.gate = gate ?? resolvedFlow?.gate ?? 'pause_on_plan';
    const whole: PartCheck = {
      id: 'whole',
      text:
        outcomeTarget || observe
          ? 'The workspace deliverable fulfills its local scope, checks, and safety constraints, and reports any unmeasured external target gap honestly.'
          : 'The finished result delivers what the goal promises.',
    };
    const checks = [whole, ...(extraChecks ? structuredClone(extraChecks) : [])];
    build.root = id;
    const root = newPart(
      {
        id,
        title,
        kind: 'artifact',
        promise,
        needs: [],
        paths: [],
        checks,
        measures: measures ? structuredClone(measures) : undefined,
        observe: observe ? structuredClone(observe) : undefined,
        candidates: candidates ?? resolvedFlow?.candidates,
        reduceMode: reduceMode ?? resolvedFlow?.reduceMode,
      },
      limit
    );
    if (initialNotes?.length) root.notes.push(...initialNotes);
    if (build.gate === 'autonomous') root.approved = true;
    build.parts.set(id, root);
    return true;
  },
  start(build, e) {
    const part = build.parts.get(e.part);
    if (!part || part.turn || part.state === 'observing') return false;
    const { turn: id, kind, agent, cost, at } = e;
    const turn: OpenTurn = { id, kind, agent, cost, at, from: latest(build, part) };
    part.turn = turn;
    part.spent += cost;
    return true;
  },
  lost(build, e) {
    const open = close(build, e);
    if (open && e.why === 'agent') {
      open.part.lost++;
      if (open.turn.agent) {
        open.part.lostBy = [...(open.part.lostBy ?? []), open.turn.agent];
      }
    }
    return !!open;
  },
  planned(build, e) {
    const open = close(build, e);
    if (!open) return false;
    const { parts, fits, summary, reduceMode } = structuredClone(e);
    open.part.plan = { parts, fits, summary, reduceMode, by: open.turn.agent };
    open.part.lost = 0;
    open.part.lostBy = undefined;
    return true;
  },
  reviewed(build, e) {
    const open = close(build, e);
    if (!open?.part.plan) return false;
    Object.assign(open.part.plan, { ok: e.pass, findings: e.findings });
    open.part.lost = 0;
    open.part.lostBy = undefined;
    if (!e.pass) open.part.fails++;
    return true;
  },
  split: (build, e) => becomeParts(build, partOf(build, e.part)),
  probed,
  pivoted(build, e) {
    const part = build.parts.get(e.part);
    if (!part || part.turn || part.replan) return false;
    abortSubtree(build, part);
    part.replan = true;
    part.replans++;
    part.pivots++;
    part.pivotReason = e.reason;
    part.plan = undefined;
    build.pivots.push({
      at: e.at,
      part: part.id,
      fromPromise: part.promise,
      toPromise: part.promise,
      reason: e.reason,
      refutedPartId: e.refutedPartId,
    });
    return true;
  },
  made(build, e) {
    const open = close(build, e);
    if (!open) return false;
    const { part, turn } = open;
    const { output: id, commit, report, by, files, dropped, candidateCount, candidateErrors, measureVerdicts } = e;
    part.draft = {
      id,
      commit,
      contract: part.contract,
      from: turn.from,
      by: by ?? turn.agent,
      report,
      files,
      dropped,
      candidateCount,
      candidateErrors,
      measureVerdicts,
    };
    part.last = part.draft;
    if (measureVerdicts) part.measureVerdicts = measureVerdicts;
    part.unsure = part.lost = 0;
    part.lostBy = undefined;
    if (part.state === 'done' || part.state === 'refuted') {
      part.state = resting(part);
      part.resolution = undefined;
    }
    return true;
  },
  judged,
  observe(build, e) {
    const part = build.parts.get(e.part);
    if (!part || part.turn) return false;
    part.observe = structuredClone(e.spec);
    part.state = 'observing';
    return true;
  },
  woke(build, e) {
    const part = build.parts.get(e.part);
    if (!part || part.state !== 'observing') return false;
    const spec = part.observe;
    const readingSuffix = e.observed !== undefined ? ` [reading: ${e.observed}]` : '';
    if (e.evidence || readingSuffix) {
      part.notes.push(
        `Observation (${spec?.description ?? 'window'}): ${[e.evidence, readingSuffix.trim()].filter(Boolean).join(' ')}`
      );
    }

    // Never falsely verify a post-release `reading`/`routine` observation when its deadline
    // expires with zero external data: retain the observation spec (clearing the elapsed deadline)
    // and escalate to the `unsure` Gate so the owner decides whether to wait or override.
    if (e.expired || (!spec?.command && e.pass === undefined && e.observed === undefined && !e.measurements)) {
      part.observe = spec ? { ...spec, untilAt: undefined } : undefined;
      part.resolution = 'inconclusive';
      part.unsure = Math.max(2, part.unsure + 2);
      part.state = resting(part);
      return true;
    }

    let evaluatedPass = e.pass;
    if (part.measures?.length && (e.observed !== undefined || e.measurements)) {
      const targetMeasure = part.measures.find((m) => !m.guardrail) ?? part.measures[0];
      const evaluated: ReturnType<typeof evaluateMeasure>[] = [];
      for (const m of part.measures) {
        const key = m.metric.toLowerCase();
        const val =
          e.measurements && Object.hasOwn(e.measurements, key)
            ? e.measurements[key]
            : m.id === targetMeasure.id
              ? e.observed
              : undefined;
        if (val === undefined) continue;
        evaluated.push(evaluateMeasure(m, String(val), 0));
      }
      if (evaluated.length > 0) {
        const updatedIds = new Set(evaluated.map((v) => v.measure));
        const remaining = (part.measureVerdicts ?? []).filter((v) => !updatedIds.has(v.measure));
        part.measureVerdicts = [...evaluated, ...remaining];
        if (evaluated.some((v) => v.status === 'fail')) {
          evaluatedPass = false;
        } else if (evaluatedPass === undefined && !spec?.command) {
          evaluatedPass = evaluated.every((v) => v.status === 'pass');
        }
      }
    }

    if (evaluatedPass === true && part.output) {
      part.observe = undefined;
      part.state = 'done';
      part.resolution = 'verified';
      giveBack(build, part);
      return true;
    }
    if (evaluatedPass === false) {
      // Retain observation contract across repair (clearing any already-past deadline) and require fresh rollout approval.
      part.observe =
        spec?.untilAt && Date.parse(spec.untilAt) <= Date.parse(e.at) ? { ...spec, untilAt: undefined } : spec;
      part.effectApproved = false;
      part.state = resting(part);
      part.output = undefined;
      part.fails++;
      return true;
    }
    // Automated wakeup command: clear observe spec and schedule a deterministic `check` turn.
    part.observe = undefined;
    if (spec?.command && !part.checks.some((c) => c.id === 'observe-cmd')) {
      part.checks.push({
        id: 'observe-cmd',
        text: spec.description,
        command: spec.command,
        source: 'probe',
      });
    }
    if (part.output) {
      part.draft = part.output;
      part.output = undefined;
    }
    part.state = resting(part);
    return true;
  },
  lesson(build, e) {
    if (!build.lessonsCaptured.includes(e.text)) build.lessonsCaptured.push(e.text);
    return true;
  },
  topup(build, e) {
    partOf(build, e.part).limit += e.by;
    return true;
  },
  ask(build, e) {
    const closed = e.turn ? close(build, { part: e.part, turn: e.turn }) : undefined;
    const part = e.turn ? closed?.part : build.parts.get(e.part);
    if (!part || part.turn || part.state === 'owner') return false;
    if (e.partial) {
      part.last = {
        id: e.partial.output,
        commit: e.partial.commit,
        contract: part.contract,
        from: closed?.turn.from ?? latest(build, part),
        by: e.partial.by,
        files: e.partial.files,
        dropped: e.partial.dropped,
      };
    }
    part.before = part.state;
    part.state = 'owner';
    part.question = structuredClone(e.question);
    return true;
  },
  answer: answered,
  change: changed,
  stop(build) {
    for (const part of build.parts.values()) part.turn = undefined;
    build.stopped = true;
    return true;
  },
  continue(build) {
    build.stopped = false;
    return true;
  },
  accept(build, { commit, branch, folder, at }) {
    build.accepted = { commit, branch, folder, at };
    return true;
  },
};

export function apply(build: Build, event: PartEvent): boolean {
  const handler = on[event.t] as (build: Build, e: PartEvent) => boolean;
  return handler(build, event);
}

export function replay(events: PartEvent[]): Build {
  const build: Build = {
    root: '',
    parts: new Map(),
    gate: 'pause_on_plan',
    pivots: [],
    lessonsCaptured: [],
    stopped: false,
  };
  for (const event of events) apply(build, event);
  return build;
}

export const stamp = (event: NewEvent, at = new Date().toISOString()) => ({ ...event, at }) as PartEvent;
