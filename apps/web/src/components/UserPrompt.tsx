import { uiText } from '../workspaceText';
import type { FileSource } from '../api';
import { useImageUrl } from '../localAccess';
import React, { Fragment, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, FileText, Film, Image as ImageIcon } from 'lucide-react';
import { referenceNames } from '@rodeo/protocol';
import { referenceHref } from '../routing';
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

function summaryLine(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value !== 'object') return String(value);
  const row = value as Record<string, unknown>;
  const label = [row.title, row.name, row.text, row.summary, row.metricLabel, row.description, row.model]
    .find(field => typeof field === 'string' && field);
  return [
    label,
    typeof row.tasks === 'number' && row.tasks + (row.tasks === 1 ? ' task' : ' tasks'),
    typeof row.status === 'string' && row.status,
  ].filter(Boolean).join(' · ');
}

function ReferenceDetails({ reference }: { reference: PromptReference }) {
  const { details, inspect, truncated } = reference;
  // Legacy previews may be cut off mid-JSON. Show only complete, readable fields.
  const fields = details && typeof details === 'object' ? Object.entries(details) : [];
  return (
    <dl className="prompt-details">
      <dt>{truncated ? uiText('Saved preview') : uiText('Saved context')}</dt>
      <dd>{inspect?.contents || reference.context || reference.title}</dd>
      {fields.map(([key, value]) => {
        if (key === 'id' || key.endsWith('Id')) return null;
        const text = Array.isArray(value) ? value.map(summaryLine).filter(Boolean).join('\n') : summaryLine(value);
        return text && (
          <Fragment key={key}>
            <dt>{fieldLabel(key)}</dt>
            <dd>{text}</dd>
          </Fragment>
        );
      })}
    </dl>
  );
}

function ReferenceCard({ item, href, expanded, toggle }: {
  item: PromptReference;
  href?: string;
  expanded: boolean;
  toggle: () => void;
}) {
  const kind = referenceNames[item.kind];
  const label = (
    <ArtifactLabel
      icon={<RodeoIcon name={referenceIcons[item.kind]} size={15} />}
      kind={kind}
      context={item.context !== item.title ? item.context : undefined}
      title={item.title}
    />
  );
  const chevron = <ChevronDown size={14} className="mention-artifact-toggle" />;
  if (!href) return (
    <button type="button" className="mention-artifact" aria-expanded={expanded} onClick={toggle}>
      {label}{chevron}
    </button>
  );
  const preview = 'Saved details for ' + item.title;
  return (
    <div className="mention-artifact prompt-reference">
      <a href={href} title={`Open ${kind} · ${item.title}`}>
        {label}
        <ArrowUpRight size={15} aria-hidden="true" />
      </a>
      <button type="button" title={preview} aria-label={preview} aria-expanded={expanded} onClick={toggle}>
        {chevron}
      </button>
    </div>
  );
}

function PromptImage({ file, index }: { file: string; index: number }) {
  const [failed, setFailed] = useState(false);
  const url = useImageUrl(attachmentUrl(file));
  const name = /\/attachments\/launch-[A-Za-z0-9]{6}\/file-\d+\/([^/]+)$/.exec(file)?.[1];
  if (name)
    return <div className="mention-artifact" title={file}>
      <ArtifactLabel icon={<FileText size={15} />} kind="File" title={name} />
    </div>;
  if (/\.(mp4|mov)$/.test(file))
    return <div className="mention-artifact" title={file}>
      <ArtifactLabel icon={<Film size={15} />} kind="Video" title={file.split('/').pop() ?? file} />
    </div>;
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
export function UserPrompt({ text, source }: { text: string; source: FileSource }) {
  const { request, references, texts, images, memories } = useMemo(() => promptParts(text), [text]);
  const links = useMemo(() => {
    const byToken = new Map<string, string>();
    for (const item of references) {
      const href = referenceHref(item);
      if (href) byToken.set(item.token, href);
    }
    return byToken;
  }, [references]);
  const [open, setOpen] = useState<string>();
  const toggle = (key: string) => setOpen((current) => (current === key ? undefined : key));
  const reference = open?.startsWith('r') ? references[Number(open.slice(1))] : undefined;
  const pasted = open?.startsWith('t') ? Number(open.slice(1)) : undefined;
  return (
    <>
      <MarkdownView source={source} content={request} mentionLinks={links} />
      {memories && (
        <details className="memory-ui mem-used">
          <summary>{memories.length === 1 ? '1 memory included' : memories.length + ' memories included'}</summary>
          {memories.map((m, i) => (
            <div key={i}>
              <small>{m.scope === 'personal' ? 'Personal' : 'Project'} · v{m.version}{m.author === 'agent' && ' · Auto-captured'}</small>
              <p>{m.text}</p>
            </div>
          ))}
        </details>
      )}
      {references.length + texts.length + images.length > 0 && (
        <div className="prompt-attachments">
          <div className="mention-targets" role="group" aria-label={uiText('Attached context')}>
            {references.map((r, i) => (
              <ReferenceCard
                key={'r' + i}
                item={r}
                href={links.get(r.token)}
                expanded={open === 'r' + i}
                toggle={() => toggle('r' + i)}
              />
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
