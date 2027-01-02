import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Frozen documents never navigate to live files or fetch remote resources.
export function SnapshotMarkdown({ content }: { content: string }) {
  return (
    <div className="md-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children }) => <span>{children}</span>,
          img: ({ alt }) => <span>{alt || 'Image'}</span>,
          table: ({ children }) => <div className="md-table-wrap"><table className="md-table">{children}</table></div>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
