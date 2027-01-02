import React, { useId } from 'react';
import type { LiveRunProgress, Project, RunRecord } from '@rodeo/protocol';
import { formatMessageTimestamp, formatRelativeOnly } from '../utils/time';
import { RunActivity, runActivity } from './ActivityMotion';
import { ProjectEmblemIcon, ProviderTag } from './Icons';
import { TicketAnchor } from './SessionTicket';

export function sidebarRunRows(
  runs: readonly RunRecord[],
  progressByTarget: Record<string, Pick<LiveRunProgress, 'phase' | 'startedAtMs' | 'lastEventAtMs'>>
) {
  return runs.map(run => {
    const progress = progressByTarget[run.sessionId || run.id];
    const phase = runActivity(run, progress);
    const saved = Date.parse(run.updatedAt) || 0;
    // Heartbeats and reconnects replay progress. Only actual activity should move a row.
    const time = progress && phase ? Math.max(saved, progress.startedAtMs, progress.lastEventAtMs) : saved;
    return {
      run: time > saved ? { ...run, updatedAt: new Date(time).toISOString() } : run,
      phase,
      time,
    };
  }).sort((a, b) => Number(!!b.phase) - Number(!!a.phase) || b.time - a.time);
}

export function runOriginTag(run: Pick<RunRecord, 'origin' | 'sessionKind' | 'originLabel'>) {
  if (run.origin === 'discovered_cli') return 'Auto-linked';
  if (run.origin === 'quick_launch') {
    if (run.sessionKind === 'solo') return 'Solo';
    if (run.sessionKind === 'pipeline') return 'Pipeline';
  }
  return run.originLabel;
}

export function RunListItem({ run, project, selected, phase, onSelect }: {
  run: RunRecord;
  project?: Pick<Project, 'name' | 'emblem' | 'icon'>;
  selected: boolean;
  phase: string;
  onSelect: () => void;
}) {
  const captionId = useId();
  return (
    <div className="run-item" aria-current={selected}>
      <button type="button" className="run-open" onClick={onSelect} aria-describedby={captionId}>
        <span className="run-source">
          <ProviderTag provider={run.provider} />
          <span className="run-origin" title={run.originLabel}>{runOriginTag(run)}</span>
          <time dateTime={run.updatedAt} title={formatMessageTimestamp(run.updatedAt)}>
            {formatRelativeOnly(run.updatedAt) || '—'}
          </time>
        </span>
        <strong title={run.title}>{run.title}</strong>
      </button>
      <span className="run-caption" id={captionId}>
        {project && (
          <span className="run-project" title={project.name} onClick={onSelect}>
            <ProjectEmblemIcon emblem={project.emblem} icon={project.icon} size={14} />
            <span>{project.name}</span>
          </span>
        )}
        {run.ticket && <TicketAnchor ticket={run.ticket} />}
        {phase ? <RunActivity label={phase} /> : <span data-status={run.status}>{run.status}</span>}
      </span>
    </div>
  );
}
