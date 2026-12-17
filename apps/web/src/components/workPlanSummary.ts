import type { ExecutionPlan, evaluationState } from '@rodeo/protocol';

type Evaluation = ReturnType<typeof evaluationState>;

// The agent process can finish successfully while its work still needs revision.
// Keep this decision tied to the same evidence as the actual approval controls.
export function workPlanStatus(
  data: ExecutionPlan,
  selected: number,
  evaluation: Evaluation,
  originDeleted: boolean
) {
  const attempt = data.attempts[selected];
  const { verified, ready, complete, commands } = evaluation;
  if (selected !== data.attempts.length - 1) return 'Earlier revision';
  if (data.acceptedAt) return 'Accepted';
  if (data.status === 'running' || data.status === 'collaborating') return 'In progress';
  if (originDeleted) return 'Original in trash';
  if (data.originSuperseded) return 'Plan superseded';
  if (data.status === 'closed' || data.status === 'merged' || data.status === 'awaiting_approval')
    return 'Check the run';
  if (data.status === 'error' || (!data.latestResult?.trim() && !attempt?.review)) return 'Retry needed';
  if (data.evidenceStale) return commands.length ? 'Recheck required' : 'Review required';
  if (!verified) return 'Checks required';
  if (!ready && !evaluation.grades.length) return 'Review required';
  if (complete) return 'Ready to accept';
  if (ready) return 'Observations needed';
  return 'Needs revision';
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

// Keep the reviewer's words intact. Only fold whole sentences and show the
// rest on demand, including counterexamples and qualifications.
export function reviewExcerpt(text: string) {
  const boundary = Array.from(sentences.segment(text)).find(
    ({ index }) => index >= 200 && text.length - index > 100
  );
  return boundary ? [text.slice(0, boundary.index), text.slice(boundary.index)] : [text];
}

export function reviewSteps(text: string): string[] {
  const source = text.trim();
  if (!source) return [];
  // Numbered recommendations may arrive as a single paragraph. Require a
  // consecutive list so decimals, version numbers and prose stay together.
  const markers = [...source.matchAll(/(?:^|\s)(\d+)[.)]\s+/g)];
  if (markers.length < 2 || markers[0].index !== 0 || !markers.every((m, i) => Number(m[1]) === i + 1))
    return [source];
  return markers.map((m, i) => source.slice(m.index! + m[0].length, markers[i + 1]?.index).trim());
}
