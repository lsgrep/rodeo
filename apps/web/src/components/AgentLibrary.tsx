import { LibraryFilePreview } from './LibraryFilePreview';
import { LibraryMemory, DraftMemory, type DraftReview } from './LibraryMemory';
export { LibraryFilePreview } from './LibraryFilePreview';
import { ProjectMcp } from './ProjectMcp';
import React, { useEffect, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Library, RefreshCw } from 'lucide-react';
import {
  launchRepository,
  type Project,
  type LibraryReport,
  type LibraryItem,
  type LibraryChoice,
  type LibraryPreview,
} from '@rodeo/protocol';
import { jsonFetch, wsHub } from '../api';
import { uiText } from '../workspaceText';
import { Button } from './ui/button';
import { Picker, Segments } from './Controls';

type Props = {
  projects: Project[];
  draft?: {
    projectId?: string;
    instruction: string;
    worktree: boolean;
    agent: string;
    selected?: number;
    review: DraftReview;
  };
};
const tabs = ['Overview', 'Instructions', 'Skills', 'MCP servers', 'Memory'];
const agents = ['Claude Code', 'Codex'] as const;

export function AgentLibrary({ projects, draft }: Props) {
  const [id, setId] = useState(projects[0]?.id ?? '');
  const [index, setIndex] = useState(0);
  const [tree, setTree] = useState('');
  const project = projects.find((p) => p.id === (draft ? draft.projectId : id));
  const repo =
    draft && project ? project.repos.indexOf(launchRepository(project, draft.instruction)) : index;
  const target = JSON.stringify(project ? { projectId: project.id, repo, tree: tree || undefined } : {});
  return (
    <Dialog.Root>
      <Dialog.Trigger
        aria-label={uiText(draft ? 'Review context' : 'Agent Library')}
        render={<Button type="button" variant="outline" size="sm" />}
      >
        <Library size={14} />
        <span className={draft ? 'library-draft-label' : undefined}>
          {uiText(draft ? 'Review context' : 'Agent Library')}
        </span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Popup className="modal ticket-dialog agent-library">
          <div className="library-line">
            <Dialog.Title>{uiText('Agent Library')}</Dialog.Title>
            <Dialog.Close render={<Button type="button" variant="ghost" size="sm" />}>
              {uiText('Close')}
            </Dialog.Close>
          </div>
          <Dialog.Description>
            {uiText(
              draft
                ? 'Read-only comparison of local files. Configuration does not confirm access or use.'
                : 'Compare local files or preview changes to a checkout. Configuration does not confirm access or use.'
            )}
          </Dialog.Description>
          {draft ? (
            <p>
              {project?.name} · {project?.repos[repo]?.split(/[\\/]/).pop()} ·{' '}
              {draft.agent === 'claude' ? 'Claude Code' : 'Codex'}
              {draft.worktree && (
                <>
                  {' '}
                  ·{' '}
                  {uiText(
                    'Provisional preview from the source repository. The new worktree may differ.'
                  )}
                </>
              )}
            </p>
          ) : (
            <div className="library-line">
              <Picker
                label={uiText('Project')}
                value={project?.id ?? ''}
                options={[
                  { value: '', label: uiText('Host only') },
                  ...projects.map((p) => ({ value: p.id, label: p.name })),
                ]}
                onChange={(value) => {
                  setId(value);
                  setIndex(0);
                  setTree('');
                }}
              />
              {project && (
                <Picker
                  label={uiText('Repository')}
                  value={String(index)}
                  options={project.repos.map((path, i) => ({
                    value: String(i),
                    label: path.split(/[\\/]/).pop() || path,
                  }))}
                  onChange={(value) => {
                    setIndex(Number(value));
                    setTree('');
                  }}
                />
              )}
            </div>
          )}
          <Comparison key={target} target={target} tree={tree} changeTree={setTree} draft={draft} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Comparison({
  target,
  tree,
  changeTree,
  draft,
}: {
  target: string;
  tree: string;
  changeTree: (id: string) => void;
  draft: Props['draft'];
}) {
  const [report, setReport] = useState<LibraryReport>();
  const [tab, setTab] = useState('Overview');
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      wsHub.subscribe((msg) => {
        if (msg.type === 'memory.changed') refresh((n) => n + 1);
      }),
    []
  );
  const includeSharing = !draft && target !== '{}';
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setFailed(false);
    jsonFetch<LibraryReport>('/api/library/inspect' + (includeSharing ? '?sharing=1' : ''), {
      method: 'POST',
      body: target,
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setReport(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [target, revision, includeSharing]);
  const groups = new Map<string, LibraryItem[]>();
  for (const item of report?.items ?? []) {
    if (tab !== 'Overview' && tab !== item.kind) continue;
    const key = [item.kind, item.scope, item.name].join('/');
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return (
    <section aria-busy={busy}>
      <div className="library-line">
        {!draft && (!!report?.trees.length || tree) && (
          <Picker
            label={uiText('Checkout')}
            value={tree}
            onChange={changeTree}
            options={[
              { value: '', label: uiText('Registered checkout') },
              ...(report?.trees ?? []).map((t) => ({ value: t.id, label: t.label })),
            ]}
          />
        )}
        <span>{report && new Date(report.scannedAt).toLocaleTimeString()}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          busyLabel={busy && 'Scanning…'}
          onClick={() => {
            refresh((n) => n + 1);
            draft?.review.onRefresh();
          }}
        >
          <RefreshCw size={13} />
          {uiText('Refresh')}
        </Button>
      </div>
      {failed && (
        <p role="alert">
          {uiText(
            'Inspection failed. Previous results may be stale. Refresh or choose another checkout.'
          )}
        </p>
      )}
      {report && (
        <>
          <div className="library-tabs">
            <Segments
              label={uiText('Resource type')}
              value={tab}
              options={(report.choices ? [...tabs, 'Share'] : tabs).map((value) => ({
                value,
                label: uiText(value),
              }))}
              onChange={setTab}
            />
          </div>
          {report.mcp &&
            (tab === 'MCP servers' || (tab === 'Overview' && report.mcp.servers.length > 0)) && (
              <ProjectMcp
                key={report.mcp.revision}
                target={target}
                report={report.mcp}
                draftAgent={draft?.agent}
                disabled={busy || failed}
                refresh={() => refresh((n) => n + 1)}
              />
            )}
          {tab === 'Share' && !draft && (
            <ShareFiles
              target={target}
              choices={report.choices ?? []}
              disabled={busy || failed}
              refresh={() => refresh((n) => n + 1)}
            />
          )}
          {report.choices
            ?.filter((c) => c.linkedMemory?.needsReview)
            .map((c) => (
              <p key={c.id} role="alert">
                {c.label} · {c.destination} ·{' '}
                {uiText(
                  'Source memory changed or was removed. Review the instruction in Share. The file is unchanged.'
                )}
              </p>
            ))}
          {!!report.warnings.length && (
            <details>
              <summary>
                {uiText('Incomplete scan')} ({report.warnings.length})
              </summary>
              {report.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </details>
          )}
          {!!groups.size && (
            <table>
              <thead>
                <tr>
                  <th>{uiText('Resource')}</th>
                  {agents.map((a) => (
                    <th key={a}>{a}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...groups.entries()]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([key, items]) => (
                    <tr key={key}>
                      <td>
                        {items[0].name}
                        <small>
                          {uiText(items[0].kind)} · {uiText(items[0].scope)}
                        </small>
                      </td>
                      {agents.map((agent) => {
                        const matches = items.filter((i) => i.agent === agent);
                        return (
                          <td key={agent}>
                            {matches.length
                              ? matches.map((i) => (
                                  <details key={i.source}>
                                    <summary>{uiText(i.status)}</summary>
                                    <small>{i.source}</small>
                                  </details>
                                ))
                              : uiText('Unobserved')}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
          {!groups.size &&
            !(tab === 'MCP servers' && report.mcp) &&
            tab !== 'Share' &&
            tab !== 'Memory' && (
              <p>
                {uiText('No matching files found. Try another checkout or refresh after configuration.')}
              </p>
            )}
          {(tab === 'Overview' || tab === 'Memory') && (
            <section className="library-memory">
              <strong>{uiText('Memory')}</strong>
              {report.memory.map((m) => (
                <div key={m.scope}>
                  {uiText(m.scope === 'personal' ? 'Personal' : 'Project')} · {m.approved}{' '}
                  {uiText('approved')} · {m.pending} {uiText('pending')}
                </div>
              ))}
              {!report.memory.length ? (
                <p>{uiText('Choose a project to inspect memory.')}</p>
              ) : (
                draft && (
                  <p>
                    {draft.selected === undefined
                      ? uiText('Selection unavailable')
                      : draft.selected + ' ' + uiText('selected for this draft')}
                  </p>
                )
              )}
              {tab === 'Memory' &&
                !!report.memory.length &&
                (draft ? (
                  <DraftMemory review={draft.review} />
                ) : (
                  <LibraryMemory
                    target={target}
                    revision={revision}
                    choices={report.choices ?? []}
                    disabled={busy || failed}
                    refresh={() => refresh((n) => n + 1)}
                  />
                ))}
            </section>
          )}
        </>
      )}
    </section>
  );
}

function ShareFiles({
  target,
  choices,
  disabled,
  refresh,
}: {
  target: string;
  choices: LibraryChoice[];
  disabled: boolean;
  refresh: () => void;
}) {
  const [selection, select] = useState('');
  const [preview, show] = useState<LibraryPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const choice = choices.find((c) => c.id === selection) ?? choices[0];
  const current = preview?.id === choice?.id ? preview : undefined;
  async function request() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const options = {
        method: 'POST',
        body: JSON.stringify({ target: JSON.parse(target), id: current?.planId ?? choice.id }),
      };
      if (current) {
        await jsonFetch<{ ok: true }>('/api/library/apply', options);
        show(undefined);
        select('');
        setMessage(uiText(current.undo ? 'Undid change to' : 'Updated') + ' ' + current.destination);
        refresh();
      } else show(await jsonFetch<LibraryPreview>('/api/library/plan', options));
    } catch (e) {
      show(undefined);
      setError(e instanceof Error ? e.message : uiText('Could not update files.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="library-share">
      <strong>{uiText('Share in this checkout')}</strong>
      <p>
        {uiText(
          'Copy a checkout skill or add a learned rule to one file. Changes are visible to anyone using these files, including agents outside Rodeo. Nothing is staged or committed.'
        )}
      </p>
      {message && <div role="status">{message}</div>}
      {error && <p role="alert">{error}</p>}
      {choice ? (
        <>
          <Picker
            label={uiText('Change')}
            value={choice.id}
            disabled={busy || disabled}
            options={choices.map((c) => ({
              value: c.id,
              label: (c.undo ? uiText('Undo') + ' · ' : '') + c.label + ' → ' + c.destination,
            }))}
            onChange={(value) => {
              select(value);
              show(undefined);
              setError('');
              setMessage('');
            }}
          />
          {current && <LibraryFilePreview current={current} />}
          <div className="editor-actions">
            {current && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => show(undefined)}>
                {uiText('Cancel')}
              </Button>
            )}
            <Button
              type="button"
              variant={current?.undo ? 'destructive' : 'default'}
              disabled={disabled || busy}
              busyLabel={busy && 'Checking…'}
              onClick={() => void request()}
            >
              {current
                ? uiText(current.undo ? 'Undo change to' : 'Write') + ' ' + current.destination
                : uiText(choice.undo ? 'Preview undo' : 'Preview changes')}
            </Button>
          </div>
        </>
      ) : (
        <p>
          {uiText(
            'No changes available. Choose a checkout with a learned rule or a skill unique to one agent.'
          )}
        </p>
      )}
    </section>
  );
}
