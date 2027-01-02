import React, { Suspense, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, Maximize2, X } from 'lucide-react';
import { lazyWithRecovery } from '../chunkRecovery';
import { uiText } from '../workspaceText';
import { Button } from './ui/button';

const HtmlFrame = lazyWithRecovery(() => import('./HtmlFrame'));

export function isHtmlFile(path: string) {
  return /\.html?$/i.test(path);
}

export function HtmlPreview({ content }: { content: string }) {
  return (
    <Suspense fallback={<p className="file-notice" role="status">{uiText('Loading…')}</p>}>
      <HtmlFrame content={content} />
    </Suspense>
  );
}

// Code fences open here directly. A file already has an inline preview, so
// offer the same dialog as a way to inspect the page at desktop width.
export function HtmlPreviewButton({ content, path }: { content: string; path?: string }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const label = path ? uiText('Expand preview') : uiText('HTML preview');

  useLayoutEffect(() => {
    if (!open) return;
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, [open]);

  return (
    <>
      <Button
        variant="ghost" size={path ? 'icon-sm' : 'sm'}
        aria-haspopup="dialog" aria-label={label} title={label}
        onClick={() => setOpen(true)}
      >
        {path ? <Maximize2 /> : <><Eye />{uiText('Preview')}</>}
      </Button>
      {open && createPortal(
        <dialog
          ref={dialog}
          className="html-dialog"
          aria-label={uiText('HTML preview')}
          onKeyDown={e => e.stopPropagation()}
          onCancel={e => { e.preventDefault(); e.stopPropagation(); setOpen(false); }}
          onClick={e => {
            e.stopPropagation();
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <header className="file-heading">
            <div>
              <h2>{path || uiText('HTML preview')}</h2>
              <small>{uiText('Scripts and external resources are disabled.')}</small>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setOpen(false)} aria-label={uiText('Close')}>
              <X />
            </Button>
          </header>
          <HtmlPreview content={content} />
        </dialog>,
        document.body
      )}
    </>
  );
}
