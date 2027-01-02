import React, { useState, useEffect } from 'react';
import {
  memoryBudget,
  memoryCost,
  type MemoryRevision,
  type LibraryPreview,
  type LibraryChoice,
  type MemoryPromotion,
} from '@rodeo/protocol';
import type { useRecall } from './Memory';
import { jsonFetch } from '../api';
import { uiText } from '../workspaceText';
import { Picker, Segments, TickBox, Toggle } from './Controls';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { LibraryFilePreview } from './LibraryFilePreview';

export type DraftReview = ReturnType<typeof useRecall>['review'];

function Evidence({ row, draft = false }: { row: MemoryRevision; draft?: boolean }) {
  return (
    <small>
      {uiText(row.scope === 'personal' ? 'Personal' : 'Project')} ·{' '}
      {uiText(row.author === 'agent' ? 'Agent' : 'Owner')} · v{row.version}
      {row.source?.runId && (
        <>
          {' '}
          · {uiText('Source run')} {row.source.runId}
        </>
      )}
      {row.source?.commit && <> · {row.source.commit}</>}
      {' · '}
      {uiText(
        row.archived
          ? 'Archived'
          : row.review === 'pending'
            ? 'Pending review'
            : memoryCost(row.text) > memoryBudget
              ? 'Over memory budget'
              : row.pinned
                ? 'Pinned'
                : draft
                  ? 'Task match'
                  : 'Approved'
      )}
    </small>
  );
}

export function DraftMemory({ review }: { review: DraftReview }) {
  if (!review.available) return <p>{uiText('Choose a project in Quick Launch to use memory.')}</p>;
  return (
    <div className="library-share">
      <div className="library-line">
        {uiText('Use memory for this task')}
        <Toggle
          label={uiText('Use memory for this task')}
          checked={review.enabled}
          disabled={review.sending}
          onChange={review.onEnable}
        />
      </div>
      {review.enabled &&
        (review.error ? (
          <p role="alert">{review.error}</p>
        ) : !review.rows ? (
          <p role="status">{uiText('Matching memories…')}</p>
        ) : !review.rows.length ? (
          <p>{uiText('No approved memories match this draft.')}</p>
        ) : (
          <>
            <p>
              {uiText(
                'Checked memories go to the planner and agents as reference material and stay in run history. Changes apply only to this draft.'
              )}
            </p>
            {review.rows.map((row) => (
              <label key={row.id} className="library-memory-row">
                <TickBox
                  label={row.text}
                  disabled={review.sending}
                  checked={!review.excluded.includes(row.id)}
                  onChange={(on) =>
                    review.onExclude(
                      on ? review.excluded.filter((id) => id !== row.id) : [...review.excluded, row.id]
                    )
                  }
                />
                <span>
                  {row.text}
                  <Evidence row={row} draft />
                </span>
              </label>
            ))}
          </>
        ))}
    </div>
  );
}

type Props = {
  target: string;
  revision: number;
  choices: LibraryChoice[];
  disabled: boolean;
  refresh: () => void;
};

export function LibraryMemory({ target, revision, choices, disabled, refresh }: Props) {
  const [scope, setScope] = useState<MemoryRevision['scope']>('project');
  const [search, filter] = useState('');
  const [rows, setRows] = useState<MemoryRevision[]>();
  const [failed, fail] = useState(false);
  const [draft, edit] = useState<MemoryRevision>();
  const [written, setWritten] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fail(false);
    const query = new URLSearchParams({ projectId: JSON.parse(target).projectId, scope });
    jsonFetch<MemoryRevision[]>('/api/memories?' + query, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then((data) => {
        if (!controller.signal.aborted) setRows(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [scope, target, revision]);
  const visible = rows?.filter((row) => row.text.toLowerCase().includes(search.trim().toLowerCase()));
  if (draft)
    return (
      <Promotion
        row={draft}
        target={target}
        disabled={disabled || failed}
        stale={rows?.find((row) => row.id === draft.id)?.version !== draft.version}
        close={(file) => {
          edit(undefined);
          if (file) {
            setWritten(file);
            refresh();
          }
        }}
      />
    );
  return (
    <div className="library-share">
      <Segments
        label={uiText('Scope')}
        value={scope}
        options={[
          { value: 'project', label: uiText('Project') },
          { value: 'personal', label: uiText('Personal') },
        ]}
        onChange={(value) => {
          setRows(undefined);
          setScope(value);
          filter('');
          setWritten('');
        }}
      />
      <Input
        type="search"
        value={search}
        onChange={(e) => filter(e.target.value)}
        aria-label={uiText('Search memories')}
        placeholder={uiText('Search memories')}
      />
      {written && (
        <p role="status">
          {uiText('Instruction added to')} {written}. {uiText('Open Share to preview undo.')}
        </p>
      )}
      {failed ? (
        <p role="alert">{uiText('Could not load memories. Refresh to retry.')}</p>
      ) : !visible ? (
        <p role="status">{uiText('Loading memories…')}</p>
      ) : !visible.length ? (
        <p>{uiText('No matching memories. Try a different scope or search.')}</p>
      ) : (
        visible.map((row) => (
          <article className="library-memory-item" key={row.id}>
            <div>{row.text}</div>
            <Evidence row={row} />
            {choices
              .filter((c) => c.linkedMemory?.id === row.id)
              .map((c) => (
                <small key={c.id}>
                  {c.label} · {c.destination} · v{c.linkedMemory?.version} ·{' '}
                  {uiText(c.linkedMemory?.needsReview ? 'Review needed' : 'Promoted')}
                </small>
              ))}
            {row.review === 'approved' && !row.archived && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  setWritten('');
                  edit(row);
                }}
              >
                {uiText('Promote to instruction')}
              </Button>
            )}
          </article>
        ))
      )}
    </div>
  );
}

function Promotion({
  row,
  target,
  stale,
  disabled,
  close,
}: {
  row: MemoryRevision;
  target: string;
  stale: boolean;
  disabled: boolean;
  close: (file?: string) => void;
}) {
  const [provider, setProvider] = useState<MemoryPromotion['provider']>('codex');
  const [title, setTitle] = useState('');
  const [text, setText] = useState(row.text);
  const [preview, setPreview] = useState<LibraryPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    if (busy || stale || disabled) return;
    setBusy(true);
    setError('');
    try {
      const location = JSON.parse(target);
      if (preview) {
        await jsonFetch('/api/library/apply', {
          method: 'POST',
          body: JSON.stringify({ target: location, id: preview.planId }),
        });
        close(preview.destination);
      } else {
        const { id, version, scope } = row;
        const promotion: MemoryPromotion = { memory: { id, version, scope }, provider, title, text };
        setPreview(
          await jsonFetch<LibraryPreview>('/api/library/promote', {
            method: 'POST',
            body: JSON.stringify({ target: location, promotion }),
          })
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : uiText('Could not save instruction.'));
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="library-share">
      <strong>{uiText('Promote to instruction')}</strong>
      <Evidence row={row} />
      <p>
        {uiText(
          'Remove private details. Anyone with checkout access can read this instruction, including other agents. Committing it shares it with repository readers. Later memory changes leave the file unchanged.'
        )}
      </p>
      {preview ? (
        <LibraryFilePreview current={preview} />
      ) : (
        <>
          <Picker
            label={uiText('Instruction file')}
            value={provider}
            disabled={busy}
            onChange={setProvider}
            options={[
              { value: 'codex', label: 'Codex · AGENTS.md' },
              { value: 'claude', label: 'Claude Code · CLAUDE.md' },
            ]}
          />
          <Input
            aria-label={uiText('Instruction title')}
            placeholder={uiText('Instruction title')}
            maxLength={120}
            disabled={busy}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Textarea
            aria-label={uiText('Instruction text')}
            maxLength={16000}
            disabled={busy}
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </>
      )}
      {stale ? (
        <p role="alert">{uiText('The source memory changed. Cancel and review the current version.')}</p>
      ) : (
        error && <p role="alert">{error}</p>
      )}
      <div className="editor-actions">
        <Button type="button" variant="ghost" disabled={busy} onClick={() => close()}>
          {uiText('Cancel')}
        </Button>
        {preview && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => setPreview(undefined)}>
            {uiText('Edit')}
          </Button>
        )}
        <Button
          type="button"
          disabled={disabled || busy || stale || !title.trim() || !text.trim()}
          busyLabel={busy && 'Checking…'}
          onClick={() => void submit()}
        >
          {preview ? uiText('Write') + ' ' + preview.destination : uiText('Preview instruction')}
        </Button>
      </div>
    </section>
  );
}
