import { useState } from 'react';
import type {
  EvaluationRule,
  ProblemAction,
  ProblemEvaluation,
  ProblemObservation,
} from '@rodeo/protocol';
import { Picker } from './Controls';
import { Button } from './ui/button';

export function RulePicker({
  rule,
  options,
  index,
  disabled,
  update,
}: {
  rule: EvaluationRule;
  options: string[];
  index: number;
  disabled: boolean;
  update: (next: EvaluationRule) => void;
}) {
  const choices = options
    .filter((name) => !rule.checks.includes(name))
    .map((name) => ({ value: name, label: name }));
  const extra = rule.checks.length > 0;
  return (
    <div className="evaluation-options">
      {rule.checks.map((command) => (
        <button
          key={command}
          type="button"
          disabled={disabled}
          aria-label={'Remove ' + command}
          onClick={() => update({ ...rule, checks: rule.checks.filter((c) => c !== command) })}
        >
          {command} ×
        </button>
      ))}
      {rule.checks.length < 4 && (!extra || choices.length > 0) && (
        <Picker
          label={'Evidence for criterion ' + (index + 1)}
          disabled={disabled}
          value={extra ? 'add' : rule.stage}
          options={[
            ...(extra
              ? [{ value: 'add', label: '+ Add check' }]
              : [
                  {
                    value: 'review',
                    label: 'Review only',
                    detail: 'Assess the report and source changes.',
                  },
                  {
                    value: 'observe',
                    label: 'Observe after review',
                    detail: 'Record real outcomes before accepting.',
                  },
                ]),
            ...choices,
          ]}
          onChange={(value) => {
            if (value === 'add') return;
            if (value === 'review' || value === 'observe') update({ stage: value, checks: [] });
            else update({ stage: 'review', checks: [...rule.checks, value] });
          }}
        />
      )}
    </div>
  );
}

export function CheckResults({ run }: { run: ProblemEvaluation }) {
  return (
    <div className="evaluation-record">
      <small title={run.evidenceId}>
        {new Date(run.startedAt).toLocaleString()} · Result {run.evidenceId.slice(0, 10)}
      </small>
      {run.invalidated && (
        <p role="alert">Work changed during verification. These results cannot be used.</p>
      )}
      {run.checks.map((check) => (
        <details key={check.command} data-grade={run.invalidated ? 'unknown' : check.status}>
          <summary>
            {check.command} <strong>{run.invalidated ? 'stale' : check.status}</strong>
          </summary>
          <small>
            {check.durationMs.toLocaleString()} ms ·{' '}
            {check.exitCode === null ? 'No exit code' : 'Exit ' + check.exitCode}
          </small>
          <pre>{check.output || 'No displayable output.'}</pre>
        </details>
      ))}
    </div>
  );
}

export function ObservationForm({
  index,
  revision,
  busy,
  act,
}: {
  index: number;
  revision: number;
  busy: boolean;
  act: (input: ProblemAction) => Promise<void>;
}) {
  const [source, setSource] = useState('');
  const [evidence, setEvidence] = useState('');
  return (
    <details className="observation">
      <summary>Record observation</summary>
      <div className="problem-stack">
        <small>
          Your assessment will be linked to this revision. Include the dates, sample size and comparison.
        </small>
        <textarea
          rows={1}
          aria-label="Observation source"
          placeholder="Source or report link"
          maxLength={1200}
          value={source}
          onChange={(e) => setSource(e.target.value)}
          disabled={busy}
        />
        <textarea
          rows={3}
          aria-label="Observed result"
          placeholder="What did you measure?"
          maxLength={1200}
          value={evidence}
          onChange={(e) => setEvidence(e.target.value)}
          disabled={busy}
        />
        <div className="problem-tools">
          {(['fail', 'pass'] as const).map((status) => (
            <Button
              key={status}
              size="sm"
              variant={status === 'pass' ? 'default' : 'outline'}
              disabled={busy || !source.trim() || !evidence.trim()}
              onClick={() =>
                act({ action: 'observe', criterion: index, revision, status, source, evidence })
              }
            >
              {status === 'pass' ? 'Target met' : 'Target missed'}
            </Button>
          ))}
        </div>
      </div>
    </details>
  );
}

export function ObservationRecord({ record }: { record: ProblemObservation }) {
  return (
    <p>
      #{record.criterion + 1} · {record.status} · {record.source} ·{' '}
      {new Date(record.observedAt).toLocaleString()}
      <br />
      {record.evidence}
    </p>
  );
}
