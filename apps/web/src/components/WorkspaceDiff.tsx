import React, { useEffect, useMemo, useState } from 'react';
import type { GitChangedFile, GitDiffSummary } from '@rodeo/protocol';
import { Binary, FilePlus2, Files, Folder, FileCode2 } from 'lucide-react';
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

function Patch({ text }: { text: string }) {
  let old = 0;
  let next = 0;
  let inHunk = false;
  const lines = text.replace(/\n$/, '').split('\n');
  if (!lines.some((line) => line.startsWith('@@ '))) return <pre className="patch-raw">{text}</pre>;
  return (
    <div className="patch-lines">
      {lines.map((line, i) => {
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
    </div>
  );
}

function FilePreview({
  file,
  patch,
  truncated,
  onOpenFile,
}: {
  file: GitChangedFile;
  patch: string;
  truncated: boolean;
  onOpenFile?: (relPath: string) => void;
}) {
  const [raw, setRaw] = useState(false);
  const untracked = file.status === '??';
  const folder = file.path.endsWith('/');
  const Icon = folder ? Folder : file.binary ? Binary : untracked ? FilePlus2 : FileCode2;
  return (
    <section className="patch-file" aria-label="File changes">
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
            Raw
          </Button>
        )}
      </header>
      <div className="patch-content" tabIndex={0}>
        {raw ? (
          <pre className="patch-raw">{patch}</pre>
        ) : file.binary || !patch ? (
          <div className="patch-notice">
            <Icon size={24} />
            <strong>
              {file.binary
                ? 'Binary file changed'
                : untracked
                  ? folder
                    ? 'Untracked directory'
                    : 'Untracked file'
                  : truncated
                    ? 'Preview limit reached'
                    : 'No text changes'}
            </strong>
            <p>
              {file.binary
                ? 'Git has no line-by-line preview for binary files.'
                : untracked
                  ? 'Git lists this path in the workspace but excludes it from the patch until it’s staged.'
                  : truncated
                    ? 'This file falls outside the available patch preview.'
                    : 'Git reported this path without a text patch.'}
            </p>
            {untracked && !file.binary && onOpenFile && (
              <Button variant="outline" size="sm" onClick={() => onOpenFile(file.path)}>
                Read file contents →
              </Button>
            )}
          </div>
        ) : (
          <Patch text={patch} />
        )}
      </div>
    </section>
  );
}

export function DiffViewer({
  diff,
  onOpenFile,
}: {
  diff: GitDiffSummary;
  onOpenFile?: (relPath: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState('');
  const patches = useMemo(
    () => (diff.rawDiff ? diff.rawDiff.split(/^(?=diff --(?:git|cc|combined) )/m) : []),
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
          Patch preview limited. Some changes may be missing below.
        </p>
      )}
      <div className="patch-layout">
        <section className="patch-nav" aria-label="Changed files">
          <div className="patch-search">
            <RodeoIcon name="search" size={14} />
            <Input
              aria-label="Filter changed files"
              placeholder="Filter files"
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
                    <Binary size={15} aria-label="Binary" />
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
            file={active}
            patch={active.patchIndex == null ? '' : patches[active.patchIndex] || ''}
            truncated={!!diff.truncated}
            onOpenFile={onOpenFile}
          />
        ) : (
          <div className="patch-notice" role="status">
            No files match your filter.
          </div>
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
        <strong>Workspace diff</strong>
        {!!files.length && (
          <>
            <span>
              {files.length} {files.length === 1 ? 'file' : 'files'}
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
          aria-label="Refresh diff"
          title="Refresh diff"
          busyLabel={!!diff && loading && 'Refreshing…'}
          disabled={loading}
          onClick={() => setEpoch((e) => e + 1)}
        >
          <RodeoIcon name="refresh" size={14} /> Refresh
        </Button>
      </header>
      {diff ? (
        <DiffViewer diff={diff} onOpenFile={onOpenFile} />
      ) : (
        <p className="patch-notice" role="status">
          {error ? 'Unable to load this diff. Try refreshing.' : <LoadingScene>Loading changes…</LoadingScene>}
        </p>
      )}
    </div>
  );
}
