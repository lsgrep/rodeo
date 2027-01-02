import { Popover } from '@base-ui/react/popover';
import { ChevronUp, X } from 'lucide-react';
import { liveContext, withModelLimit, type ContextCategory, type ContextWindow,
  type LiveRunProgress, type SoloSession } from '@rodeo/protocol';
import { uiText } from '../workspaceText';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const categories: [ContextCategory, string, string][] = [
  ['instructions', 'Instructions', 'var(--series-visitors)'],
  ['skills', 'Skills', 'var(--series-chat)'],
  ['files', 'Files', 'var(--agy)'],
  ['toolOutput', 'Tool output', 'var(--warn)'],
  ['conversation', 'Conversation', 'var(--success)'],
];

export function currentContext(session: SoloSession, live?: LiveRunProgress): ContextWindow {
  const disk = session.telemetry?.contextWindow;
  const stream = live?.contextWindow;
  const report = stream ? liveContext(disk, stream) : disk;
  if (report) return withModelLimit(report, session.provider);
  // On older hosts contextTokens only covers the most recent prompt.
  const used = live?.contextTokens ?? session.telemetry?.contextTokens;
  return { model: live?.model ?? session.telemetry?.model, usedTokens: used, unknownTokens: used, basis: 'input' };
}

function format(n?: number) {
  return n === undefined ? uiText('Unknown') : n.toLocaleString();
}

function limitLabel(report: ContextWindow) {
  return report.maxSource === 'model' ? uiText('Model limit') : uiText('Maximum');
}

function percent(share: number) {
  if (share > 0 && share < .001) return '<' + percentage.format(.001);
  return percentage.format(share < 1 ? Math.min(.999, share) : share);
}

export function ContextDetails({ report }: { report: ContextWindow }) {
  const { usedTokens: used, maxTokens: max, remainingTokens: remaining, estimates } = report;
  const share = max && used !== undefined ? Math.min(1, used / max) : undefined;
  const rows = categories.flatMap(([key, label, color]) => {
    const value = estimates?.[key];
    return value === undefined ? [] : [{ label, color, value }];
  });
  const estimated = rows.length > 0;
  if (used !== undefined) rows.push({ label: 'Unknown', color: 'var(--text-muted)', value: report.unknownTokens ?? used });

  return (
    <>
      <div className="context-model">
        <p>{report.model}</p>
        {share !== undefined && <strong>{report.basis === 'input' && '≈'}{percent(share)}</strong>}
      </div>
      {share !== undefined && (
        <div className="context-bar" aria-hidden="true">
          <span style={{ width: (share * 100) + '%', background: 'var(--accent-bright)' }} />
        </div>
      )}
      <dl className="context-counts">
        <div><dt>{uiText('Used')}</dt><dd>{format(used)}</dd></div>
        {max !== undefined && <div><dt>{uiText('Remaining')}</dt><dd>{format(remaining)}</dd></div>}
        <div><dt>{limitLabel(report)}</dt><dd>{format(max)}</dd></div>
      </dl>
      <p>{used === undefined ? uiText('The agent hasn’t reported current context usage.') :
        report.basis === 'input' ? uiText('Estimated from the last prompt, including cached tokens.') :
        report.basis === 'response' ? uiText('Tokens at the last model response.') : uiText('Tokens reported by the agent.')}
        {report.maxSource === 'model' && ' ' + uiText('The agent may compact before the model limit.')}</p>
      {rows.length > 0 && (
        <>
          <h4>{estimated ? uiText('Estimated breakdown') : uiText('Token breakdown')}</h4>
          {estimated && used !== undefined && used > 0 && (
            <div className="context-bar" aria-hidden="true">
              {rows.map(({ label, value, color }) => (
                <span key={label} style={{ width: (100 * value / used) + '%', background: color }} />
              ))}
            </div>
          )}
          <dl className="context-parts">
            {rows.map(({ label, color, value }) => (
              <div key={label}>
                <dt><i style={{ background: color }} aria-hidden="true" />{uiText(label)}</dt>
                <dd>{format(value)}{estimated && used !== undefined && used > 0 &&
                  <span>{percent(value / used)}</span>}</dd>
              </div>
            ))}
          </dl>
          <p>{estimated ? uiText('Estimates use about four characters per token. Unknown includes tokens without identifiable text.') :
            uiText('The agent didn’t identify what used these tokens.')}</p>
        </>
      )}
    </>
  );
}

export function RunContext({ session, live }: { session: SoloSession; live?: LiveRunProgress }) {
  const report = currentContext(session, live);
  const { usedTokens: used, maxTokens: max } = report;
  const share = max && used !== undefined ? Math.min(1, used / max) : undefined;
  const value = used === undefined ? '—' : share === undefined ? compact.format(used) : percent(share);
  const approximate = used !== undefined && report.basis === 'input' ? '≈' : '';
  const label = [uiText('Context window'), uiText('Used') + ' ' + approximate + format(used),
    uiText('Remaining') + ' ' + (report.remainingTokens === undefined ? '' : approximate) + format(report.remainingTokens),
    limitLabel(report) + ' ' + format(max)].join(' · ');

  return (
    <Popover.Root>
      <Popover.Trigger className="context-trigger" title={label} aria-label={label}>
        {share !== undefined && (
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" strokeWidth="2.5" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="var(--border-strong)" />
            <circle cx="8" cy="8" r="6" stroke="var(--accent-bright)" pathLength="100"
              strokeDasharray={share * 100 + ' 100'} transform="rotate(-90 8 8)" />
          </svg>
        )}
        {uiText('Context')} {approximate}{value}
        <ChevronUp size={12} aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="ui-positioner" side="top" align="start" sideOffset={8} collisionPadding={10}>
          <Popover.Popup className="context-popup">
            <header>
              <Popover.Title>{uiText('Context window')}</Popover.Title>
              <Popover.Close aria-label={uiText('Close')}><X size={15} aria-hidden /></Popover.Close>
            </header>
            <ContextDetails report={report} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
