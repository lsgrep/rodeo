import { useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bookmark,
  BookmarkCheck,
  Check,
  FileText,
  Layers2,
  LockKeyhole,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { Landscape, artTitle, answer, follow } from './Article';

export const directions = {
  first: {
    name: 'Welcome screen',
    title: 'Show a useful answer before asking people to write a prompt.',
    evidence: 'In a fresh account, the sample app opens with an empty chat. There’s no example to try.',
    proposal:
      'I made a short article you can use without connecting a page. You can try a follow-up immediately.',
    risk: 'We don’t know where people start. This change only helps if they see the welcome screen.',
    task: 'Build a first task using a built-in article.',
    verify: 'Complete the example before sign-in. Confirm people can skip it.',
    label: 'Try the example',
  },
  panel: {
    name: 'Browser extension',
    title: 'The reader already has a page open.',
    evidence:
      'The extension opens beside an article, but the reader still has to tell it what they’re looking at.',
    proposal:
      'I moved the first useful action next to the article. The reader chooses when to share the page.',
    risk: 'An open panel might get in the way of reading. We haven’t seen anyone use it yet.',
    task: 'Offer a summary in the extension panel.',
    verify: 'Confirm the panel waits for a click and supports restricted pages.',
    label: 'Summarize this page',
  },
  quiet: {
    name: 'On selection',
    title: 'Wait until the reader selects something.',
    evidence:
      'Opening the extension immediately takes space from the article. A selection already tells us what the reader cares about.',
    proposal:
      'I left the article alone and put one action on the selected paragraph. Try dismissing it, then select the sentence again.',
    risk: 'Someone who never selects text might never discover this. Keep a way in from the toolbar.',
    task: 'Add a dismissible action for selected text.',
    verify: 'Confirm that only the selection is shared. Test keyboard dismissal and toolbar access.',
    label: 'Explain selection',
  },
  revisit: {
    name: 'Save for later',
    title: 'Give the reader a way back before they leave.',
    evidence:
      'The sample session ends after a useful answer. A change on the home screen would only reach people who already returned.',
    proposal:
      'I added a way to save the answer beside its source. Save it, then reopen it from the article.',
    risk: 'Saving an answer is useful only if people want to return to it. We don’t have that evidence yet.',
    task: 'Keep a saved answer with its source and restore it on demand.',
    verify: 'Reopen a saved answer from the same page. Check that it stays private across accounts.',
    label: 'Save for later',
  },
  unsure: {
    name: 'Open question',
    title: 'Let’s follow one visit before changing the interface.',
    evidence:
      'The usage report is unavailable. The sample walkthrough tells us what’s possible, but it can’t tell us why someone left.',
    proposal:
      'I set the sketches aside. Here are two accounts of the same experience. Follow either clue or add a note of your own.',
    risk: 'Neither account tells us how common the problem is.',
    task: 'Ask a reader to walk through their last visit.',
    verify: 'Separate what the reader did from what we inferred.',
    label: '',
  },
};
export type Direction = keyof typeof directions;
export type Choice = {
  key: Direction;
  message: string;
  parent?: number;
  label?: string;
  kept: string[];
};
export const clue: Record<Direction, string> = {
  first: 'Let’s look at onboarding.',
  panel: 'Actually, people start in the extension.',
  quiet: 'Make it less intrusive.',
  revisit: 'They try it once and never return.',
  unsure: 'I don’t know yet.',
};
export const original = 'Overlay feels dead. I don’t know why.';
export const initial: Choice[] = [
  { message: original, key: 'first', kept: [] },
  { message: clue.panel, key: 'panel', parent: 0, kept: ['Keep the one-click example'] },
];
export const pick = (s: string): Direction | undefined => {
  const hits: Direction[] = [];
  if (/quiet|less intrusive|subtle|in the way|selection|highlight|distract/i.test(s)) hits.push('quiet');
  if (/extension|sidebar|chrome|browser|toolbar/i.test(s)) hits.push('panel');
  if (/retention|return|come back|left|save|again|disappear/i.test(s)) hits.push('revisit');
  if (/onboard|welcome|sign.up|first use/i.test(s)) hits.push('first');
  if (!hits.length && /no idea|not sure|unsure|don't know|don’t know|no data/i.test(s)) return 'unsure';
  return hits.length === 1 ? hits[0] : undefined;
};
type ViewProps = {
  choice: Choice;
  change: (key: Direction, message?: string) => void;
  pin: (text: string) => void;
  before: boolean;
};
export function Sketch({ choice, change, pin, before }: ViewProps) {
  const d = choice.key;
  const [stage, set] = useState<'start' | 'summary' | 'follow' | 'saved' | 'paste'>('start');
  const [open, show] = useState(d !== 'quiet' || before);
  const [selected, select] = useState(d === 'quiet' && !before);
  const [blocked, restrict] = useState(false);
  const [note, write] = useState('');
  const caption = choice.label || directions[d].label;
  const isSelection = d === 'quiet' && !before;
  if (d === 'unsure')
    return (
      <div className="rs-notes">
        <div className="rs-kicker">Two sample interviews</div>
        <h2>What happened the last time you opened Overlay?</h2>
        {(
          [
            [
              'panel',
              'I was halfway through a long article. I opened the extension and didn’t know what to type.',
              'Follow the first click',
            ],
            [
              'revisit',
              'The summary was useful. The next day I couldn’t find it again.',
              'Follow the return visit',
            ],
          ] as const
        ).map(([id, quote, cta]) => (
          <button key={id} onClick={() => change(id, '“' + quote + '”')}>
            <span>“{quote}”</span>
            <b>
              {cta}
              <ArrowRight />
            </b>
          </button>
        ))}
        <textarea
          value={note}
          onChange={(e) => write(e.target.value)}
          aria-label="Interview note"
          placeholder="Keep a different observation…"
          rows={2}
        />
        <button
          className="rs-btn"
          disabled={!note.trim()}
          onClick={() => {
            pin(note.trim());
            write('');
          }}
        >
          Keep with the brief
        </button>
      </div>
    );
  const isStart = stage === 'start';
  const ready = stage === 'summary' || stage === 'follow' || stage === 'saved';
  const article = d !== 'first';
  const begin = () => {
    show(true);
    set(blocked ? 'paste' : 'summary');
    select(false);
  };
  return (
    <div className="rs-try">
      <div
        className="rs-browser"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            show(false);
            select(false);
          }
        }}
      >
        <div className="rs-browser-row">
          <i />
          <i />
          <i />
          <span>
            <LockKeyhole />
            {article ? 'fieldnotes.example / cities' : 'overlay.example / welcome'}
          </span>
          <button
            aria-label={open ? 'Close Overlay' : 'Open Overlay'}
            onClick={() => {
              show(!open);
              select(false);
            }}
          >
            <Layers2 />
          </button>
        </div>
        <div className={'rs-pages ' + (article && open ? 'split' : '')}>
          {article && (
            <article>
              <div className="rs-publication">
                <b>Fieldnotes</b>
                <span>Issue 08</span>
              </div>
              <div className="rs-category">Cities &amp; climate</div>
              <h2>{artTitle}</h2>
              <Landscape />
              <div className="rs-paragraph">
                <span>A park can do more than give a neighborhood a place to play. </span>
                {isSelection ? (
                  <button
                    className="rs-select"
                    aria-pressed={selected}
                    onClick={() => {
                      select(!selected);
                      show(false);
                      set('start');
                    }}
                  >
                    On rainy days, the lawn becomes a temporary reservoir.
                  </button>
                ) : (
                  <span>On rainy days, the lawn becomes a temporary reservoir.</span>
                )}
                {selected && (
                  <div className="rs-selection">
                    <button onClick={begin}>
                      <Sparkles />
                      {caption}
                    </button>
                    <button aria-label="Dismiss selection" onClick={() => select(false)}>
                      <X />
                    </button>
                  </div>
                )}
              </div>
              {!open && (
                <button
                  className="rs-reopen"
                  onClick={() => {
                    show(true);
                    select(false);
                  }}
                >
                  <Layers2 />
                  {stage === 'saved' ? 'Reopen saved answer' : 'Open Overlay'}
                </button>
              )}
            </article>
          )}
          {open ? (
            <section className={'rs-extension ' + (article ? '' : 'welcome')}>
              <div className="rs-overlay-logo">
                <Layers2 />
                Overlay{' '}
                {article && (
                  <button aria-label="Hide panel" onClick={() => show(false)}>
                    <X />
                  </button>
                )}
              </div>
              {ready || (d === 'revisit' && !before) ? (
                <>
                  <div className="rs-name">
                    <FileText />
                    {artTitle}
                  </div>
                  <h3>
                    {isSelection
                      ? 'In plain English'
                      : stage === 'saved'
                        ? 'Saved answer'
                        : 'The short version'}
                  </h3>
                  <p>{isSelection || blocked ? follow : answer}</p>
                  {stage === 'follow' && (
                    <p className="rs-reply">
                      {isSelection || blocked
                        ? 'After the rain, the lawn drains and becomes a park again.'
                        : follow}
                    </p>
                  )}
                  {d === 'revisit' && !before ? (
                    <button
                      className="rs-darkbtn"
                      onClick={() => {
                        set('saved');
                        show(false);
                      }}
                    >
                      {stage === 'saved' ? <BookmarkCheck /> : <Bookmark />}
                      {stage === 'saved' ? 'Saved · Close' : caption}
                    </button>
                  ) : stage !== 'follow' ? (
                    <button className="rs-darkbtn" onClick={() => set('follow')}>
                      {isSelection || blocked ? 'What happens next?' : 'Give me an example'}
                      <ArrowRight />
                    </button>
                  ) : (
                    <button className="rs-darkbtn" onClick={() => set('start')}>
                      <RotateCcw />
                      Start over
                    </button>
                  )}
                </>
              ) : stage === 'paste' ? (
                <>
                  <h3>This tab is private</h3>
                  <p>Overlay can’t read this page. You can share one paragraph instead.</p>
                  <button className="rs-darkbtn" onClick={() => set('summary')}>
                    Use sample text <ArrowRight />
                  </button>
                </>
              ) : before ? (
                <>
                  <h3>How can I help?</h3>
                  <div className="rs-blank">Ask anything…</div>
                  <button className="rs-darkbtn" onClick={begin}>
                    Attach an article <ArrowUp />
                  </button>
                </>
              ) : (
                <>
                  {!article && <Landscape />}
                  <h3>
                    {!article
                      ? 'Start with an example'
                      : isSelection
                        ? 'Select a sentence'
                        : 'Read this page with me'}
                  </h3>
                  <p>
                    {isSelection
                      ? 'Highlight a passage in the article to see its explanation.'
                      : !article
                        ? 'Use a sample article to try your first summary.'
                        : 'Get the main idea, then ask a follow-up.'}
                  </p>
                  <div className="rs-name">
                    <FileText />
                    {artTitle}
                  </div>
                  <button
                    className="rs-darkbtn"
                    onClick={
                      isSelection
                        ? () => {
                            show(false);
                            select(true);
                          }
                        : begin
                    }
                  >
                    <Sparkles />
                    {caption}
                  </button>
                  <small>
                    {article ? 'Nothing is shared until you click.' : 'No account required.'}
                  </small>
                </>
              )}
            </section>
          ) : (
            !article && (
              <button className="rs-reopen" onClick={() => show(true)}>
                Reopen Overlay
              </button>
            )
          )}
        </div>
      </div>
      <div className="rs-caption">
        <span>
          {isSelection
            ? 'Try the highlighted sentence or dismiss it.'
            : d === 'revisit' && !before
              ? 'Save the answer, then reopen it.'
              : 'Click inside the preview to try it.'}
        </span>
        {d === 'panel' && (
          <button
            aria-pressed={blocked}
            onClick={() => {
              restrict(!blocked);
              set('start');
              show(true);
            }}
          >
            {blocked ? <Check /> : <LockKeyhole />}Restricted tab
          </button>
        )}
      </div>
    </div>
  );
}
