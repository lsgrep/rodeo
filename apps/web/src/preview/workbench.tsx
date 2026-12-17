import { useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownRight,
  FileText,
  GitBranch,
  History,
  Layers,
  Lightbulb,
  LockKeyhole,
  Moon,
  MousePointer2,
  Orbit,
  PanelRight,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Sun,
  Undo2,
} from 'lucide-react';
import { Landscape, artTitle, answer, follow } from './Article';
import './preview.css';
import './workbench.css';

const routes = {
  first: {
    label: 'First visit',
    clue: 'It’s the first visit.',
    title: 'Give people a useful first move.',
    observation:
      'The sample build opens on an empty prompt. Getting a useful answer requires finding a page and knowing what to ask.',
    guess: 'Someone who came to try Overlay may leave before seeing what it does.',
    build:
      'A built-in article with one useful question. Try it without an account, a setup step or access to your tabs.',
    file: 'welcome/FirstTask.tsx',
    test: 'Open in a clean profile. Confirm that the example works before sign-in and can be skipped.',
    limit: 'This won’t explain why existing users stopped returning.',
    question: 'What did you think would happen when the empty prompt appeared?',
    evidence: 'Fresh install → empty composer → no suggested document. The sample walkthrough ends here.',
    action: 'Try a sample article',
    current: 'Ask anything',
    draft: 'See what Overlay can do',
    source: 'First-run walkthrough',
    artifact: 'First visit',
    note: 'No need to connect a page.',
  },
  extension: {
    label: 'Browser extension',
    clue: 'People start in the extension.',
    title: 'Start with the page they’re reading.',
    observation:
      'The sample extension sees the active page title. It still asks the reader to describe what they want from a blank input.',
    guess: 'A reader may expect the extension to understand the page immediately.',
    build:
      'Offer to summarize this page. Show which page is selected and wait for a click before reading its contents.',
    file: 'extension/ActivePage.tsx',
    test: 'Verify that opening the panel reads no page body. Test the summary action on a restricted page and keep a paste fallback.',
    limit: 'A quick summary might still be a one-time use.',
    question: 'When you opened the extension, what did you expect it to know about this page?',
    evidence:
      'Panel opened → active tab title available → composer empty. The sample extension has not requested page content.',
    action: 'Summarize this page',
    current: 'Ask anything',
    draft: 'Working with this page',
    source: 'Extension walkthrough',
    artifact: 'In-page assistant',
    note: 'Only this tab, after you click.',
  },
  return: {
    label: 'Returning users',
    clue: 'They try it once, then disappear.',
    title: 'Make yesterday’s work easy to resume.',
    observation:
      'In the sample build, a returning reader lands in a fresh chat. The useful answer they saved is two menus away.',
    guess: 'The second visit may feel like starting from scratch.',
    build:
      'Put the last saved answer beside its source. Let the reader continue with the next question or start fresh.',
    file: 'home/ResumeWork.tsx',
    test: 'Reopen a saved thread. Check that the original source returns and that signing out clears the preview.',
    limit:
      'This only helps someone who comes back at least once. We still need to learn why others never return.',
    question: 'What happened the next time you needed the answer you saved?',
    evidence:
      'Return visit → new chat → Library → Saved → previous conversation. The example account has one saved thread.',
    action: 'Continue reading',
    current: 'New conversation',
    draft: 'Pick up where you left off',
    source: 'Return visit walkthrough',
    artifact: 'Return visit',
    note: 'Only visible to this account.',
  },
  unsure: {
    label: 'Open question',
    clue: 'I don’t know yet.',
    title: 'Find where the last useful session ended.',
    observation:
      'We have a walkthrough and a few possible explanations. The traffic report is unavailable. There’s no evidence yet that onboarding is the problem.',
    guess: 'One concrete account of a visit could change what we choose to build.',
    build:
      'A short interview you can run without analytics. Keep the prototype around as a prompt, and hold off on shipping it.',
    file: 'research/last-visit.md',
    test: 'Record one observed action, one direct quote and one alternative explanation. Leave any unanswered questions open.',
    limit: 'One conversation can expose a failure. It cannot tell us how common that failure is.',
    question: 'Think of the last time you opened Overlay. What were you trying to get done?',
    evidence:
      'The sample analytics connection returned access denied. The last useful action and the entry point are both unknown.',
    action: '',
    current: '',
    draft: 'Last visit',
    source: 'Missing usage history',
    artifact: 'Interview notes',
    note: '',
  },
};
type Route = keyof typeof routes;
const clues: Route[] = ['extension', 'return', 'unsure', 'first'];
type Turn = { key: Route; text: string; parent?: number; label?: string };
const opening = 'Overlay feels dead. I don’t know why.';
const initial: Turn = { key: 'first', text: opening };
function Paper() {
  return (
    <div className="paper">
      <div className="periodical">
        <BookOpen />
        Field Notes <span>Urban design</span>
      </div>
      <Landscape />
      <h3>{artTitle}</h3>
      <p>
        A park can do more than give a neighborhood a place to play. On a rainy afternoon, its lawn can hold
        water that would otherwise flood a street.
      </p>
    </div>
  );
}
function TryIt({ route, edit, custom }: { route: Route; edit: (value: string) => void; custom: string }) {
  const [current, show] = useState(false);
  const [step, act] = useState(0);
  const [editing, pencil] = useState(false);
  const [blocked, restrict] = useState(false);
  const spec = routes[route];
  const isExtension = route === 'extension',
    isReturn = route === 'return';
  const restart = () => {
    act(0);
    pencil(false);
  };
  function frame(value: boolean) {
    show(value);
    restart();
  }
  const action = custom || spec.action;
  return (
    <>
      <div className="testbar">
        <div className="switch">
          <button aria-pressed={current} onClick={() => frame(true)}>
            Current
          </button>
          <button aria-pressed={!current} onClick={() => frame(false)}>
            Sketch
          </button>
        </div>
        <button
          className="icon"
          title="Restart walkthrough"
          aria-label="Restart walkthrough"
          onClick={restart}
        >
          <RotateCcw />
        </button>
      </div>
      <div className={'surface ' + (isExtension ? 'ext' : '')}>
        <div className="miniWindow">
          <div className="chromeBar">
            <i />
            <i />
            <i />
            <span>
              <LockKeyhole />
              {isExtension ? 'fieldnotes.example/cities' : 'overlay.example'}
            </span>
            <PanelRight />
          </div>
          <div className="miniBody">
            {isExtension && <Paper />}
            <div className="overlay">
              <div className="olHead">
                <Layers /> Overlay{' '}
                <span>{isExtension ? 'Extension' : isReturn ? 'Welcome back' : 'Workspace'}</span>
              </div>
              <div className="scene" key={step + String(current)}>
                {step === 0 ? (
                  <>
                    <h3>{current ? spec.current : spec.draft}</h3>
                    {current ? (
                      <>
                        <div className="emptyInput">
                          Ask Overlay… <ArrowUp />
                        </div>
                        <button className="quiet" onClick={() => act(4)}>
                          {isReturn ? 'Library' : 'Attach context'}
                          <ChevronRight />
                        </button>
                      </>
                    ) : (
                      <>
                        {!isExtension && !isReturn ? (
                          <Paper />
                        ) : (
                          <div className="sourceRow">
                            <FileText />
                            <div>
                              <b>{artTitle}</b>
                              <span>{isReturn ? 'Saved yesterday · 1 answer' : 'fieldnotes.example'}</span>
                            </div>
                          </div>
                        )}
                        {editing ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              pencil(false);
                            }}
                          >
                            <input
                              aria-label="Action label"
                              autoFocus
                              maxLength={38}
                              defaultValue={action}
                              onChange={(e) => edit(e.target.value)}
                            />
                            <button aria-label="Use label">
                              <Check />
                            </button>
                          </form>
                        ) : (
                          <div className="doRow">
                            <button className="perform" onClick={() => act(isExtension && blocked ? 5 : 1)}>
                              {action}
                              <ArrowRight />
                            </button>
                            <button
                              aria-label="Edit button text"
                              title="Edit button text"
                              onClick={() => pencil(true)}
                            >
                              <Pencil />
                            </button>
                          </div>
                        )}
                        <small>{spec.note}</small>
                      </>
                    )}
                  </>
                ) : step === 4 || step === 5 ? (
                  <>
                    <h3>
                      {step === 5 ? 'This page is restricted' : isReturn ? 'Library' : 'Choose a source'}
                    </h3>
                    <p>
                      {step === 5
                        ? 'Overlay can’t read this tab. You can still use an excerpt.'
                        : isReturn
                          ? 'Choose a saved conversation to reopen it.'
                          : 'Choose a page before asking a question.'}
                    </p>
                    <button className="perform" onClick={() => act(1)}>
                      {step === 5
                        ? 'Use a sample excerpt'
                        : isReturn
                          ? 'Saved · ' + artTitle
                          : 'Attach sample article'}
                      <ArrowRight />
                    </button>
                  </>
                ) : (
                  <>
                    <span className="sourceRow">
                      <FileText />
                      {artTitle}
                    </span>
                    <h3>{isReturn ? 'Your saved answer' : 'In a nutshell'}</h3>
                    <p>{answer}</p>
                    {step === 1 ? (
                      <button className="perform" onClick={() => act(2)}>
                        Show me an example <ArrowRight />
                      </button>
                    ) : (
                      <>
                        <div className="answer">{follow}</div>
                        <button className="quiet" onClick={restart}>
                          <RotateCcw />
                          Start again
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="testbar bottom">
        <span>
          <MousePointer2 />
          {current ? 'Follow the existing path' : 'Try the action or edit its label'}
        </span>
        {isExtension && (
          <button
            aria-pressed={blocked}
            onClick={() => {
              restrict(!blocked);
              restart();
            }}
          >
            {blocked ? <Check /> : <Plus />}Restricted page
          </button>
        )}
      </div>
    </>
  );
}
function copyText(text: string, setCopied: (v: boolean) => void) {
  navigator.clipboard
    ?.writeText(text)
    .then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    })
    .catch(() => setCopied(false));
}
function Workbench() {
  const [light, theme] = useState(false);
  const [path, store] = useState<Turn[]>([initial]);
  const [pos, seek] = useState(0);
  const [tab, view] = useState('Try it');
  const [text, write] = useState('');
  const [clarify, ask] = useState(false);

  const [note, record] = useState('');
  const [copied, done] = useState(false);
  const [timeline, history] = useState(false);
  const [source, inspect] = useState(false);
  const [kept, pin] = useState(false);
  const [pinned, saveLabel] = useState('');
  const turn = path[pos],
    key = turn.key,
    spec = routes[key],
    unsure = key === 'unsure';
  const prev = turn.parent === undefined ? undefined : path[turn.parent];
  const top = useRef<HTMLDivElement>(null);
  function go(n: number) {
    seek(n);
    write('');
    ask(false);
    view('Try it');
    history(false);
    inspect(false);
    done(false);
    top.current?.scrollTo(0, 0);
  }
  function shift(target: Route, input = text) {
    const next = {
      key: target,
      text: input.trim() || routes[target].clue,
      parent: pos,
      label: target === key ? turn.label : undefined,
    };
    store([...path, next]);
    go(path.length);
  }
  function reply(input: string) {
    const t = input.trim();
    if (!t) return;
    const matches: Route[] = [];
    if (/extension|browser|chrome|sidebar|active tab/i.test(t)) matches.push('extension');
    if (/come back|return|retention|again|disappear|second|resume|forget|repeat/i.test(t))
      matches.push('return');
    if (/first|new user|onboard|welcome|sign.?up|initial/i.test(t)) matches.push('first');
    if (/not sure|don.t know|no idea|unclear|no data|unknown/i.test(t)) matches.push('unsure');
    if (matches.length === 1 && !/\b(?:not|isn't|aren't|never)\b/i.test(t)) shift(matches[0], t);
    else {
      write(t);
      ask(true);
    }
  }
  const change =
    prev && prev.key !== key
      ? unsure
        ? 'Paused the UI change. The earlier sketch is still available.'
        : prev.key === 'unsure'
          ? 'Kept your notes and reopened a specific path.'
          : 'Set aside “' + routes[prev.key].artifact + '”. Kept the sample article and the follow-up task.'
      : '';
  const brief = [
    opening,
    ...(pos > 0 ? ['Latest clue · ' + turn.text] : []),
    ...(change ? ['Revision · ' + change] : []),
    ...(note ? ['Interview note · ' + note] : []),
    'Evidence · ' + spec.observation,
    'Assumption · ' + spec.guess,
    'Next step · ' + spec.build,
    ...(!unsure ? ['Action · ' + (turn.label || spec.action)] : []),
    'Check · ' + spec.test,
    'Still open · ' + spec.limit,
    ...(kept ? ['Keep · ' + pinned] : []),
  ].join('\n\n');
  function reset() {
    store([initial]);
    go(0);

    record('');
    pin(false);
    saveLabel('');
  }
  const agents = [
    ['Claude', 'Followed the user’s path', spec.evidence],
    [
      'Codex',
      unsure ? 'Prepared a short interview' : 'Built a reversible sketch',
      spec.file + ' · ' + spec.test,
    ],
    ['Reviewer', 'Challenged the explanation', spec.limit + ' The available usage report is missing.'],
  ];
  return (
    <div className={'app work ' + (light ? 'light' : '')} ref={top}>
      <div className="bar">
        <div className="brand">
          <i />
          Rodeo
        </div>
        <span className="slash">/</span>
        <div className="project">
          <Layers />
          Overlay
        </div>
        <span className="flag">Interactive mock</span>
        <div className="spacer" />
        <a href="/preview.html" className="older">
          Earlier mock <ArrowUpRight />
        </a>
        <button onClick={reset} title="Reset scenario" aria-label="Reset scenario">
          <RotateCcw />
        </button>
        <button aria-label="Change theme" onClick={() => theme(!light)}>
          {light ? <Moon /> : <Sun />}
        </button>
      </div>
      <div className="studio">
        <div className="story">
          <div className="spread">
            <span className="cap">Your request</span>
            <button className="trail" aria-expanded={timeline} onClick={() => history(!timeline)}>
              <History />
              Version {pos + 1}
              <ChevronDown />
            </button>
          </div>
          {timeline && (
            <div className="past">
              {path.map((v, i) => (
                <button key={i} aria-pressed={pos === i} onClick={() => go(i)}>
                  v{i + 1} · {v.text}
                </button>
              ))}
            </div>
          )}
          <h1>{opening}</h1>
          {pos > 0 && (
            <div className="clue">
              <CornerDownRight />
              <b>{turn.text}</b>
              <button aria-label="Undo last clue" onClick={() => go(turn.parent ?? 0)}>
                <Undo2 />
              </button>
            </div>
          )}
          <div className="narrative" key={pos}>
            <div className="byline">
              <Orbit />
              Rodeo
              <span /> <small>{unsure ? 'Investigation' : 'Working theory'}</small>
            </div>
            <h2>{spec.title}</h2>
            {change && (
              <div className="shift">
                <GitBranch />
                {change}
              </div>
            )}
            <p>{spec.observation}</p>
            <button className="cite" aria-expanded={source} onClick={() => inspect(!source)}>
              <FileText />
              {spec.source}
              <ChevronDown />
            </button>
            {source && <p className="receipt">{spec.evidence} Sample evidence only.</p>}
            <p>
              {spec.guess} {!unsure && <span>I can’t tell how common this is without usage data.</span>}
            </p>
            <div className="proposal">
              <Lightbulb />
              <div>
                <b>{unsure ? 'What we can do now' : 'What I made'}</b>
                <p>{spec.build}</p>
              </div>
            </div>
            {!unsure && <p className="caveat">{spec.limit}</p>}
            <div className="workers">
              <button onClick={() => view('Agent work')}>
                <span>✳</span>
                <span>◇</span>
                <span>△</span>See agent work <ArrowRight />
              </button>
            </div>
          </div>
        </div>
        <section className="artifact">
          <div className="toolhead">
            {['Try it', 'Agent work', 'Handoff'].map((v) => (
              <button aria-pressed={tab === v} key={v} onClick={() => view(v)}>
                {v === 'Try it' ? (unsure ? 'Interview' : 'Try it') : v}
              </button>
            ))}
            <span className="spacer" />
            <small>
              v{pos + 1} · {spec.artifact}
            </small>
          </div>
          <div className="sheet">
            {tab === 'Try it' ? (
              unsure ? (
                <div className="interview">
                  <span className="cap">A conversation starter</span>
                  <h2>Ask about the last visit.</h2>
                  {[
                    spec.question,
                    'Can you show me what you did next?',
                    'Where did you go when you closed it?',
                  ].map((q, i) => (
                    <div key={i}>
                      <code>0{i + 1}</code>
                      {q}
                    </div>
                  ))}
                  <textarea
                    aria-label="Interview note"
                    rows={3}
                    value={note}
                    placeholder="Add an observation, or try the sample quote below…"
                    onChange={(e) => record(e.target.value)}
                  />
                  <div className="row">
                    <button
                      className="btn"
                      onClick={() =>
                        record(
                          '“I opened the browser extension, but I didn’t know it could see the article.”'
                        )
                      }
                    >
                      Use sample quote
                    </button>
                    <button className="primary" disabled={!note.trim()} onClick={() => reply(note)}>
                      Follow this clue <ArrowRight />
                    </button>
                  </div>
                </div>
              ) : (
                <TryIt
                  key={pos}
                  route={key}
                  custom={turn.label || ''}
                  edit={(v) => store(path.map((item, i) => (i === pos ? { ...item, label: v } : item)))}
                />
              )
            ) : tab === 'Agent work' ? (
              <div className="worklog">
                <span className="cap">Simulated activity · {spec.label}</span>
                <h2>How this came together</h2>
                {agents.map(([name, title, body]) => (
                  <div key={name}>
                    <span>{name}</span>
                    <b>{title}</b>
                    <p>{body}</p>
                  </div>
                ))}
                <button className="btn" onClick={() => view('Handoff')}>
                  Read the handoff <ArrowRight />
                </button>
              </div>
            ) : (
              <div className="handoff">
                <div className="spread">
                  <h2>Draft for the next agent</h2>
                  <button className="btn" onClick={() => copyText(brief, done)}>
                    {copied ? <Check /> : <Copy />}
                    {copied ? 'Copied' : 'Copy brief'}
                  </button>
                </div>
                <p>{brief}</p>
              </div>
            )}
          </div>
          <div className="under">
            <span>
              <LockKeyhole />
              Simulation only · No live data
            </span>
            <button
              aria-pressed={kept}
              onClick={() => {
                pin(!kept);
                saveLabel(
                  unsure
                    ? 'Ask about the last visit before changing the interface.'
                    : 'Use a concrete example before asking for a prompt.'
                );
              }}
            >
              <Pin />
              {kept ? 'Principle pinned' : 'Pin principle'}
            </button>
          </div>
          {kept && (
            <div className="retained">
              <Pin />
              <input
                aria-label="Pinned principle"
                value={pinned}
                placeholder="What should the next version preserve?"
                onChange={(e) => saveLabel(e.target.value)}
                maxLength={160}
              />
              <Pencil />
            </div>
          )}
        </section>
        <section className="steer">
          <div className="spread">
            <b>{clarify ? 'Which path should the mock explore?' : 'Change the direction'}</b>
            {pos > 0 && (
              <button onClick={() => go(turn.parent ?? 0)}>
                <ChevronLeft />
                Back
              </button>
            )}
          </div>
          <div className="options">
            {clues
              .filter((r) => clarify || r !== key)
              .map((r) => (
                <button key={r} onClick={() => shift(r, clarify ? text : '')}>
                  {routes[r].clue}
                </button>
              ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              reply(text);
            }}
          >
            <input
              aria-label="Add a clue"
              value={text}
              onChange={(e) => {
                write(e.target.value);
                ask(false);
              }}
              placeholder="Add a clue or correct an assumption…"
            />
            <button aria-label="Follow clue" disabled={!text.trim()}>
              <ArrowUp />
            </button>
          </form>
          <small>Scripted preview · Try “They don’t come back”</small>
        </section>
      </div>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Workbench />);
