import { useState } from 'react';
import type { GoalPartsView, GoalPartView, PartEntry } from '@rodeo/protocol';
import { Button } from '../../components/ui/button';
import { uiText } from '../../workspaceText';
import { Entry } from './details';
import { clock } from './words';

type Told = PartEntry & { part: string };

function flattenAll(parts: GoalPartView[]): GoalPartView[] {
  return parts.flatMap((p) => [p, ...(p.children ? flattenAll(p.children) : [])]);
}

// Everything that happened, oldest first.
export const story = ({ whole, parts }: Pick<GoalPartsView, 'whole' | 'parts'>): Told[] =>
  [whole, ...flattenAll(parts)]
    .flatMap(({ id, history }) => history.map((entry) => ({ ...entry, part: id })))
    .sort((a, b) => a.at.localeCompare(b.at));

const page = 200;

export function Activity({
  view,
  name,
  pick,
}: {
  view: GoalPartsView;
  name: (id: string) => string;
  pick: (id?: string) => void;
}) {
  const [shown, show] = useState(page);
  const told = story(view).reverse();
  const hasParts = view.parts.length > 0;
  return (
    <section className="gp-activity" data-single={!hasParts || undefined} aria-label={uiText('Activity')}>
      {!told.length && <p>{uiText('Nothing has happened yet.')}</p>}
      <ol className="gp-log">
        {told.slice(0, shown).map((entry, i) => (
          <Entry key={told.length - i} entry={entry}>
            {hasParts && (
              <button type="button" onClick={() => pick(entry.part === view.whole.id ? undefined : entry.part)}>
                {name(entry.part)}
              </button>
            )}
          </Entry>
        ))}
      </ol>
      {told.length > shown && (
        <Button variant="outline" size="sm" onClick={() => show(shown + page)}>
          {uiText('Show earlier')}
        </Button>
      )}
    </section>
  );
}

const slots = 60;

export function pace(view: Pick<GoalPartsView, 'whole' | 'parts' | 'startedAt' | 'finishedAt'>, now: number) {
  const from = Date.parse(view.startedAt);
  const to = Math.max(from + 60_000, view.finishedAt ? Date.parse(view.finishedAt) : now);
  const at = (entry: PartEntry) =>
    Math.min(slots - 1, Math.max(0, Math.floor(((Date.parse(entry.at) - from) / (to - from)) * slots)));
  const bars = Array.from({ length: slots }, () => 0);
  const dots = new Map<number, 'you' | 'bad'>();
  for (const entry of story(view)) {
    if (entry.tone !== 'you') bars[at(entry)]++;
    if (entry.tone === 'you' || (entry.tone === 'bad' && !dots.has(at(entry)))) dots.set(at(entry), entry.tone);
  }
  return { bars, dots: [...dots], to };
}

// When work got done, when a check failed and when the owner stepped in.
export function Pace({ view, now }: { view: GoalPartsView; now: number }) {
  const { bars, dots, to } = pace(view, now);
  const most = Math.max(...bars);
  if (!view.parts.length || !most) return null;
  const x = (slot: number) => ((slot + 0.5) / slots) * 100 + '%';
  return (
    <div className="gp-pace">
      <time dateTime={view.startedAt}>{clock(view.startedAt)}</time>
      <div role="img" aria-label={uiText('Work over time. Red marks a failed check, amber marks something you decided.')}>
        {bars.map((n, slot) => !!n && <i key={slot} style={{ left: x(slot), height: 5 + (25 * n) / most }} />)}
        {dots.map(([slot, tone]) => (
          <b key={slot} data-tone={tone} style={{ left: x(slot) }} />
        ))}
      </div>
      <time>{view.finishedAt ? clock(new Date(to).toISOString()) : uiText('now')}</time>
    </div>
  );
}
