import { memo, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FileCode2 } from 'lucide-react';

const gfmPlugins = [remarkGfm];

function normalizeRepoPath(href: string): string | undefined {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return undefined;
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) || trimmed.startsWith('//')) return undefined;
  const withoutHash = trimmed.split('#')[0]?.split('?')[0] ?? '';
  const cleaned = withoutHash.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  return cleaned || undefined;
}

export const ReportMarkdown = memo(function ReportMarkdown({
  content,
  files = [],
  onSelectFile,
}: {
  content: string;
  files?: string[];
  onSelectFile?: (path: string) => void;
}) {
  const components = useMemo<Components>(() => {
    const knownFiles = new Set(files);
    function resolveDeliveredFile(href?: string): string | undefined {
      if (!href || !onSelectFile) return undefined;
      const candidate = normalizeRepoPath(href);
      if (!candidate) return undefined;
      if (knownFiles.has(candidate)) return candidate;
      const suffixMatch = files.find((f) => f === candidate || f.endsWith('/' + candidate));
      if (suffixMatch) return suffixMatch;
      if (/\.[a-zA-Z0-9]{1,8}$/.test(candidate)) return candidate;
      return undefined;
    }

    return {
      a: ({ href, children }) => {
        const matchedFile = resolveDeliveredFile(href);
        if (matchedFile && onSelectFile) {
          return (
            <button
              type="button"
              className="gp-inline-file"
              title={matchedFile}
              onClick={() => onSelectFile(matchedFile)}
            >
              <FileCode2 size={12} aria-hidden="true" />
              <span>{children}</span>
            </button>
          );
        }
        if (href && /^https?:\/\//i.test(href)) {
          return (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          );
        }
        return <span>{children}</span>;
      },
      img: ({ alt }) => <span className="gp-inline-asset">{alt || 'Image'}</span>,
      table: ({ children }) => (
        <div className="md-table-wrap">
          <table className="md-table">{children}</table>
        </div>
      ),
    };
  }, [files, onSelectFile]);

  return (
    <div className="gp-markdown md-prose">
      <ReactMarkdown remarkPlugins={gfmPlugins} skipHtml components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
