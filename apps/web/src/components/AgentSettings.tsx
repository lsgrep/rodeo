import { Tooltip } from '@base-ui/react/tooltip';
import { Input } from './ui/input';
import { Picker } from './Controls';
import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Undo2 } from 'lucide-react';
import { Orbit } from './ActivityMotion';
import {
  agentEfforts,
  agentNames,
  initialAgents,
  type AgentDefaults,
  type DashboardSnapshot,
  type ProviderId,
} from '@rodeo/protocol';
import { api } from '../api';
import { ProviderTag } from './Icons';

export const providers = Object.keys(agentNames) as ProviderId[];

type Revision = { settings: AgentDefaults; version: number };

function ModelPicker({
  provider,
  model,
  choices,
  change,
}: {
  provider: ProviderId;
  model: string;
  choices: string[];
  change: (model: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const name = agentNames[provider];
  return (
    <div>
      <label className="agent-option">
        <span>Model</span>
        {editing ? (
          <Input
            type="text"
            aria-label={name + ' custom model ID'}
            autoFocus
            maxLength={128}
            defaultValue={model}
            placeholder="Custom model ID"
            spellCheck={false}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.currentTarget.value = model;
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              const id = e.currentTarget.value.trim();
              setEditing(false);
              if (!id || id === model) return;
              if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[1m\])?$/.test(id)) {
                setError('Invalid model ID. The previous model is still selected.');
                return;
              }
              change(id);
            }}
          />
        ) : (
          <Picker
            label={name + ' model'}
            value={model}
            title={model || 'CLI default'}
            onChange={(next) => {
              setError('');
              if (next === '@custom') setEditing(true);
              else change(next);
            }}
            options={[
              {
                value: '',
                label: 'CLI default',
                detail: 'Use the model configured in ' + name + '.',
              },
              ...[...new Set([...choices, ...(model ? [model] : [])])].map((value) => ({
                value,
                label: value,
              })),
              { value: '@custom', label: 'Custom model ID…', detail: 'Enter a model ID directly.' },
            ]}
          />
        )}
      </label>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function AgentSettings({
  snapshot,
  revision,
  refreshSnapshot,
  children,
}: {
  snapshot: DashboardSnapshot;
  revision: number;
  refreshSnapshot: () => Promise<void>;
  children: (provider: ProviderId, model: string) => ReactNode;
}) {
  const [models, setModels] = useState<Partial<Record<ProviderId, string[]>>>({});
  const [receipt, setReceipt] = useState<Revision & { previous?: AgentDefaults }>();
  const [pending, setPending] = useState<AgentDefaults>();
  const queued = useRef<AgentDefaults | undefined>(undefined);
  const [error, setError] = useState('');
  const latest = {
    settings: snapshot.agentDefaults ?? initialAgents,
    version: snapshot.systemVersion ?? 0,
  };
  const confirmed = receipt && receipt.version > latest.version ? receipt : latest;
  const values = pending ?? confirmed.settings;

  useEffect(() => {
    let active = true;
    api
      .getAgentModels()
      .then((data) => {
        if (active) setModels(data);
      })
      .catch(() => {
        /* Manual entry is always available. */
      });
    return () => {
      active = false;
    };
  }, [revision]);

  // Keep edits responsive while serializing writes against the last acknowledged version.
  async function update(edit: (current: AgentDefaults) => AgentDefaults, undo = false) {
    const current = queued.current ?? confirmed.settings;
    const next = edit(current);
    if (!confirmed.version || JSON.stringify(next) === JSON.stringify(current)) return;
    setError('');
    setPending(next);
    const working = !!queued.current;
    queued.current = next;
    if (working) return;
    let base = confirmed;
    try {
      while (queued.current) {
        const sending: AgentDefaults = queued.current;
        const result = await api.saveAgentDefaults(sending, base.version);
        setReceipt({ ...result, previous: undo ? undefined : base.settings });
        base = result;
        if (queued.current === sending) break;
      }
    } catch (e) {
      setError(
        e instanceof Error && e.message.includes('Configuration changed')
          ? 'The configuration changed elsewhere. Check the latest settings and try again.'
          : 'Could not update agent defaults. Please try again.'
      );
      setReceipt(undefined);
    } finally {
      queued.current = undefined;
      setPending(undefined);
      void refreshSnapshot();
    }
  }

  const previous = receipt?.version === confirmed.version ? receipt.previous : undefined;
  return (
    <section className="agent-defaults" aria-labelledby="agent-heading">
      <div className="system-line system-heading">
        <div>
          <h3 id="agent-heading">Agent defaults</h3>
          <p className="agent-subtitle">
            Choose the agent for previews, new runs and new routines.
          </p>
        </div>
        <div className="agent-feedback" role="status" aria-atomic="true">
          {pending ? (
            <>
              <Orbit /> Updating…
            </>
          ) : receipt?.version === confirmed.version ? (
            <>
              <Check size={13} /> Updated · v{receipt.version}
              {previous && (
                <button type="button" onClick={() => void update(() => previous, true)}>
                  <Undo2 size={13} />
                  Undo
                </button>
              )}
            </>
          ) : confirmed.version ? (
            'Changes save automatically'
          ) : (
            'Settings unavailable'
          )}
        </div>
      </div>
      {error && (
        <p className="agent-save-error" role="alert">
          {error}
        </p>
      )}
      <div className="quota-grid">
        {providers.map((id) => {
          const name = agentNames[id];
          const selected = values.provider === id;
          const runtime = snapshot.runtimes[id];
          const { model, effort } = values[id];
          const change = (fields: Partial<AgentDefaults[ProviderId]>) =>
            void update((current) => ({ ...current, [id]: { ...current[id], ...fields } }));
          return (
            <article
              className={'card quota-card quota-' + id}
              key={id}
              data-default={selected}
              aria-label={name}
            >
              <div className="agent-header">
                <div className="agent-identity">
                  <ProviderTag provider={id} />
                  <Tooltip.Root>
                    <Tooltip.Trigger className="runtime-hint" data-installed={runtime.installed}>
                      {!runtime.installed
                        ? 'CLI missing'
                        : runtime.activeCount
                          ? runtime.activeCount + ' active'
                          : 'Installed'}
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Positioner sideOffset={6} className="ui-positioner">
                        <Tooltip.Popup className="runtime-tip">
                          {runtime.path || 'No local CLI path detected'}
                        </Tooltip.Popup>
                      </Tooltip.Positioner>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                </div>
                <button
                  className="agent-choice"
                  type="button"
                  aria-label={'Use ' + name + ' by default'}
                  aria-pressed={selected}
                  disabled={!runtime.installed || !confirmed.version}
                  onClick={() => {
                    if (!selected) void update((current) => ({ ...current, provider: id }));
                  }}
                >
                  {selected ? (
                    <>
                      <Check size={13} strokeWidth={2.5} />
                      Default
                    </>
                  ) : runtime.installed ? (
                    'Set default'
                  ) : (
                    'Unavailable'
                  )}
                </button>
              </div>
              <fieldset
                className="agent-options"
                disabled={!confirmed.version}
                aria-label={name + ' defaults'}
              >
                <ModelPicker
                  provider={id}
                  model={model}
                  choices={models[id] ?? []}
                  change={(model) => change({ model })}
                />
                <label className="agent-option">
                  <span>Effort</span>
                  <Picker
                    label={name + ' reasoning effort'}
                    value={effort}
                    onChange={(next) => change({ effort: next })}
                    options={[
                      {
                        value: '',
                        label: 'CLI default',
                        detail: 'Let ' + name + ' choose the reasoning effort.',
                      },
                      ...agentEfforts[id].map((level) => ({
                        value: level,
                        label: level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1),
                      })),
                    ]}
                  />
                </label>
              </fieldset>
              {children(id, model)}
            </article>
          );
        })}
      </div>
      <p className="agent-note">
        Previews run with tools disabled. Existing routines keep their assigned agent.
      </p>
    </section>
  );
}
