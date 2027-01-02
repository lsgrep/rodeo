import type { PartQuestion, PartVerdict } from '@rodeo/protocol';
import type { Build, Part, PartEvent } from './record.js';
import { partOf, total } from './rules.js';

// What the owner is asked, with the evidence to decide on.

const named = (part: Part) => '“' + part.title + '”';

const evidence = (part: Part, status: PartVerdict['status']) =>
  part.verdicts
    .filter((verdict) => verdict.status === status)
    .map(({ check, evidence: why }) => (part.checks.find((c) => c.id === check)?.text ?? check) + '\n' + why)
    .join('\n\n');

const lastTrouble = (part: Part, log: PartEvent[]) =>
  log.findLast((e) => e.t === 'lost' && e.part === part.id && e.why === 'agent') as { detail?: string } | undefined;

export function questionFor(build: Build, id: string, kind: PartQuestion['kind'], log: PartEvent[]): PartQuestion {
  const part = partOf(build, id);
  const whole = id === build.root;
  switch (kind) {
    case 'plan': {
      const objection = part.plan?.ok === false ? 'Another agent still objects: ' + part.plan.findings : '';
      return { kind, text: 'Are these the right parts?', detail: objection || undefined };
    }
    case 'limit': {
      const top = partOf(build, build.root);
      return {
        kind,
        text: `This needs more agent turns to go on.`,
        detail: `${total(build, top)} of ${top.limit} turns are used.`,
      };
    }
    case 'stuck':
      return { kind, text: `${named(part)} keeps failing its checks.`, detail: evidence(part, 'fail') };
    case 'unsure':
      return {
        kind,
        text: whole ? 'Nobody could verify the whole.' : `Nobody could verify ${named(part)}.`,
        detail: evidence(part, 'unknown') || part.notes.at(-1),
      };
    case 'lost':
      return {
        kind,
        text: `Agents could not finish their turns on ${whole ? 'the whole' : named(part)}.`,
        detail: lastTrouble(part, log)?.detail,
      };
    case 'fit':
      return { kind, text: 'The parts still do not fit together.', detail: evidence(part, 'fail') };
    case 'effect':
      return {
        kind,
        text: `Approve external step for ${whole ? 'this goal' : named(part)}?`,
        detail: part.observe?.description ?? part.promise,
      };
    case 'agent':
      throw Error('An agent asks this itself.');
  }
}
