import React, { memo, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { referenceNames, type ReferenceKind } from '@rodeo/protocol';
import { RodeoIcon } from './Icons';
import { referenceIcons } from './MentionArtifacts';
import { MermaidDiagram } from './MermaidDiagram';
import { remarkMentions } from './promptParts';

const remarkPlugins = [remarkGfm, remarkMentions];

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
          <code className="mono">{code}</code>
        </pre>
      )}
    </div>
  );
}

export const MarkdownView = memo(function MarkdownView({ content }: { content: string }) {
  if (!content) return null;

  return (
    <div className="md-prose">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer" className="md-link">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="md-table-wrap">
              <table className="md-table">{children}</table>
            </div>
          ),
          code: ({ className, children, ...props }) => {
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
            return (
              <span className="mention-chip" title={props.title}>
                <RodeoIcon name={referenceIcons[kind]} size={12} />
                <span className="mention-chip-kind">{referenceNames[kind] + ' · '}</span>
                {children}
              </span>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
