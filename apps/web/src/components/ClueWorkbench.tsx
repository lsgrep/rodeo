import { useState } from 'react';
import { ArrowLeft, Play, RotateCcw } from 'lucide-react';
import {
  agentNames,
  investigators,
  type ClueRun,
  type ClueRequest,
  type WorkRecord,
  type InvestigationAction,
  type SavedCheckSeries,
} from '@rodeo/protocol';
import { type AgentInventory } from './InvestigationTeam';
import { Picker } from './Controls';
import { ProviderGlyph } from './Icons';
import { UpgradeTimeline } from './UpgradeTimeline';
import { ReadingText } from './ReadingView';
import { Button } from './ui/button';

type Props = AgentInventory & {
  data: WorkRecord;
  checks: SavedCheckSeries[];
  busy: boolean;
  job?: ClueRun;
  draft: ClueRequest;
  submit: (input: InvestigationAction) => Promise<void>;
  edit: (request: ClueRequest) => void;
  back: () => void;
};
export const clueLabels = { generate: 'Generate', evaluate: 'Re-evaluate', refresh: 'Refresh report' };
export function ClueWorkbench({
  data,
  checks,
  runtimes,
  agentDefaults,
  busy,
  job,
  draft,
  submit,
  edit,
  back,
}: Props) {
  const agents = investigators.filter((id) => (runtimes[id]?.vmAuthConfigured ?? runtimes[id]?.installed));
  const defaults = agentDefaults?.provider;
  const [provider, setProvider] = useState(
    draft.provider ?? (defaults && agents.includes(defaults) ? defaults : agents[0])
  );
  const [focus, setFocus] = useState(draft.focus);
  const [mode, setMode] = useState(draft.mode);
  const target = data.findings.find((f) => f.id === (job ?? draft).findingId);
  const reports = checks.filter(
    (s) => s.projectId === data.projectId && s.reportSources?.length && !s.command && !s.routineId
  );
  const previous = target && data.clueRuns?.find((run) => run.appliedId === target.id);
  const [series, setSeries] = useState(draft.seriesId ?? previous?.seriesId ?? 'none');
  // Follow version links when reopening an old run, even after several replacements.
  let current = target;
  for (const finding of data.findings) {
    if (current?.retiredAt && finding.replaces === current.id) current = finding;
  }
  const choices = reports.map((s) => ({
    value: s.id,
    label: s.title,
    detail: s.reportPeriod === 'previousWeek' ? 'Previous week' : 'Last 7 days',
  }));
  const reportId =
    target?.seriesId ?? (series !== 'none' ? series : mode === 'refresh' ? reports[0]?.id : undefined);
  const missing = reportId && !reports.some((s) => s.id === reportId);
  const replace =
    !!target &&
    ((job?.mode === 'refresh' && target.kind === 'report') ||
      (job?.mode !== 'refresh' && target.kind === 'analysis'));
  const unchanged = replace && target.text === job?.report?.text && target.source === job.report.source;
  return (
    <>
      <div className="problem-line">
        <Button size="sm" variant="ghost" onClick={back}>
          <ArrowLeft /> Clues
        </Button>
        {job && <small>{new Date(job.at).toLocaleString()}</small>}
      </div>
      {target && (
        <details open={!job}>
          <summary>
            {target.id} · {target.source}
          </summary>
          <ReadingText text={target.text} />
        </details>
      )}
      {job ? (
        <>
          <b>
            {clueLabels[job.mode]} {job.provider && '· ' + agentNames[job.provider]}
          </b>
          {job.focus && <ReadingText text={job.focus} />}
          {job.result && (
            <>
              <div className="iv-result">
                <ReadingText text={job.result.text} />
              </div>
              <ReadingText text={job.result.rationale} />
              {job.result.uncertainty && <small>Limits · {job.result.uncertainty}</small>}
              {job.appliedId ? (
                <small>Applied as {job.appliedId}</small>
              ) : job.basis !== data.basis ? (
                <small>Inputs changed. Rerun before using this result.</small>
              ) : unchanged ? (
                <small>No change in the reporting window or values.</small>
              ) : (
                <>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      submit({ action: 'useClue', revision: data.revision, runId: job.id, replace })
                    }
                  >
                    {replace
                      ? 'Use new version'
                      : job.mode === 'refresh'
                        ? 'Attach snapshot'
                        : 'Add analysis as clue'}
                  </Button>
                  <small>
                    {replace ? 'Earlier runs keep the old version.' : 'Original clues stay intact.'} Applying
                    changes the inputs for future runs.
                  </small>
                </>
              )}
            </>
          )}
          {job.report && job.mode !== 'refresh' && (
            <details>
              <summary>{job.report.source}</summary>
              <ReadingText text={job.report.text} />
            </details>
          )}
          {job.status !== 'running' &&
            (current?.retiredAt ? (
              <small>This clue was retired. Choose an active clue to run again.</small>
            ) : (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  edit({
                    mode: job.mode,
                    provider: job.provider,
                    seriesId: job.seriesId,
                    focus: job.focus,
                    findingId: current?.id,
                  })
                }
              >
                <RotateCcw /> Rerun clue
              </Button>
            ))}
          <details>
            <summary>Input clues · {job.inputs.length}</summary>
            {data.findings
              .filter((f) => job.inputs.includes(f.id))
              .map((f) => (
                <p key={f.id}>
                  <b>
                    {f.id} · {f.source}
                  </b>
                  <br />
                  {f.text}
                </p>
              ))}
          </details>
          <UpgradeTimeline
            title="Clue activity"
            events={job.activity}
            busy={job.status === 'running'}
            startedAt={Date.parse(job.at)}
            defaultExpanded={job.status !== 'ready'}
          />
        </>
      ) : (
        <>
          <Picker
            label="Clue action"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'generate', label: target ? 'Regenerate clue' : 'Generate a clue' },
              ...(target || data.findings.some((f) => !f.retiredAt && f.kind !== 'direction')
                ? [
                    {
                      value: 'evaluate' as const,
                      label: target ? 'Re-evaluate clue' : 'Re-evaluate active clues',
                    },
                  ]
                : []),
              ...(target?.seriesId || (!target && reports.length)
                ? [{ value: 'refresh' as const, label: 'Refresh report without AI' }]
                : []),
            ]}
          />
          {mode !== 'refresh' && (
            <>
              <Picker
                label="Clue agent"
                value={provider}
                options={agents.map((id) => ({
                  value: id,
                  label: agentNames[id],
                  icon: <ProviderGlyph provider={id} size={14} tinted />,
                }))}
                onChange={setProvider}
              />
              <textarea
                rows={3}
                maxLength={3000}
                aria-label="Clue focus"
                placeholder="What might have changed? (optional)"
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
              />
            </>
          )}
          {target?.seriesId ? (
            <small>Runs the linked report again.</small>
          ) : (
            !!reports.length && (
              <>
                <b>Fresh measurements</b>
                <Picker
                  label="Metrics report"
                  value={reportId ?? 'none'}
                  onChange={setSeries}
                  options={
                    mode === 'refresh' ? choices : [{ value: 'none', label: 'No live report' }, ...choices]
                  }
                />
              </>
            )
          )}
          {mode !== 'refresh' && !agents.includes(provider) && (
            <small role="alert">
              {agents.length ? 'Select an installed agent.' : 'No supported agent is installed.'}
            </small>
          )}
          {missing ? (
            <p role="alert">The linked report is unavailable.</p>
          ) : (
            <small>
              {mode === 'refresh'
                ? 'Fetches current totals without calling an agent.'
                : reportId
                  ? 'Refreshes the report and gives the agent its dated totals and project context.'
                  : 'Uses saved clues and current project excerpts. No live metrics will be fetched.'}{' '}
              Review the result before applying it.
            </small>
          )}
          <Button
            disabled={busy || !!missing || (mode === 'refresh' ? !reportId : !agents.includes(provider))}
            onClick={() =>
              submit({
                action: 'runClue',
                revision: data.revision,
                mode,
                provider: mode === 'refresh' ? undefined : provider,
                seriesId: reportId,
                focus: mode === 'refresh' ? '' : focus,
                findingId: target?.id,
              })
            }
          >
            <Play />
            Run clue
          </Button>
        </>
      )}
    </>
  );
}
