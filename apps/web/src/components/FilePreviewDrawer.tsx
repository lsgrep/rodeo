import { uiText } from '../workspaceText';
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { lazyWithRecovery } from '../chunkRecovery';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, Copy, FileCode2, FileImage, FileText, Film, Globe, X } from 'lucide-react';
import { api, type FileSource, type WorkspaceFile } from '../api';
import { FileMedia } from './FileMedia';
import { HtmlPreview, HtmlPreviewButton, isHtmlFile } from './HtmlPreview';
import { FilePreviewError } from './FilePreviewError';
import { SnapshotControls } from './SnapshotControls';
import { SnapshotMarkdown } from './SnapshotMarkdown';
import { Segments } from './Controls';
import { Button } from './ui/button';
import type { FileLink } from './fileLinks';

const PreviewCode = lazyWithRecovery(() => import('./PreviewCode'));

type HistoryEntry = FileLink & { parentId?: string; scrollTop?: number };

interface DrawerProps {
  source: FileSource;
  initial: HistoryEntry;
  onClose: () => void;
  children: (file: WorkspaceFile, open: (target: FileLink) => void) => ReactNode;
}

export function FilePreviewDrawer({ source, initial, onClose, children }: DrawerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([initial]);
  const target = history.at(-1)!;
  const open = useCallback((next: HistoryEntry) => {
    const scrollTop = dialog.current?.querySelector('.file-body')?.scrollTop;
    setHistory(stack => [...stack.slice(0, -1), { ...stack.at(-1)!, scrollTop }, next]);
  }, []);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  // Following a link unmounts the focused control. Keep Escape inside this dialog.
  useLayoutEffect(() => {
    const el = dialog.current!;
    if (!el.contains(document.activeElement)) el.focus();
  }, [target]);

  return createPortal(
    <dialog
      ref={dialog}
      className="file-drawer"
      aria-label={uiText('File preview')}
      onKeyDown={e => e.stopPropagation()}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <FilePage
        key={history.length}
        source={source}
        target={target}
        onClose={onClose}
        onBack={history.length > 1 ? () => setHistory(stack => stack.slice(0, -1)) : undefined}
      >
        {file => children(file, next => open({ ...next, parentId: file.id }))}
      </FilePage>
    </dialog>,
    document.body
  );
}

function FilePage({ source, target, onClose, onBack, children }: {
  source: FileSource;
  target: HistoryEntry;
  onClose: () => void;
  onBack?: () => void;
  children: (file: WorkspaceFile) => ReactNode;
}) {
  const [file, setFile] = useState<WorkspaceFile>();
  const [error, setError] = useState<Error>();
  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  const path = file?.path ?? target.path.replace(/^\.\//, '');
  const markdown = /\.(md|mdx|markdown)$/i.test(path);
  const Icon = file?.mediaType?.startsWith('video/') ? Film
    : file?.mediaType ? FileImage
    : markdown ? FileText : isHtmlFile(path) ? Globe : FileCode2;

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setFile(undefined);
    api.getWorkspaceFile(source, target.path, controller.signal, target.parentId)
      .then(result => {
        if (!controller.signal.aborted) setFile(result);
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err);
      });
    return () => controller.abort();
  }, [source, target.path, target.parentId, attempt]);

  const notice = !file ? 'Loading file…'
    : file.binary ? 'Binary files cannot be previewed.'
    : file.isDirectory ? 'This link points to a folder.'
    : !file.content ? 'This file is empty.' : '';

  return (
    <div className="file-page">
      <header className="file-heading">
        {onBack && (
          <Button variant="ghost" size="icon" onClick={onBack} aria-label={uiText('Back to previous file')}>
            <ArrowLeft />
          </Button>
        )}
        <Icon size={19} aria-hidden />
        <div title={path}>
          <h2>{path.split('/').at(-1)}</h2>
          {path.includes('/') && <small>{path.slice(0, path.lastIndexOf('/'))}</small>}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={uiText('Close file preview')}>
          <X />
        </Button>
      </header>
      {file && (file.version || file.snapshots.length > 0) && (
        <SnapshotControls
          source={source}
          file={file}
          onChange={setFile}
          onRemoved={onClose}
        />
      )}
      {error ? (
        <FilePreviewError error={error} retry={retry} />
      ) : file?.mediaType ? (
        <FileMedia source={source} file={file} retry={retry} />
      ) : notice || !file ? (
        <p className="file-notice" role="status">{uiText(notice)}</p>
      ) : (
        <FileTextPreview file={file} target={target} renderMarkdown={markdown ? children : undefined} />
      )}
    </div>
  );
}

export function FileTextPreview({ file, target, renderMarkdown }: {
  file: WorkspaceFile;
  target?: HistoryEntry;
  renderMarkdown?: (file: WorkspaceFile) => ReactNode;
}) {
  const [mode, setMode] = useState<'preview' | 'source'>(target?.line ? 'source' : 'preview');
  const body = useRef<HTMLDivElement>(null);
  const html = isHtmlFile(file.path) && !file.truncated;
  const rendered = (renderMarkdown || html) && mode === 'preview';

  useLayoutEffect(() => {
    if (!target || !rendered || html || !body.current) return;
    if (target.scrollTop !== undefined) {
      body.current.scrollTop = target.scrollTop;
      return;
    }
    if (!target.heading) return;
    const headings = body.current.querySelectorAll('h1,h2,h3,h4,h5,h6');
    const slug = (s: string) => s.trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replace(/ /g, '-');
    const heading = slug(target.heading);
    Array.from(headings).find(h => slug(h.textContent || '') === heading)
      ?.scrollIntoView({ block: 'start' });
  }, [file, html, rendered, target]);

  return (
    <>
      <div className="file-tools">
        {renderMarkdown || html ? (
          <Segments
            label={html ? uiText('HTML preview') : uiText('Markdown view')}
            value={mode}
            onChange={setMode}
            options={[{ value: 'preview', label: uiText('Preview') }, { value: 'source', label: uiText('Source') }]}
          />
        ) : (
          <span>{uiText('Source')}{target?.line ? ' · Line ' + target.line : ''}</span>
        )}
        {html && rendered && <small className="html-preview-note">{uiText('Scripts and external resources are disabled.')}</small>}
        <div className="file-actions">
          {html && rendered && <HtmlPreviewButton content={file.content} path={file.path} />}
          <CopyFile file={file} />
        </div>
      </div>
      {file.truncated && <p className="file-limit" role="status">{uiText('Preview limited to 256 KB or 10,000 lines.')}</p>}
      <div className="file-body" key={mode} ref={body} tabIndex={0} aria-label={uiText('File contents')}>
        {!rendered ? (
          <Suspense fallback={<p className="file-notice">{uiText('Loading source…')}</p>}>
            <PreviewCode path={file.path} content={file.content} line={target?.line} endLine={target?.endLine} />
          </Suspense>
        ) : html ? (
          <HtmlPreview content={file.content} />
        ) : file.snapshot ? (
          <SnapshotMarkdown content={file.content} />
        ) : renderMarkdown?.(file)}
      </div>
    </>
  );
}

function CopyFile({ file }: { file: WorkspaceFile }) {
  const [message, setMessage] = useState<'Copied' | 'Copy failed' | ''>('');
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 1800);
    return () => window.clearTimeout(timer);
  }, [message]);
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(file.content);
          setMessage('Copied');
        } catch {
          setMessage('Copy failed');
        }
      }}
    >
      {message === 'Copied' ? <Check /> : <Copy />}
      {uiText(message || (file.truncated ? 'Copy preview' : 'Copy'))}
    </Button>
  );
}
