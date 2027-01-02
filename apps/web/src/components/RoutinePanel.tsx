import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { Goal, Project, RoutineReading, RoutineView } from '@rodeo/protocol';
import { referenceHref } from '../routing';
import { uiText } from '../workspaceText';
import { gateOptions, workspaceOptions } from './Controls';
import { DeleteItem } from './DeleteItem';
import { ProviderGlyph } from './Icons';
import { MetricsReport } from './MetricsReport';
import { AutoSwitch, Outcome, type RoutineContext } from './RoutineParts';
import { kindOf, nextStep, routineStatus } from './routineText';
import { Button } from './ui/button';

const shown = 4;
const stamp = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

interface PanelProps extends RoutineContext {
  routine: RoutineView;
  project?: Project;
  goal?: Goal;
  /** A result that a link points at. */
  linked?: string;
  edit: () => void;
  remove: () => Promise<void>;
}

/** The open row: what the routine does, and what came of it. */
export function RoutinePanel(props: PanelProps) {
  const { routine, linked, edit, remove, refresh, notify } = props;
  const kind = kindOf(routine);
  return (
    <div className="rt-panel" id={'routine-panel-' + routine.id}>
      <div className="rt-panel-head">
        <Task {...props} />
        <span className="rt-panel-actions">
          {routine.triggerKind !== 'manual' && (
            <span className="rt-panel-switch">
              <AutoSwitch routine={routine} refresh={refresh} notify={notify} />
              {uiText('Runs automatically')}
            </span>
          )}
          <Button variant="outline" size="sm" onClick={edit}>
            {uiText('Edit')}
          </Button>
          <DeleteItem
            kind="routine"
            compact
            text={uiText('Delete routine')}
            title={routine.title}
            description={
              uiText('This routine will no longer be available for new runs.') +
              ' ' +
              uiText('You can restore it from Version history in System Upgrades.')
            }
            remove={remove}
          />
        </span>
      </div>
      {kind !== 'agent' && routine.onFail === 'agent' && <Fix routine={routine} />}
      <Facts {...props} />
      {kind === 'metrics' ? (
        <>
          <MetricsReport key={routine.reportView + '/' + linked} routine={routine} initialReadingId={linked} />
          <Setup routine={routine} />
        </>
      ) : (
        <History key={linked} {...props} />
      )}
    </div>
  );
}

function Task({ routine, notify }: PanelProps) {
  const kind = kindOf(routine);
  if (kind === 'metrics')
    return (
      <p>
        {routine.reportPeriod === 'last7Days'
          ? uiText('The last 7 full days.')
          : uiText('The last full week, Monday to Sunday.')}
      </p>
    );
  if (kind === 'agent')
    return (
      <p className="rt-prompt" tabIndex={0} role="group" aria-label={uiText('Instruction')}>
        {routine.promptTemplate}
      </p>
    );
  const command = routine.checkCommand ?? '';
  return (
    <code className="rt-command">
      <span>{command}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={uiText('Copy command')}
        title={uiText('Copy command')}
        onClick={() =>
          navigator.clipboard.writeText(command).then(
            () => notify(uiText('Copied')),
            () => notify(uiText('Could not copy.'))
          )
        }
      >
        <Copy />
      </Button>
    </code>
  );
}

function Fix({ routine }: { routine: RoutineView }) {
  const { gateMode, promptTemplate, provider } = routine;
  return (
    <p className="rt-fail">
      <ProviderGlyph provider={provider} size={13} tinted />
      <span>
        <b>{uiText('If it fails')}</b> {promptTemplate || uiText('Find the cause and fix it.')}{' '}
        {gateMode === 'worktree_inbox' && uiText('The diff goes to Inbox.')}
        {gateMode === 'plan_inbox' && uiText('The plan goes to Inbox first.')}
      </span>
    </p>
  );
}

/** Settings that differ from the usual ones, and what a CI routine has seen. */
function Facts({ routine, project, goal }: PanelProps) {
  const kind = kindOf(routine);
  const repo = kind !== 'metrics' && routine.targetRepo !== project?.primaryRepo && routine.targetRepo;
  const asks = kind === 'agent' || routine.onFail === 'agent';
  const facts = [
    goal && <a href={referenceHref({ kind: 'goal', id: goal.id })}>{goal.title}</a>,
    repo && <span title={repo}>{repo.split('/').pop()}</span>,
    asks && routine.workspaceMode === 'in-place' && workspaceOptions[1].label,
    kind === 'agent' && routine.gateMode !== 'worktree_inbox' && gateOptions.find((o) => o.value === routine.gateMode)?.label,
    routine.triggerKind === 'schedule' && !routine.catchUpOnWake && uiText('Skips missed runs'),
    routineStatus(routine),
  ].filter(Boolean);
  if (!facts.length) return null;
  return (
    <ul className="rt-facts">
      {facts.map((fact, i) => (
        <li key={i}>{fact}</li>
      ))}
    </ul>
  );
}

function History({ routine, linked, runs, inbox }: PanelProps) {
  const { readings } = routine;
  const at = readings.findIndex((r) => r.id === linked);
  const [all, setAll] = useState(at >= shown);
  if (!readings.length) return <p className="rt-quiet">{uiText('Results appear here after the first run.')}</p>;
  const hidden = readings.length - shown;
  return (
    <div className="rt-history">
      {(all ? readings : readings.slice(0, shown)).map((reading) => (
        <HistoryRow key={reading.id} {...{ routine, reading, runs, inbox }} linked={reading.id === linked} />
      ))}
      {hidden > 0 && (
        <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? uiText('Show less') : uiText('Show %@ more').replace('%@', String(hidden))}
        </Button>
      )}
    </div>
  );
}

function HistoryRow({
  routine,
  reading,
  linked,
  runs,
  inbox,
}: Pick<PanelProps, 'routine' | 'runs' | 'inbox'> & { reading: RoutineReading; linked: boolean }) {
  const [open, setOpen] = useState(linked);
  const step = nextStep(routine, reading, runs, inbox);
  const output = reading.rawOutput?.trim();
  const outcome = <Outcome routine={routine} reading={reading} inbox={inbox} size={13} />;
  return (
    <div id={'reports-' + reading.id} tabIndex={-1}>
      <time dateTime={reading.createdAt}>{stamp.format(new Date(reading.createdAt)).replaceAll(',', '')}</time>
      {output && output !== reading.summary ? (
        <Button
          variant="ghost"
          className="rt-output"
          title={uiText('Show output')}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {outcome}
        </Button>
      ) : (
        outcome
      )}
      {step ? (
        <a href={step.href}>{step.text}</a>
      ) : reading.runId ? (
        <a href={referenceHref({ kind: 'run', id: reading.runId })}>{uiText('Open run')}</a>
      ) : (
        <span />
      )}
      {open && output && <pre className="diff-box">{output}</pre>}
    </div>
  );
}

/** The settings that a metrics source still needs, with an example to copy. */
function Setup({ routine }: { routine: RoutineView }) {
  if (!routine.setupNeeded?.length) return null;
  const has = (...names: string[]) => routine.reportSources?.some((source) => names.includes(source));
  const example = {
    pgService: has('supabase') ? 'read-only-service-name' : undefined,
    chatEvent: has('chatSessions') ? 'chat_message_sent' : undefined,
    ga4Property: has('ga4', 'chatSessions') ? '123456789' : undefined,
    searchSite: has('searchConsole') ? 'sc-domain:example.com' : undefined,
  };
  const missing = routine.setupNeeded.join(', ');
  const [before, after] = uiText(
    'Add these project settings to %@. Replace the example values and keep other projects in the same file.'
  ).split('%@');
  return (
    <details className="report-setup">
      <summary>
        {uiText('Set up %@ for %@').replace('%@', () => missing).replace('%@', () => routine.projectId)}
      </summary>
      <p>
        {before}
        <code>~/.rodeo-core/reporting.json</code>
        {after}
      </p>
      <pre>{JSON.stringify({ [routine.projectId]: example }, null, 2)}</pre>
      <p>
        {uiText(
          'Rodeo uses local Google MCP servers when available. You can also use psql services and gcloud. Keep passwords and tokens out of this file.'
        )}
      </p>
    </details>
  );
}
