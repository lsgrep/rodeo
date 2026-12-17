import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { useLayoutEffect, useRef, useState, type ClipboardEventHandler, type ReactNode } from 'react';
import {
  initialMrReview,
  referenceNames,
  type LaunchReference,
  type DashboardSnapshot,
  type DefinitionRef,
  type DefinitionKind,
} from '@rodeo/protocol';
import { RodeoIcon } from './Icons';
import { MentionArtifacts, MentionHighlights, referenceIcons } from './MentionArtifacts';

export const definitionNames: Record<DefinitionKind, string> = referenceNames;
export const refKey = (ref?: Pick<LaunchReference, 'kind' | 'id'>) => (ref ? ref.kind + ':' + ref.id : '');
interface Choice extends DefinitionRef {
  title: string;
  context: string;
  token: string;
}

export function mentionChoices(
  snapshot: Pick<DashboardSnapshot, 'projects' | 'goals' | 'routines' | 'rules' | 'savedChecks' | 'mrReview'>
): Choice[] {
  const rows: Choice[] = [];
  const projectNames = new Map(snapshot.projects.map((p) => [p.id, p.name]));
  function add(kind: DefinitionKind, id: string, label: string, context = '') {
    const title = label.replace(/[\[\]\r\n]/g, ' ').trim();
    rows.push({ kind, id, title, context, token: `@[${definitionNames[kind]} · ${title}]` });
  }
  for (const g of snapshot.goals) add('goal', g.id, g.title, projectNames.get(g.projectId));
  for (const r of snapshot.routines)
    add('routine', r.id, r.title, projectNames.get(r.projectId) || 'All projects');
  for (const p of snapshot.projects) add('project', p.id, p.name);
  for (const r of snapshot.rules) add('rule', r.id, r.title, r.targetRepo.split('/').pop());
  for (const c of snapshot.savedChecks) add('check', c.id, c.title, projectNames.get(c.projectId));
  const mrChecks = (snapshot.mrReview ?? initialMrReview).checks.filter((c) => c.enabled);
  add(
    'mr_review',
    'defaults',
    'Merge request review',
    mrChecks.map((c) => c.title).join(', ') || 'GitLab merge request review checks'
  );
  add('agent', 'defaults', 'Agent defaults', 'Default provider, models and reasoning effort');
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.token, (counts.get(row.token) ?? 0) + 1);
  for (const row of rows)
    if (counts.get(row.token)! > 1) {
      row.token = row.token.slice(0, -1) + ' · ' + row.id + ']';
      row.context = [row.context, row.id].filter(Boolean).join(' · ');
    }
  return rows;
}

const searchAliases: Partial<Record<LaunchReference['kind'], string>> = {
  run: 'session history',
  pipeline: 'run session history stages',
  finding: 'evidence answer',
};

export function searchMentions<T extends LaunchReference>(choices: T[], term: string) {
  if (!term) return choices;
  const words = term.toLowerCase().split(/\s+/);
  const exact: T[] = [];
  const primary: T[] = [];
  const related: T[] = [];
  for (const c of choices) {
    const name = (referenceNames[c.kind] + ' ' + c.title).toLowerCase();
    const alias = searchAliases[c.kind] ?? '';
    const all = name + ' ' + (c.context + ' ' + c.id + ' ' + alias).toLowerCase();
    if (
      referenceNames[c.kind].toLowerCase().split(' ').includes(words[0]) &&
      words.every((word) => all.includes(word))
    )
      exact.push(c);
    else if (words.every((word) => name.includes(word))) primary.push(c);
    else if (words.every((word) => all.includes(word))) related.push(c);
  }
  return [...exact, ...primary, ...related];
}

export function resolveMentions(text: string, choices: Choice[], scope?: DefinitionRef) {
  const selected = choices.filter((c) => refKey(c) === refKey(scope) || text.includes(c.token));
  const rest = selected.reduce((str, c) => str.replaceAll(c.token, ' '), text);
  const missing = scope && !selected.some((c) => refKey(c) === refKey(scope));
  const unresolved =
    !!missing ||
    /@\[|\[(?:Goal|Project|Routine|Shared rule|Saved check|MR review|System) · |(^|[\s(,])@(?:[\p{L}\d_-]|$|\s)/u.test(rest);
  return { selected, unresolved, hasRequest: !!rest.trim() };
}

export function UpgradeMentions({
  label = 'What should change?',
  inputId = 'upgrade-request',
  choices,
  selected,
  scope,
  value,
  disabled,
  placeholder,
  onChange,
  onPreview,
  composer,
}: {
  // A chat composer starts as one line, grows with its text and stays focused while sending.
  composer?: {
    onPaste: ClipboardEventHandler<HTMLTextAreaElement>;
    message: string;
    accessory?: ReactNode;
    label?: string;
    chat?: boolean;
  };
  label?: string;
  inputId?: string;
  choices: LaunchReference[];
  selected: LaunchReference[];
  scope?: DefinitionRef;
  value: string;
  disabled: boolean;
  placeholder: string;
  onChange: (text: string, scope?: DefinitionRef) => void;
  onPreview: () => void;
}) {
  const optionsId = inputId === 'upgrade-request' ? 'upgrade-options' : inputId + '-options';
  const optionPrefix = inputId === 'upgrade-request' ? 'upgrade-option-' : inputId + '-option-';
  const input = useRef<HTMLTextAreaElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState<{ start: number; end: number; term: string }>();
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(50);
  const matches = query ? searchMentions(choices, query.term) : [];
  function locate(el: HTMLTextAreaElement) {
    const end = el.selectionStart;
    const match = el.value.slice(0, end).match(/(?:^|[\s(,])@([^@\[\]\n]{0,90})$/);
    setIndex(0);
    setVisible(50);
    if (menu.current) menu.current.scrollTop = 0;
    setQuery(
      match && end === el.selectionEnd
        ? { start: end - match[1].length - 1, end, term: match[1].trim().toLowerCase() }
        : undefined
    );
  }
  // Apply the selection as soon as the controlled value commits, before the next keystroke.
  const caret = useRef<{ position: number; open: boolean } | null>(null);
  useLayoutEffect(() => {
    const next = caret.current;
    const el = input.current;
    if (!next || !el) return;
    caret.current = null;
    el.focus();
    el.setSelectionRange(next.position, next.position);
    if (next.open) locate(el);
  });
  const chat = !!composer?.chat;
  useLayoutEffect(() => {
    const el = input.current;
    if (!chat || !el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    el.style.overflowY = el.scrollHeight > el.clientHeight ? 'auto' : 'hidden';
  }, [chat, value]);
  function replace(start: number, end: number, insert: string) {
    const next = value.slice(0, start) + insert + value.slice(end);
    caret.current = { position: start + insert.length, open: insert.endsWith('@') };
    onChange(next, scope);
    setQuery(undefined);
  }
  function pick(row: LaunchReference) {
    if (!query) return;
    replace(query.start, query.end, row.token + ' ');
  }
  return (
    <>
      <div className={composer ? 'composer-mention-trigger' : 'upgrade-line'}>
        {!composer && <label htmlFor={inputId}>{label}</label>}
        <Button
          type="button"
          aria-label={composer ? 'Mention a workspace item' : undefined}
          title={composer ? 'Mention a workspace item' : undefined}
          variant={composer ? 'ghost' : 'outline'}
          size="sm"
          disabled={disabled}
          onClick={() => {
            const el = input.current;
            if (!el) return;
            const start = el.selectionStart;
            if (start === el.selectionEnd && value[start - 1] === '@') {
              el.focus();
              locate(el);
              return;
            }
            replace(start, el.selectionEnd, start && !/\s/.test(value[start - 1]) ? ' @' : '@');
          }}
        >
          {composer ? '@' : '@ Mention'}
        </Button>
      </div>
      <div
        className="mention-input"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setQuery(undefined);
        }}
      >
        <Textarea
          ref={input}
          id={inputId}
          rows={chat ? 1 : 3}
          className={composer ? 'mention-text composer-input' : 'mention-text'}
          aria-label={composer ? composer.label ?? 'Task description' : undefined}
          onPaste={composer?.onPaste}
          disabled={disabled && !chat}
          readOnly={disabled && chat}
          placeholder={placeholder}
          value={value}
          aria-autocomplete="list"
          aria-controls={query ? optionsId : undefined}
          aria-activedescendant={matches[index] ? optionPrefix + index : undefined}
          onClick={(e) => locate(e.currentTarget)}
          onChange={(e) => {
            onChange(e.currentTarget.value, scope);
            locate(e.currentTarget);
          }}
          onKeyUp={(e) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) locate(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const { selectionStart, selectionEnd } = e.currentTarget;
            if (composer && selectionStart === selectionEnd && e.key === 'Backspace') {
              const before = value.slice(0, selectionStart).replace(/ $/, '');
              const row = selected.find((c) => before.endsWith(c.token));
              if (row) {
                e.preventDefault();
                replace(before.length - row.token.length, selectionEnd, '');
                return;
              }
            }
            if (query && e.key === 'Escape') {
              e.preventDefault();
              setQuery(undefined);
              return;
            }
            if (query && matches.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
                setIndex(next);
                if (next >= visible) setVisible(next + 50);
                requestAnimationFrame(() =>
                  menu.current?.children[next]?.scrollIntoView({ block: 'nearest' })
                );
                return;
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && matches[index]) {
                e.preventDefault();
                pick(matches[index]);
                return;
              }
            }
            if (composer && query && e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              return;
            }
            if ((composer ? !e.shiftKey : e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              onPreview();
            }
          }}
        />
        <MentionHighlights input={input} value={value} refs={selected} />
        {composer?.accessory && <div className="composer-accessory">{composer.accessory}</div>}
        {query && (
          <div
            className="mention-options"
            role="listbox"
            aria-label={composer ? 'Workspace references' : 'Definitions'}
            id={optionsId}
            ref={menu}
            onScroll={(e) => {
              const el = e.currentTarget;
              if (visible < matches.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 100)
                setVisible((n) => n + 50);
            }}
          >
            {matches.slice(0, visible).map((c, i) => (
              <button
                type="button"
                key={refKey(c)}
                title={composer ? [c.title, c.context].filter(Boolean).join(' · ') : undefined}
                id={optionPrefix + i}
                role="option"
                aria-selected={i === index}
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(c)}
              >
                <RodeoIcon name={referenceIcons[c.kind]} size={15} />
                <span>{referenceNames[c.kind]}</span>
                <strong>{c.title}</strong>
                <small>{c.context}</small>
              </button>
            ))}
            {!matches.length && <p>{composer?.message || 'No matches. Search by name, type or project.'}</p>}
          </div>
        )}
      </div>
      {scope && !selected.some((c) => refKey(c) === refKey(scope)) && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onChange(value)}>
          Remove missing target
        </Button>
      )}
      {selected.length > 0 && (
        <MentionArtifacts
          refs={selected}
          disabled={disabled}
          onRemove={(c) =>
            onChange(value.replaceAll(c.token, '').trimStart(), refKey(c) === refKey(scope) ? undefined : scope)
          }
        />
      )}
      {composer && selected.some((c) => c.kind === 'run' || c.kind === 'pipeline') && (
        <p className="section-hint">
          {selected.some((c) => c.kind === 'pipeline')
            ? 'The agent can inspect all pipeline stages, task results and saved conversations.'
            : 'The agent can inspect the saved conversations for these runs.'}
        </p>
      )}
    </>
  );
}
