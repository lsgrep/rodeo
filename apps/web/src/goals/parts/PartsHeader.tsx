import type { ReactNode } from 'react';
import type { GoalPartsSummary } from '@rodeo/protocol';
import { Button } from '../../components/ui/button';
import { uiText } from '../../workspaceText';
import type { Acting } from './Decision';

// “3 of 6 parts checked” with the numbers standing out.
function Numbers({ text, values }: { text: string; values: number[] }) {
  const words = text.split('%@');
  const out: ReactNode[] = words.flatMap((word, i) => [word, i < values.length && <b key={i}>{values[i]}</b>]);
  return <span>{out}</span>;
}

export function PartsStats({ summary }: { summary: GoalPartsSummary }) {
  const { done, total, working, used, limit, asks } = summary;
  return (
    <div className="gp-stats">
      {!!total && <Numbers text={uiText('%@ of %@ parts checked')} values={[done, total]} />}
      {!!working && (
        <Numbers text={working === 1 ? uiText('%@ agent working') : uiText('%@ agents working')} values={[working]} />
      )}
      <Numbers text={uiText('%@ of %@ turns used')} values={[used, limit]} />
      {!!asks && (
        <span className="goal-waiting">
          <b>{asks}</b> {uiText('waiting on you')}
        </span>
      )}
    </div>
  );
}

export function PartsButtons({ status, send, sending }: Acting & Pick<GoalPartsSummary, 'status'>) {
  if (status === 'stopped')
    return (
      <Button disabled={!!sending} busyLabel={sending === 'continue' && uiText('Continuing…')} onClick={() => send({ action: 'continue' })}>
        {uiText('Continue')}
      </Button>
    );
  if (status !== 'planning' && status !== 'building' && status !== 'observing') return null;
  return (
    <Button
      variant="outline"
      disabled={!!sending}
      busyLabel={sending === 'stop' && uiText('Stopping…')}
      title={uiText('Ends every running turn. Finished parts are kept.')}
      onClick={() => send({ action: 'stop' })}
    >
      {uiText('Stop')}
    </Button>
  );
}

// The goal list has room for a bar and a few words.
export function PartsProgress({ summary: { status, done, total } }: { summary: GoalPartsSummary }) {
  if (status === 'refuted') return <>{uiText('Closed · proved not real')}</>;
  if (status === 'observing') return <>{uiText('Observing outcome window')}</>;
  if (!total) {
    if (status === 'ready' || status === 'accepted') return <>{uiText('Built and checked')}</>;
    return <>{uiText('Testing & dividing work')}</>;
  }
  const percent = Math.round((done / total) * 100);
  return (
    <>
      <Numbers text={uiText('%@ of %@ parts checked')} values={[done, total]} />
      <span className="progress-track" aria-label={percent + '%'}>
        <span className="progress-fill" style={{ width: percent + '%' }} />
      </span>
    </>
  );
}
