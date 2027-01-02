import { uiText } from '../workspaceText';
import React, { useEffect, useMemo, useState } from 'react';
import type { GitChangedFile, GitDiffSummary, GoalPartsDiff } from '@rodeo/protocol';
import { Binary, FilePlus2, Files, Folder, FileCode2 } from 'lucide-react';
import { DiffMedia } from './DiffMedia';
import { api } from '../api';
import { Button } from './ui/button';
import { LoadingScene } from './ActivityMotion';
import { Input } from './ui/input';
import { RodeoIcon } from './Icons';

const codes: Record<string, string> = {
  '??': 'Untracked',
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  U: 'Conflict',
  T: 'Type changed',
  AA: 'Conflict',
  DD: 'Conflict',
};

function statusLabel(file: GitChangedFile) {
  return (
    codes[file.status] ||
    (file.status.includes('U') ? 'Conflict' : codes[file.status[0]] || file.status)
  );
}

function pathParts(path: string) {
  const end = path.endsWith('/') ? path.length - 2 : path.length - 1;
  const split = path.lastIndexOf('/', end) + 1;
  return { folder: path.slice(0, split), name: path.slice(split) };
}

function LineTotals({ additions, deletions }: { additions: number; deletions: number }) {
  if (!additions && !deletions) return null;
  return (
    <span className="patch-totals">
      {additions > 0 && <span>+{additions.toLocaleString()}</span>}
      {deletions > 0 && <span data-delta="deleted">−{deletions.toLocaleString()}</span>}
    </span>
  );
}

const MAX_PATCH_LINES = 1_500;

function Patch({ text }: { text: string }) {
  const [showAll, setShowAll] = useState(false);
  let old = 0;
  let next = 0;
  let inHunk = false;
  const lines = text.replace(/\n$/, '').split('\n');
  if (!lines.some((line) => line.startsWith('@@ '))) return <pre className="patch-raw">{text}</pre>;
  const capped = !showAll && lines.length > MAX_PATCH_LINES;
  const visibleLines = capped ? lines.slice(0, MAX_PATCH_LINES) : lines;
  return (
    <div className="patch-lines">
      {visibleLines.map((line, i) => {
        const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (hunk) {
          old = Number(hunk[1]);
          next = Number(hunk[2]);
          inHunk = true;
          return (
            <div className="patch-hunk" key={i}>
              {line}
            </div>
          );
        }
        if (!inHunk) return null;
        const sign = line[0];
        return (
          <div className="patch-line" data-sign={sign} key={i}>
            <span aria-hidden="true">{sign === '-' || sign === ' ' ? old++ : ''}</span>
            <span aria-hidden="true">{sign === '+' || sign === ' ' ? next++ : ''}</span>
            <code>{line}</code>
          </div>
        );
      })}
      {capped && (
        <div className="patch-hunk">
          <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
            {uiText('Show all')} {lines.length.toLocaleString()} {uiText('lines')}
          </Button>
        </div>
      )}
    </div>
  );
}

function FilePreview({
  file,
  patch,
  truncated,
  onOpenFile,
  previewUrl,
}: {
  file: GitChangedFile;
  patch: string;
  truncated: boolean;
  onOpenFile?: (relPath: string) => void;
  previewUrl?: (path: string) => string;
}) {
  const [raw, setRaw] = useState(false);
  const media = file.status !== 'D' && /\.(pdf|png|jpe?g|gif|webp|avif)$/i.test(file.path)
    ? previewUrl?.(file.path) : undefined;
  const untracked = file.status === '??';
  const folder = file.path.endsWith('/');
  const Icon = folder ? Folder : file.binary ? Binary : untracked ? FilePlus2 : FileCode2;
  return (
    <section className="patch-file" aria-label={uiText('File changes')}>
      <header>
        <div>
          <strong>{file.path}</strong>
          <small>
            {statusLabel(file)}
            {file.oldPath && ' from ' + file.oldPath} <LineTotals {...file} />
          </small>
        </div>
        {patch && (
          <Button variant="ghost" size="sm" aria-pressed={raw} onClick={() => setRaw(!raw)}>
            {uiText('Raw')}</Button>
        )}
      </header>
      <div className="patch-content" tabIndex={0}>
        {raw ? (
          <pre className="patch-raw">{patch}</pre>
        ) : media ? (
          <DiffMedia key={media} url={media} path={file.path} />
        ) : file.binary || !patch ? (
          <div className="patch-notice">
            <Icon size={24} />
            <strong>
              {file.binary
                ? uiText('Binary file changed')
                : untracked
                  ? folder
                    ? uiText('Untracked directory')
                    : uiText('Untracked file')
                  : truncated
                    ? uiText('Preview limit reached')
                    : uiText('No text changes')}
            </strong>
            <p>
              {file.binary
                ? uiText('Git has no line-by-line preview for binary files.')
                : untracked
                  ? uiText('Git lists this path in the workspace but excludes it from the patch until it’s staged.')
                  : truncated
                    ? uiText('This file falls outside the available patch preview.')
                    : uiText('Git reported this path without a text patch.')}
            </p>
            {untracked && !file.binary && onOpenFile && (
              <Button variant="outline" size="sm" onClick={() => onOpenFile(file.path)}>
                {uiText('Read file contents →')}</Button>
            )}
          </div>
        ) : (
          <Patch text={patch} />
        )}
      </div>
    </section>
  );
}

const PATCH_SPLIT = /^(?=diff --(?:git|cc|combined) )/m;

function patchFilePath(chunk: string): string {
  const plus = chunk.match(/^\+\+\+ (?:b\/)?(.+)$/m)?.[1]?.trim();
  if (plus && plus !== '/dev/null') return plus.replace(/^"|"$/g, '');
  const git = chunk.match(/^diff --git a\/(.+?) b\/(.+)$/m);
  if (git) return git[2].trim().replace(/^"|"$/g, '');
  const minus = chunk.match(/^--- (?:a\/)?(.+)$/m)?.[1]?.trim();
  if (minus && minus !== '/dev/null') return minus.replace(/^"|"$/g, '');
  return '';
}

function patchStats(chunk: string): { additions: number; deletions: number; binary: boolean } {
  const binary = /^Binary files .* differ$/m.test(chunk) || /^GIT binary patch$/m.test(chunk);
  if (binary) return { additions: 0, deletions: 0, binary: true };
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of chunk.split('\n')) {
    if (line.startsWith('@@ ')) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { additions, deletions, binary: false };
}

/** Adapt a GoalPartsDiff payload to GitDiffSummary so Goal reviews reuse DiffViewer directly. */
export function goalPartsDiffToSummary(diff: GoalPartsDiff): GitDiffSummary {
  const chunks = diff.patch ? diff.patch.split(PATCH_SPLIT) : [];
  const byPath = new Map<string, { index: number; additions: number; deletions: number; binary: boolean }>();
  chunks.forEach((chunk, index) => {
    const path = patchFilePath(chunk);
    if (!path) return;
    byPath.set(path, { index, ...patchStats(chunk) });
  });

  const sourceFiles =
    diff.files.length > 0
      ? diff.files
      : [...byPath.keys()].map((path) => ({ path, status: 'M' }));

  const files: GitChangedFile[] = sourceFiles.map((f) => {
    const hit = byPath.get(f.path);
    return {
      path: f.path,
      status: f.status || 'M',
      additions: hit?.additions ?? 0,
      deletions: hit?.deletions ?? 0,
      patchIndex: hit?.index,
      binary: hit?.binary || undefined,
    };
  });

  return {
    repoPath: '',
    branch: diff.headCommit,
    baseBranch: diff.baseCommit,
    isGitRepo: true,
    diffStat: diff.stat,
    files,
    rawDiff: diff.patch,
    truncated: diff.truncated,
  };
}

export function DiffViewer({
  diff,
  initialSelected,
  onOpenFile,
  previewUrl,
}: {
  diff: GitDiffSummary;
  initialSelected?: string;
  onOpenFile?: (relPath: string) => void;
  previewUrl?: (path: string) => string;
}) {
  const [selected, setSelected] = useState(initialSelected ?? '');
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (initialSelected !== undefined) setSelected(initialSelected);
  }, [initialSelected]);
  const patches = useMemo(
    () => (diff.rawDiff ? diff.rawDiff.split(PATCH_SPLIT) : []),
    [diff.rawDiff]
  );
  const query = filter.trim().toLowerCase();
  const files = diff.files.filter(
    (file) => file.path.toLowerCase().includes(query) || file.oldPath?.toLowerCase().includes(query)
  );
  const active =
    files.find((file) => file.path === selected) ||
    files.find((file) => !file.binary && file.patchIndex != null && patches[file.patchIndex]) ||
    files.find((file) => file.patchIndex != null) ||
    files[0];
  if (!diff.isGitRepo || diff.error || !diff.files.length)
    return (
      <div className="patch-notice" role="status">
        <RodeoIcon name={diff.isGitRepo && !diff.error ? 'checkCircle' : 'diff'} size={24} />
        <strong>
          {diff.error ||
            (!diff.isGitRepo ? 'No Git repository at this workspace.' : 'Working tree clean')}
        </strong>
      </div>
    );
  return (
    <>
      {diff.truncated && (
        <p className="patch-limit" role="status">
          {uiText('Patch preview limited. Some changes may be missing below.')}</p>
      )}
      <div className="patch-layout">
        <section className="patch-nav" aria-label={uiText('Changed files')}>
          <div className="patch-search">
            <RodeoIcon name="search" size={14} />
            <Input
              aria-label={uiText('Filter changed files')}
              placeholder={uiText('Filter files')}
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <div className="patch-paths">
            {files.map((file) => {
              const { folder, name } = pathParts(file.path);
              return (
                <button
                  key={file.path}
                  title={file.path}
                  aria-current={active === file}
                  onClick={() => setSelected(file.path)}
                >
                  <span
                    className="patch-status"
                    data-status={file.status}
                    aria-label={statusLabel(file)}
                    title={statusLabel(file)}
                  >
                    {file.status === '??' ? 'U' : file.status}
                  </span>
                  <span className="patch-name">
                    <strong>{name}</strong>
                    {folder && <small>{folder}</small>}
                  </span>
                  {file.binary ? (
                    <Binary size={15} aria-label={uiText('Binary')} />
                  ) : (
                    <LineTotals {...file} />
                  )}
                </button>
              );
            })}
          </div>
        </section>
        {active ? (
          <FilePreview
            key={active.path}
            previewUrl={previewUrl}
            file={active}
            patch={active.patchIndex == null ? '' : patches[active.patchIndex] || ''}
            truncated={!!diff.truncated}
            onOpenFile={onOpenFile}
          />
        ) : (
          <div className="patch-notice" role="status">
            {uiText('No files match your filter.')}</div>
        )}
      </div>
    </>
  );
}

export function WorkspaceDiff({
  path,
  base,
  updatedAt,
  onOpenFile,
}: {
  path: string;
  base: string;
  updatedAt: string;
  onOpenFile?: (relPath: string) => void;
}) {
  const [diff, setDiff] = useState<GitDiffSummary>();
  const [error, setError] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(false);
    api
      .getGitDiff(path, base)
      .then((data) => {
        if (current) setDiff(data);
      })
      .catch(() => {
        if (current) {
          setDiff(undefined);
          setError(true);
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [path, base, updatedAt, epoch]);
  const files = diff?.files || [];
  return (
    <div className="workspace-diff">
      <header className="patch-summary">
        <Files size={16} />
        <strong>{uiText('Workspace diff')}</strong>
        {!!files.length && (
          <>
            <span>
              {files.length} {files.length === 1 ? uiText('file') : uiText('files')}
            </span>
            <LineTotals
              additions={files.reduce((sum, f) => sum + f.additions, 0)}
              deletions={files.reduce((sum, f) => sum + f.deletions, 0)}
            />
          </>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-label={uiText('Refresh diff')}
          title={uiText('Refresh diff')}
          busyLabel={!!diff && loading && 'Refreshing…'}
          disabled={loading}
          onClick={() => setEpoch((e) => e + 1)}
        >
          <RodeoIcon name="refresh" size={14} /> {uiText('Refresh')}</Button>
      </header>
      {diff ? (
        <DiffViewer diff={diff} onOpenFile={onOpenFile} />
      ) : (
        <p className="patch-notice" role="status">
          {error ? uiText('Unable to load this diff. Try refreshing.') : <LoadingScene>{uiText('Loading changes…')}</LoadingScene>}
        </p>
      )}
    </div>
  );
}
