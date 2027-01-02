import { agentNames, type Goal, type GoalPartsSummary, type GoalPartView, type PartState } from '@rodeo/protocol';
import { uiText } from '../../workspaceText';

export function fill(text: string, ...values: (string | number)[]) {
  let next = 0;
  return text.replace(/%@/g, () => String(values[next++] ?? ''));
}

// The state of the whole goal, for its header and the goal list. What the owner
// can still do comes before a pause.
export function statusText({ status, asks }: GoalPartsSummary, goal: Goal['status']) {
  if (goal === 'achieved') return uiText('Achieved');
  if (status === 'accepted') return uiText('Accepted');
  if (status === 'refuted') return uiText('Closed · not real');
  if (status === 'ready') return uiText('Ready for review');
  if (status === 'plan' || asks > 0) return uiText('Needs you');
  if (status === 'observing') return uiText('Observing');
  if (status === 'stopped') return uiText('Stopped');
  if (goal === 'paused') return uiText('Paused');
  return status === 'planning' ? uiText('Testing & dividing') : uiText('Building');
}

export function statusTone(
  summary: GoalPartsSummary | undefined,
  goal: Goal['status']
): 'good' | 'warn' | 'live' | 'muted' {
  if (goal === 'achieved') return 'good';
  if (!summary) return 'muted';
  const { status, asks } = summary;
  if (status === 'accepted' || status === 'refuted') return 'good';
  if (status === 'ready' || status === 'plan' || asks > 0) return 'warn';
  if (status === 'stopped' || goal === 'paused') return 'muted';
  return 'live';
}

export function stateText(state: PartState) {
  switch (state) {
    case 'waiting':
      return uiText('Waiting for dependencies');
    case 'ready':
      return uiText('Up next');
    case 'working':
      return uiText('In progress');
    case 'checking':
      return uiText('Being checked');
    case 'observing':
      return uiText('Observing window');
    case 'again':
      return uiText('Has to be checked again');
    case 'broken':
      return uiText('Doesn’t fit');
    case 'done':
      return uiText('Verified');
    case 'refuted':
      return uiText('Refuted with proof');
    case 'pruned':
      return uiText('Pruned · premise refuted');
    case 'owner':
      return uiText('Needs you');
  }
}

// Concise status label for part cards in the workflow board.
export function stoneText({ state, tries, misfit, kind }: Pick<GoalPartView, 'state' | 'tries' | 'misfit' | 'kind'>) {
  if (misfit && (state === 'working' || state === 'checking')) return uiText('fixing');
  switch (state) {
    case 'waiting':
      return '';
    case 'done':
      return kind === 'finding' ? uiText('verified') : '';
    case 'refuted':
      return uiText('not real');
    case 'pruned':
      return uiText('pruned');
    case 'observing':
      return uiText('observing');
    case 'ready':
      return uiText('up next');
    case 'working':
      if (kind === 'finding') return uiText('probing');
      return tries ? fill(uiText('try %@'), tries + 1) : uiText('building');
    case 'checking':
      return uiText('checking');
    case 'again':
      return uiText('check again');
    case 'broken':
      return uiText('doesn’t fit');
    case 'owner':
      return uiText('needs you');
  }
}

export function turnText({ turn, tries }: Pick<GoalPartView, 'turn' | 'tries'>) {
  switch (turn?.kind) {
    case 'probe':
      return uiText('Testing the premise');
    case 'split':
      return uiText('Dividing the work into parts');
    case 'review':
      return turn.of ? fill(uiText('Reading the split by %@'), agentNames[turn.of]) : uiText('Reading the split');
    case 'join':
      return uiText('Putting the parts together');
    case 'integrate':
      return uiText('Integrating overlapping changes');
    case 'check':
      return turn.of ? fill(uiText('Checking the work of %@'), agentNames[turn.of]) : uiText('Checking the result');
    case 'work':
      return tries ? fill(uiText('Building, try %@'), tries + 1) : uiText('Building');
    case undefined:
      return '';
  }
}

// How long ago, in the few letters a narrow column has.
export function since(at: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  if (minutes < 1) return uiText('now');
  if (minutes < 60) return fill(uiText('%@ min'), minutes);
  return fill(uiText('%@ h %@ min'), Math.floor(minutes / 60), minutes % 60);
}

export function clock(at: string) {
  const day = new Date(at);
  const time = day.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (day.toDateString() === new Date().toDateString()) return time;
  return day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + time;
}
