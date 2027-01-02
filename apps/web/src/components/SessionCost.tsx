import { useEffect, useState } from 'react';
import type { SoloSession } from '@rodeo/protocol';
import { api } from '../api';
import { uiText } from '../workspaceText';

const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });

export function SessionCost({ session, liveUsd }: { session: SoloSession; liveUsd?: number }) {
  const [estimate, setEstimate] = useState<{ usd?: number; partial?: boolean }>();
  const total = session.telemetry?.totalCostUsd;
  const reported = total && total > 0 ? total : undefined;
  const running = session.status === 'running';
  useEffect(() => {
    if (reported != null) return;
    const controller = new AbortController();
    api.sessionCost(session.id, controller.signal).then(result => {
      if (!controller.signal.aborted) setEstimate(result);
    }).catch(() => {}); // Older hosts may only provide telemetry.
    return () => controller.abort();
  }, [session.id, reported, running]);

  const usd = reported ?? estimate?.usd ?? liveUsd;
  if (usd == null || usd <= 0) return null;
  const estimated = reported == null && estimate?.usd != null;
  const amount = usd < 0.01 ? '$' + usd.toFixed(4) : dollars.format(usd);
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}
      title={estimated ? uiText('Standard API rates in USD. Actual charges may differ.') : undefined}>
      <span style={{ color: 'var(--text-muted)' }}>{estimated ? uiText('Estimated cost') : uiText('Cost')}</span>
      <strong>{estimated && estimate?.partial ? '≥ ' : ''}{amount}</strong>
    </div>
  );
}
