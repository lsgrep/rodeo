import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleHelp,
  FileText,
  GitBranch,
  History,
  Layers2,
  MessageCircle,
  Minus,
  Moon,
  RotateCcw,
  ScanLine,
  ShieldCheck,
  Split,
  Sun,
  X,
} from 'lucide-react';
import './memory-case.css';

const facts = [
  {
    label: 'Scope unknown',
    reply: 'I don’t know what else moved.',
    effect: 'Keep the web fix. Withhold a command elsewhere until the repo supplies evidence.',
    rule: 'Only replace a command for a repository with direct evidence. Ask for the repository if it is missing.',
  },
  {
    label: 'Web only',
    reply: 'Only the web app switched to Bun.',
    effect: 'Keep pnpm for the CLI. A project-wide correction would break a working command.',
    rule: 'Treat the switch as a web exception. Keep the Overlay default outside web. Ask if the repository is missing.',
  },
  {
    label: 'All of Overlay',
    reply: 'The whole project switched to Bun.',
    effect:
      'One project rule covers both repositories. Repository detection is no longer needed for this decision.',
    rule: 'Replace the old command within Overlay. Keep the original memory for historical questions.',
  },
];
const memories = [
  [
    'M1',
    'Overlay',
    '3 weeks ago',
    'Use pnpm for tests across Overlay.',
    'Exact wording match. This was the project default before the switch.',
  ],
  [
    'M2',
    'Overlay',
    '2 days ago',
    'We switched to Bun yesterday.',
    'The conversation was linked to Overlay. The word “we” leaves the affected repositories unclear.',
  ],
  [
    'M3',
    'Segue',
    'Today',
    'Use npm to run tests in Segue.',
    'Most recent, but from another project. Its contents should never reach this answer.',
  ],
];
const methods = [
  'Current behavior',
  'Newest first',
  'Project filter',
  'Combined design',
  'Revised design',
];
const repos = ['Web app', 'CLI', 'Repo unknown'];
const stages = ['Trace the failure', 'Compare designs', 'Challenge the fix', 'Review handoff'];
const summaries = [
  'One wrong command',
  'Two proposals + synthesis',
  'Does the fix transfer?',
  'Scope and open risks',
];
const stageIcons = [ScanLine, Split, MessageCircle, FileText];
const reasoning = [
  'The strongest text match wins. The original instruction names both Overlay and tests.',
  'Prefer the freshest instruction. Segue wins because this design ranks before checking the project.',
  'Discard memories from other projects. The original text match still outranks the correction.',
  'Filter by project first, then apply the latest correction to every repository in Overlay.',
];
// These are authored UI examples. No retrieval, model call or project lookup is performed.
const commands = ['pnpm test', 'bun test', 'npm test', 'Ask which repo', 'Check the CLI setup'];
function outcome(method: number, repo: number, fact: number) {
  const expected = repo === 0 || fact === 2 ? 1 : repo === 2 ? 3 : fact === 1 ? 0 : 4;
  const answer = [0, 2, 0, 1, expected][method];
  const verdict =
    answer === 2
      ? 'Wrong project'
      : answer === expected
        ? expected > 2
          ? 'Withheld'
          : 'Matches evidence'
        : expected > 2
          ? 'Unsupported'
          : answer === 0
            ? 'Stale default'
            : 'Too broad';
  return { answer, verdict, good: answer === expected };
}

type Snapshot = { fact: number; method: number; step: number; repo: number; event: string };
const start: Snapshot = { fact: 0, method: 0, step: 0, repo: 0, event: 'Traced the original failure' };
export default function MemoryCase() {
  const [versions, save] = useState<Snapshot[]>([start]);
  const [active, select] = useState(0);
  const [step, go] = useState(0);
  const [method, compare] = useState(0);
  const [repo, move] = useState(0);
  const [light, theme] = useState(false);
  const [drawer, open] = useState<'History' | 'Activity' | 'Correction' | 'Review' | null>(null);
  const [source, inspect] = useState(1);
  const [approved, approve] = useState<number[]>([]);
  const modal = useRef<HTMLDialogElement>(null);
  const workspace = useRef<HTMLElement>(null);
  const fact = versions[active].fact;
  const revised = active !== 0;
  const chosen = revised ? 4 : 3;
  const result = outcome(method, repo, fact);
  const showSynthesis = step === 1 && method !== 3;
  const signed = approved.includes(active);
  const factText = facts[fact];
  function visit(n: number, m = n === 0 ? 0 : n === 1 ? 3 : chosen, r = n === 2 ? 1 : 0) {
    go(n);
    compare(m);
    move(r);
    open(null);
    workspace.current?.scrollTo(0, 0);
    if (window.matchMedia?.('(max-width: 820px)').matches) {
      requestAnimationFrame(() => workspace.current?.scrollIntoView({ block: 'start' }));
    }
  }
  function correct(i: number) {
    save([
      ...versions,
      { fact: i, step: 2, repo: 1, method: 4, event: 'From v' + (active + 1) + ' · ' + facts[i].reply },
    ]);
    select(versions.length);
    visit(2, 4, 1);
  }
  function restore(i: number) {
    const v = versions[i];
    select(i);
    visit(v.step, v.method, v.repo);
  }
  useEffect(() => {
    if (drawer) modal.current?.showModal();
  }, [drawer]);
  const activity = [
    [
      'Claude',
      'Replayed the web failure',
      'Matched “pnpm test” to M1. Found a newer correction in M2. The sample web README independently says to use Bun.',
      0,
      0,
    ],
    [
      'Codex',
      'Proposed recency ranking',
      'M2 should beat M1. In the mixed-project example, M3 also beats M2. This violates the project boundary.',
      1,
      1,
    ],
    [
      'Claude',
      'Proposed project isolation',
      'Excluded M3 before ranking. M1 still beat M2 because the original wording is closer to the request.',
      1,
      2,
    ],
    [
      'Rodeo',
      'Combined the compatible parts',
      'Filter first, then resolve corrections. The web command now matches the README. The scope of M2 is still an assumption.',
      1,
      3,
    ],
    [
      'Antigravity',
      'Found a counterexample',
      'Replay the same prompt in the CLI. No CLI setup was supplied. A correct web answer cannot establish a project default.',
      2,
      3,
    ],
    ...(revised ? [['Rodeo', 'Revised the decision', factText.effect, 2, 4]] : []),
  ] as const;
  const switches = (
    <div className="mc-switch" aria-label="Replay context">
      {repos.map((r, i) => (
        <button key={r} aria-pressed={repo === i} onClick={() => move(i)}>
          {r}
        </button>
      ))}
    </div>
  );
  function response(m: number, r: number) {
    const o = outcome(m, r, fact);
    return (
      <div className="mc-output" data-ok={o.good}>
        <div className="mc-overline">
          {methods[m]} <span>{o.verdict}</span>
        </div>
        <strong>{commands[o.answer]}</strong>
        <p>
          {o.answer === 3
            ? '“Which Overlay repository are you working in?”'
            : o.answer === 4
              ? '“I can verify web. Can I check the CLI’s test instructions?”'
              : o.answer === 2
                ? 'M3 belongs to Segue.'
                : o.answer === 0
                  ? 'M1 · Original Overlay default'
                  : m === 4 && fact === 2
                    ? 'M2 · Project-wide change confirmed'
                    : r === 0
                      ? 'M2 · Confirmed in web/README.md'
                      : 'M2 · Assumed to apply across Overlay'}
        </p>
      </div>
    );
  }
  const walkthrough = (
    <>
      <div className="mc-source-heading">
        <b>What the assistant had</b>
        <small>Inspect a memory</small>
      </div>
      <div className="mc-sources">
        {memories.map(([id, project, time, quote, why], i) => (
          <button key={id} aria-expanded={source === i} onClick={() => inspect(source === i ? -1 : i)}>
            <code>{id}</code>
            <span>
              <b>
                {project} <small>{time}</small>
              </b>
              <span>“{quote}”</span>
              {source === i && <em>{why}</em>}
            </span>
            <ChevronRight />
          </button>
        ))}
      </div>
      <div className="mc-evidence">
        <FileText />
        <span>
          <b>web/README.md</b> <small>Sample excerpt</small>
          <code>Run the test suite with bun test.</code>
        </span>
      </div>
    </>
  );
  const challenge = (
    <>
      {switches}
      <div className="mc-pair">
        {response(3, repo)}
        {revised ? (
          response(4, repo)
        ) : (
          <div className="mc-output mc-expect">
            <div className="mc-overline">What we can verify</div>
            <strong>{repo === 0 ? 'bun test' : 'Unknown'}</strong>
            <p>
              {repo === 0
                ? 'Confirmed in the web README.'
                : repo === 1
                  ? 'No CLI instructions in this sample.'
                  : 'The assistant has no repository context.'}
            </p>
          </div>
        )}
      </div>
      <div className="mc-comment">
        <span className="mc-agent ag">△</span>
        <div>
          <b>
            Antigravity <small>Independent review</small>
          </b>
          <p>
            {revised
              ? fact === 2
                ? 'A maintainer confirmed both repos moved. Verify the CLI script before applying the change.'
                : fact === 1
                  ? 'The new rule distinguishes a repository exception from a replacement. Test the missing-repo case too.'
                  : 'The design now admits what it cannot infer. The cost is another question on some visits.'
              : 'The web answer looks right. But the same rule tells a CLI user to run Bun. Where did we establish that the CLI migrated?'}
          </p>
        </div>
      </div>
      {revised && (
        <>
          <div className="mc-source-heading">
            <b>Impact of your correction</b>
            <button onClick={() => open('History')}>
              v{active + 1} <History />
            </button>
          </div>
          <div className="mc-impact">
            <p>
              <Check />
              Keep <span>Project isolation and the verified web command</span>
            </p>
            <p>
              <Minus />
              Retire{' '}
              <span>
                {fact === 2
                  ? 'The need to infer scope from the current repository'
                  : 'The assumption that “we” means the whole project'}
              </span>
            </p>
            <p>
              <RotateCcw />
              Recheck{' '}
              <span>
                {fact === 2 ? 'The actual CLI test script' : 'CLI and missing-repository behavior'}
              </span>
            </p>
          </div>
        </>
      )}
    </>
  );
  const handoff = (
    <>
      <div className="mc-summary">
        <div className="mc-overline">{revised ? 'Revised design' : 'Draft · Unresolved scope'}</div>
        <h2>
          {revised
            ? factText.rule
            : 'The proposed rule applies Bun to every Overlay repository. That scope needs review.'}
        </h2>
      </div>
      {[
        [
          'Codex',
          'Resolve conflicting instructions',
          'Isolate projects before ranking. Keep the original instruction for historical questions. ' +
            (revised ? factText.rule : 'Wait for the scope decision.'),
        ],
        [
          'Claude',
          'Check the answer in context',
          'Replay web, CLI and missing-repository prompts. Include the unrelated Segue memory. Inspect which memories reached the model, even when the printed command is correct.',
        ],
        [
          'Antigravity',
          'Try to break the rule',
          'Add an unseen reversal where a later message quotes an old instruction without reinstating it. Report failures separately.',
        ],
        [
          'You',
          'Review before rollout',
          'Confirm the tradeoff between asking for context and risking a wrong command. A successful example cannot establish better memory quality for all users.',
        ],
      ].map(([owner, name, detail], i) => (
        <details key={name} open={i === 0}>
          <summary>
            <code>0{i + 1}</code>
            <b>{name}</b>
            <small>{owner}</small>
            <ChevronRight />
          </summary>
          <p>{detail}</p>
        </details>
      ))}
      <div className="mc-comment">
        <CircleHelp />
        <div>
          <b>What remains unproven</b>
          <p>
            Useful memory rate, injection precision and wasted tokens need representative sessions and
            follow-up corrections. This example supplies none of those measurements.
          </p>
        </div>
      </div>
    </>
  );
  return (
    <div className={'mc' + (light ? ' day' : '')}>
      <header>
        <a href="/studio.html">
          <i />
          Rodeo
        </a>
        <ChevronRight />
        <span className="mc-bread">
          Overlay <ChevronRight />
        </span>
        <b>Memory quality</b>
        <small className="mc-demo">Scripted preview</small>
        <div />
        <button aria-label="Version history" onClick={() => open('History')}>
          <History />v{active + 1}
        </button>
        <button onClick={() => open('Activity')}>
          <Layers2 />
          Activity
        </button>
        <button aria-label="Change theme" onClick={() => theme(!light)}>
          {light ? <Moon /> : <Sun />}
        </button>
      </header>
      <div className="mc-layout">
        <nav aria-label="Investigation">
          <div className="mc-overline">Problem 01</div>
          <h2>Stop suggesting outdated commands</h2>
          <p>Improve memory quality without carrying instructions between projects.</p>
          <div className="mc-stages">
            {stages.map((s, n) => {
              const Icon = stageIcons[n];
              return (
                <button key={s} aria-current={step === n ? 'step' : undefined} onClick={() => visit(n)}>
                  <Icon />
                  <span>
                    {s}
                    <small>{summaries[n]}</small>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="mc-navfoot">
            <ShieldCheck />
            Sample data only
            <br />
            No agents or files touched
          </div>
        </nav>
        <main ref={workspace}>
          <div className="mc-overline">
            0{step + 1} / 04 &nbsp; {stages[step]}
          </div>
          <h1>
            {
              [
                'Why did Overlay suggest pnpm?',
                'Two plausible fixes. Both fail.',
                revised ? 'What changed after your reply?' : 'Does “we” mean every repo?',
                signed ? 'Direction reviewed' : 'What would the team build?',
              ][step]
            }
          </h1>
          {step !== 3 && (
            <div className="mc-prompt">
              <span>You</span>“How do I run the tests?”<small>Overlay · {repos[repo]}</small>
            </div>
          )}
          {step === 0 ? (
            <>
              <div className="mc-pair">
                {response(0, 0)}
                <div className="mc-output mc-expect">
                  <div className="mc-overline">Expected in web</div>
                  <strong>bun test</strong>
                  <p>Verified against the sample README.</p>
                </div>
              </div>
              {walkthrough}
            </>
          ) : step === 1 ? (
            <>
              <div className="mc-options">
                {['Newest first', 'Project filter', 'Combine both'].map((s, i) => (
                  <button key={s} aria-pressed={method === i + 1} onClick={() => compare(i + 1)}>
                    <small>{['Codex', 'Claude', 'Rodeo'][i]}</small>
                    <b>{s}</b>
                  </button>
                ))}
              </div>
              <div className="mc-flow">
                <div>
                  {memories.map(([id, project], i) => (
                    <button
                      key={id}
                      className={
                        result.answer === i ? 'selected' : i === 2 && method !== 1 ? 'excluded' : ''
                      }
                      onClick={() => {
                        inspect(i);
                        visit(0);
                      }}
                    >
                      <code>{id}</code>
                      {project} · {['pnpm', 'Bun', 'npm'][i]}
                    </button>
                  ))}
                </div>
                <svg viewBox="0 0 100 150" preserveAspectRatio="none" aria-hidden="true">
                  {[25, 75, 125].map((y, i) => (
                    <path
                      key={i}
                      d={'M 0 ' + y + ' C 52 ' + y + ', 45 75, 100 75'}
                      className={result.answer === i ? 'selected' : ''}
                    />
                  ))}
                </svg>
                {response(method, 0)}
              </div>
              <div className="mc-comment">
                <GitBranch />
                <div>
                  <b>{methods[method]}</b>
                  <p>{reasoning[method]}</p>
                </div>
              </div>
              <p className="mc-caption">
                Select a memory to inspect its source. The highlighted path shows which one decided the
                answer.
              </p>
            </>
          ) : step === 2 ? (
            challenge
          ) : (
            handoff
          )}
        </main>
        <aside>
          <div className="mc-overline">
            <span className="mc-live" />
            Rodeo
          </div>
          <h2>
            {
              [
                'Separate two questions',
                'Keep one idea from each agent',
                revised ? 'Keep the correction scoped' : 'One assumption changes the fix',
                signed
                  ? 'Saved for this preview'
                  : revised
                    ? 'Ready for your review'
                    : 'Resolve scope first',
              ][step]
            }
          </h2>
          <p>
            {
              [
                'Is the assistant finding the wrong memory, or applying the right one too broadly? I gave two agents the same failing conversation.',
                'Codex noticed the correction. Claude protected the project boundary. Combining them fixes web, but the reviewer found a second case.',
                revised
                  ? factText.effect
                  : 'I can keep working even if you don’t know. I’ll narrow the rule to what the sample supports.',
                signed
                  ? 'Nothing has started. You can still branch from this version.'
                  : 'The plan keeps implementation, independent review and the rollout decision separate.',
              ][step]
            }
          </p>
          {step === 2 && !revised ? (
            <div className="mc-replies">
              <b>How far did the switch go?</b>
              {[1, 2, 0].map((i) => (
                <button key={i} onClick={() => correct(i)}>
                  {facts[i].reply}
                  <ArrowRight />
                </button>
              ))}
            </div>
          ) : (
            <>
              {step === 2 && <div className="mc-quote">“{factText.reply}”</div>}
              <button
                className="mc-primary"
                onClick={() =>
                  showSynthesis
                    ? visit(1, 3)
                    : step < 3
                      ? visit(step + 1)
                      : !revised
                        ? visit(2)
                        : signed
                          ? open('History')
                          : open('Review')
                }
              >
                {
                  [
                    'Compare the fixes',
                    showSynthesis ? 'See combined design' : 'Try the CLI case',
                    'Review handoff',
                    signed ? 'View versions' : revised ? 'Review direction' : 'Challenge the fix',
                  ][step]
                }
                <ArrowRight />
              </button>
              {revised && (
                <button className="mc-change" onClick={() => open('Correction')}>
                  Change the premise <GitBranch />
                </button>
              )}
            </>
          )}
          <div className="mc-sidebottom">
            <button onClick={() => open('Activity')}>
              <span className="mc-stack">
                <i>✳</i>
                <i>◈</i>
                <i>△</i>
              </span>
              Inspect team activity <ArrowUpRight />
            </button>
            <p>Illustrative memory records and agent responses. Refresh to reset.</p>
          </div>
        </aside>
      </div>
      {drawer && (
        <dialog
          ref={modal}
          aria-label={drawer}
          onCancel={() => open(null)}
          onClick={(e) => {
            if (e.target === e.currentTarget) open(null);
          }}
        >
          <section>
            <div className="mc-bar">
              <h2>
                {drawer === 'Activity'
                  ? 'Team activity'
                  : drawer === 'History'
                    ? 'Version history'
                    : drawer === 'Correction'
                      ? 'Change the premise'
                      : 'Review direction'}
              </h2>
              <button aria-label="Close" onClick={() => open(null)}>
                <X />
              </button>
            </div>
            {drawer === 'Activity' ? (
              <>
                <p>Scripted walkthrough · Select a finding to inspect the example.</p>
                {activity.map(([who, title, text, index, mode], i) => (
                  <button className="mc-record" key={i} onClick={() => visit(+index, +mode)}>
                    <small>{who}</small>
                    <b>
                      {title}
                      <ArrowUpRight />
                    </b>
                    <span>{text}</span>
                  </button>
                ))}
              </>
            ) : drawer === 'History' ? (
              <>
                <p>Open a revision to explore a different answer. Decisions last until refresh.</p>
                {versions
                  .map((v, i) => (
                    <button key={i} className="mc-record" onClick={() => restore(i)}>
                      <small>
                        v{i + 1} {active === i ? ' · Current' : ''}
                        {approved.includes(i) ? ' · Reviewed' : ''}
                      </small>
                      <b>
                        {i ? facts[v.fact].label : 'Original investigation'}
                        <ChevronRight />
                      </b>
                      <span>{v.event}</span>
                    </button>
                  ))
                  .reverse()}
              </>
            ) : drawer === 'Correction' ? (
              <div className="mc-replies">
                {facts.map((f, i) => (
                  <button key={i} disabled={i === fact} onClick={() => correct(i)}>
                    {f.reply}
                    {i === fact ? <Check /> : <ArrowRight />}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <p>{factText.rule}</p>
                <p>
                  Marks v{active + 1} as reviewed in this tab. No agent will run or change a repository.
                </p>
                <button
                  className="mc-primary"
                  onClick={() => {
                    approve([...approved, active]);
                    open(null);
                  }}
                >
                  Mark reviewed in preview <Check />
                </button>
              </>
            )}
          </section>
        </dialog>
      )}
    </div>
  );
}
