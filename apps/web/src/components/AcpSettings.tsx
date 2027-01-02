import { uiText } from '../workspaceText';
import React, { useState } from 'react';
import { agentName, isAcp, type AcpAgent, type AcpConfig } from '@rodeo/protocol';
import { api } from '../api';
import { localToken } from '../localAccess';
import { Picker } from './Controls';
import { ProviderTag } from './Icons';
import { Button } from './ui/button';
import { Input } from './ui/input';

export function AcpSettings({ agents = [], refresh }: { agents?: AcpAgent[]; refresh: () => Promise<void> }) {
  const [editing, setEditing] = useState<AcpConfig | 'new'>();
  const [policy, setPolicy] = useState<AcpConfig['autonomyMode']>('supervised');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const local = !!localToken();
  async function perform(action: () => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText('Could not update ACP agents.'));
    } finally {
      setBusy(false);
    }
  }
  const current = editing === 'new' ? undefined : editing;
  return (
    <section className="acp-settings" aria-labelledby="acp-heading">
      <div className="system-line system-heading">
        <div>
          <h3 id="acp-heading">{uiText('Agent Client Protocol')}</h3>
          <p className="agent-subtitle">
            {local
              ? uiText('Connect a local agent for Solo runs and pipeline tasks.')
              : uiText('Manage local agents on the host computer.')}
          </p>
        </div>
        {local && !editing && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setEditing('new');
              setPolicy('supervised');
              setError('');
              setNotice('');
            }}
          >
            {uiText('Add ACP agent')}</Button>
        )}
      </div>
      {agents.map((agent) => (
        <div className="system-line acp-row" key={agent.id}>
          <div>
            <ProviderTag provider={agent.id} />
            <span>
              {' '}
              {agent.implementation} {uiText('· ACP v')}{agent.protocolVersion} · {agent.autonomyMode}
            </span>
            <p className="agent-subtitle">
              {[
                'Text',
                agent.image && 'Images',
                agent.audio && 'Audio',
                agent.embeddedContext && 'Embedded context',
                agent.loadSession ? 'Session loading' : 'No session loading',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          {local && !editing && (
            <div className="vm-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const saved = (await api.acpConfigs()).find((c) => c.id === agent.id);
                    if (!saved) throw Error('Agent removed. Refresh to see current agents.');
                    setEditing(saved);
                    setPolicy(saved.autonomyMode);
                  })
                }
              >
                {uiText('Edit & test')}</button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await api.removeAcp(agent.id);
                    await refresh();
                  })
                }
              >
                {uiText('Remove')}</button>
            </div>
          )}
        </div>
      ))}
      {editing && (
        <form
          className="card acp-form"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            void perform(async () => {
              const id = 'acp-' + data.get('name');
              if (!isAcp(id))
                throw Error('Use lowercase letters, digits, dashes or underscores for the name.');
              if (!current && agents.some((agent) => agent.id === id))
                throw Error('Choose a unique name or edit this agent.');
              let args: unknown;
              try {
                args = JSON.parse(String(data.get('args')) || '[]');
              } catch {
                /* validated below */
              }
              if (!Array.isArray(args) || args.some((a) => typeof a !== 'string'))
                throw Error('Enter arguments as a JSON array of strings, such as ["--acp"].');
              await api.connectAcp({ id, command: String(data.get('command')), args, autonomyMode: policy });
              setNotice('Connected to ' + agentName(id));
              setEditing(undefined);
              await refresh();
            });
          }}
        >
          <label>
            {uiText('Name')}<Input
              name="name"
              required
              maxLength={40}
              placeholder="my-agent"
              readOnly={!!current}
              defaultValue={current?.id.slice(4)}
            />
          </label>
          <label>
            {uiText('Executable')}<Input name="command" required placeholder="codex-acp" defaultValue={current?.command} />
          </label>
          <label>
            {uiText('Arguments (JSON array)')}<Input name="args" spellCheck={false} defaultValue={JSON.stringify(current?.args ?? [])} />
          </label>
          <label>
            {uiText('Permissions')}<Picker
              label={uiText('ACP permissions')}
              value={policy}
              onChange={setPolicy}
              options={[
                { value: 'supervised', label: uiText('Ask in Inbox') },
                { value: 'autonomous', label: uiText('Allow once automatically') },
              ]}
            />
          </label>
          <p>
            {uiText('Testing starts the command in a temporary directory. Only connect trusted programs. Agents can access local files directly. Keep credentials out of arguments.')}</p>
          <div className="vm-actions">
            <button className="vm-primary" type="submit" disabled={busy}>
              {busy ? uiText('Connecting…') : uiText('Test & save')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(undefined);
                setError('');
              }}
            >
              {uiText('Cancel')}</button>
          </div>
        </form>
      )}
      {notice && (
        <p className="agent-note" role="status">
          {notice}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
