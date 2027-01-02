import type { PartTurnKind } from '@rodeo/protocol';
import type { Build, NewEvent, Output, Part, PartRules } from './record.js';

// RIP-0020 & RIP-0021 rules for what may start in the unified Claim DAG.
// Pure functions of the record: no clock, no files, no agent.
// The same record always gives the same answer.

export const partOf = (build: Build, id: string): Part => {
  const part = build.parts.get(id);
  if (!part) throw Error('Unknown part ' + id);
  return part;
};
export const parentOf = (build: Build, part: Part) =>
  part.parent === undefined ? undefined : partOf(build, part.parent);

export const total = (build: Build, part: Part): number =>
  part.spent + part.children.reduce((sum, id) => sum + total(build, partOf(build, id)), 0);

// What a part may still use itself, once everything inside it has its share.
export const free = (build: Build, part: Part) =>
  part.limit - part.spent - part.children.reduce((sum, id) => sum + partOf(build, id).limit, 0);

// True when any upstream claim in `part.needs` settled as `refuted` (transitively).
export function isPruned(build: Build, part: Part, seen = new Set<string>()): boolean {
  if (seen.has(part.id)) return false;
  seen.add(part.id);
  return part.needs.some((id) => {
    const dep = build.parts.get(id);
    return !!dep && (dep.state === 'refuted' || isPruned(build, dep, seen));
  });
}

// Active (non-refuted, non-pruned) dependencies + children this node combines.
const activeChildren = (build: Build, part: Part) =>
  part.children.filter((id) => {
    const child = partOf(build, id);
    return child.state !== 'refuted' && !isPruned(build, child);
  });

const inputs = (build: Build, part: Part) => [...part.needs, ...activeChildren(build, part)];

export const latest = (build: Build, part: Part): Record<string, string> =>
  Object.fromEntries(
    inputs(build, part).flatMap((id) => {
      const output = build.parts.get(id)?.output;
      return output ? [[id, output.id]] : [];
    })
  );

// The promise has not moved and every active belief/artifact it was built on is still the latest.
export const current = (build: Build, part: Part, output = part.output) =>
  !isPruned(build, part) &&
  !!output &&
  output.contract === part.contract &&
  inputs(build, part).every((id) => {
    const dep = build.parts.get(id);
    return !!dep && dep.output?.id === output.from[id];
  });

// Default replan / pivot ceiling when no Flow overrides it.
const maxReplans = 2;
const replanCap = (build: Build) => build.flow?.maxPivots ?? maxReplans;

type Seen = Map<string, boolean>;

// Whether a child branch inside a parent has reached a terminal disposition
// (verified, refuted with positive control, or pruned because its premise was refuted).
function branchSettled(build: Build, id: string, seen: Seen): boolean {
  const part = partOf(build, id);
  if (isPruned(build, part)) return true;
  if (part.state === 'refuted' && part.output) return true;
  return settled(build, id, seen);
}

// True when a refuted hypothesis pruned a deliverable child and no rival verified
// hypothesis-backed deliverable in the same split replaced it yet.
function hasUnreplacedPrunedWork(build: Build, part: Part): boolean {
  const children = part.children.map((id) => partOf(build, id));
  const prunedArtifacts = children.filter((c) => c.kind !== 'finding' && isPruned(build, c));
  if (!prunedArtifacts.length) return false;
  const verifiedFindingIds = new Set(
    children.filter((c) => c.kind === 'finding' && c.state === 'done').map((c) => c.id)
  );
  const hasSurvivingRivalArtifact = children.some(
    (c) =>
      c.kind !== 'finding' &&
      !isPruned(build, c) &&
      c.needs.some((needId) => verifiedFindingIds.has(needId))
  );
  return !hasSurvivingRivalArtifact;
}

// True when a divided parent still has its planned deliverable coverage intact.
function hasSurvivingDeliverable(build: Build, part: Part): boolean {
  if (!part.children.length) return true;
  if (hasUnreplacedPrunedWork(build, part)) return false;
  const active = activeChildren(build, part).map((id) => partOf(build, id));
  if (!active.length) return false;
  if (part.kind === 'finding') return true;
  return active.some((child) => child.kind !== 'finding');
}

// Finished all the way down: this claim, everything active inside it, and everything it rests on.
export function settled(build: Build, id: string, seen: Seen = new Map()): boolean {
  const known = seen.get(id);
  if (known !== undefined) return known;
  const part = build.parts.get(id);
  if (!part) return false;
  if (id === build.root && part.state === 'refuted' && !!part.output) {
    seen.set(id, true);
    return true;
  }
  const yes =
    !isPruned(build, part) &&
    part.state === 'done' &&
    current(build, part) &&
    hasSurvivingDeliverable(build, part) &&
    part.needs.every((need) => settled(build, need, seen)) &&
    part.children.every((child) => branchSettled(build, child, seen));
  seen.set(id, yes);
  return yes;
}

export const depth = (build: Build, part: Part): number => {
  const parent = parentOf(build, part);
  return parent ? depth(build, parent) + 1 : 0;
};
const canSplit = (build: Build, part: Part, rules: PartRules) =>
  part.kind !== 'finding' && depth(build, part) < (build.maxDepth ?? rules.depth);

// Nothing starts inside a part that is pruned, refuted, observing, waits for the owner,
// waits for a new split, or waits for an upstream dependency to be verified.
function blocked(build: Build, part: Part, seen: Seen): boolean {
  if (isPruned(build, part) || part.state === 'refuted' || part.state === 'observing') return true;
  if (!part.needs.every((id) => settled(build, id, seen))) return true;
  const parent = parentOf(build, part);
  return (
    !!parent &&
    (parent.state === 'owner' || parent.state === 'observing' || parent.replan || blocked(build, parent, seen))
  );
}

// Still the same promise, the same active things inside, and the same upstream findings.
// If only an upstream artifact changed, check it again before redoing it; if an upstream
// finding changed, the work must be redone against the new diagnosis.
const same = (build: Build, part: Part, output: Output) =>
  output.contract === part.contract &&
  activeChildren(build, part).every((id) => partOf(build, id).output?.id === output.from[id]) &&
  part.needs.every((id) => {
    const dep = build.parts.get(id);
    if (!dep || dep.kind !== 'finding' || dep.state === 'refuted' || isPruned(build, dep)) return true;
    return dep.output?.id === output.from[id];
  });

function shouldProbeRootFirst(build: Build, part: Part): boolean {
  if (part.parent !== undefined || !build.flow?.probeFirst || part.probed || part.children.length || part.draft) {
    return false;
  }
  // When a check explicitly defines a positiveControl, always run the premise probe first.
  if (part.checks.some((c) => !!c.positiveControl)) return true;
  // Save turns when the owner already supplied a deterministic failing command check on root.
  const hasUserCommand = part.checks.some((c) => c.id !== 'whole' && !c.id.startsWith('proj-check-') && !!c.command);
  return !hasUserCommand;
}

// True when an external step or post-build rollout requires explicit owner approval (`effect` Gate).
function needsEffectApproval(build: Build, part: Part): boolean {
  if (part.effectApproved) return false;
  if (part.kind === 'effect') return true;
  // Build-then-observe claims finish and verify local code first, then gate before external rollout / observation.
  return !!(part.observe && part.resolution !== 'verified' && part.output && current(build, part));
}

function nextKind(build: Build, part: Part, rules: PartRules, seen: Seen): PartTurnKind | undefined {
  const { plan, draft, output } = part;
  const cap = replanCap(build);
  if (needsEffectApproval(build, part)) return undefined;
  if (part.observe && part.effectApproved && part.output && current(build, part) && part.resolution !== 'verified') {
    return undefined;
  }
  if (plan) {
    if (plan.ok === undefined) return 'review';
    return plan.ok || part.fails >= rules.tries ? undefined : 'split';
  }
  if (part.replan) return part.replans > cap ? undefined : 'split';
  if (draft?.proposedResolution === 'refuted') return same(build, part, draft) ? 'check' : 'probe';

  // Epistemic premise probe on root (`probeFirst`) or on any `finding` claim.
  if (shouldProbeRootFirst(build, part)) return 'probe';
  if (part.kind === 'finding') {
    if (draft) return same(build, part, draft) ? 'check' : 'probe';
    if (part.state === 'done') return current(build, part) ? undefined : 'probe';
    if (part.fails >= rules.tries) return undefined;
    return 'probe';
  }

  if (part.children.length) {
    if (!part.children.every((id) => branchSettled(build, id, seen))) return;
    if (!hasSurvivingDeliverable(build, part)) return;
    const combine: PartTurnKind = part.reduceMode === 'integrate' ? 'integrate' : 'join';
    if (draft) return same(build, part, draft) ? 'check' : combine;
    if (part.state === 'done' && current(build, part)) return;
    return output && same(build, part, output) ? 'check' : combine;
  }

  if (draft) return same(build, part, draft) ? 'check' : 'work';
  if (part.state === 'done') {
    if (current(build, part)) return;
    return output && same(build, part, output) ? 'check' : 'work';
  }
  if (part.parent === undefined && canSplit(build, part, rules)) {
    // Measured hill-climb iterates multi-round candidate mutations before splitting;
    // other elastic flows (plus `autonomous-solve` when a deterministic root command check exists)
    // try `direct` whole once and decompose on first failure.
    const hillClimbRounds = build.flow?.key === 'hill-climb' && (part.measures?.length ?? 0) > 0 ? rules.tries : 1;
    const hasRootCommandCheck = part.checks.some(
      (c) => c.id !== 'whole' && !c.id.startsWith('proj-check-') && !!c.command
    );
    const isElastic = !!build.flow?.elastic || (build.flow?.key === 'autonomous-solve' && hasRootCommandCheck);
    if (isElastic && part.fails < hillClimbRounds) return 'work';
    return 'split';
  }
  if (part.fails >= rules.tries) return canSplit(build, part, rules) ? 'split' : undefined;
  return 'work';
}

export interface Todo {
  part: string;
  kind: PartTurnKind;
}

const first: PartTurnKind[] = ['check', 'join', 'integrate', 'review', 'probe', 'split', 'work'];

// Everything that could start now, with the turns that unblock others first.
export function ready(build: Build, rules: PartRules): Todo[] {
  if (build.stopped || build.accepted) return [];
  const seen: Seen = new Map();
  const list: Todo[] = [];
  for (const part of build.parts.values()) {
    if (part.turn || part.state === 'owner' || part.state === 'observing' || part.state === 'refuted') continue;
    if (isPruned(build, part)) continue;
    if (part.unsure >= 2 || part.lost >= 3) continue;
    if (blocked(build, part, seen)) continue;
    const kind = nextKind(build, part, rules, seen);
    if (kind) list.push({ part: part.id, kind });
  }
  return list.sort((a, b) => first.indexOf(a.kind) - first.indexOf(b.kind));
}

export type Due =
  | { split: string }
  | { pivot: string; reason: string; refutedPartId?: string }
  | { ask: string; kind: 'plan' | 'stuck' | 'unsure' | 'lost' | 'fit' | 'effect' };

function ancestorHalted(build: Build, part: Part): boolean {
  for (let up = parentOf(build, part); up; up = parentOf(build, up)) {
    if (up.state === 'owner' || up.state === 'observing' || up.replan) return true;
  }
  return false;
}

// What follows from the record without an agent: a reviewed split becomes
// parts, an invalidated/stalled subgraph auto-pivots, or an irreducible Gate asks the owner.
export function due(build: Build, rules: PartRules): Due | undefined {
  if (build.stopped || build.accepted) return;
  const cap = replanCap(build);
  const seen: Seen = new Map();

  for (const part of build.parts.values()) {
    if (part.turn || part.state === 'owner' || part.state === 'observing' || part.state === 'refuted') continue;
    if (isPruned(build, part) || ancestorHalted(build, part)) continue;
    const ask = part.id;

    // Hard Gate #2: Empirical undecidability (2 checks returned unknown).
    if (part.unsure >= 2) return { ask, kind: 'unsure' };
    if (part.lost >= 3) return { ask, kind: 'lost' };

    // Hard Gate #1: Irreversible external effect / post-build rollout requires explicit owner sign-off.
    if (needsEffectApproval(build, part) && !blocked(build, part, seen)) {
      return { ask, kind: 'effect' };
    }

    const { plan } = part;
    const approved = build.gate === 'autonomous' || part.approved || part.parent !== undefined;
    if (plan?.ok && approved) return { split: ask };
    if (plan && (plan.ok || (plan.ok === false && part.fails >= rules.tries))) return { ask, kind: 'plan' };

    // If all deliverable children under a divided parent were pruned by a refuted hypothesis,
    // trigger an autonomous double-loop pivot (or escalate to owner if pivot budget is exhausted).
    if (
      part.children.length &&
      !part.replan &&
      part.children.every((id) => branchSettled(build, id, seen)) &&
      !hasSurvivingDeliverable(build, part)
    ) {
      const refuted = part.children
        .map((id) => partOf(build, id))
        .find((child) => child.state === 'refuted');
      if (build.gate === 'autonomous' && part.pivots < cap && part.replans < cap) {
        return {
          pivot: ask,
          reason: refuted?.output?.report
            ? `Premise “${refuted.title}” was refuted: ${refuted.output.report.slice(0, 240)}`
            : 'All deliverable branches were pruned after a premise was refuted.',
          refutedPartId: refuted?.id,
        };
      }
      return { ask, kind: 'fit' };
    }

    if (part.replan && !plan && part.replans > cap) return { ask, kind: 'fit' };

    const leaf = !part.children.length && !plan && !part.draft && part.state === 'open';
    if (leaf && part.fails >= rules.tries && (part.kind === 'finding' || !canSplit(build, part, rules))) {
      // Autonomous double-loop stall reset: if a child leaf stalls inside an autonomous run,
      // pivot the parent subgraph before escalating to the owner.
      const parent = parentOf(build, part);
      if (
        build.gate === 'autonomous' &&
        parent &&
        !parent.turn &&
        !parent.replan &&
        parent.pivots < cap &&
        parent.replans < cap
      ) {
        return {
          pivot: parent.id,
          reason: `Child claim “${part.title}” stalled after ${part.fails} failed attempts; reframing parent decomposition.`,
        };
      }
      return { ask, kind: 'stuck' };
    }
  }
}

// Turns come from the part above, which keeps one to check its own result.
// Nobody is asked while anything above has some left.
export function afford(build: Build, id: string, cost: number): NewEvent[] | undefined {
  const part = partOf(build, id);
  const need = cost - free(build, part);
  if (need <= 0) return [];
  const parent = parentOf(build, part);
  if (!parent) return;
  const above = afford(build, parent.id, need + 1);
  return above && [...above, { t: 'topup', part: id, by: need }];
}

// Everything that rests on a part, directly or through something else.
export function restingOn(build: Build, id: string, found = new Set<string>()): Set<string> {
  for (const part of build.parts.values()) {
    if (part.id === build.root || found.has(part.id) || !part.needs.includes(id)) continue;
    found.add(part.id);
    restingOn(build, part.id, found);
  }
  return found;
}
