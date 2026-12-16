import { type ClipboardEvent, useEffect, useState } from 'react';
import { launchImageLimits, launchTextLimits } from '@rodeo/protocol';
import { RodeoIcon } from './Icons';

export function imagePasteError(files: File[]) {
  if (files.some(file => !launchImageLimits.types.includes(file.type) || !file.size))
    return 'Paste a PNG, JPEG or WebP image.';
  if (files.length > launchImageLimits.count)
    return `Attach up to ${launchImageLimits.count} images per message.`;
  if (files.reduce((total, file) => total + file.size, 0) > launchImageLimits.bytes)
    return 'Keep images under 16 MB in total.';
}

export function readLaunchImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Could not read a pasted image. Try pasting it again.'));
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

export function usePastedAttachments(busy: boolean, notify: (message: string) => void) {
  const [files, setFiles] = useState<File[]>([]);
  const [texts, setTexts] = useState<string[]>([]);
  return {
    attached: files.length > 0 || texts.length > 0,
    textAttached: texts.length > 0,
    clear: () => {
      setFiles([]);
      setTexts([]);
    },
    encode: () => files.length ? Promise.all(files.map(readLaunchImage)) : undefined,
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
        else setTexts(next);
        return;
      }
      const next = [...files, ...images];
      const error = imagePasteError(next);
      if (error) notify(error);
      else setFiles(next);
    },
    previews: (files.length > 0 || texts.length > 0) && (
      <div className="launch-images" role="group" aria-label="Attachments">
        {files.map((file, index) => (
          <LaunchImage key={'image-' + index} file={file} index={index} busy={busy}
            remove={() => setFiles(current => current.filter((_, i) => i !== index))} />
        ))}
        {texts.map((text, index) => (
          <LaunchText key={'text-' + index} text={text} index={index} busy={busy}
            remove={() => setTexts(current => current.filter((_, i) => i !== index))} />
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
      <span className="launch-text-meta">Pasted text · {lines} {lines === 1 ? 'line' : 'lines'}</span>
      <button type="button" aria-label={`Remove pasted text ${index + 1}`} disabled={busy} onClick={remove}>
        <RodeoIcon name="close" size={13} />
      </button>
    </div>
  );
}

function LaunchImage({ file, index, remove, busy }: {
  file: File;
  index: number;
  remove: () => void;
  busy: boolean;
}) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="launch-image">
      <img src={src} alt={`Pasted image ${index + 1}`} />
      <button type="button" aria-label={`Remove image ${index + 1}`} disabled={busy} onClick={remove}>
        <RodeoIcon name="close" size={13} />
      </button>
    </div>
  );
}
