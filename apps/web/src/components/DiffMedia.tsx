import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { apiFetch } from '../localAccess';
import { uiText } from '../workspaceText';
import { Button } from './ui/button';
import { LoadingScene } from './ActivityMotion';

export function DiffMedia({ url, path }: { url: string; path: string }) {
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  const [image, setImage] = useState('');
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | undefined;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      const response = await apiFetch(url, { signal });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw Error(body?.message || body?.error || response.statusText);
      }
      const blob = await response.blob();
      if (signal.aborted) return;
      if (blob.type.startsWith('image/')) {
        objectUrl = URL.createObjectURL(blob);
        setImage(objectUrl);
        return;
      }
      if (blob.type !== 'application/pdf') throw Error('Unsupported preview format.');
      const [reader, worker, data] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        blob.arrayBuffer(),
      ]);
      if (signal.aborted) return;
      reader.GlobalWorkerOptions.workerSrc = worker.default;
      task = reader.getDocument({ data });
      const doc = await task.promise;
      if (!signal.aborted) setPdf(doc);
    }
    load().catch(reason => {
      if (!signal.aborted) setError(reason.message || 'Preview unavailable');
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      void task?.destroy();
    };
  }, [url, attempt]);

  useEffect(() => {
    const target = canvas.current;
    if (!pdf || !target) return;
    let cancelled = false;
    let render: RenderTask | undefined;
    target.hidden = true;
    pdf.getPage(page).then(async sheet => {
      if (cancelled) return;
      const { width, height } = sheet.getViewport({ scale: 1 });
      const scale = Math.min(2048 / width, 4096 / height);
      const viewport = sheet.getViewport({ scale });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      render = sheet.render({ canvas: target, viewport });
      await render.promise;
      if (!cancelled) target.hidden = false;
    }).catch(reason => {
      if (!cancelled) setError(reason.message || 'Preview unavailable');
    });
    return () => {
      cancelled = true;
      render?.cancel();
    };
  }, [pdf, page]);

  if (error) return (
    <div className="patch-notice" role="alert">
      <p>{error}</p>
      <Button variant="outline" size="sm" onClick={() => {
        setError('');
        setPdf(undefined);
        setImage('');
        setPage(1);
        retry(attempt + 1);
      }}>{uiText('Retry preview')}</Button>
    </div>
  );
  if (image) return <img className="patch-image" src={image} alt={path} onError={() => setError('Image unavailable')} />;
  if (!pdf) return <LoadingScene>{uiText('Loading…')}</LoadingScene>;
  return (
    <div className="patch-pdf">
      {pdf.numPages > 1 && (
        <div className="patch-pages">
          <Button variant="ghost" size="sm" aria-label={uiText('Previous page')} disabled={page === 1} onClick={() => setPage(page - 1)}>
            <ChevronLeft size={15} />
          </Button>
          <span aria-live="polite">{page} / {pdf.numPages}</span>
          <Button variant="ghost" size="sm" aria-label={uiText('Next page')} disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>
            <ChevronRight size={15} />
          </Button>
        </div>
      )}
      <div className="patch-page" key={page}>
        <canvas ref={canvas} aria-label={path} />
      </div>
    </div>
  );
}
