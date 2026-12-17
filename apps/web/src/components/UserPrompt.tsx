import { useImageUrl } from '../localAccess';
import React, { Fragment, useMemo, useState } from 'react';
import { ChevronDown, FileText, Image as ImageIcon } from 'lucide-react';
import { referenceNames } from '@rodeo/protocol';
import { RodeoIcon } from './Icons';
import { CodeBlockWithCopy, MarkdownView } from './MarkdownView';
import { ArtifactLabel, referenceIcons } from './MentionArtifacts';
import { promptParts, type PromptReference } from './promptParts';

// Only images Rodeo saved for a launch can be served back; other paths show as file cards.
function attachmentUrl(file: string) {
  const match = /\/attachments\/(launch-[A-Za-z0-9]{6})\/(image-\d{1,2}\.(?:png|jpeg|webp))$/.exec(file);
  return match ? `/api/attachments/${match[1]}/${match[2]}` : undefined;
}

const fieldLabel = (key: string) => {
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function FieldValue({ value }: { value: unknown }) {
  if (value == null || value === '') return <>—</>;
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object'))
    return <>{value.length ? value.join('\n') : '—'}</>;
  if (typeof value === 'object') return <pre>{JSON.stringify(value, null, 2)}</pre>;
  return <>{String(value)}</>;
}

function ReferenceDetails({ reference }: { reference: PromptReference }) {
  const { id, details, inspect, truncated } = reference;
  const fields = details && typeof details === 'object' && !Array.isArray(details)
    ? Object.entries(details)
    : [['preview', details ?? 'No details were attached.'] as const];
  return (
    <dl className="prompt-details">
      {id && <><dt>Reference ID</dt><dd>{id}</dd></>}
      {truncated && <><dt>Preview</dt><dd>Shortened to fit the prompt</dd></>}
      {inspect && (
        <>
          <dt>Agent can inspect</dt><dd>{inspect.contents}</dd>
          <dt>Local snapshot</dt><dd><code>{inspect.path}</code></dd>
        </>
      )}
      {fields.map(([key, value]) => (
        <Fragment key={key}>
          <dt>{fieldLabel(key)}</dt>
          <dd><FieldValue value={value} /></dd>
        </Fragment>
      ))}
    </dl>
  );
}

function PromptImage({ file, index }: { file: string; index: number }) {
  const [failed, setFailed] = useState(false);
  const url = useImageUrl(attachmentUrl(file));
  if (!url || failed)
    return (
      <div className="mention-artifact" title={file}>
        <ArtifactLabel icon={<ImageIcon size={15} />} kind="Image" title={file.split('/').pop() ?? file} />
      </div>
    );
  return (
    <a className="prompt-image" href={url} target="_blank" rel="noreferrer" title={file}>
      <img src={url} alt={'Attached image ' + (index + 1)} loading="lazy" onError={() => setFailed(true)} />
    </a>
  );
}

function lineSummary(text: string) {
  const lines = text.split('\n').length;
  return lines + (lines === 1 ? ' line' : ' lines');
}

// The agent receives references, pasted text and image paths after the request. Show them as attachments.
export function UserPrompt({ text }: { text: string }) {
  const { request, references, texts, images } = useMemo(() => promptParts(text), [text]);
  const [open, setOpen] = useState<string>();
  const toggle = (key: string) => setOpen((current) => (current === key ? undefined : key));
  const reference = open?.startsWith('r') ? references[Number(open.slice(1))] : undefined;
  const pasted = open?.startsWith('t') ? Number(open.slice(1)) : undefined;
  return (
    <>
      <MarkdownView content={request} />
      {references.length + texts.length + images.length > 0 && (
        <div className="prompt-attachments">
          <div className="mention-targets" role="group" aria-label="Attached context">
            {references.map((r, i) => (
              <button
                type="button"
                className="mention-artifact"
                key={'r' + i}
                aria-expanded={open === 'r' + i}
                title={r.token}
                onClick={() => toggle('r' + i)}
              >
                <ArtifactLabel
                  icon={<RodeoIcon name={referenceIcons[r.kind]} size={15} />}
                  kind={referenceNames[r.kind]}
                  context={[r.truncated && 'Shortened preview', r.context !== r.title && r.context].filter(Boolean).join(' · ')}
                  title={r.title}
                />
                <ChevronDown size={13} className="mention-artifact-toggle" />
              </button>
            ))}
            {texts.map((t, i) => (
              <button
                type="button"
                className="mention-artifact"
                key={'t' + i}
                aria-expanded={open === 't' + i}
                onClick={() => toggle('t' + i)}
              >
                <ArtifactLabel
                  icon={<FileText size={15} />}
                  kind="Pasted text"
                  context={lineSummary(t)}
                  title={t.trim().split('\n')[0]}
                />
                <ChevronDown size={13} className="mention-artifact-toggle" />
              </button>
            ))}
            {images.map((file, i) => (
              <PromptImage key={file} file={file} index={i} />
            ))}
          </div>
          {reference && <ReferenceDetails reference={reference} />}
          {pasted !== undefined && (
            <CodeBlockWithCopy language={'Pasted text ' + (pasted + 1)} code={texts[pasted]} />
          )}
        </div>
      )}
    </>
  );
}
