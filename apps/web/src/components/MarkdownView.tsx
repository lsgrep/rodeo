import type { Root, Element } from 'hast';
import React, { memo, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { lazyWithRecovery } from '../chunkRecovery';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { api, type FileSource, type WorkspaceFile } from '../api';
import { useMediaUrl } from '../localAccess';
import { fileLink, type FileLink } from './fileLinks';
import { FilePreviewDrawer } from './FilePreviewDrawer';
import { HtmlPreviewButton } from './HtmlPreview';
import remarkGfm from 'remark-gfm';
import { referenceNames, type ReferenceKind } from '@rodeo/protocol';
import { RodeoIcon } from './Icons';
import { referenceIcons } from './MentionArtifacts';
import { MermaidDiagram } from './MermaidDiagram';
import { remarkMentions } from './promptParts';

// Route local images through the same scoped preview as explicit file links.
function workspaceImages() {
  function visit(parent: Root | Element, linked = false) {
    for (const node of parent.children) {
      if (node.type !== 'element') continue;
      if (node.tagName !== 'img') {
        visit(node, linked || node.tagName === 'a');
        continue;
      }
      const { src } = node.properties;
      if (linked || typeof src !== 'string' || !fileLink(src)) continue;
      const image = { ...node };
      node.tagName = 'a';
      node.properties = { href: src };
      node.children = [image];
    }
  }
  return (root: Root) => visit(root);
}

function WorkspaceImage({ source, path, parentId, alt }: {
  source: FileSource;
  path: string;
  parentId?: string;
  alt: string;
}) {
  const [file, setFile] = useState<WorkspaceFile>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api.getWorkspaceFile(source, path, signal, parentId).then(result => {
      if (signal.aborted) return;
      if (result.mediaType?.startsWith('image/')) setFile(result);
      else setFailed(true);
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [source, path, parentId]);

  const media = useMediaUrl(file && `${source}/${encodeURIComponent(file.id)}/media`, file?.mediaType);
  if (failed || media.failed) return <span>{alt}</span>;
  if (!media.url) return <span aria-busy="true">{alt}</span>;
  return (
    <img className="md-workspace-image" src={media.url} alt={alt} loading="lazy"
      decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  );
}

const remarkPlugins = [remarkGfm, remarkMentions];
const HighlightedCode = lazyWithRecovery(() => import('./HighlightedCode'));

export function CodeBlockWithCopy({
  language,
  code,
  children,
}: {
  language?: string;
  code: string;
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="md-codeblock">
      <div className="md-codeblock-bar">
        <span className="mono">{language || 'code'}</span>
        {/^html?$/i.test(language || '') && code.trim() && <HtmlPreviewButton content={code} />}
        <button
          type="button"
          className="md-copy-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }}
        >
          {copied ? '✓ Copied' : 'Copy'}
        </button>
      </div>
      {children ?? (
        <pre className="md-pre">
          <code className="mono">
            {language ? (
              <Suspense fallback={code}>
                <HighlightedCode code={code} language={language} />
              </Suspense>
            ) : code}
          </code>
        </pre>
      )}
    </div>
  );
}

export const MarkdownView = memo(function MarkdownView({
  content,
  source,
  filePath,
  parentId,
  mentionLinks,
}: {
  content: string;
  source: FileSource;
  filePath?: string;
  parentId?: string;
  mentionLinks?: ReadonlyMap<string, string>;
}) {
  const [preview, setPreview] = useState<FileLink>();
  if (!content) return null;
  return (
    <>
      <MarkdownBody source={source} parentId={parentId} content={content} filePath={filePath} onOpenFile={setPreview} mentionLinks={mentionLinks} />
      {preview && (
        <FilePreviewDrawer key={source} source={source} initial={{ ...preview, parentId }} onClose={() => setPreview(undefined)}>
          {(file, open) => (
            <MarkdownBody source={source} parentId={file.id} content={file.content} filePath={file.path} onOpenFile={open} />
          )}
        </FilePreviewDrawer>
      )}
    </>
  );
});

// Split long streaming documents into stable top-level blocks (~2.4 KB+) outside
// fenced code blocks, tables, and reference link definitions so completed prefix
// blocks stay memoized during 60 Hz delta ticks.
export function splitStableMarkdownBlocks(content: string, minBlockChars = 2400): string[] {
  if (content.length <= minBlockChars || /^\s*\[[^\]]+\]:\s/m.test(content)) {
    return [content];
  }
  const lines = content.split('\n');
  const blocks: string[] = [];
  let acc: string[] = [];
  let accLen = 0;
  let fence: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) {
        fence = marker;
      } else if (marker[0] === fence[0] && marker.length >= fence.length && trimmed.slice(marker.length).trim() === '') {
        fence = undefined;
      }
    }
    acc.push(line);
    accLen += line.length + 1;

    if (
      !fence &&
      accLen >= minBlockChars &&
      line.trim() === '' &&
      i + 1 < lines.length &&
      lines[i + 1].trim() !== '' &&
      !lines[i + 1].trimStart().startsWith('|')
    ) {
      blocks.push(acc.join('\n'));
      acc = [];
      accLen = 0;
    }
  }
  if (acc.length) {
    blocks.push(acc.join('\n'));
  }
  return blocks.length ? blocks : [content];
}

const MarkdownChunk = memo(function MarkdownChunk({
  content,
  filePath,
  components,
}: {
  content: string;
  filePath?: string;
  components: Components;
}) {
  return (
    <ReactMarkdown
      rehypePlugins={[workspaceImages]}
      remarkPlugins={filePath ? [remarkGfm] : remarkPlugins}
      urlTransform={(url, key) =>
        defaultUrlTransform(url) ||
        ((key === 'href' || key === 'src') && fileLink(url) ? url : undefined) ||
        (key === 'src' && /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(url) ? url : undefined)
      }
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});

const MarkdownBody = memo(function MarkdownBody({
  source,
  parentId,
  content,
  filePath,
  onOpenFile,
  mentionLinks,
}: {
  content: string;
  filePath?: string;
  source: FileSource;
  parentId?: string;
  onOpenFile: (target: FileLink) => void;
  mentionLinks?: ReadonlyMap<string, string>;
}) {
  const components = useMemo<Components>(() => ({
    a: ({ href, children }) => {
      if (!href) return <>{children}</>;
      const target = fileLink(href, filePath);
      if (target) return (
        <button
          className="md-link md-file-link"
          type="button"
          aria-haspopup="dialog"
          title={target.path}
          onClick={() => onOpenFile(target)}
        >
          {children}
        </button>
      );
      return (
        <a href={href} target="_blank" rel="noopener noreferrer" className="md-link">
          {children}
        </a>
      );
    },
    // Never automatically request external URLs from agent transcripts or workspace documents.
    img: ({ node: _node, ...props }) => {
      const src = typeof props.src === 'string' ? props.src.trim() : '';
      const target = fileLink(src, filePath);
      if (target) {
        const alt = props.alt || target.path.split('/').pop() || 'Image';
        if (!/\.(?:png|jpe?g|gif|webp|avif)$/i.test(target.path)) return <span>{alt}</span>;
        return <WorkspaceImage key={JSON.stringify([source, parentId, target.path])}
          source={source} path={target.path} parentId={parentId} alt={alt} />;
      }
      if (filePath || !src) return <span>{props.alt || 'Image'}</span>;
      if (/^(?:data:image\/|blob:|\/api\/)/i.test(src)) {
        return <img {...props} referrerPolicy="no-referrer" />;
      }
      if (/^https?:\/\//i.test(src)) {
        return (
          <a href={src} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="md-link">
            {props.alt || 'Open image'}
          </a>
        );
      }
      return <span>{props.alt || 'Image'}</span>;
    },
    table: ({ children }) => (
      <div className="md-table-wrap">
        <table className="md-table">{children}</table>
      </div>
    ),
    code: ({ node: _node, className, children, ...props }) => {
      const match = /language-([\w+-]+)/.exec(className || '');
      const text = String(children ?? '').replace(/\n$/, '');
      const isBlock = Boolean(match) || text.includes('\n');
      if (match?.[1] === 'mermaid')
        return (
          <CodeBlockWithCopy language="mermaid" code={text}>
            <MermaidDiagram code={text} />
          </CodeBlockWithCopy>
        );
      if (isBlock) {
        return <CodeBlockWithCopy language={match?.[1]} code={text} />;
      }
      return (
        <code className="md-inline-code mono" {...props}>
          {children}
        </code>
      );
    },
    pre: ({ children }) => <>{children}</>,
    mark: ({ node: _node, children, ...props }) => {
      const kind = (props as Record<string, unknown>)['data-kind'] as ReferenceKind | undefined;
      if (!kind || !(kind in referenceNames)) return <mark {...props}>{children}</mark>;
      const href = props.title && mentionLinks?.get(props.title);
      const label = (
        <>
          <RodeoIcon name={referenceIcons[kind]} size={12} />
          <span className="mention-chip-kind">{referenceNames[kind] + ' · '}</span>
          {children}
        </>
      );
      return href
        ? <a className="mention-chip" href={href} title={props.title}>{label}</a>
        : <span className="mention-chip" title={props.title}>{label}</span>;
    },
  }), [source, parentId, filePath, onOpenFile, mentionLinks]);

  const blocks = useMemo(() => splitStableMarkdownBlocks(content), [content]);

  return (
    <div className="md-prose">
      {blocks.map((block, index) => (
        <MarkdownChunk key={index} content={block} filePath={filePath} components={components} />
      ))}
    </div>
  );
});
