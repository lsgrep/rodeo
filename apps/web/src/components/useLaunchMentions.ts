import { useEffect, useMemo, useState } from 'react';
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
  const needed = /(?:^|[\s(,])@|@\[/.test(text);
  useEffect(() => {
    if (!needed) {
      setRows([]);
      return;
    }
    let live = true;
    setMessage('Loading workspace…');
    api
      .launchReferences()
      .then((data) => {
        if (!live) return;
        setRows(data);
        setMessage('');
      })
      .catch(() => {
        if (live) setMessage('Could not load references. Clear @ and try again.');
      });
    return () => {
      live = false;
    };
  }, [needed]);
  const choices = useMemo(() => rankReferences(rows, project), [rows, project]);
  const selection = useMemo(() => launchSelection(text, choices), [text, choices]);
  return { choices, message, ...selection };
}
