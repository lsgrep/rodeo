import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileText,
  GitBranch,
  History,
  Layers2,
  Lightbulb,
  Maximize2,
  MessageSquare,
  Minimize2,
  Moon,
  Orbit,
  PencilLine,
  Pin,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sun,
  Undo2,
  Users,
  X,
} from 'lucide-react';
import {
  Sketch,
  initial,
  original,
  clue,
  directions,
  pick,
  type Choice,
  type Direction,
} from './sketch';
import './studio-prototype.css';
import MemoryCase from './MemoryCase';

type Pane = 'Preview' | 'Changes' | 'Team' | 'Plan';
type Popup =
  | 'Versions'
  | 'Start from a hunch'
  | 'Keep for later'
  | 'Edit the action'
  | 'Reset preview'
  | 'Review the direction';
const suggestions: Record<Direction, Direction[]> = {
  first: ['panel', 'revisit', 'unsure'],
  panel: ['quiet', 'revisit', 'unsure'],
  quiet: ['panel', 'revisit', 'unsure'],
  revisit: ['first', 'panel', 'unsure'],
  unsure: ['first', 'panel', 'revisit'],
};
function Dialog({ name, close, children }: { name: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    ref.current?.querySelector('textarea')?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={name}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="rs-modal">
        <div className="rs-line">
          <h2>{name}</h2>
          <button className="rs-icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function Team({ choice }: { choice: Choice }) {
  const d = directions[choice.key];
  return (
    <div className="rs-reading">
      <div className="rs-kicker">Simulated activity</div>
      <h2>How the team got here</h2>
      {[
        ['Claude', 'Reconstructed the visit', d.evidence, 'Sample walkthrough'],
        ['Codex', 'Looked for a smaller change', d.proposal, 'Design sketch'],
        ['Antigravity', 'Challenged the premise', d.risk, 'Independent review'],
        ['Rodeo', 'Suggested a next step', d.verify, 'Next step'],
      ].map(([who, what, detail, role], i) => (
        <div className="rs-task" key={who}>
          <div className={'rs-agent face' + i}>{['✳', '◈', '△', 'R'][i]}</div>
          <div>
            <div className="rs-line">
              <strong>{who}</strong>
              <small>{role}</small>
            </div>
            <b>{what}</b>
            <p>{detail}</p>
          </div>
        </div>
      ))}
      <div className="rs-note">
        <ShieldCheck />
        Usage history is missing. None of these sketches establish why people leave.
      </div>
    </div>
  );
}

function Studio() {
  const [choices, store] = useState(initial);
  const [index, select] = useState(1);
  const [view, tab] = useState<Pane>('Preview');
  const [before, showBefore] = useState(false);
  const [light, theme] = useState(false);
  const [large, expand] = useState(false);
  const [prompt, write] = useState('');
  const [choose, clarify] = useState(false);
  const [popup, open] = useState<Popup>();
  const [draft, edit] = useState('');
  const [approved, mark] = useState<number[]>([]);
  const [round, reset] = useState(0);
  const [owners, assign] = useState<Record<number, string>>({});
  const assignee = owners[index] ?? 'Codex';
  const [planStep, inspect] = useState(0);
  const rail = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const choice = choices[index],
    spec = directions[choice.key];
  let root = choice;
  while (root.parent !== undefined) root = choices[root.parent];
  const parent = choice.parent === undefined ? undefined : choices[choice.parent];
  const previous = parent ? directions[parent.key] : undefined;
  const isNote = choice.key === 'unsure';
  const pinned = choice.kept;
  const isApproved = approved.includes(index);
  const branch = (i: number) => {
    select(i);
    tab('Preview');
    showBefore(false);
    open(undefined);
    clarify(false);
    write('');
    expand(false);
    inspect(0);
    rail.current?.scrollTo(0, 0);
    if (window.matchMedia?.('(max-width: 870px)').matches)
      rail.current?.scrollIntoView({ block: 'start' });
  };
  const next = (entry: Choice) => {
    store([...choices, { ...entry, parent: index }]);
    branch(choices.length);
  };
  function change(key: Direction, message = clue[key]) {
    next({ key, message, kept: pinned, label: choice.key === key ? choice.label : undefined });
  }
  function pin(text: string) {
    const exists = pinned.includes(text);
    next({
      ...choice,
      kept: exists ? pinned.filter((t) => t !== text) : [...pinned, text],
      message: (exists ? 'Remove this constraint · ' : 'Keep · ') + text,
    });
  }
  function ask(name: Popup, value = '') {
    edit(value);
    open(name);
  }
  function send() {
    const input = prompt.trim();
    if (!input) return;
    const route = pick(input);
    if (route) change(route, input);
    else clarify(true);
  }
  useEffect(() => {
    canvas.current?.scrollTo(0, 0);
  }, [view, index]);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !popup) expand(false);
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [popup]);
  const team = (
    <span aria-hidden="true" className="rs-faces">
      <i className="face0">✳</i>
      <i className="face1">◈</i>
      <i className="face2">△</i>
    </span>
  );
  const kept = pinned.length
    ? pinned.join(' · ')
    : 'The original request and earlier sketches stay in version history.';
  const dropped =
    previous && previous !== spec
      ? previous.name + ' stays in v' + (choice.parent! + 1) + '.'
      : parent
        ? 'The earlier draft is still available.'
        : 'Nothing yet. This is the first draft.';
  const tasks = [
    [isNote ? 'Prepare a conversation' : 'Define the interaction', 'Claude', spec.task],
    [
      isNote ? 'Capture observations' : 'Create the draft',
      assignee,
      isNote
        ? 'Separate the user’s own words from our interpretation.'
        : (choice.label ? 'Use “' + choice.label + '” as the main action. ' : '') + spec.proposal,
    ],
    ['Review the result', 'Antigravity', spec.verify],
    ['Owner decision', 'You', 'Inspect the result and decide whether to iterate or stop. ' + spec.risk],
  ];
  const changes = (
    <div className="rs-reading">
      <div className="rs-kicker">
        {parent ? 'v' + (choice.parent! + 1) + ' → v' + (index + 1) : 'Original direction'}
      </div>
      <h2>{parent ? 'What changed and why' : 'What we know so far'}</h2>
      {[
        ['Your input', choice.message],
        ['Carried forward', kept],
        ['Set aside', dropped],
        ['New direction', spec.proposal + (choice.label ? ' Use “' + choice.label + '”.' : '')],
        ['Still uncertain', spec.risk],
      ].map(([title, text]) => (
        <div key={title} className="rs-fact">
          <b>{title}</b>
          <p>{text}</p>
        </div>
      ))}
      {parent && (
        <button className="rs-btn" onClick={() => branch(choice.parent!)}>
          <Undo2 />
          Revisit v{choice.parent! + 1}
        </button>
      )}
    </div>
  );
  const plan = (
    <div className="rs-reading">
      <div className="rs-kicker">Draft handoff · v{index + 1}</div>
      <h2>{isNote ? 'Investigate the last visit' : spec.name}</h2>
      <p>{spec.task}</p>
      {pinned.map((t) => (
        <div key={t} className="rs-note">
          <Pin />
          {t}
        </div>
      ))}
      <div className="rs-plan-heading">
        <b>Proposed team</b>
        <small>4 steps</small>
      </div>
      {tasks.map(([name, owner, detail], i) => (
        <div className="rs-step" key={name}>
          <button aria-expanded={planStep === i} onClick={() => inspect(planStep === i ? -1 : i)}>
            <code>0{i + 1}</code>
            <strong>{name}</strong>
            <small>{owner}</small>
            <ChevronDown />
          </button>
          {planStep === i && (
            <div>
              <p>{detail}</p>
              {i === 1 && !isApproved && (
                <div className="rs-toggle">
                  {['Codex', 'Claude'].map((n) => (
                    <button
                      aria-pressed={n === assignee}
                      key={n}
                      onClick={() => assign({ ...owners, [index]: n })}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
      <p className="rs-limitation">
        For design review only. No tasks will run, no files will change and nothing will ship.
      </p>
    </div>
  );
  return (
    <div className={'rs ' + (light ? 'rs-light ' : '') + (large ? 'rs-focus' : '')}>
      <header className="rs-head">
        <span className="rs-logo">
          <i />
          Rodeo
        </span>
        <span className="rs-divider" />
        <span className="rs-crumb">
          <Layers2 />
          Overlay <ChevronRight />
        </span>
        <b>First impressions</b>
        <span className="rs-flag">UI preview</span>
        <span className="rs-grow" />
        <a className="rs-case" href="/studio.html?case=memory">
          Memory case ↗
        </a>
        <button
          className="rs-btn rs-start"
          aria-label="New brief"
          onClick={() => ask('Start from a hunch', original)}
        >
          <Plus />
          <span>New brief</span>
        </button>
        <button
          className="rs-icon"
          title="Restart sample"
          aria-label="Restart sample"
          onClick={() => ask('Reset preview')}
        >
          <RotateCcw />
        </button>
        <button
          className="rs-icon"
          title="Change theme"
          aria-label="Change theme"
          onClick={() => theme(!light)}
        >
          {light ? <Moon /> : <Sun />}
        </button>
      </header>
      <div className="rs-layout">
        <section className="rs-rail">
          <div className="rs-line rs-threadhead">
            <span>
              <MessageSquare />
              Conversation
            </span>
            <button onClick={() => ask('Versions')}>
              <GitBranch />v{index + 1}
              <ChevronDown />
            </button>
          </div>
          <div className="rs-chat" ref={rail}>
            <div className="rs-question">{root.message}</div>
            <button className="rs-team-summary" onClick={() => tab('Team')}>
              {team}
              <span>3 agents explored this</span>
              <ChevronRight />
            </button>
            {parent && (
              <>
                <button className="rs-previous" onClick={() => branch(choice.parent!)}>
                  <span>
                    <FileText />v{choice.parent! + 1}
                  </span>
                  {previous?.name}
                  <ChevronRight />
                </button>
                <div className="rs-question">{choice.message}</div>
              </>
            )}
            <div className="rs-turn" key={index} aria-live="polite">
              <div className="rs-by">
                <Orbit />
                Rodeo <small>{isNote ? 'Investigating' : 'Working theory'}</small>
              </div>
              <h1>{spec.title}</h1>
              <p>{spec.proposal}</p>
              {parent && parent.key !== choice.key && (
                <button className="rs-delta" onClick={() => tab('Changes')}>
                  <GitBranch />
                  {isNote ? 'Paused the sketch' : previous?.name + ' → ' + spec.name}
                  <ArrowRight />
                </button>
              )}
              <div className="rs-challenge">
                <Lightbulb />
                <p>{spec.risk}</p>
              </div>
            </div>
          </div>
          <div className="rs-input">
            <div className="rs-suggestions">
              {choose && <b>Which direction fits your note?</b>}
              {(choose ? (Object.keys(directions) as Direction[]) : suggestions[choice.key]).map((k) => (
                <button key={k} onClick={() => change(k, choose ? prompt : clue[k])}>
                  {choose ? directions[k].name : clue[k]}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <textarea
                aria-label="Steer the sketch"
                placeholder="Correct an assumption, or add a clue…"
                rows={2}
                value={prompt}
                onChange={(e) => {
                  write(e.target.value);
                  clarify(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <div className="rs-line">
                <button type="button" onClick={() => ask('Keep for later', prompt)}>
                  <Pin />
                  Pin a requirement
                </button>
                <button
                  type="submit"
                  className="rs-send"
                  aria-label="Send clue"
                  disabled={!prompt.trim()}
                >
                  <ArrowUp />
                </button>
              </div>
            </form>
            <small>Scripted examples · No live agents</small>
          </div>
        </section>
        <section className="rs-canvas">
          <div className="rs-top">
            {(['Preview', 'Changes', 'Team', 'Plan'] as const).map((v, i) => {
              const Icon = [Layers2, GitBranch, Users, ClipboardList][i];
              return (
                <button key={v} aria-pressed={view === v} onClick={() => tab(v)}>
                  <Icon />
                  {v}
                </button>
              );
            })}
            <span className="rs-grow" />
            <button
              className="rs-icon"
              aria-label={large ? 'Exit focus' : 'Focus workspace'}
              onClick={() => expand(!large)}
            >
              {large ? <Minimize2 /> : <Maximize2 />}
            </button>
          </div>
          <div className="rs-scroll" ref={canvas}>
            {view === 'Preview' ? (
              <div className="rs-design">
                <div className="rs-previewline">
                  <button onClick={() => ask('Versions')}>
                    <History />v{index + 1} · {spec.name}
                    <ChevronDown />
                  </button>
                  {!isNote && (
                    <div className="rs-toggle">
                      {['Before', 'Proposed'].map((l, i) => (
                        <button
                          key={l}
                          aria-pressed={before === (i === 0)}
                          onClick={() => showBefore(!i)}
                        >
                          {l}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="rs-board">
                  <Sketch
                    key={index + '-' + round + '-' + before}
                    before={before}
                    choice={choice}
                    change={change}
                    pin={pin}
                  />
                </div>
                <div className="rs-modify">
                  <button onClick={() => reset(round + 1)} aria-label="Replay sketch">
                    <RotateCcw />
                    Replay
                  </button>
                  {!isNote && !before && (
                    <button onClick={() => ask('Edit the action', choice.label || spec.label)}>
                      <PencilLine />
                      Edit action
                    </button>
                  )}
                  <button onClick={() => ask('Keep for later')}>
                    <Pin />
                    {pinned.length ? pinned.length + ' pinned' : 'Keep something'}
                  </button>
                </div>
              </div>
            ) : view === 'Changes' ? (
              changes
            ) : view === 'Team' ? (
              <Team choice={choice} />
            ) : (
              plan
            )}
          </div>
          <div className="rs-foot">
            <div>
              <GitBranch />
              <span>
                {isApproved ? 'Direction approved' : isNote ? 'Open question' : 'Exploring'}
                <small>
                  {isApproved
                    ? 'Preview only · No work started'
                    : 'v' + (index + 1) + ' of ' + choices.length + ' · Local sketch'}
                </small>
              </span>
            </div>
            {view === 'Plan' ? (
              isApproved ? (
                <button className="rs-btn" onClick={() => tab('Preview')}>
                  Back to sketch
                </button>
              ) : (
                <button className="rs-primary" onClick={() => ask('Review the direction')}>
                  Review direction <ArrowRight />
                </button>
              )
            ) : (
              <button className="rs-primary" onClick={() => tab('Plan')}>
                Review plan <ArrowRight />
              </button>
            )}
          </div>
        </section>
      </div>
      {popup && (
        <Dialog key={popup} name={popup} close={() => open(undefined)}>
          {popup === 'Versions' ? (
            <div className="rs-versions">
              {choices
                .map((c, i) => (
                  <button key={i} aria-pressed={i === index} onClick={() => branch(i)}>
                    <code>v{i + 1}</code>
                    <span>
                      <b>{directions[c.key].name}</b>
                      <small>{c.message}</small>
                    </span>
                    {i === index ? <Check /> : <ChevronRight />}
                  </button>
                ))
                .reverse()}
            </div>
          ) : popup === 'Review the direction' ? (
            <>
              <p>{spec.task}</p>
              <div className="rs-note">
                <ShieldCheck />
                This marks v{index + 1} as your preferred direction in the preview. Nothing will be built
                or deployed.
              </div>
              <button
                className="rs-primary"
                onClick={() => {
                  mark([...approved, index]);
                  open(undefined);
                }}
              >
                Approve in preview <Check />
              </button>
            </>
          ) : popup === 'Reset preview' ? (
            <>
              <p>Return to the opening example. This clears the drafts in this tab.</p>
              <button className="rs-primary" onClick={() => location.reload()}>
                Reset preview
              </button>
            </>
          ) : (
            <>
              {popup === 'Keep for later' &&
                pinned.map((t) => (
                  <button key={t} className="rs-remove" onClick={() => pin(t)}>
                    {t}
                    <X />
                  </button>
                ))}
              <p>
                {popup === 'Keep for later'
                  ? 'Pin a detail to carry into later versions. Remove a pin to branch without it.'
                  : popup === 'Start from a hunch'
                    ? 'Explore the sample Overlay project. Try a clue about onboarding, the extension, or returning readers.'
                    : 'Change the wording in a new version. Earlier drafts stay available.'}
              </p>
              <textarea
                rows={3}
                aria-label={popup}
                placeholder={
                  popup === 'Start from a hunch'
                    ? 'What feels off about Overlay?'
                    : popup === 'Edit the action'
                      ? 'Action label'
                      : 'What should stay?'
                }
                maxLength={popup === 'Edit the action' ? 36 : 380}
                value={draft}
                onChange={(e) => edit(e.target.value)}
              />
              <button
                className="rs-primary"
                disabled={!draft.trim() || (popup === 'Keep for later' && pinned.includes(draft.trim()))}
                onClick={() => {
                  const value = draft.trim();
                  if (popup === 'Keep for later') pin(value);
                  else if (popup === 'Edit the action')
                    next({ ...choice, label: value, message: 'Change the action to “' + value + '”.' });
                  else {
                    store([
                      ...choices,
                      {
                        key: value === original ? 'first' : (pick(value) ?? 'unsure'),
                        message: value,
                        kept: [],
                      },
                    ]);
                    branch(choices.length);
                  }
                }}
              >
                {popup === 'Start from a hunch'
                  ? 'Explore brief'
                  : popup === 'Keep for later'
                    ? 'Pin requirement'
                    : 'Use this wording'}
                <ArrowRight />
              </button>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  new URLSearchParams(location.search).get('case') === 'memory' ? <MemoryCase /> : <Studio />
);
