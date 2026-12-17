import { ChevronRight } from 'lucide-react';
import type { Selection } from './goalMap';
import type { RunStory } from './goalRunStory';
import { elapsed } from './goalTrace';

type Props = {
  story: RunStory;
  ghost?: { title: string; detail: string };
  selection?: Selection;
  select: (next?: Selection) => void;
};

export function GoalRunTimeline({ story, ghost, selection, select }: Props) {
  const selectedItem = selection && 'item' in selection ? selection.item : undefined;
  return (
    <ol className="rv-timeline" aria-label="Run timeline">
      {story.moves.map((move) => {
        const selected = selection && 'move' in selection && selection.move === move.index;
        const trace = move.trace;
        const at = trace?.decision.at;
        const duration = at && elapsed(at, trace?.ranking?.finishedAt);
        const summary = trace
          ? trace.decision.subject || move.reason
          : story.before.find((item) => item.lane === 'problem')?.title;
        return (
          <li key={move.index} data-tone={move.tone}>
            <button
              className="rv-step"
              aria-pressed={!!selected}
              onClick={() => select(selected ? undefined : { move: move.index })}
            >
              <span className="rv-number">{move.index + 1}</span>
              <span className="rv-step-heading">
                <strong>{move.title}</strong>
                {move.status !== move.title && <span>{move.status}</span>}
                {at && (
                  <time dateTime={at}>
                    {new Date(at).toLocaleTimeString(undefined, { hour12: false })}
                    {duration && ' · ' + duration}
                  </time>
                )}
                <ChevronRight size={14} />
              </span>
              {summary && !move.produced.some((item) => item.title === summary) && (
                <span className="rv-subject">{summary}</span>
              )}
            </button>
            {move.produced.map((item) => (
              <button
                className="rv-output"
                key={item.key}
                aria-pressed={selectedItem === item.id}
                onClick={() => select(selectedItem === item.id ? undefined : { item: item.id })}
              >
                <small>{item.tone === 'suggested' ? 'Suggestion' : item.lane}</small>
                <span>{item.title}</span>
              </button>
            ))}
          </li>
        );
      })}
      {ghost && <li className="rv-upcoming"><strong>{ghost.title}</strong> · {ghost.detail}</li>}
    </ol>
  );
}
