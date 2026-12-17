import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity,
  Database,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  ClipboardList,
  Columns2,
  FileCheck2,
  FlaskConical,
  GitBranch,
  GitMerge,
  Hexagon,
  History,
  Inbox,
  Layers,
  LockKeyhole,
  Menu,
  Moon,
  Network,
  Orbit,
  PanelLeft,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Sparkles,
  Sun,
  Target,
  Users,
  X,
} from 'lucide-react';
import { criteria, Replay, passed } from './replay';
import './preview.css';

const navigation = [
  ['Inbox', Inbox],
  ['Problems', GitBranch],
  ['Decisions', BookOpen],
  ['Agents', Users],
] as const;
const tabs = [
  ['Plan', ClipboardList],
  ['Comparison', Columns2],
  ['Activity', Activity],
  ['Outcome', Radio],
] as const;
const teams = [
  ['Claude', 'Design A · Filter', '72', 'Drafted the relevance filter. Prioritizes precision.'],
  ['Codex', 'Design B · Recall', '48', 'Designed selective recall and owns candidate B.'],
  ['Antigravity', 'Independent review', '86', 'Checks both proposals against the same rubric.'],
];
const projects = ['Memory precision', 'Chat reliability', 'Search visibility'];
const stages = [
  'Compare',
  'Running',
  'Paused',
  'Ready',
  'Shadow',
  'Rollout',
  'Observing',
  'Verified',
  'Regression',
  'Baseline',
  'Accepted',
] as const;
type Stage = (typeof stages)[number];
const statusLabels = [
  'Decision needed',
  'Running',
  'Paused',
  'Ready for shadow',
  'In shadow',
  'Ready for rollout',
  'Observing',
  'Target met',
  'Regressed',
  'Baseline kept',
  'Accepted',
];
const logs = [
  [
    '09:12',
    'Rodeo',
    'Locked the evaluation contract',
    'Pinned overlay-web at 7ec02af, evaluator v4 and 600 held-out turns. One writer per worktree.',
  ],
  [
    '09:13',
    'Claude',
    'Proposed a relevance filter',
    'Skip weak context matches. Test short references and implicit follow-ups for lost recall.',
  ],
  [
    '09:13',
    'Codex',
    'Proposed on-demand recall',
    'Retrieve memories only when a conversation signals a recall need. Test false positives on new topics.',
  ],
  [
    '09:17',
    'Runner',
    'Reproduced the baseline twice',
    'Both replays returned 52% precision, 800 median tokens and 92% recall. No cases were excluded.',
  ],
  [
    '09:22',
    'Runner',
    'Evaluated both candidates',
    'Filter lost four points of recall. On-demand recall improved precision by 14 points, one short of the required gain.',
  ],
  [
    '09:23',
    'Antigravity',
    'Reviewed the tradeoff',
    'Prefer B for a second trial. It meets the recall and token limits. A would need to recover 2 points of recall before it could qualify.',
  ],
];
const history = [
  [
    'Dec 08',
    'Protect short follow-ups',
    'Overlay · Memory',
    'A length-based filter lost six points of recall on short questions. Include implicit references in the regression set.',
  ],
  [
    'Nov 25',
    'Preserve unreported days',
    'Segue · Analytics',
    'Treat missing days as unknown. Compare complete windows before attributing a decline to search demand.',
  ],
];
const runSteps = [
  'Restoring the frozen baseline',
  'Building the candidate in isolation',
  'Replaying 600 held-out turns',
  'Checking all three criteria',
];
function Mark({ name }: { name: string }) {
  return (
    <span className={'mark ' + name}>
      {name === 'Claude' ? (
        <span>✳</span>
      ) : name === 'Codex' ? (
        <Hexagon />
      ) : name === 'Antigravity' ? (
        <span>△</span>
      ) : name === 'Runner' ? (
        <FlaskConical />
      ) : (
        <Orbit />
      )}
    </span>
  );
}
function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    el.current?.showModal();
    el.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea')?.focus();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={el}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dialog-body">
        <div className="spread">
          <h2>{title}</h2>
          <button aria-label="Close" className="icon" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
function App() {
  const [page, setPage] = useState('Memory precision');
  const [tab, setTab] = useState('Comparison');
  const [modal, open] = useState('');
  const [metric, selectMetric] = useState(0);
  const [light, setLight] = useState(false);
  const [menu, toggle] = useState(false);
  const [collapsed, collapse] = useState(false);
  const [stage, stageTo] = useState<Stage>('Compare');
  const [method, choose] = useState('Revise B');
  const [agent, assign] = useState('Codex');
  const [instructions, update] = useState('');
  const [step, advance] = useState(0);
  const [query, search] = useState('');
  const [draft, write] = useState('');
  const [saved, save] = useState('');
  const [ignored, dismiss] = useState(false);
  const [recovered, recover] = useState(false);
  const [arm, setArm] = useState('B');
  const [events, record] = useState<string[][]>([]);
  const [scoped, setScoped] = useState(true);

  const content = useRef<HTMLElement>(null);
  const active = page === 'Memory precision';
  const inRun = stage === 'Running' || stage === 'Paused';
  const version = method === 'Revise B' ? 'B2' : 'C';
  const candidate = stage === 'Compare' || stage === 'Baseline' || inRun ? '' : version;
  const state = statusLabels[stages.indexOf(stage)];
  function goto(next: string, section = 'Comparison') {
    setPage(next);
    setTab(section);
    toggle(false);
    open('');
    search('');
    content.current?.scrollTo(0, 0);
  }
  function add(who: string, what: string, why: string) {
    record((prev) => {
      const minutes = 9 * 60 + 24 + prev.length;
      const timestamp = [Math.floor(minutes / 60), minutes % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':');
      return [...prev, [timestamp, who, what, why]];
    });
  }
  function move(next: Stage, action: string, detail: string, section = 'Outcome') {
    stageTo(next);
    add('Rodeo', action, detail);
    goto(projects[0], section);
  }
  useEffect(() => {
    if (stage !== 'Running') return;
    const id = window.setTimeout(() => {
      if (step < 3) {
        advance(step + 1);
        add(
          step === 0 ? agent : 'Runner',
          runSteps[step + 1],
          step === 0 ? instructions : 'Using the same frozen evaluation contract and held-out cases.'
        );
      } else {
        stageTo('Ready');
        add(
          'Runner',
          version + ' passed all three checks',
          '71% precision · 510 median tokens · 93% recall. Waiting for shadow approval.'
        );
      }
    }, 1500);
    return () => clearTimeout(id);
  }, [stage, step]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        search('');
        open('Jump to');
      }
      if (e.key === 'Escape') toggle(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  function propose(combine = false) {
    choose(combine ? 'Combine A + B' : 'Revise B');
    update(
      combine
        ? 'Use B’s recall trigger, then apply A’s relevance filter. Protect short follow-ups and check recall again.'
        : 'Reduce irrelevant recalls on topic changes. Keep short follow-up questions in the regression set.'
    );
    open(combine ? 'Combine designs' : 'Revise candidate B');
  }
  const items = [...logs, ...events].reverse();
  const inspect = (i: number) => {
    selectMetric(i);
    open(criteria[i].label);
  };
  const actions = (
    <>
      {stage === 'Compare' ? (
        <>
          <button className="primary" onClick={() => propose()}>
            <GitBranch /> Revise B <ArrowRight />
          </button>
          <div className="pair">
            <button className="btn" onClick={() => propose(true)}>
              <GitMerge />
              Combine
            </button>
            <button className="btn" onClick={() => open('Keep baseline?')}>
              Keep baseline
            </button>
          </div>
        </>
      ) : inRun ? (
        <>
          <progress max={4} value={step + 1} />
          <button
            className="btn"
            onClick={() => {
              stageTo(stage === 'Paused' ? 'Running' : 'Paused');
              add(
                'Rodeo',
                stage === 'Paused' ? 'Resumed from checkpoint' : 'Work paused',
                runSteps[step]
              );
            }}
          >
            {stage === 'Paused' ? (
              <>
                <Play />
                Resume
              </>
            ) : (
              <>
                <Pause />
                Pause work
              </>
            )}
          </button>
        </>
      ) : stage === 'Baseline' || stage === 'Accepted' ? (
        <button className="btn" onClick={() => goto('Decisions')}>
          View decision <ArrowRight />
        </button>
      ) : stage === 'Ready' ? (
        <>
          {tab !== 'Comparison' && (
            <button className="btn" onClick={() => setTab('Comparison')}>
              Compare {version} with baseline
            </button>
          )}
          <button className="primary" onClick={() => open('Start shadow evaluation?')}>
            Start shadow evaluation <ArrowRight />
          </button>
        </>
      ) : stage === 'Regression' ? (
        <button className="btn" onClick={() => open('Keep baseline?')}>
          Restore baseline
        </button>
      ) : (
        <button className="primary" onClick={() => goto(projects[0], 'Outcome')}>
          View outcome <ArrowRight />
        </button>
      )}
    </>
  );
  const advisor = (
    <section className="card advisor">
      <div className="spread">
        <h2>
          <Orbit />
          Rodeo
        </h2>
        <div className="equalizer" aria-hidden="true">
          {[6, 12, 17, 9, 15, 6, 11].map((h, i) => (
            <i key={i} style={{ height: h, animationDelay: i * -0.21 + 's' }} />
          ))}
        </div>
      </div>
      <h3>
        {stage === 'Compare'
          ? 'Neither candidate is ready'
          : inRun
            ? runSteps[step]
            : stage === 'Ready'
              ? version + ' clears all three targets'
              : state}
      </h3>
      <p>
        {stage === 'Compare'
          ? 'A lost 4 points of recall. B kept recall within bounds and missed precision by just 1 point.'
          : inRun
            ? agent + ' · ' + method + ' · Step ' + (step + 1) + ' of 4'
            : stage === 'Ready'
              ? 'Test on live traffic without changing responses. Approval is still required before rollout.'
              : stage === 'Baseline'
                ? 'The current behavior is preserved. The comparison remains available for future work.'
                : stage === 'Regression'
                  ? 'Corrections rose above the limit. Further promotion is paused.'
                  : stage === 'Accepted'
                    ? 'The measured outcome is in the decision history.'
                    : 'Track exposure, samples and guardrails in Outcome.'}
      </p>
      {stage === 'Compare' && (
        <div className="advice">
          <Sparkles />
          <span>
            <b>Recommended</b>Refine B’s handling of topic changes, then repeat the replay.
          </span>
        </div>
      )}
      <div className="stack actions">{actions}</div>
    </section>
  );
  const feed = (full = false) => (
    <section className={'card feed ' + (full ? 'full' : '')}>
      <div className="spread">
        <h2>{full ? 'Activity log' : 'Recent activity'}</h2>
        {!full && (
          <button className="link" onClick={() => goto(projects[0], 'Activity')}>
            View all <ArrowRight />
          </button>
        )}
      </div>
      {items.slice(0, full ? items.length : 3).map(([time, name, what, why], i) => (
        <details key={time + what + i}>
          <summary>
            <Mark name={name} />
            <div>
              <div className="spread">
                <b>{name}</b>
                <time>{time}</time>
              </div>
              <p>{what}</p>
            </div>
            <ChevronRight />
          </summary>
          <p>{why}</p>
        </details>
      ))}
    </section>
  );
  const plan = (
    <>
      <section className="card block">
        <h2>
          <Target />
          Objective
        </h2>
        <p>
          Use fewer tokens on irrelevant memories without losing context when a user refers back to earlier
          work.
        </p>
        <div className="meta">
          <GitBranch /> overlay-web · 7ec02af <LockKeyhole /> v1
        </div>
      </section>
      <section className="card block">
        <h2>Independent designs</h2>
        <div className="flow">
          <button onClick={() => open('Evaluation contract')}>
            <LockKeyhole />
            Contract
          </button>
          <svg viewBox="0 0 50 112" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 56 C26 56 24 25 50 25 M0 56 C26 56 24 87 50 87" />
          </svg>
          <div>
            {['A', 'B'].map((v, i) => (
              <button key={v} aria-pressed={v === arm} onClick={() => setArm(v)}>
                <Mark name={i ? 'Codex' : 'Claude'} />
                {v} · {i ? 'On-demand recall' : 'Relevance filter'}
              </button>
            ))}
          </div>
          <svg viewBox="0 0 50 112" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 25 C26 25 24 56 50 56 M0 87 C26 87 24 56 50 56" />
          </svg>
          <button onClick={() => setTab('Comparison')}>
            <FlaskConical />
            Replay
          </button>
        </div>
        <div className="author">
          <Mark name={arm === 'A' ? 'Claude' : 'Codex'} />
          {arm === 'A' ? 'Claude' : 'Codex'}
        </div>
        <p>
          {arm === 'A'
            ? 'Score every memory against the current request and drop weak matches. Short follow-ups may lose necessary context.'
            : 'Retrieve only when the user refers to past work. Topic changes can look like references and trigger unrelated memories.'}
        </p>
        <details className="tasks">
          <summary>Implementation steps</summary>
          <ol>
            {(arm === 'A'
              ? [
                  'Rank candidate memories against the current question.',
                  'Filter the weakest matches before building the prompt.',
                  'Replay implicit follow-ups to measure lost context.',
                ]
              : [
                  'Detect references to previous work in the current turn.',
                  'Retrieve relevant memories only when a reference is detected.',
                  'Replay topic changes to identify incorrect triggers.',
                ]
            ).map((task) => (
              <li key={task}>{task}</li>
            ))}
          </ol>
        </details>
        <div className="note">
          <b>Independent review · Antigravity</b>
          <p>Prefer B for another iteration. The recall risk in A outweighs its precision advantage.</p>
        </div>
        <button className="link" onClick={() => setTab('Comparison')}>
          Compare test results <ArrowRight />
        </button>
      </section>
      <section className="card block">
        <h2>
          <History />
          Relevant decision
        </h2>
        <p>{scoped ? history[0][3] : 'Earlier decision excluded from the next handoff.'}</p>
        <button className="link" onClick={() => setScoped(!scoped)}>
          {scoped ? 'Exclude from next handoff' : 'Include in next handoff'}
        </button>
      </section>
    </>
  );
  const outcome = (
    <section className="card block">
      <h2>
        <Radio />
        Release tracker
      </h2>
      <p>
        {candidate
          ? 'Candidate ' + version + ' · replay passed · 600 turns'
          : 'Only candidates that meet every replay target can enter shadow mode.'}
      </p>
      {['Offline evaluation', 'Shadow traffic', 'Limited rollout', 'Decision'].map((label, i) => {
        const progress =
          stage === 'Accepted'
            ? 4
            : stage === 'Verified'
              ? 3
              : ['Observing', 'Rollout', 'Regression'].includes(stage)
                ? 2
                : ['Shadow', 'Ready'].includes(stage)
                  ? 1
                  : 0;
        return (
          <div className={'phase ' + (progress > i ? 'done' : progress === i ? 'present' : '')} key={label}>
            <div>{progress > i ? <Check /> : i + 1}</div>
            <section>
              <b>{label}</b>
              <p>
                {
                  [
                    candidate ? 'All thresholds met.' : 'Required targets remain open.',
                    progress >= 2
                      ? '12 false negatives in 500 eligible turns · 2.4% of 500 · limit 3%'
                      : stage === 'Shadow'
                        ? '320 of 500 eligible turns · 180 more needed. Responses are unchanged.'
                        : 'Collect 500 eligible turns with enforcement off.',
                    stage === 'Regression'
                      ? 'Corrections rose from 4% to 6%. Further rollout paused.'
                      : progress >= 3
                        ? 'Useful memory rose from 38% to 47%. Corrections stayed at 4%. Citation audit passed on 94 of 100 samples.'
                        : stage === 'Observing'
                          ? 'Day 7 of 14 · 10% exposure · waiting for the full window.'
                          : 'Compare 14 days against a concurrent holdout.',
                    stage === 'Accepted'
                      ? 'Outcome recorded in Decisions.'
                      : 'Owner reviews observed outcomes and guardrails.',
                  ][i]
                }
              </p>
            </section>
          </div>
        );
      })}
      <div className="stack actions">
        {stage === 'Ready' ? (
          actions
        ) : stage === 'Shadow' ? (
          <button
            className="primary"
            onClick={() =>
              move('Rollout', 'Shadow target met', '12 false negatives across 500 eligible turns.')
            }
          >
            Simulate 180 more turns <ArrowRight />
          </button>
        ) : stage === 'Rollout' ? (
          <button className="primary" onClick={() => open('Approve 10% rollout?')}>
            Review rollout <ArrowRight />
          </button>
        ) : stage === 'Observing' ? (
          <>
            <button
              className="primary"
              onClick={() => move('Verified', 'Measurement window complete', 'All outcome targets met.')}
            >
              Simulate day 14
            </button>
            <button
              className="btn"
              onClick={() =>
                move('Regression', 'Regression detected', 'Corrections increased by 2 percentage points.')
              }
            >
              Simulate regression
            </button>
          </>
        ) : stage === 'Verified' ? (
          <button
            className="primary"
            onClick={() =>
              move('Accepted', 'Outcome accepted', 'Linked evidence added to decision history.')
            }
          >
            Accept outcome <Check />
          </button>
        ) : stage === 'Accepted' || stage === 'Regression' ? (
          actions
        ) : (
          <button className="btn" onClick={() => setTab('Comparison')}>
            Review comparison
          </button>
        )}
      </div>
    </section>
  );
  const records = [
    ...(stage === 'Accepted' || stage === 'Baseline'
      ? [
          [
            'Today',
            stage === 'Accepted' ? 'Adopt ' + version : 'Keep the baseline',
            'Overlay · Memory',
            stage === 'Accepted'
              ? 'Useful memory gained 9 points over two weeks without more corrections.'
              : events.some((e) => e[2] === 'Regression detected')
                ? 'Rolled back after corrections rose by two points.'
                : 'Neither candidate met all requirements. Preserve the current behavior.',
          ],
        ]
      : []),
    ...history,
  ];
  function create(seed = '') {
    write(seed);
    open('New problem');
  }
  function jump(item: string) {
    if (tabs.some((t) => t[0] === item)) goto(projects[0], item);
    else goto(item);
  }
  const desk = (
    <div className="desk stack">
      <div className="spread">
        <h1>{page}</h1>
        {page === 'Problems' && (
          <button className="btn" onClick={() => create()}>
            <Plus />
            New problem
          </button>
        )}
      </div>
      {page === 'Problems' ? (
        <div className="card list">
          {[...projects, ...(saved ? ['Draft'] : [])].map((p, i) => (
            <button key={p} onClick={() => goto(p)}>
              <GitBranch />
              <div>
                <b>{p === 'Draft' ? saved : p}</b>
                <p>
                  {
                    [
                      'Overlay · ' + state,
                      'Overlay · ' + (recovered ? 'Checks passed' : 'Interrupted'),
                      'Segue · Suggested',
                      'Local draft',
                    ][i]
                  }
                </p>
              </div>
              <ChevronRight />
            </button>
          ))}
        </div>
      ) : page === 'Inbox' || page === projects[2] ? (
        <section className="card block">
          <span className="eyebrow">Segue · Discovery</span>
          <h2>Search visibility fell on established pages</h2>
          <p>
            Impressions fell from 12,400 to 9,210 over two complete weeks. Check search demand before
            rewriting content.
          </p>
          <div className="bars">
            {[82, 95, 88, 90, 84, 96, 89, 65, 70, 62, 68, 57, 68, 65].map((h, i) => (
              <i key={i} style={{ height: h + '%', background: i < 7 ? 'var(--faint)' : 'var(--b)' }} />
            ))}
          </div>
          <div className="spread meta">
            Prior week <span>Latest week · −25.7%</span>
          </div>
          <details>
            <summary>Inspect evidence</summary>
            <p>
              Search Console · 14 of 14 complete days. The decline affected 12 indexed pages. Compare
              query-level impressions and click-through rates for the same URLs.
            </p>
          </details>
          <div className="row">
            {ignored ? (
              <button className="btn" onClick={() => dismiss(false)}>
                Undo dismissal
              </button>
            ) : (
              <>
                <button
                  className="primary"
                  onClick={() =>
                    create(
                      'Investigate why Segue impressions dropped 25.7% on 12 established pages. Separate demand shifts from ranking changes.'
                    )
                  }
                >
                  Create draft <ArrowRight />
                </button>
                <button className="btn" onClick={() => dismiss(true)}>
                  Dismiss
                </button>
              </>
            )}
          </div>
        </section>
      ) : page === 'Decisions' ? (
        records.map(([when, name, scope, body]) => (
          <section key={name} className="card block">
            <div className="spread meta">
              {scope}
              <span>{when}</span>
            </div>
            <h2>{name}</h2>
            <p>{body}</p>
            <button
              className="link"
              onClick={() =>
                scope.includes('Segue')
                  ? goto(projects[2])
                  : goto(projects[0], when === 'Today' ? 'Comparison' : 'Plan')
              }
            >
              View context <ArrowRight />
            </button>
          </section>
        ))
      ) : page === 'Agents' ? (
        <>
          <p>Available agents for this problem. Quotas are illustrative.</p>
          {teams.map(([name, role, left, desc], i) => (
            <section key={name} className="card block">
              <div className="spread">
                <h2>
                  <Mark name={name} />
                  {name}
                </h2>
                <span className="meta">{role}</span>
              </div>
              <p>{desc}</p>
              <progress max={100} value={Number(left)} />
              <div className="spread meta">
                {left}% left · 5h window <span>{i === 2 ? 'Reviewer' : 'Implementation'}</span>
              </div>
            </section>
          ))}
        </>
      ) : page === projects[1] ? (
        <section className="card block">
          <span className="eyebrow">Overlay · PRB-023</span>
          <h2>{recovered ? 'Both checks passed' : 'Worker interrupted during replay'}</h2>
          <p>
            Baseline complete. A worker lost its connection while testing chat retries. No external changes
            are pending.
          </p>
          <div className="note">
            <b className="good">Baseline · 200 / 200 cases retained</b>
            <p>
              Candidate ·{' '}
              {recovered
                ? '200 / 200 cases replayed with zero duplicate turns.'
                : 'Checkpoint 148 / 200. Resume the remaining 52 cases.'}
            </p>
          </div>
          {recovered ? (
            <button className="btn" onClick={() => recover(false)}>
              Replay interruption
            </button>
          ) : (
            <button className="primary" onClick={() => recover(true)}>
              <Play />
              Resume candidate
            </button>
          )}
        </section>
      ) : (
        <section className="card block">
          <span className="eyebrow">Local draft</span>
          <h2>{saved}</h2>
          <p>This draft stays in the preview. The interactive replay uses the prepared Overlay scenario.</p>
          <div className="row">
            <button className="btn" onClick={() => create(saved)}>
              Edit brief
            </button>
            <button className="primary" onClick={() => goto(projects[0], 'Plan')}>
              Explore example plan <ArrowRight />
            </button>
          </div>
        </section>
      )}
    </div>
  );
  const jumps = [
    ...projects,
    ...navigation.map((n) => n[0]),
    ...tabs.map((t) => t[0]),
    ...(saved ? ['Draft'] : []),
  ].filter((s) => s.toLowerCase().includes(query.toLowerCase()));
  return (
    <div
      className={'app ' + (light ? 'light ' : '') + (menu ? 'menu ' : '') + (collapsed ? 'collapsed' : '')}
    >
      {menu && <button aria-label="Close menu" className="shade" onClick={() => toggle(false)} />}
      <aside className="rail">
        <div className="brand">
          <i />
          Rodeo<span>Preview</span>
        </div>
        <button className="btn new" onClick={() => create()}>
          <Plus /> New problem
        </button>
        <div className="eyebrow">Workspace</div>
        {navigation.map(([name, Icon]) => (
          <button
            key={name}
            className="nav"
            aria-current={
              page === name || (name === 'Problems' && (projects.includes(page) || page === 'Draft'))
                ? 'page'
                : undefined
            }
            onClick={() => goto(name)}
          >
            <Icon />
            {name}
            {name === 'Inbox' && !ignored && <small>1</small>}
          </button>
        ))}
        <div className="eyebrow">Recent problems</div>
        {[...projects, ...(saved ? ['Draft'] : [])].map((name, i) => (
          <button
            key={name}
            className="nav recent"
            aria-current={page === name ? 'page' : undefined}
            onClick={() => goto(name)}
          >
            <i
              className={
                i === 0
                  ? candidate
                    ? 'green'
                    : 'yellow'
                  : i === 1
                    ? recovered
                      ? 'green'
                      : 'pink'
                    : 'blue'
              }
            />
            <span>{i === 3 ? saved : name}</span>
          </button>
        ))}
        <div className="footer">
          <span>
            <FlaskConical /> Simulated workspace
          </span>
          <p>Sample data only. No live agents or deployments.</p>
          <button onClick={() => open('Reset preview?')}>
            <RotateCcw />
            Reset preview
          </button>
        </div>
      </aside>
      <main ref={content}>
        <header>
          <button className="icon desktop" aria-label="Toggle sidebar" onClick={() => collapse(!collapsed)}>
            <PanelLeft />
          </button>
          <button className="icon mobile" aria-label="Show navigation" onClick={() => toggle(true)}>
            <Menu />
          </button>
          {active ? (
            <>
              <button onClick={() => goto('Problems')}>Problems</button>
              <ChevronRight />
              <span className="project">
                <Layers />
                Overlay
              </span>
              <ChevronRight />
              <code>PRB-024</code>
            </>
          ) : (
            <span>{page}</span>
          )}
          <span className="previewFlag">Preview</span>
          <button
            className="search"
            aria-label="Search preview"
            onClick={() => {
              search('');
              open('Jump to');
            }}
          >
            <Search />
            <span>Jump to…</span>
            <kbd>⌘ K</kbd>
          </button>
          <button className="icon" aria-label="Switch theme" onClick={() => setLight(!light)}>
            {light ? <Moon /> : <Sun />}
          </button>
        </header>
        <div className="canvas">
          {active ? (
            <>
              <div className="heading">
                <div>
                  <div className="row">
                    <h1>Improve memory precision</h1>
                    <span
                      className={'status ' + (stage === 'Regression' ? 'bad' : candidate ? 'ok' : '')}
                      role="status"
                    >
                      <i />
                      {state}
                    </span>
                  </div>
                  <p>Reduce irrelevant memory injections while preserving recall on follow-up questions.</p>
                </div>
                <button className="btn" onClick={() => open('Evaluation contract')}>
                  <FileCheck2 />
                  View contract
                </button>
              </div>
              <nav>
                {tabs.map(([t, Icon]) => (
                  <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)}>
                    <Icon />
                    {t}
                    {t === 'Activity' && inRun && <i className="live" />}
                  </button>
                ))}
              </nav>
              <div className="layout" key={tab}>
                <div className="stack">
                  {tab === 'Comparison' ? (
                    <Replay version={candidate} inspect={inspect} />
                  ) : tab === 'Plan' ? (
                    plan
                  ) : tab === 'Activity' ? (
                    feed(true)
                  ) : (
                    outcome
                  )}
                </div>
                <div className="stack side">
                  {tab === 'Outcome' && candidate ? (
                    <section className="card block">
                      <h2>
                        <LockKeyhole />
                        Release policy
                      </h2>
                      <p>
                        Candidate {version} · 10% exposure cap. Keep the prior build ready. Pause promotion
                        if corrections rise.
                      </p>
                      <button className="link" onClick={() => open('Evaluation contract')}>
                        Inspect contract <ArrowRight />
                      </button>
                    </section>
                  ) : (
                    advisor
                  )}
                  {tab === 'Activity' ? (
                    <section className="card block">
                      <h2>
                        <Network />
                        Agent team
                      </h2>
                      {teams.map(([name, role]) => (
                        <div className="author" key={name}>
                          <Mark name={name} />
                          {name} <small>{role.split(' ·')[0]}</small>
                        </div>
                      ))}
                      <button className="link" onClick={() => goto('Agents')}>
                        View quota <ArrowRight />
                      </button>
                    </section>
                  ) : (
                    feed()
                  )}
                </div>
              </div>
            </>
          ) : (
            desk
          )}
        </div>
      </main>
      {modal && (
        <Dialog key={modal} title={modal} close={() => open('')}>
          {modal === 'Jump to' ? (
            <>
              <input
                aria-label="Search"
                value={query}
                placeholder="Search problems and views…"
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && jumps[0]) jump(jumps[0]);
                }}
              />
              <div className="list">
                {jumps.map((n) => (
                  <button key={n} onClick={() => jump(n)}>
                    {n}
                    <ChevronRight />
                  </button>
                ))}
                {!jumps.length && <p>No matches</p>}
              </div>
            </>
          ) : modal === 'New problem' ? (
            <>
              <p>Describe your goal. This preview saves one draft in the current tab.</p>
              <textarea
                aria-label="Problem brief"
                rows={5}
                value={draft}
                onChange={(e) => write(e.target.value)}
                placeholder="What needs solving?"
              />
              <button
                className="primary"
                disabled={!draft.trim()}
                onClick={() => {
                  save(draft);
                  goto('Draft');
                }}
              >
                Save preview draft <ArrowRight />
              </button>
            </>
          ) : modal === 'Evaluation contract' ? (
            <>
              <span className="meta">
                <LockKeyhole />
                v1 · Locked before dispatch
              </span>
              {criteria.map((c, i) => (
                <div className="note" key={c.name}>
                  <b>
                    {c.label} · {i === 1 ? '≤' : '≥'} {c.target}
                    {c.suffix}
                  </b>
                  <p>{c.explain}</p>
                </div>
              ))}
              <p>
                Every offline target must pass before shadow testing. The release also needs 500 eligible
                shadow turns and 14 days of live evidence.
              </p>
            </>
          ) : modal === criteria[metric].label ? (
            <>
              <p>{criteria[metric].explain}</p>
              {['Baseline', 'A · Filter', 'B · Recall', candidate].filter(Boolean).map((name, i) => (
                <div className="spread note" key={name}>
                  <b>{name}</b>
                  <code className={i === 0 ? '' : passed(metric, i) ? 'good' : 'bad'}>
                    {criteria[metric].values[i]}
                    {criteria[metric].suffix} {i > 0 && (passed(metric, i) ? '· Pass' : '· Fail')}
                  </code>
                </div>
              ))}
              <span className="meta">
                <Database />
                memory-v4 · 600 turns · 0 excluded
              </span>
              <details>
                <summary>Inspect sample case</summary>
                <p>
                  {
                    [
                      'A new topic triggered an unrelated calendar memory in B. The filter in A correctly skipped it.',
                      'The baseline included a full conversation summary. Both candidates dropped unrelated segments.',
                      '“Can you do that again?” needed prior context. A dropped the reference while B kept it.',
                    ][metric]
                  }
                </p>
              </details>
            </>
          ) : modal === 'Revise candidate B' || modal === 'Combine designs' ? (
            <>
              <p>
                Keep the baseline and contract fixed. Run a new candidate against the same evaluation set.
              </p>
              <label>
                Direction
                <textarea rows={4} value={instructions} onChange={(e) => update(e.target.value)} />
              </label>
              <div className="switch wide">
                {teams.slice(0, 2).map(([name]) => (
                  <button key={name} aria-pressed={agent === name} onClick={() => assign(name)}>
                    <Mark name={name} />
                    {name}
                  </button>
                ))}
              </div>
              <span className="meta">
                {scoped ? 'Includes the short follow-up regression case.' : 'Earlier decision excluded.'}
              </span>
              <button
                className="primary"
                disabled={!instructions.trim()}
                onClick={() => {
                  advance(0);
                  stageTo('Running');
                  add(agent, 'Started ' + version, instructions);
                  goto(projects[0], 'Activity');
                }}
              >
                <Play />
                Simulate run
              </button>
            </>
          ) : modal === 'Reset preview?' ? (
            <>
              <p>Return to the original comparison and clear this tab’s simulated changes.</p>
              <button className="primary" onClick={() => location.reload()}>
                Reset preview
              </button>
            </>
          ) : modal === 'Keep baseline?' ? (
            <>
              <p>
                Keep the original policy and record the decision in this preview. No real deployment will
                change.
              </p>
              <button
                className="primary"
                onClick={() =>
                  move('Baseline', 'Baseline kept', 'Original behavior preserved.', 'Comparison')
                }
              >
                Confirm baseline
              </button>
            </>
          ) : (
            <>
              <p>
                {stage === 'Ready'
                  ? 'Score candidate ' +
                    version +
                    ' alongside the baseline on 500 eligible turns. Only the baseline will serve responses.'
                  : 'Simulate 10% exposure for 14 days. Compare with the prior policy and pause on any increase in corrections.'}
              </p>
              <div className="note">Simulation only · No traffic or live data</div>
              <button
                className="primary"
                onClick={() =>
                  stage === 'Ready'
                    ? move('Shadow', 'Shadow evaluation started', version + ' · enforcement off')
                    : move('Observing', 'Limited rollout approved', version + ' · 10% exposure')
                }
              >
                Approve simulation <ArrowRight />
              </button>
            </>
          )}
        </Dialog>
      )}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
