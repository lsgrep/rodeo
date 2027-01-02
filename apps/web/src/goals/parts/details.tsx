import { Check, ChevronRight, CircleDashed, CircleHelp, FileCode2, FileText, X } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  agentNames,
  type ClaimRunSummary,
  type GoalPartsLive,
  type GoalPartsView,
  type GoalPartView,
  type MeasureCriterion,
  type MeasureVerdict,
  type PartCheck,
  type PartEntry,
  type PartVerdict,
} from '@rodeo/protocol';
import { ProviderGlyph, RodeoIcon } from '../../components/Icons';
import { uiText } from '../../workspaceText';
import type { Change } from './change';
import { ReportMarkdown } from './ReportMarkdown';
import { clock, fill, since, turnText } from './words';

// Shared detail sections for the main canvas and inspector panel.

export function Section({
  title,
  aside,
  tool,
  className,
  children,
}: {
  title: string;
  aside?: ReactNode;
  tool?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={className}>
      <h3>
        {title}
        {tool}
        {aside && <em>{aside}</em>}
      </h3>
      {children}
    </section>
  );
}

function Turn({
  part,
  whole,
  doing,
  now,
  name,
}: {
  part: GoalPartView;
  whole: boolean;
  doing?: string;
  now: number;
  name: (id: string) => string;
}) {
  const { agent, startedAt } = part.turn!;
  return (
    <div className="gp-row">
      <span title={agent ? agentNames[agent] : 'Rodeo'}>
        {agent ? <ProviderGlyph provider={agent} size={14} tinted /> : <RodeoIcon name="goal" size={14} />}
      </span>
      <span>
        <b>{whole ? turnText(part) : name(part.id)}</b>
        {!whole && <small>{turnText(part)}</small>}
        {doing && <small className="gp-doing">{doing}</small>}
      </span>
      <time dateTime={startedAt}>{since(startedAt, now)}</time>
    </div>
  );
}

export function Working({
  parts,
  whole,
  live,
  now,
  name,
}: {
  parts: GoalPartView[];
  whole?: string;
  live: GoalPartsLive;
  now: number;
  name: (id: string) => string;
}) {
  const busy = parts.filter((part) => part.turn);
  if (!busy.length) return null;
  const agents = busy.filter((part) => part.turn?.agent).length;
  const aside = agents === 1 ? uiText('1 agent') : fill(uiText('%@ agents'), agents);
  return (
    <Section title={uiText('Working now')} aside={agents ? aside : undefined}>
      {busy.map((part) => {
        const { id, headline } = part.turn!;
        return (
          <Turn key={id} part={part} whole={part.id === whole} doing={live[id] ?? headline} now={now} name={name} />
        );
      })}
    </Section>
  );
}

export function Resting({ resting }: Pick<GoalPartsView, 'resting'>) {
  if (!resting.length) return null;
  return (
    <Section title={uiText('Agents that have to wait')}>
      {resting.map(({ agent, reason, until }) => (
        <div className="gp-row" key={agent}>
          <span>
            <ProviderGlyph provider={agent} size={14} tinted />
          </span>
          <span>
            <b>{agentNames[agent]}</b>
            <small>{reason}</small>
          </span>
          <time dateTime={until}>{fill(uiText('until %@'), clock(until))}</time>
        </div>
      ))}
    </Section>
  );
}

export function Relations({
  needs,
  usedBy,
  name,
  pick,
}: {
  needs: string[];
  usedBy: string[];
  name: (id: string) => string;
  pick: (id: string) => void;
}) {
  const row = (label: string, ids: string[]) =>
    !!ids.length && (
      <div className="gp-uses">
        <em>{label}</em>
        <span>
          {ids.map((id) => (
            <button type="button" key={id} onClick={() => pick(id)}>
              {name(id)}
            </button>
          ))}
        </span>
      </div>
    );
  if (!needs.length && !usedBy.length) return null;
  return (
    <section className="gp-relations">
      {row(uiText('Built on'), needs)}
      {row(uiText('Used by'), usedBy)}
    </section>
  );
}

const marks = { pass: Check, fail: X, unknown: CircleHelp, none: CircleDashed };

function judge(check: PartCheck, verdict?: PartVerdict) {
  if (!verdict) return check.command ? uiText('Rodeo runs this') : uiText('Another agent judges this');
  if (verdict.by === 'rodeo') return uiText('Run by Rodeo');
  if (verdict.by === 'owner') return uiText('Decided by you');
  return fill(uiText('Judged by %@'), agentNames[verdict.by]);
}

function origin({ source }: PartCheck) {
  if (source === 'joint') return uiText('Found where parts join');
  if (source === 'probe') return uiText('Premise probe');
  if (source === 'owner') return uiText('Added by you');
}

function CheckRow({ check, verdict }: { check: PartCheck; verdict?: PartVerdict }) {
  const status = verdict?.status ?? 'none';
  const Mark = marks[status];
  const notes = [
    judge(check, verdict),
    check.positiveControl && uiText('Positive control'),
    status === 'unknown' && uiText('Could not verify'),
    origin(check),
  ];
  const proof = [check.command && '$ ' + check.command, verdict?.evidence].filter(Boolean).join('\n\n');
  return (
    <div className="gp-check" data-status={status}>
      <Mark size={14} />
      <div>
        {check.text}
        <small>{notes.filter(Boolean).join(' · ')}</small>
        {proof && (
          <details>
            <summary>{verdict ? uiText('Evidence') : uiText('Command')}</summary>
            <pre>{proof}</pre>
          </details>
        )}
      </div>
    </div>
  );
}

export function Checks({
  title,
  checks,
  verdicts = [],
  note,
  change,
  className,
  children,
}: {
  title: string;
  checks: PartCheck[];
  verdicts?: PartVerdict[];
  note?: string;
  change?: Change;
  className?: string;
  children?: ReactNode;
}) {
  if (!checks.length) return null;
  const passed = checks.filter((c) => verdicts.find((v) => v.check === c.id)?.status === 'pass').length;
  const aside = verdicts.length > 0 ? `${passed}/${checks.length}` : undefined;
  return (
    <Section title={title} aside={aside} tool={change?.button('check')} className={className}>
      {change?.form('check')}
      {note && <small>{note}</small>}
      {checks.map((check) => (
        <CheckRow key={check.id} check={check} verdict={verdicts.find((v) => v.check === check.id)} />
      ))}
      {children}
    </Section>
  );
}

export function Measures({
  measures = [],
  verdicts = [],
  className,
}: {
  measures?: MeasureCriterion[];
  verdicts?: MeasureVerdict[];
  className?: string;
}) {
  if (!measures.length) return null;
  return (
    <Section title={uiText('Quantitative targets & guardrails')} className={className}>
      {measures.map((m) => {
        const v = verdicts.find((item) => item.measure === m.id);
        const status = v?.status ?? 'none';
        const Mark = marks[status];
        const kind = m.guardrail ? uiText('Guardrail') : uiText('Target');
        const spec = [
          kind,
          m.target !== undefined && `${m.direction === 'higher' ? '≥' : '≤'} ${m.target}`,
          m.minDelta !== undefined && `Δ ${m.minDelta >= 0 ? '+' : ''}${m.minDelta}`,
          v?.observed !== undefined && `now ${v.observed}`,
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <div className="gp-check" key={m.id} data-status={status}>
            <Mark size={14} />
            <div>
              {m.metric}
              <small>{spec}</small>
              {v?.evidence && (
                <details>
                  <summary>{uiText('Reading')}</summary>
                  <pre>{v.evidence}</pre>
                </details>
              )}
            </div>
          </div>
        );
      })}
    </Section>
  );
}

const shown = 12;

function splitFilePath(file: string) {
  const split = file.lastIndexOf('/') + 1;
  return { folder: file.slice(0, split), name: file.slice(split) };
}

export function Delivered({
  part: { report, files = [], builtBy, candidateCount, reopenIf },
  hideReport = false,
  className,
  onSelectFile,
}: {
  part: GoalPartView;
  hideReport?: boolean;
  className?: string;
  onSelectFile?: (path: string) => void;
}) {
  const showReport = !hideReport && !!report;
  if (!showReport && !files.length && !reopenIf) return null;
  const more = files.length - shown;
  const count = files.length === 1 ? uiText('1 file') : fill(uiText('%@ files'), files.length);
  return (
    <Section title={uiText('What it delivered')} aside={files.length ? count : undefined} className={className}>
      {candidateCount && candidateCount > 1 && (
        <small>{fill(uiText('Selected from %@ parallel candidates'), candidateCount)}</small>
      )}
      {reopenIf && (
        <p>
          <b>{uiText('Reopen if:')}</b> {reopenIf}
        </p>
      )}
      {!!files.length && (
        <ul className={onSelectFile ? 'gp-files gp-files-interactive' : 'gp-files'}>
          {files.slice(0, shown).map((file) => {
            if (!onSelectFile) return <li key={file}>{file}</li>;
            const { folder, name } = splitFilePath(file);
            const Icon = /\.(md|txt|rst)$/i.test(name) ? FileText : FileCode2;
            return (
              <li key={file}>
                <button
                  type="button"
                  className="gp-file-row"
                  title={file}
                  onClick={() => onSelectFile(file)}
                >
                  <Icon size={13} className="gp-file-icon" aria-hidden="true" />
                  <span className="gp-file-copy">
                    <span className="gp-file-name">{name}</span>
                    {folder && <span className="gp-file-folder">{folder}</span>}
                  </span>
                  <ChevronRight size={13} className="gp-file-chevron" aria-hidden="true" />
                </button>
              </li>
            );
          })}
          {more > 0 && <li className="gp-file-more">{fill(uiText('and %@ more'), more)}</li>}
        </ul>
      )}
      {showReport && report && (
        <details>
          <summary>{builtBy ? fill(uiText('What %@ said'), agentNames[builtBy]) : uiText('Report')}</summary>
          <div className="gp-report-box">
            <ReportMarkdown content={report} files={files} onSelectFile={onSelectFile} />
          </div>
        </details>
      )}
    </Section>
  );
}

export function Entry({ entry, children }: { entry: PartEntry; children?: ReactNode }) {
  return (
    <li data-tone={entry.tone}>
      <time dateTime={entry.at}>{clock(entry.at)}</time>
      <div>
        {children}
        {entry.detail ? (
          <details>
            <summary>{entry.text}</summary>
            <pre>{entry.detail}</pre>
          </details>
        ) : (
          <span>{entry.text}</span>
        )}
      </div>
    </li>
  );
}

export function PastRuns({
  runs = [],
  activeRunId,
  selectRun,
}: {
  runs?: ClaimRunSummary[];
  activeRunId?: string;
  selectRun?: (runId?: string) => void;
}) {
  if (!runs.length) return null;
  const count = runs.length === 1 ? uiText('1 cycle') : fill(uiText('%@ cycles'), runs.length);
  return (
    <Section title={uiText('Previous cycles')} aside={count}>
      <div className="gp-past-runs">
        {runs.map((run) => {
          const active = activeRunId === run.id;
          return (
            <button
              key={run.id}
              type="button"
              className="gp-past-row"
              data-active={active || undefined}
              onClick={() => selectRun?.(active ? undefined : run.id)}
            >
              <span>
                <b>
                  {run.flowName ?? uiText('Claim Flow')}
                  {run.status === 'failed'
                    ? ` · ${uiText('Failed')}`
                    : run.status === 'stopped'
                      ? ` · ${uiText('Stopped')}`
                      : run.status === 'refuted'
                        ? ` · ${uiText('Refuted')}`
                        : ''}
                </b>
                <small>{run.summary}</small>
              </span>
              <time dateTime={run.finishedAt}>{clock(run.finishedAt)}</time>
            </button>
          );
        })}
      </div>
    </Section>
  );
}

export function Lessons({ lessons = [] }: { lessons?: string[] }) {
  if (!lessons.length) return null;
  const count = lessons.length === 1 ? uiText('1 saved') : fill(uiText('%@ saved'), lessons.length);
  return (
    <Section title={uiText('Lessons captured to Memory')} aside={count}>
      <ul className="gp-lessons">
        {lessons.map((lesson, idx) => (
          <li key={idx}>{lesson}</li>
        ))}
      </ul>
      <small>{uiText('Auto-captured from verified outcomes. Manage or archive in Memory.')}</small>
    </Section>
  );
}

export function History({ history }: Pick<GoalPartView, 'history'>) {
  if (!history.length) return null;
  return (
    <Section title={uiText('Timeline')}>
      <ol className="gp-log">
        {history.map((entry, i) => (
          <Entry key={i} entry={entry} />
        ))}
      </ol>
    </Section>
  );
}
