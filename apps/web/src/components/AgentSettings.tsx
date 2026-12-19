import { Tooltip } from '@base-ui/react/tooltip';
import { Input } from './ui/input';
import { Picker } from './Controls';
import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ExternalLink, Undo2 } from 'lucide-react';
import { Orbit } from './ActivityMotion';
import {
  agentEfforts,
  agentNames,
  initialAgents,
  type AgentDefaults,
  type DashboardSnapshot,
  type ProviderId,
  type VmAccount,
  type VmAccountProvider,
  type VmAccountAction,
} from '@rodeo/protocol';
import { api } from '../api';
import { localToken } from '../localAccess';
import { ProviderTag } from './Icons';
import { effortLabel } from './LaunchOptions';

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

const phases = {
  starting: 'Starting sign-in…',
  browser: 'Waiting for browser approval',
  finishing: 'Finishing sign-in…',
  checking: 'Testing project access…',
  disconnecting: 'Disconnecting…',
  cancelling: 'Cancelling…',
};

const phaseInfo = {
  starting: 'Opening the sign-in page on this Mac.',
  browser: 'Approve sign-in in the browser on this Mac.',
  finishing: 'The browser returned. Waiting for the agent to save your sign-in.',
  checking: 'The agent is reading a test file in a fresh VM.',
  disconnecting: 'Removing the VM profile.',
  cancelling: 'Stopping the account operation.',
};

export function VmConnection({
  provider,
  configured,
  state,
  onAction,
}: {
  provider: ProviderId;
  configured: boolean;
  state?: VmAccount;
  onAction: (id: VmAccountProvider, action: VmAccountAction) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const active = state && state.phase !== 'idle' ? state.phase : undefined;
  const selectable = provider !== 'codex' && state && state.mode !== 'server';
  const saved = state?.mode === 'profile';
  const ready = state?.ready ?? configured;
  const quotaLimited = saved && !ready && state?.issue === 'quota';
  function description(account: VmAccount) {
    if (active) return phaseInfo[active];
    if (confirm) return 'Sign out of this VM and remove its saved profile? Your Mac login stays connected.';
    if (quotaLimited) return 'Sign-in saved. Test project access again after your quota resets.';
    if (account.message) return account.message;
    if (account.busy) return 'A goal is using this account.';
    if (ready) return 'Goal runs use your signed-in account. A test uses one short prompt.';
    if (saved) return 'Test project access with the saved VM profile.';
    return 'Sign in through your browser. Rodeo tests access with one short prompt.';
  }
  async function send(action: VmAccountAction) {
    if (provider === 'codex') return;
    setError('');
    setSending(true);
    setConfirm(false);
    try {
      await onAction(provider, action);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update this account.');
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="vm-connection" data-connected={ready} data-issue={!active ? state?.issue : undefined}>
      <div className="vm-status" role="status">
        <span>Apple VM</span>
        <span>
          {active ? (
            <>
              <Orbit />
              {phases[active]}
            </>
          ) : ready ? (
            saved ? (
              'Connected'
            ) : (
              'Configured'
            )
          ) : quotaLimited ? (
            'Quota exhausted'
          ) : saved ? (
            'Needs verification'
          ) : (
            'Disconnected'
          )}
        </span>
      </div>
      {selectable && (
        <>
          <small>{description(state)}</small>
          <div className="vm-actions">
            {active ? (
              <button
                disabled={sending || active === 'disconnecting' || active === 'cancelling'}
                type="button"
                onClick={() => void send('cancel')}
              >
                Cancel
              </button>
            ) : confirm ? (
              <>
                <button
                  type="button"
                  disabled={sending || state.busy}
                  onClick={() => void send('disconnect')}
                >
                  Sign out and remove
                </button>
                <button type="button" onClick={() => setConfirm(false)}>
                  Keep connected
                </button>
              </>
            ) : (
              <>
                {!ready && !quotaLimited && (
                  <button
                    className="vm-primary"
                    type="button"
                    disabled={sending || state.busy}
                    aria-label={(saved ? 'Reconnect ' : 'Connect ') + agentNames[provider] + ' in VM'}
                    onClick={() => void send('connect')}
                  >
                    {saved ? 'Reconnect' : 'Connect in VM'} <ExternalLink size={12} />
                  </button>
                )}
                {saved && (
                  <>
                    <button
                      className={quotaLimited ? 'vm-primary' : undefined}
                      type="button"
                      disabled={sending || state.busy}
                      onClick={() => void send('test')}
                    >
                      Test connection
                    </button>
                    <button type="button" disabled={sending || state.busy} onClick={() => setConfirm(true)}>
                      Disconnect
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
      {!selectable && (
        <small>
          {provider === 'codex'
            ? configured
              ? 'Goal runs use the Codex login or API key on this Mac.'
              : 'Sign in with the Codex CLI on this Mac.'
            : state
              ? 'Goal runs use server credentials.'
              : 'Checking VM account…'}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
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
  const canManageVM = Boolean(localToken());
  const [accounts, setAccounts] = useState<Record<VmAccountProvider, VmAccount>>();
  const [accountError, setAccountError] = useState(false);
  const request = useRef(0);
  const polling = accounts && Object.values(accounts).some((a) => a.busy || a.phase !== 'idle');
  useEffect(() => {
    if (!canManageVM) return;
    let valid = true;
    async function read() {
      const seq = ++request.current;
      try {
        const current = await api.vmAccounts();
        if (valid && seq === request.current) {
          setAccounts(current);
          setAccountError(false);
        }
      } catch {
        if (valid) setAccountError(true);
      }
    }
    void read();
    const timer = setInterval(read, polling ? 1200 : 15000);
    return () => {
      valid = false;
      clearInterval(timer);
    };
  }, [canManageVM, polling, snapshot.runtimes.claude.vmAuthConfigured, snapshot.runtimes.agy.vmAuthConfigured]);

  async function accountAction(id: VmAccountProvider, action: VmAccountAction) {
    const account = await api.vmAccountAction(id, action);
    request.current++;
    setAccounts((current) => current && { ...current, [id]: account });
  }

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
            Choose the agent for previews, Find problems, new runs and new routines.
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
      {canManageVM && accountError && (
        <p className="agent-save-error" role="alert">
          VM account status unavailable. Retrying…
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
              {runtime.vmAuthConfigured !== undefined && (canManageVM ? (
                <VmConnection
                  provider={id}
                  configured={runtime.vmAuthConfigured}
                  state={id === 'codex' ? undefined : accounts?.[id]}
                  onAction={accountAction}
                />
              ) : (
                <div className="vm-connection" data-connected={runtime.vmAuthConfigured}>
                  <div className="vm-status" role="status">
                    <span>Apple VM</span>
                    <span>{runtime.vmAuthConfigured ? 'Configured' : 'Not ready'}</span>
                  </div>
                  <small>Manage VM accounts on the Mac running Rodeo.</small>
                </div>
              ))}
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
                      ...agentEfforts[id].map((level) => ({ value: level, label: effortLabel(level) })),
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
