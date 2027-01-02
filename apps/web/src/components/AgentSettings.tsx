import { uiText } from '../workspaceText';
import { AcpSettings } from './AcpSettings';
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
        <span>{uiText('Model')}</span>
        {editing ? (
          <Input
            type="text"
            aria-label={name + ' custom model ID'}
            autoFocus
            maxLength={128}
            defaultValue={model}
            placeholder={uiText('Custom model ID')}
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
                setError(uiText('Invalid model ID. The previous model is still selected.'));
                return;
              }
              change(id);
            }}
          />
        ) : (
          <Picker
            label={name + ' model'}
            value={model}
            title={model || uiText('CLI default')}
            onChange={(next) => {
              setError('');
              if (next === '@custom') setEditing(true);
              else change(next);
            }}
            options={[
              {
                value: '',
                label: uiText('CLI default'),
                detail: 'Use the model configured in ' + name + '.',
              },
              ...[...new Set([...choices, ...(model ? [model] : [])])].map((value) => ({
                value,
                label: value,
              })),
              { value: '@custom', label: uiText('Custom model ID…'), detail: uiText('Enter a model ID directly.') },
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
  starting: 'Opening the sign-in page on the Rodeo host.',
  browser: 'Approve sign-in in the browser on the Rodeo host.',
  finishing: 'The browser returned. Waiting for the agent to save your sign-in.',
  checking: 'The agent is reading a test file in a fresh container.',
  disconnecting: 'Removing the isolated profile.',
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
  onAction?: (id: VmAccountProvider, action: VmAccountAction) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const active = state && state.phase !== 'idle' ? state.phase : undefined;
  const selectable = onAction && provider !== 'codex' && state && state.mode !== 'server';
  const saved = state?.mode === 'profile';
  const ready = state?.ready ?? configured;
  const quotaLimited = saved && !ready && state?.issue === 'quota';
  function description(account: VmAccount) {
    if (active) return phaseInfo[active];
    if (confirm) return 'Remove the saved container profile? Your host login stays connected.';
    if (quotaLimited) return 'Sign-in saved. Test project access again after your quota resets.';
    if (account.message) return account.message;
    if (account.busy) return 'A goal is using this account.';
    if (ready) return 'Goal runs use your signed-in account. A test uses one short prompt.';
    if (saved) return 'Test project access with the saved container profile.';
    return 'Sign in through your browser. Rodeo tests access with one short prompt.';
  }
  async function send(action: VmAccountAction) {
    if (!onAction || provider === 'codex') return;
    setError('');
    setSending(true);
    setConfirm(false);
    try {
      await onAction(provider, action);
    } catch (e) {
      setError(e instanceof Error ? e.message : uiText('Could not update this account.'));
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="vm-connection" data-connected={ready} data-issue={!active ? state?.issue : undefined}>
      <div className="vm-status" role="status">
        <span>{uiText('Isolated runs')}</span>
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
            onAction ? 'Disconnected' : 'Not ready'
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
                {uiText('Cancel')}</button>
            ) : confirm ? (
              <>
                <button
                  type="button"
                  disabled={sending || state.busy}
                  onClick={() => void send('disconnect')}
                >
                  {uiText('Sign out and remove')}</button>
                <button type="button" onClick={() => setConfirm(false)}>
                  {uiText('Keep connected')}</button>
              </>
            ) : (
              <>
                {!ready && !quotaLimited && (
                  <button
                    className="vm-primary"
                    type="button"
                    disabled={sending || state.busy}
                    aria-label={(saved ? 'Reconnect ' : 'Connect ') + agentNames[provider] + ' in container'}
                    onClick={() => void send('connect')}
                  >
                    {saved ? uiText('Reconnect') : uiText('Connect in container')} <ExternalLink size={12} />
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
                      {uiText('Test connection')}</button>
                    <button type="button" disabled={sending || state.busy} onClick={() => setConfirm(true)}>
                      {uiText('Disconnect')}</button>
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
              ? uiText('Goal runs use the Codex login or API key on the Rodeo host.')
              : uiText('Sign in with the Codex CLI on the Rodeo host.')
            : !onAction
              ? uiText('Manage container sign-in on the host computer.')
              : state
                ? uiText('Goal runs use server credentials.')
                : uiText('Checking container account…')}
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
  const local = !!localToken();
  const [accounts, setAccounts] = useState<Record<VmAccountProvider, VmAccount>>();
  const [accountError, setAccountError] = useState(false);
  const request = useRef(0);
  const polling = accounts && Object.values(accounts).some((a) => a.busy || a.phase !== 'idle');
  useEffect(() => {
    // Remote workspaces get isolated-run readiness from the dashboard snapshot.
    if (!local) return;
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
  }, [local, polling, snapshot.runtimes.claude.vmAuthConfigured, snapshot.runtimes.agy.vmAuthConfigured]);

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
          ? uiText('The configuration changed elsewhere. Check the latest settings and try again.')
          : uiText('Could not update agent defaults. Please try again.')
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
    <section className="agent-defaults" id="system-agents" tabIndex={-1} aria-labelledby="agent-heading">
      <div className="system-line system-heading">
        <div>
          <h3 id="agent-heading">{uiText('Agent defaults')}</h3>
          <p className="agent-subtitle">
            {uiText('Choose the agent for previews, Find problems, new runs and new routines.')}</p>
        </div>
        <div className="agent-feedback" role="status" aria-atomic="true">
          {pending ? (
            <>
              <Orbit /> {uiText('Updating…')}</>
          ) : receipt?.version === confirmed.version ? (
            <>
              <Check size={13} /> {uiText('Updated · v')}{receipt.version}
              {previous && (
                <button type="button" onClick={() => void update(() => previous, true)}>
                  <Undo2 size={13} />
                  {uiText('Undo')}</button>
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
      {local && accountError && (
        <p className="agent-save-error" role="alert">
          {uiText('Container account status unavailable. Retrying…')}</p>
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
              id={'system-' + id}
              tabIndex={-1}
              data-default={selected}
              aria-label={name}
            >
              <div className="agent-header">
                <div className="agent-identity">
                  <ProviderTag provider={id} />
                  <Tooltip.Root>
                    <Tooltip.Trigger className="runtime-hint" data-installed={runtime.installed}>
                      {!runtime.installed
                        ? uiText('CLI missing')
                        : runtime.activeCount
                          ? runtime.activeCount + ' active'
                          : uiText('Installed')}
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Positioner sideOffset={6} className="ui-positioner">
                        <Tooltip.Popup className="runtime-tip">
                          {runtime.path || uiText('No local CLI path detected')}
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
                      {uiText('Default')}</>
                  ) : runtime.installed ? (
                    'Set default'
                  ) : (
                    'Unavailable'
                  )}
                </button>
              </div>
              {runtime.vmAuthConfigured !== undefined && (
                <VmConnection
                  provider={id}
                  configured={runtime.vmAuthConfigured}
                  state={local && id !== 'codex' ? accounts?.[id] : undefined}
                  onAction={local ? accountAction : undefined}
                />
              )}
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
                  <span>{uiText('Effort')}</span>
                  <Picker
                    label={name + ' reasoning effort'}
                    value={effort}
                    onChange={(next) => change({ effort: next })}
                    options={[
                      {
                        value: '',
                        label: uiText('CLI default'),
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
        {uiText('Previews run with tools disabled. Existing routines keep their assigned agent.')}</p>
      <AcpSettings agents={snapshot.acpAgents} refresh={refreshSnapshot} />
    </section>
  );
}
