import { recentMisses } from './investigationMemory.js';
import {
  agentNames,
  reviewProviders,
  canAnswer,
  premiseVerified,
  type EvidenceSource,
  type Investigator,
  type WorkRecord,
  type SupervisorPass,
  type SolveStep,
  type InvestigationRound,
} from '@rodeo/protocol';

export type Operations = {
  checkpoint: () => void;
  current: () => boolean;
  agents: () => Investigator[];
  perform: (job: SupervisorPass, verifier?: Investigator, signal?: AbortSignal) => Promise<void>;
  compare: (
    job: SupervisorPass,
    agents: Investigator[],
    expired: () => boolean
  ) => Promise<InvestigationRound>;
  next: (job: SupervisorPass, provider: Investigator, pivot?: string) => SupervisorPass;
};

// Compare actual hits and measurements, ignoring query labels, snapshot IDs and retrieval times.
function facts(source: EvidenceSource) {
  if (source.kind === 'context') return [];
  if (source.kind === 'repository')
    return source.text.split('\n').filter((line) => line.trim() && !line.startsWith('Working tree · '));
  const text = source.text.replace(/ · collected [^\n]+/g, '').trim();
  return text ? [source.kind + '/' + source.label + '/' + text] : [];
}

function actionKey(job: SupervisorPass, revision: number) {
  const r = job.route!;
  switch (r.action) {
    case 'refresh':
      return 'refresh/' + job.sources.find((s) => s.id === r.argument)?.seriesId;
    case 'events':
    case 'browser':
      return 'browser/' + r.argument;
    case 'index':
    case 'search':
    case 'attribution':
    case 'postgres':
    case 'accounts':
    case 'discover':
    case 'analytics':
    case 'inspect':
      return r.action + '/' + r.argument.toLowerCase();
    default:
      // A paraphrase or a different planner does not justify checking the same evidence again.
      return r.action + '/' + revision;
  }
}

export async function investigateAutomatically(item: WorkRecord, first: SupervisorPass, ops: Operations) {
  let job = first;
  const attempted = new Set(recentMisses(item, first).keys());
  if (first.loop?.startWith === 'postgres') attempted.delete('postgres/inventory');
  // A recheck needs a new read before any synthesis, even if the previous
  // answer appears conclusive. Identical readings can confirm stability.
  if (first.loop?.recheck) attempted.add('answer/0');
  const stalled = new Set<Investigator>();
  const seen = new Set(first.sources.flatMap(facts));
  const refreshed = new Set<string>();
  const minutes = first.loop!.budgetMinutes;
  const deadline = minutes ? Date.parse(first.at) + minutes * 60_000 : Infinity;
  const expired = () => Date.now() >= deadline;
  let revision = 0;
  let gap = '';
  // A restart can refresh time-sensitive reads, but shouldn't repeat a rejected synthesis.
  const prior = item.passes?.findLast(
    (p) => p !== first && p.loop && p.basis === first.basis && !p.recorded && p.verification
  );
  if (prior?.route?.action === 'answer' && prior.focus === first.focus && !canAnswer(item, prior)) {
    const old = new Set(prior.sources.flatMap(facts));
    if (![...seen].some((f) => !old.has(f))) {
      attempted.add('answer/0');
      gap = prior.verification!.limit;
      first.loop!.pivot = 'The previous check left a gap. Seek fresh evidence. ' + gap;
    }
  }

  function finish(outcome: SolveStep['outcome'], reason: string) {
    Object.assign(job.loop!, { outcome, reason });
    if (job.status === 'running') job.status = 'ready';
  }
  function interrupted(checkTime = true) {
    if (job.loop!.stopRequested)
      finish('stopped', 'Stopped at your request. Completed steps are in History.');
    else if (!ops.current() || job.basis !== item.basis)
      finish('changed', 'Inputs changed. Start again to use the latest evidence.');
    else if (checkTime && expired())
      finish('budget', 'Your time budget elapsed. Completed checks are saved in History.');
    else return false;
    return true;
  }
  async function perform(stage: SupervisorPass['stage'], verifier?: Investigator) {
    job.stage = stage;
    job.status = 'running';
    if (stage !== 'plan') ops.checkpoint();
    await ops.perform(job, verifier);
  }
  function log(kind: 'step' | 'warning', title: string) {
    job.activity.push({ kind, title, elapsedMs: Date.now() - Date.parse(job.at) });
  }
  while (!interrupted()) {
    await perform('plan');
    if (interrupted()) return;
    const route = job.route;
    if (route?.action === 'blocked') return finish('blocked', route.reason + ' ' + route.argument);
    if (route?.action === 'ask') return finish('input', route.argument);
    const agents = ops.agents();
    const key = route && actionKey(job, revision);
    let obstacle = '';
    let switchPlanner = false;
    let inventory = false;
    if (!route || !key) {
      obstacle = job.activity.at(-1)?.title ?? 'Unable to choose a next step.';
      switchPlanner = true;
    } else if (attempted.has(key)) {
      obstacle =
        route.action === 'answer'
          ? 'This evidence was already checked. Collect new evidence before testing another claim.'
          : route.action === 'explore'
            ? 'These approaches were already compared. Try another source.'
            : 'Already tried ' +
              (route.action === 'refresh'
                ? job.sources.find((s) => s.id === route.argument)?.label
                : route.argument) +
              '. Try another target or source.';
      log('warning', obstacle);
      switchPlanner = true;
    } else if (route.action === 'explore') {
      attempted.add(key);
      job.status = 'running';
      const round = await ops.compare(job, agents, expired);
      job.status = round.status;
      if (interrupted(false)) return;
      const review = round.review;
      if (!review) {
        obstacle = round.activity.at(-1)?.title ?? 'Comparison failed.';
        job.activity.push({ kind: 'error', title: obstacle, elapsedMs: Date.now() - Date.parse(job.at) });
      } else if (
        review.recommendation !== 'investigate' &&
        ['sketch', 'fix'].includes(item.kind ?? route.kind)
      ) {
        return finish('review', review.rationale);
      } else {
        obstacle = 'Check the review against a primary source. ' + review.nextStep;
      }
    } else {
      attempted.add(key);
      if (route.action !== 'answer') await perform('collect');
      if (interrupted()) return;
      const observation = job.observation;
      const readings = observation ? facts(observation) : [];
      const fresh =
        readings.some((f) => !seen.has(f)) ||
        (!!first.loop?.recheck && readings.some((f) => !refreshed.has(f)));
      for (const fact of readings) {
        seen.add(fact);
        refreshed.add(fact);
      }
      if (route.action !== 'answer' && !fresh) {
        if (!observation) obstacle = job.activity.at(-1)?.title ?? 'Read failed.';
        else if (!readings.length) obstacle = 'No matching evidence. Try a different source or target.';
        else {
          obstacle = 'The reading matches earlier evidence. Try a different source or target.';
          log('warning', obstacle);
        }
      } else {
        const verifiers = reviewProviders(agents, job.provider);
        if (!verifiers.length) return finish('blocked', 'No agent is available to verify the evidence.');
        for (const verifier of verifiers) {
          if (interrupted()) return;
          log('step', 'Independent check · ' + agentNames[verifier]);
          await perform('verify', verifier);
          if (interrupted(false)) return;
          if (job.verification) break;
        }
        const v = job.verification;
        if (!v)
          return finish('blocked', job.activity.at(-1)?.title ?? 'Independent verification unavailable.');
        if (canAnswer(item, job)) return finish('answer', v.conclusion);
        if (premiseVerified(item, job)) return finish('blocked', v.assessment?.answer ?? v.conclusion);
        gap = v.assessment?.gap ?? v.limit;
        const need = v.assessment?.needs;
        // A database gap can now trigger a bounded catalog read before asking the owner.
        inventory =
          need === 'database' &&
          !!job.loop?.tools?.postgres &&
          !attempted.has('postgres/inventory') &&
          route.action !== 'postgres';
        // All planners share these read capabilities. Swapping models cannot
        // supply an unavailable database, browser session or event export.
        if (
          (need === 'database' && !job.loop?.tools?.postgres) ||
          (need === 'live-site' && !job.loop?.tools?.browser) ||
          need === 'session-export' ||
          need === 'external-report'
        ) {
          const missing = {
            database: 'Database access',
            'live-site': 'Live site check',
            'external-report': 'External report',
            'session-export': 'Session-level data',
          }[need];
          const reason = missing + ' required. ' + gap + ' ' + v.assessment!.next;
          log('step', reason);
          return finish('blocked', reason);
        }
        if (fresh && observation && v.advances && v.citations.includes(observation.id)) {
          revision++;
          job.loop!.advanced = true;
        } else {
          obstacle = 'The check did not settle the problem. ' + (v.assessment?.next ?? v.next);
        }
      }
    }
    if (interrupted()) return;
    let provider = job.provider;
    let pivot: string | undefined;
    if (inventory) {
      pivot = 'Check available PostgreSQL activity sources.';
    } else if (job.loop!.advanced) {
      stalled.clear();
    } else {
      // Redirect once, then give each other installed planner a chance on this evidence.
      if (switchPlanner || stalled.size) {
        stalled.add(provider);
        const other = agents.find((id) => !stalled.has(id));
        if (!other)
          return finish(
            'blocked',
            ['No available planner found a new way forward.', obstacle, gap].filter(Boolean).join(' ')
          );
        provider = other;
      }
      stalled.add(job.provider);
      pivot = [
        provider === job.provider ? 'Change approach.' : 'Switching to ' + agentNames[provider] + '.',
        obstacle,
        gap,
      ]
        .filter(Boolean)
        .join(' ');
    }
    job = ops.next(job, provider, pivot);
    if (inventory) job.loop!.startWith = 'postgres';
    if (pivot) log('step', pivot);
    const reads = [...attempted].filter((k) => !k.startsWith('answer/') && !k.startsWith('explore/'));
    if (reads.length)
      job.memory.push('Already attempted in this investigation · ' + reads.slice(-40).join(', '));
    ops.checkpoint();
  }
}
