import { uiText } from '../workspaceText';
import React, { useEffect, useId, useRef, useState } from 'react';

type Mermaid = (typeof import('mermaid'))['default'];
let loading: Promise<Mermaid> | undefined;
// Mermaid is large, so it loads only when a diagram is on screen.
const loadMermaid = () => (loading ??= import('mermaid').then((m) => m.default));

// Mermaid derives shades from literal colours, so pass the active theme's values instead of CSS variables.
function themeVariables() {
  const css = getComputedStyle(document.documentElement);
  const value = (name: string) => css.getPropertyValue(name).trim();
  return {
    darkMode: document.documentElement.classList.contains('dark'),
    fontFamily: value('--font-mono') || 'monospace',
    fontSize: '13px',
    background: value('--bg-panel'),
    primaryColor: value('--bg-elevated'),
    primaryTextColor: value('--text-primary'),
    primaryBorderColor: value('--accent'),
    secondaryColor: value('--bg-panel'),
    tertiaryColor: value('--bg-base'),
    lineColor: value('--text-muted'),
    edgeLabelBackground: value('--bg-panel'),
    textColor: value('--text-primary'),
    noteBkgColor: value('--bg-elevated'),
    noteTextColor: value('--text-secondary'),
    noteBorderColor: value('--text-muted'),
  };
}

function readThemeKey() {
  if (typeof document === 'undefined') return '';
  const root = document.documentElement;
  return [root.dataset.theme, root.dataset.font, root.className].join('|');
}

function useThemeKey() {
  const [key, setKey] = useState(readThemeKey);
  useEffect(() => {
    const observer = new MutationObserver(() => setKey(readThemeKey()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-font', 'class'],
    });
    return () => observer.disconnect();
  }, []);
  return key;
}

export function MermaidDiagram({ code }: { code: string }) {
  const baseId = 'mermaid-' + useId().replace(/\W/g, '');
  const renderSeq = useRef(0);
  const firstRender = useRef(true);
  const theme = useThemeKey();
  // undefined while rendering, null when the source is not a valid diagram (for example while it streams in).
  const [svg, setSvg] = useState<string | null>();
  useEffect(() => {
    let live = true;
    const delay = firstRender.current ? 0 : 180;
    firstRender.current = false;
    const timer = window.setTimeout(() => {
      const renderId = `${baseId}-${++renderSeq.current}`;
      loadMermaid()
        .then(async (mermaid) => {
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'base',
            themeVariables: themeVariables(),
          });
          if (!(await mermaid.parse(code, { suppressErrors: true }))) return null;
          return (await mermaid.render(renderId, code)).svg;
        })
        .then(
          (result) => live && setSvg(result),
          () => live && setSvg(null)
        );
    }, delay);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [code, theme, baseId]);
  if (svg === null)
    return (
      <pre className="md-pre">
        <code className="mono">{code}</code>
      </pre>
    );
  if (svg === undefined) return <div className="md-mermaid md-mermaid-loading">{uiText('Rendering diagram…')}</div>;
  return <div className="md-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />;
}
