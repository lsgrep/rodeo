import React, { useState } from 'react';
import {
  Activity,
  CalendarClock,
  Compass,
  Filter,
  GitFork,
  ListChecks,
  MessagesSquare,
  Search,
  SlidersHorizontal,
  Workflow,
} from 'lucide-react';

interface GoalApproachCard {
  id: 'levers' | 'bottleneck' | 'triage';
  icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  name: string;
  formula: string;
  tagline: string;
  description: string;
  rules: [string, string];
  scenarioGoal: string;
  scenarioRouting: string;
  activeGear: 0 | 1 | 2 | 3;
}

const GOAL_APPROACHES: GoalApproachCard[] = [
  {
    id: 'levers',
    icon: GitFork,
    name: 'Independent levers',
    formula: 'Y = Σ Xᵢ  or  Π Xᵢ',
    tagline: 'Several independent changes could move the same metric.',
    description:
      'Estimate how much each change could help and check which assumptions matter most.',
    rules: [
      'Separate measured baselines from estimates',
      'Try a reversible change when the main signal is strong enough',
    ],
    scenarioGoal: 'Raise seven-day return visits from 22% to 35%',
    scenarioRouting:
      'Compare how many people a faster startup, a reminder or a saved workspace could bring back. Test reopening the last workspace with a small group first.',
    activeGear: 2,
  },
  {
    id: 'bottleneck',
    icon: Filter,
    name: 'Bottleneck analysis',
    formula: 'Y = min(C₁, C₂, …)',
    tagline: 'One slow step holds up the entire process.',
    description:
      'Measure each stage to find the constraint. Check again after a change to see where the delay moved.',
    rules: [
      'Confirm the bottleneck before proposing a fix',
      'Measure the full process after each change',
    ],
    scenarioGoal: 'Cut CI time from 18 minutes to under 5',
    scenarioRouting:
      'Trace the slowest path through CI. If tests spend 12 minutes waiting for a database lock, try isolating their fixtures before splitting up the type checks.',
    activeGear: 1,
  },
  {
    id: 'triage',
    icon: Activity,
    name: 'Root-cause diagnosis',
    formula: 'ΔY < 0 · Rival causes',
    tagline: 'Several explanations fit the same regression.',
    description:
      'Compare possible causes and look for the smallest check that rules one out.',
    rules: [
      'Test explanations against logs, database reads or a VM reproduction',
      'Keep unresolved questions open for another check',
    ],
    scenarioGoal: 'Find out why checkout retries charge customers twice',
    scenarioRouting:
      'Compare request timestamps with payment records. If both charges happen before the first webhook arrives, test concurrent requests against the receipt check.',
    activeGear: 1,
  },
];

const EPISTEMIC_GEARS = [
  {
    step: '01',
    name: 'Map the goal',
    detail: 'Choose a metric and record its starting value.',
  },
  {
    step: '02',
    name: 'Falsify Rivals',
    detail: 'Check which explanations fit the evidence.',
  },
  {
    step: '03',
    name: 'Choose a test',
    detail: 'Compare the potential impact, cost and risk of each proposal.',
  },
  {
    step: '04',
    name: 'Attribute & Shift',
    detail: 'Measure the result after release and decide what to try next.',
  },
];

export function GoalApproaches() {
  const [activeId, setActiveId] = useState<GoalApproachCard['id']>('triage');
  const active = GOAL_APPROACHES.find((item) => item.id === activeId) ?? GOAL_APPROACHES[0];

  return (
    <section id="approaches" className="home-section approaches-section" aria-labelledby="approaches-title">
      <div className="section-header">
        <span className="section-kicker">
          <Compass size={13} aria-hidden="true" /> Goals
        </span>
        <h2 id="approaches-title">See what changed in each run.</h2>
        <p className="section-lead">
          Pick a run in Orchestration to see its Problems, Actions and Results. Switch to All work for the
          whole goal. Explore the examples below to see how Rodeo chooses the next check.
        </p>
      </div>

      <div className="approaches-grid">
        {GOAL_APPROACHES.map((item) => {
          const Icon = item.icon;
          const isSelected = item.id === active.id;
          return (
            <article
              key={item.id}
              className={`approach-card ${isSelected ? 'is-selected' : ''}`}
              onClick={() => setActiveId(item.id)}
            >
              <div className="approach-card-top">
                <span className="approach-icon">
                  <Icon size={16} aria-hidden="true" />
                </span>
                <code className="approach-formula">{item.formula}</code>
              </div>
              <h3>{item.name}</h3>
              <p className="approach-tagline">{item.tagline}</p>
              <p className="approach-body">{item.description}</p>
              <ul className="approach-rules">
                {item.rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
              <button
                type="button"
                className="approach-inspect-btn"
                aria-pressed={isSelected}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveId(item.id);
                }}
              >
                {isSelected ? 'Showing example ↓' : 'Show example'}
              </button>
            </article>
          );
        })}
      </div>

      <div className="gears-console" aria-label="Example goal and current phase">
        <div className="gears-strip">
          {EPISTEMIC_GEARS.map((gear, index) => (
            <div key={gear.step} className={`gear-step ${index === active.activeGear ? 'is-active' : ''}`}>
              <div className="gear-step-head">
                <span className="gear-num">PHASE {gear.step}</span>
                {index === active.activeGear && <span className="gear-live-dot">CURRENT</span>}
              </div>
              <strong>{gear.name}</strong>
              <p>{gear.detail}</p>
            </div>
          ))}
        </div>

        <div className="routing-trace-bar" aria-live="polite">
          <div className="routing-trace-col">
            <span className="routing-label">EXAMPLE · {active.name.toUpperCase()}</span>
            <strong>“{active.scenarioGoal}”</strong>
          </div>
          <div className="routing-trace-col routing-trace-decision">
            <span className="routing-label">NEXT STEP</span>
            <p>{active.scenarioRouting}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

const features = [
  {
    icon: Workflow,
    name: 'Pipeline editor',
    tag: 'STRATEGY',
    description:
      'Edit the proposed stages on a canvas. Choose who works in parallel, what each agent can see and when the pipeline should pause for approval.',
    example:
      'Ask two agents for fixes in separate worktrees. Pause before the review to choose a judge, then compare the anonymous patches.',
  },
  {
    icon: Search,
    name: 'Session search',
    tag: 'RUNS',
    description:
      'Search across Claude Code, Codex and Antigravity transcripts, including indexed sessions started outside Rodeo. Open a match in Runs.',
    example:
      'Search for “idempotency_key” to find the exact turn where you diagnosed a race. Compare the transcript with the latest diff.',
  },
  {
    icon: MessagesSquare,
    name: 'Agent handoffs',
    tag: '@ MENTIONS',
    description:
      'Use @run, @pipeline or @problem in Quick Launch or a follow-up. The agent gets a snapshot of the selected context, including saved conversations.',
    example:
      'Attach Claude’s investigation to a Codex follow-up and ask for a failing test. Later replies stay in the original conversation.',
  },
  {
    icon: CalendarClock,
    name: 'Routines',
    tag: 'SCHEDULES',
    description:
      'Schedule recurring work or start it from a project event. Send plans and worktree changes to your Inbox for review.',
    example:
      'Every weekday morning, have an agent review failed CI checks and draft a plan for the failures that keep coming back.',
  },
  {
    icon: ListChecks,
    name: 'Saved checks',
    tag: 'EVIDENCE',
    description:
      'Reuse project commands and dated reports. Investigate with signed-out Chromium checks, read-only PostgreSQL queries, GA4 and Search Console.',
    example:
      'Attach a checkout stress test to a work plan. Run it against each revision and review the output before accepting the change.',
  },
  {
    icon: SlidersHorizontal,
    name: 'System Upgrades',
    tag: 'VERSIONS',
    description:
      'Describe changes to project settings, agent rules, routines or checks in plain language. Preview the diff and restore earlier versions.',
    example:
      'Mention an existing check and ask Rodeo to apply it to a second service. Review both projects before saving the change.',
  },
];

export function Features() {
  return (
    <section id="orchestration" className="home-section features" aria-labelledby="features-title">
      <div className="section-header">
        <span className="section-kicker">Workspace features</span>
        <h2 id="features-title">Pick up where an agent left off.</h2>
        <p className="section-lead">
          Switch between the transcript, live terminal and file diffs in Runs. A separate local process keeps agents
          and terminals alive when you restart the web server.
        </p>
      </div>

      <div className="feature-grid">
        {features.map(({ icon: Icon, name, tag, description, example }) => (
          <article key={name} className="feature-card">
            <div className="feature-card-top">
              <h3>
                <Icon size={18} aria-hidden="true" />
                {name}
              </h3>
              <span className="feature-tag">{tag}</span>
            </div>
            <p>{description}</p>
            <details>
              <summary>
                Workflow example<span className="feature-name"> for {name}</span>
              </summary>
              <p>{example}</p>
            </details>
          </article>
        ))}
      </div>
    </section>
  );
}
