import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { normalizeTokens, Prism } from 'prism-react-renderer';

const aliases: Record<string, string> = {
  mjs: 'js', cjs: 'js', mts: 'ts', cts: 'ts', rs: 'rust', h: 'c', hpp: 'cpp',
  mdx: 'markdown', jsonc: 'json', gql: 'graphql', htm: 'html',
};

function highlight(code: string, path: string) {
  const extension = path.split('.').at(-1)!.toLowerCase();
  const language = aliases[extension] || extension;
  // Keep large or unfamiliar files readable without running a grammar over them.
  if (code.length > 64 * 1024 || !Object.hasOwn(Prism.languages, language)) return;
  const grammar = Prism.languages[language];
  if (typeof grammar !== 'object') return;
  try {
    return normalizeTokens(Prism.tokenize(code, grammar));
  } catch {
    return;
  }
}

export default function PreviewCode({ path, content, line, endLine = line }: {
  path: string;
  content: string;
  line?: number;
  endLine?: number;
}) {
  const selected = useRef<HTMLSpanElement>(null);
  const code = content.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const tokens = useMemo(() => highlight(code, path), [code, path]);
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [line]);

  return (
    <pre className="file-code">
      <code>
        {code.split('\n').map((text, i) => (
          <span
            key={i}
            data-line={i + 1}
            data-selected={!!line && i + 1 >= line && i + 1 <= endLine!}
            ref={i + 1 === line ? selected : undefined}
          >
            {tokens?.[i]?.map((token, j) => (
              <span className={token.types.join(' ')} key={j}>{token.content}</span>
            )) ?? text}
          </span>
        ))}
      </code>
    </pre>
  );
}
