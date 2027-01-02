import React, { useState } from 'react';
import type { ProjectMcpReport, ProjectMcpServer, ProjectMcpChange } from '@rodeo/protocol';
import { jsonFetch } from '../api';
import { uiText } from '../workspaceText';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Picker } from './Controls';

type Endpoint = Pick<ProjectMcpServer, 'provider' | 'port'>;
const providers = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
] as const;
const display = ({ provider, port }: Endpoint) =>
  (provider === 'claude' ? 'Claude Code' : 'Codex') + ' · http://127.0.0.1:' + port + '/mcp';

export function ProjectMcp({
  target,
  report,
  draftAgent,
  disabled,
  refresh,
}: {
  target: string;
  report: ProjectMcpReport;
  draftAgent?: string;
  disabled: boolean;
  refresh: () => void;
}) {
  const [port, setPort] = useState('');
  const [provider, setProvider] = useState<Endpoint['provider']>('claude');
  const [pending, review] = useState<ProjectMcpChange>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected =
    pending && ('add' in pending ? pending.add : report.servers.find((s) => s.id === pending.remove));
  const removing = pending && 'remove' in pending;
  const servers = report.servers.filter((s) => !draftAgent || s.provider === draftAgent);
  const valid = /^[1-9]\d{3,4}$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  const duplicate = servers.some((s) => s.provider === provider && s.port === Number(port));
  async function apply() {
    if (!pending || busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      await jsonFetch<ProjectMcpReport>('/api/library/mcp', {
        method: 'POST',
        body: JSON.stringify({ target: JSON.parse(target), revision: report.revision, change: pending }),
      });
      review(undefined);
      setPort('');
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : uiText('Refresh and try again.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="library-share library-mcp">
      <strong>
        {uiText('Project MCP servers')} · {report.project}
      </strong>
      <p>
        {uiText(
          'Assigned to local Claude Code or Codex Solo turns from Quick Launch, including follow-ups. Pipelines, containers and independent terminals are excluded.'
        )}
      </p>
      {!servers.length && <small>{uiText('No project servers assigned.')}</small>}
      {servers.map((server) => (
        <div className="library-line" key={server.id}>
          <code>{display(server)}</code>
          {!draftAgent && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || busy || !!pending}
              onClick={() => review({ remove: server.id })}
            >
              {uiText('Remove')}
            </Button>
          )}
        </div>
      ))}
      {!draftAgent && (
        <>
          {report.running.map((turn) => (
            <small key={turn.id + turn.sessionId}>
              {uiText('Running turn may retain access')} · {turn.title} · {display(turn)}
            </small>
          ))}
          {selected ? (
            <div className="library-mcp-review">
              <strong>{display(selected)}</strong>
              <p>
                {removing
                  ? uiText(
                      'Stop supplying this server on future turns. Running processes and native settings are unchanged.'
                    )
                  : uiText(
                      'Future turns in all repositories and worktrees of this project may contact the service listening on this port and send project data. Only assign a port you trust. Changing the repository list clears assignments. No connection test runs now.'
                    )}
              </p>
              <div className="editor-actions">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    review(undefined);
                    setError('');
                  }}
                >
                  {uiText('Cancel')}
                </Button>
                <Button
                  type="button"
                  variant={removing ? 'destructive' : 'default'}
                  disabled={busy || disabled}
                  busyLabel={busy && 'Saving…'}
                  onClick={() => void apply()}
                >
                  {uiText(removing ? 'Remove from project' : 'Assign to project')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <p>
                {uiText(
                  'Use an existing local HTTP server at /mcp on the Rodeo host. Ports 1024–65535 only. Credentials and custom headers are unsupported.'
                )}
              </p>
              <div className="library-line">
                <Picker
                  label={uiText('Agent')}
                  value={provider}
                  options={[...providers]}
                  onChange={setProvider}
                  disabled={disabled || busy}
                />
                <Input
                  aria-label={uiText('Local MCP port')}
                  inputMode="numeric"
                  maxLength={5}
                  placeholder={uiText('Port')}
                  value={port}
                  disabled={disabled || busy}
                  onChange={(e) => setPort(e.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!valid || duplicate || disabled || busy}
                  onClick={() => review({ add: { provider, port: Number(port) } })}
                >
                  {uiText('Review assignment')}
                </Button>
              </div>
              {duplicate && <small>{uiText('Already assigned to this agent.')}</small>}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
