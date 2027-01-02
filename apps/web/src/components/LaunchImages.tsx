import { uiText } from '../workspaceText';
import { type ClipboardEvent, type DragEvent, type ReactNode, useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { type LaunchAttachment, launchImageLimits, launchTextLimits } from '@rodeo/protocol';
import { RodeoIcon } from './Icons';
import type { DraftKey, MessageDrafts, useMessageDraft } from './messageDrafts';

function isImage(file: File) {
  return launchImageLimits.types.includes(file.type);
}

function fileError(files: File[]) {
  if (files.some(file => !file.size)) return 'Attach non-empty files only.';
  if (files.length > launchImageLimits.count)
    return `Attach up to ${launchImageLimits.count} files per message.`;
  if (files.reduce((total, file) => total + file.size, 0) > launchImageLimits.bytes)
    return 'Keep attachments under 16 MB in total.';
}

export function dropFiles(drafts: MessageDrafts, key: DraftKey, { items, files }: DataTransfer) {
  const draft = drafts.get(key);
  if (draft.sending) return;
  if (!files.length || Array.from(items).some(item => item.webkitGetAsEntry?.()?.isDirectory))
    return 'Drop individual files instead of folders.';
  const next = [...draft.files, ...files];
  const error = fileError(next);
  if (error) return error;
  drafts.edit(key, { files: next });
}

// A missed drop must not open the file in this tab and discard unsent drafts.
export function preventFileNavigation(event: DragEvent) {
  if (!event.defaultPrevented && event.dataTransfer.types.includes('Files')) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  }
}

export function FileDropZone({ className, drafts, draftKey, notify, children }: {
  className: string;
  drafts: MessageDrafts;
  draftKey?: DraftKey;
  notify: (message: string) => void;
  children: ReactNode;
}) {
  const [dragging, setDragging] = useState(false);

  function dragOver(event: DragEvent<HTMLDivElement>) {
    if (!draftKey || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    const ready = !drafts.get(draftKey).sending && !!event.currentTarget.querySelector('textarea.composer-input');
    event.dataTransfer.dropEffect = ready ? 'copy' : 'none';
    setDragging(ready);
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    setDragging(false);
    if (!draftKey || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    const input = event.currentTarget.querySelector<HTMLTextAreaElement>('textarea.composer-input');
    if (!input) return;
    const error = dropFiles(drafts, draftKey, event.dataTransfer);
    if (error) return notify(error);
    input.focus();
  }

  return (
    <div className={className} data-dragging-files={dragging || undefined}
      onDragEnter={dragOver} onDragOver={dragOver} onDrop={drop}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}>
      {children}
    </div>
  );
}

function readAttachment(file: File) {
  return new Promise<LaunchAttachment>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = reader.result as string;
      if (isImage(file) || file.type === 'video/mp4' || file.type === 'video/quicktime') resolve(url);
      else resolve({ name: file.name, base64: url.slice(url.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}. Try attaching it again.`));
    reader.readAsDataURL(file);
  });
}

// Short single-line pastes (a URL, a name) stay in the message. Other text becomes an attachment that keeps its exact format.
export function isTextAttachment(text: string) {
  return !!text.trim() && (text.trim().includes('\n') || text.length > launchTextLimits.inlineChars);
}

export function textPasteError(texts: string[]) {
  if (texts.length > launchTextLimits.count)
    return `Attach up to ${launchTextLimits.count} pasted texts per message.`;
  if (texts.reduce((total, text) => total + text.length, 0) > launchTextLimits.chars)
    return 'Keep pasted text under 200,000 characters in total.';
}

export function messageAttachments(
  { files, pastedTexts: texts, sending: busy, edit }: ReturnType<typeof useMessageDraft>,
  notify: (message: string) => void
) {
  return {
    imageAttached: files.some(isImage),
    attached: files.length > 0 || texts.length > 0,
    textAttached: texts.length > 0,
    encode: () => files.length ? Promise.all(files.map(readAttachment)) : undefined,
    texts: () => texts.length ? texts : undefined,
    onPaste(event: ClipboardEvent<HTMLElement>) {
      const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
      const text = images.length ? '' : event.clipboardData.getData('text/plain');
      if (!images.length && !isTextAttachment(text)) return;
      event.preventDefault();
      if (busy) return;
      if (!images.length) {
        const next = [...texts, text];
        const error = textPasteError(next);
        if (error) notify(error);
        else edit({ pastedTexts: next });
        return;
      }
      if (!images.every(isImage)) return notify(uiText('Paste a PNG, JPEG or WebP image.'));
      const next = [...files, ...images];
      const error = fileError(next);
      if (error) notify(error);
      else edit({ files: next });
    },
    previews: (files.length > 0 || texts.length > 0) && (
      <div className="launch-images" role="group" aria-label={uiText('Attachments')}>
        {files.map((file, index) => (
          <LaunchFile key={'file-' + index} file={file} busy={busy}
            remove={() => edit({ files: files.filter((_, i) => i !== index) })} />
        ))}
        {texts.map((text, index) => (
          <LaunchText key={'text-' + index} text={text} index={index} busy={busy}
            remove={() => edit({ pastedTexts: texts.filter((_, i) => i !== index) })} />
        ))}
      </div>
    ),
  };
}

function LaunchText({ text, index, remove, busy }: {
  text: string;
  index: number;
  remove: () => void;
  busy: boolean;
}) {
  const lines = text.replace(/\n+$/, '').split('\n').length;
  return (
    <div className="launch-image launch-text" title={text.slice(0, 2000)}>
      <pre>{text.trim().split('\n').slice(0, 4).join('\n')}</pre>
      <span className="launch-text-meta">{uiText('Pasted text ·')} {lines} {lines === 1 ? uiText('line') : uiText('lines')}</span>
      <button type="button" aria-label={`Remove pasted text ${index + 1}`} disabled={busy} onClick={remove}>
        <RodeoIcon name="close" size={13} />
      </button>
    </div>
  );
}

function LaunchFile({ file, remove, busy }: {
  file: File;
  remove: () => void;
  busy: boolean;
}) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!isImage(file)) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="launch-image" title={file.name}>
      {isImage(file) ? <img src={src} alt={file.name} /> : (
        <div className="launch-text launch-file">
          <FileText size={16} aria-hidden="true" />
          <span>{file.name}</span>
        </div>
      )}
      <button type="button" aria-label={`Remove ${file.name}`} disabled={busy} onClick={remove}>
        <RodeoIcon name="close" size={13} />
      </button>
    </div>
  );
}
