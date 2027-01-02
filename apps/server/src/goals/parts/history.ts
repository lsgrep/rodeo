import { agentNames, type Investigator, type PartEntry, type PartVerdict } from '@rodeo/protocol';
import type { Build, PartEvent } from './record.js';

// How a part got here, in words, from the events that touched it.

type Told = Omit<PartEntry, 'at'>;
type Of<K extends PartEvent['t']> = Extract<PartEvent, { t: K }>;

const listed = (verdicts: PartVerdict[], status: PartVerdict['status'], checks: Map<string, string>) =>
  verdicts
    .filter((verdict) => verdict.status === status)
    .map(({ check, evidence }) => (checks.get(check) ?? check) + '\n' + evidence)
    .join('\n\n');

function judged(e: Of<'judged'>, checks: Map<string, string>): Told {
  const by = e.verdicts.find((v) => v.by !== 'rodeo' && v.by !== 'owner')?.by;
  const who = by ? agentNames[by as Investigator] : 'Rodeo';
  if (e.resolution === 'refuted' && e.positiveControl === 'caught') {
    return {
      text: `${who} proved this issue is not real (positive control caught planted fault).`,
      detail: e.reopenIf ? `Reopen if: ${e.reopenIf}` : undefined,
      tone: 'good',
    };
  }
  if (e.pass) return { text: `${who} checked it. Everything passes.`, tone: 'good' };
  if (e.unsure) return { text: `${who} could not verify it.`, detail: listed(e.verdicts, 'unknown', checks) };
  const measureFailed = e.measureVerdicts
    ?.filter((m) => m.status === 'fail')
    .map((m) => `${m.metric}${m.guardrail ? ' (guardrail)' : ''}: ${m.evidence}`)
    .join('\n');
  return {
    text: `${who} found a failure.`,
    detail: [listed(e.verdicts, 'fail', checks), measureFailed].filter(Boolean).join('\n\n'),
    tone: 'bad',
  };
}

function probed(e: Of<'probed'>, agent: string): Told {
  if (e.verdict === 'refuted' && e.positiveControl === 'caught') {
    return {
      text: `${agent} proved the premise is not real (positive control passed).`,
      detail: [e.report, e.reopenIf && `Reopen if: ${e.reopenIf}`].filter(Boolean).join('\n\n'),
      tone: 'good',
    };
  }
  if (e.verdict === 'reframed') {
    return {
      text: `${agent} reframed the problem based on evidence.`,
      detail: [e.report, e.reframedPromise && `New target: ${e.reframedPromise}`].filter(Boolean).join('\n\n'),
      tone: 'good',
    };
  }
  if (e.verdict === 'verified') {
    return { text: `${agent} verified the premise.`, detail: e.report, tone: 'good' };
  }
  return {
    text:
      e.positiveControl === 'missed'
        ? `${agent} could not confirm non-issue (positive control missed).`
        : `${agent} found inconclusive probe evidence.`,
    detail: e.report,
  };
}

function answered(e: Of<'answer'>): Told {
  const said = e.pass ? 'You said this is right.' : e.turns ? `You added ${e.turns} turns.` : 'You answered.';
  return { text: said, detail: e.note, tone: 'you' };
}

function told(e: PartEvent, agent: string, checks: Map<string, string>, hasChildren: boolean): Told | undefined {
  switch (e.t) {
    case 'planned':
      return { text: `${agent} divided the work into ${e.parts.length} parts.`, detail: e.summary || undefined };
    case 'reviewed':
      return e.pass
        ? { text: `${agent} read the split and agrees.`, detail: e.findings }
        : { text: `${agent} turned the split down.`, detail: e.findings, tone: 'bad' };
    case 'probed':
      return probed(e, agent);
    case 'pivoted':
      return { text: 'Rodeo reframed the plan after a premise failed.', detail: e.reason };
    case 'made': {
      if (hasChildren && agent === 'Rodeo') return { text: 'Rodeo put the parts together.' };
      const fanout =
        e.candidateCount && e.candidateCount > 1 ? `Compared ${e.candidateCount} parallel candidates.` : '';
      const missed = e.candidateErrors?.length
        ? `Parallel candidate did not finish: ${e.candidateErrors.join(' · ')}`
        : '';
      const left = e.dropped?.length ? `Left out, because they belong to other parts: ${e.dropped.join(', ')}` : '';
      return {
        text: hasChildren ? `${agent} integrated the parts.` : `${agent} built it.`,
        detail: [fanout, missed, e.report, left].filter(Boolean).join('\n\n') || undefined,
      };
    }
    case 'judged':
      return judged(e, checks);
    case 'observe':
      return { text: `Parked for observation: ${e.spec.description}` };
    case 'woke':
      return { text: 'Observation window completed.', detail: e.evidence, tone: e.pass ? 'good' : undefined };
    case 'lost':
      if (e.why === 'restart') return { text: 'Rodeo restarted during this turn, so it starts again.' };
      return { text: e.why === 'wait' ? `${agent} has to wait.` : `${agent} did not finish.`, detail: e.detail };
    case 'ask':
      return { text: 'Asked you: ' + e.question.text, detail: e.question.detail };
    case 'answer':
      return answered(e);
    case 'change':
      return {
        text: e.promise ? 'You changed its promise.' : 'You added a check.',
        detail: e.promise ?? e.check?.text,
        tone: 'you',
      };
    case 'split':
      return { text: 'The parts are set.' };
  }
}

const wholeGoal: Partial<Record<PartEvent['t'], Told>> = {
  stop: { text: 'You stopped it.', tone: 'you' },
  continue: { text: 'You let it continue.', tone: 'you' },
  accept: { text: 'You accepted the result.', tone: 'good' },
};

export function histories(build: Build, log: PartEvent[]): Map<string, PartEntry[]> {
  const out = new Map<string, PartEntry[]>([...build.parts.keys()].map((id) => [id, []]));
  const agents = new Map<string, string>();
  const checks = new Map([...build.parts.values()].flatMap((p) => p.checks.map((c) => [c.id, c.text] as const)));
  for (const e of log) {
    const note = (id: string, entry?: Told) => entry && out.get(id)?.push({ at: e.at, ...entry });
    if (e.t === 'start' && e.agent) agents.set(e.turn, agentNames[e.agent]);
    if (e.t === 'lesson') {
      note(build.root, { text: 'Learned lesson: ' + e.text, tone: 'good' });
      continue;
    }
    note(build.root, wholeGoal[e.t]);
    if (!('part' in e)) continue;
    const agent = ('turn' in e && e.turn && agents.get(e.turn)) || 'Rodeo';
    const target = build.parts.get(e.part);
    note(e.part, told(e, agent, checks, !!target?.children.length));
    if (e.t === 'judged')
      for (const { part, text } of e.blame ?? [])
        note(part, { text: 'It did not fit the parts around it.', detail: text, tone: 'bad' });
  }
  return out;
}
