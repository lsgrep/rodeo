import { uiText } from '../workspaceText';
import React, { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { referenceNames, type LaunchReference, type ReferenceKind } from '@rodeo/protocol';
import { RodeoIcon, type IconName } from './Icons';

export const referenceIcons: Record<ReferenceKind, IconName> = {
  problem: 'branch',
  run: 'run',
  pipeline: 'pipeline',
  finding: 'search',
  action: 'run',
  result: 'goal',
  decision: 'branch',
  review: 'audit',
  proposal: 'spark',
  clue: 'search',
  direction: 'arrowRight',
  report: 'checkCircle',
  playbook: 'manual',
  monitor: 'ci',
  loop: 'refresh',
  inbox: 'inbox',
  repo: 'diff',
  metric: 'goal',
  provider: 'terminal',
  suggestion: 'spark',
  agent: 'audit',
  mr_review: 'diff',
  project: 'project',
  goal: 'goal',
  routine: 'routine',
  rule: 'rules',
};

// Titles never contain brackets, so any resolved reference is a complete @[…] run.
export function mentionSegments(text: string, refs: LaunchReference[]) {
  const byToken = new Map(refs.map((ref) => [ref.token, ref]));
  const segments: { text: string; ref?: LaunchReference }[] = [];
  let last = 0;
  for (const match of text.matchAll(/@\[[^[\]\n]*\]/g)) {
    const ref = byToken.get(match[0]);
    if (!ref) continue;
    if (match.index > last) segments.push({ text: text.slice(last, match.index) });
    segments.push({ text: match[0], ref });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return segments;
}

// The overlay must wrap text exactly like the textarea, so only colour changes and nothing that alters width.
const MIRRORED = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-feature-settings',
  'font-variant-ligatures',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'tab-size',
  'text-indent',
  'text-align',
  'white-space',
  'overflow-wrap',
  'word-break',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
];

function MentionPill({ token, kind }: { token: string; kind: ReferenceKind }) {
  const inner = token.slice(2, -1);
  const label = referenceNames[kind] + ' · ';
  const prefix = inner.startsWith(label) ? label : '';
  return (
    <span className="mention-pill">
      <span className="mention-pill-edge">
        @[
        <RodeoIcon name={referenceIcons[kind]} size={12} />
      </span>
      <span className="mention-pill-body">
        <span className="mention-pill-kind">{prefix}</span>
        {inner.slice(prefix.length)}
      </span>
      <span className="mention-pill-edge">]</span>
    </span>
  );
}

// Draws resolved references as pills over a textarea whose own glyphs are transparent.
export function MentionHighlights({
  input,
  value,
  refs,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  value: string;
  refs: LaunchReference[];
}) {
  const layer = useRef<HTMLDivElement>(null);
  function sync() {
    const el = input.current;
    const mirror = layer.current;
    if (!el || !mirror) return;
    const css = getComputedStyle(el);
    for (const name of MIRRORED) mirror.style.setProperty(name, css.getPropertyValue(name));
    mirror.style.top = el.offsetTop + el.clientTop + 'px';
    mirror.style.left = el.offsetLeft + el.clientLeft + 'px';
    mirror.style.width = el.clientWidth + 'px';
    mirror.style.height = el.clientHeight + 'px';
    mirror.scrollTop = el.scrollTop;
  }
  useLayoutEffect(sync);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    el.addEventListener('scroll', sync);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', sync);
    };
  }, [input]);
  return (
    <div className="mention-highlights" ref={layer} aria-hidden="true">
      {mentionSegments(value, refs).map((s, i) =>
        s.ref ? <MentionPill key={i} token={s.text} kind={s.ref.kind} /> : s.text
      )}
      {'\u200b'}
    </div>
  );
}

// Icon tile, type eyebrow and title shared by composer and transcript artifact cards.
export function ArtifactLabel({
  icon,
  kind,
  context,
  title,
}: {
  icon: ReactNode;
  kind: string;
  context?: string;
  title: string;
}) {
  return (
    <>
      <span className="mention-artifact-icon">{icon}</span>
      <span className="mention-artifact-text">
        <small>
          <span>{kind}</span>
          {context && ' · ' + context}
        </small>
        <strong>{title}</strong>
      </span>
    </>
  );
}

export function MentionArtifacts({
  refs,
  disabled,
  onRemove,
}: {
  refs: LaunchReference[];
  disabled: boolean;
  onRemove: (ref: LaunchReference) => void;
}) {
  return (
    <div className="mention-targets" role="group" aria-label={uiText('Referenced items')}>
      {refs.map((ref) => {
        const context = ref.context === ref.title ? '' : ref.context;
        return (
          <div
            className="mention-artifact"
            key={ref.kind + ':' + ref.id}
            title={[referenceNames[ref.kind], ref.title, context].filter(Boolean).join(' · ')}
          >
            <ArtifactLabel
              icon={<RodeoIcon name={referenceIcons[ref.kind]} size={15} />}
              kind={referenceNames[ref.kind]}
              context={context}
              title={ref.title}
            />
            <button
              type="button"
              disabled={disabled}
              aria-label={'Remove ' + ref.title}
              onClick={() => onRemove(ref)}
            >
              <RodeoIcon name="close" size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
