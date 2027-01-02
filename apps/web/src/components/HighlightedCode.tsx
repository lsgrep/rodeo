import React, { memo, type ReactNode } from 'react';
import { common, createLowlight } from 'lowlight';

const lowlight = createLowlight(common);
lowlight.registerAlias({ ini: ['env', 'dotenv'] });

type Node = ReturnType<typeof lowlight.highlight>['children'][number];

function highlight(code: string, language?: string) {
  const name = language?.toLowerCase();
  // Keep large or unfamiliar code readable without running a grammar over it.
  if (!name || code.length > 64 * 1024 || !lowlight.registered(name)) return;
  try {
    return lowlight.highlight(name, code).children;
  } catch {
    return;
  }
}

function token(node: Node, key: number): ReactNode {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return null;
  return (
    <span className={(node.properties.className as string[]).join(' ')} key={key}>
      {node.children.map(token)}
    </span>
  );
}

export default memo(function HighlightedCode({ code, language }: { code: string; language?: string }) {
  return <>{highlight(code, language)?.map(token) ?? code}</>;
});
