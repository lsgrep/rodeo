import { uiText } from '../workspaceText';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LaunchReference } from '@rodeo/protocol';
import { api } from '../api';

// Show one of each type before filling the list with older runs or investigation steps.
export function rankReferences(rows: LaunchReference[], project: string) {
  const seen = new Set<string>();
  const first: LaunchReference[] = [],
    rest: LaunchReference[] = [];
  for (const row of [...rows].sort(
    (a, b) => Number(b.projectId === project) - Number(a.projectId === project)
  )) {
    (seen.has(row.kind) ? rest : first).push(row);
    seen.add(row.kind);
  }
  return [...first, ...rest];
}

export function launchSelection(text: string, choices: LaunchReference[]) {
  const selected = choices.filter((c) => text.includes(c.token));
  const rest = selected.reduce((s, c) => s.replaceAll(c.token, ' '), text);
  return { selected, unresolved: rest.includes('@['), hasRequest: !!rest.trim() };
}

export function useLaunchMentions(text: string, project: string) {
  const [rows, setRows] = useState<LaunchReference[]>([]);
  const [message, setMessage] = useState('');
  const cacheRef = useRef<{ at: number; rows: LaunchReference[] } | null>(null);
  const needed = /(?:^|[\s(,])@|@\[/.test(text);
  useEffect(() => {
    if (!needed) {
      setMessage('');
      return;
    }
    const cached = cacheRef.current;
    if (cached && Date.now() - cached.at < 20_000) {
      setRows(cached.rows);
      setMessage('');
      return;
    }
    let live = true;
    if (!cached) setMessage(uiText('Loading workspace…'));
    api
      .launchReferences()
      .then((data) => {
        if (!live) return;
        cacheRef.current = { at: Date.now(), rows: data };
        setRows(data);
        setMessage('');
      })
      .catch(() => {
        if (live) setMessage(uiText('Could not load references. Clear @ and try again.'));
      });
    return () => {
      live = false;
    };
  }, [needed]);
  const choices = useMemo(() => (needed ? rankReferences(rows, project) : []), [needed, rows, project]);
  const selection = useMemo(() => launchSelection(text, choices), [text, choices]);
  return { choices, message, ...selection };
}
