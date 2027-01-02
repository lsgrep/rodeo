import { useHomeText } from '../homeLocales/context';
import React, { useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  Brain,
  ChartLine,
  ChartColumn,
  ChevronRight,
  CalendarClock,
  CircleDot,
  Compass,
  Filter,
  GitFork,
  GitMerge,
  GitPullRequest,
  Inbox,
  ListPlus,
  Plug,
  Rocket,
  Terminal,
  Ticket,
  type LucideIcon,
  MessagesSquare,
  Search,
  SlidersHorizontal,
  Workflow,
} from 'lucide-react';

import english from '../homeLocales/en';
import { demoClip } from '../siteLinks';
import { shouldInterceptNavigation } from '../routing';
import { Button } from './ui/button';
import { Demo } from './HomeTour';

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

export function GoalApproaches({ guideHref }: { guideHref: string }) {
  const t = useHomeText();
  const GOAL_APPROACHES: GoalApproachCard[] = [
    {
      id: 'levers',
      icon: GitFork,
      name: t.leversName,
      formula: t.leversFormula,
      tagline: t.leversTag,
      description: t.leversDetail,
      rules: [t.leversBaseline, t.leversTrial],
      scenarioGoal: t.leversGoal,
      scenarioRouting: t.leversRoute,
      activeGear: 2,
    },
    {
      id: 'bottleneck',
      icon: Filter,
      name: t.bottleName,
      formula: 'Y = min(C₁, C₂, …)',
      tagline: t.bottleTag,
      description: t.bottleDetail,
      rules: [t.bottleConfirm, t.bottleMeasure],
      scenarioGoal: t.bottleGoal,
      scenarioRouting: t.bottleRoute,
      activeGear: 1,
    },
    {
      id: 'triage',
      icon: Activity,
      name: t.rootName,
      formula: t.rivalFormula,
      tagline: t.rootTag,
      description: t.rootDetail,
      rules: [t.rootVerify, t.rootOpen],
      scenarioGoal: t.rootGoal,
      scenarioRouting: t.rootRoute,
      activeGear: 1,
    },
  ];

  const EPISTEMIC_GEARS = [
    {
      step: '01',
      name: t.mapGoal,
      detail: t.mapDetail,
    },
    {
      step: '02',
      name: t.exclude,
      detail: t.excludeDetail,
    },
    {
      step: '03',
      name: t.chooseTest,
      detail: t.chooseDetail,
    },
    {
      step: '04',
      name: t.assess,
      detail: t.assessDetail,
    },
  ];

  const [activeId, setActiveId] = useState<GoalApproachCard['id']>('triage');
  const active = GOAL_APPROACHES.find((item) => item.id === activeId) ?? GOAL_APPROACHES[0];

  return (
    <section id="approaches" className="home-section approaches-section" aria-labelledby="approaches-title">
      <div className="section-header">
        <span className="section-kicker">
          <Compass size={13} aria-hidden="true" /> {t.goals}
        </span>
        <h2 id="approaches-title">{t.goalTitle}</h2>
        <p className="section-lead">{t.goalIntro}</p>
        <a className="workflow-guide" href={guideHref}>
          {t.goalGuide} <ArrowRight size={15} aria-hidden="true" />
        </a>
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
              <Button
                variant="ghost"
                className="approach-inspect-btn"
                aria-pressed={isSelected}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveId(item.id);
                }}
              >
                {isSelected ? t.showing : t.show}
              </Button>
            </article>
          );
        })}
      </div>

      <div className="gears-console" aria-label={t.goalPhase}>
        <div className="gears-strip">
          {EPISTEMIC_GEARS.map((gear, index) => (
            <div key={gear.step} className={`gear-step ${index === active.activeGear ? 'is-active' : ''}`}>
              <div className="gear-step-head">
                <span className="gear-num">
                  {t.phase} {gear.step}
                </span>
                {index === active.activeGear && <span className="gear-live-dot">{t.current}</span>}
              </div>
              <strong>{gear.name}</strong>
              <p>{gear.detail}</p>
            </div>
          ))}
        </div>

        <div className="routing-trace-bar" aria-live="polite">
          <div className="routing-trace-col">
            <span className="routing-label">
              {t.sample} · {active.name.toUpperCase()}
            </span>
            <strong>“{active.scenarioGoal}”</strong>
          </div>
          <div className="routing-trace-col routing-trace-decision">
            <span className="routing-label">{t.nextStep}</span>
            <p>{active.scenarioRouting}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export interface Feature {
  id: DemoId;
  icon: LucideIcon;
  label: string;
  description: string;
}

export function demoChapters(t: typeof english) {
  return [
    {
      title: t.taskTitle,
      items: [
        { id: 'quick-launch', icon: Rocket, label: 'Quick Launch', description: t.taskBody },
        { id: 'inbox', icon: Inbox, label: t.launchLabel, description: t.launchCaption },
        { id: 'queue', icon: ListPlus, label: t.queue, description: t.queueBody },
        { id: 'terminal', icon: Terminal, label: t.terminal, description: t.terminalBody },
      ],
    },
    {
      title: t.compareFixes,
      items: [
        { id: 'pipeline', icon: Workflow, label: t.pipelineLabel, description: t.pipelineCaption },
        { id: 'goals', icon: Compass, label: t.deepSolveTitle, description: t.goalCaption },
        { id: 'worktrees', icon: GitFork, label: t.worktrees, description: t.painWorktreesAnswer },
        { id: 'results', icon: ChartLine, label: t.results, description: t.resultsBody },
      ],
    },
    {
      title: t.keepContext,
      items: [
        { id: 'search', icon: Search, label: t.searchName, description: t.searchDetail },
        { id: 'handoff', icon: MessagesSquare, label: t.handoffName, description: t.handoffDetail },
        { id: 'memory', icon: Brain, label: 'Rodeo Memory', description: t.memoryBody },
      ],
    },
    {
      title: t.fromTicket,
      items: [
        { id: 'github-issues', icon: CircleDot, label: 'GitHub Issues', description: t.issuesBody },
        { id: 'github-pr', icon: GitPullRequest, label: 'GitHub Pull Requests', description: t.pullRequestsBody },
        { id: 'gitlab', icon: GitMerge, label: 'GitLab Merge Requests', description: t.mergeRequestsBody },
        { id: 'jira', icon: Ticket, label: 'Jira', description: t.jiraBody },
      ],
    },
    {
      title: t.automate,
      items: [
        { id: 'routines', icon: CalendarClock, label: t.routineName, description: t.routineDetail },
        { id: 'upgrades', icon: SlidersHorizontal, label: t.upgradeName, description: t.upgradeDetail },
      ],
    },
    {
      title: t.yourAgents,
      items: [
        { id: 'agents', icon: Bot, label: t.agentDefaults, description: t.agentBody },
        { id: 'usage', icon: ChartColumn, label: t.usage, description: t.usageBody },
        { id: 'acp', icon: Plug, label: t.acp, description: t.acpBody },
      ],
    },
  ] as const;
}

export const demoIds = ['workspace', ...demoChapters(english).flatMap(({ items }) => items.map(item => item.id)), 'review'] as const;
export type DemoId = typeof demoIds[number];

function Chapter({ title, items }: { title: string; items: readonly Feature[] }) {
  const t = useHomeText();
  const [selected, setSelected] = useState(0);
  const current = items[selected];
  const chapterId = 'demo-' + items[0].id;

  return (
    <article className="demo-chapter" aria-labelledby={chapterId}>
      <div className="demo-copy">
        <h2 id={chapterId}>{title}</h2>
        {items.map(({ id, label, description, icon: Icon }, index) => (
          <div className="demo-choice" key={id}>
            <h3>
              <a
                href={demoClip(id)}
                target="_blank"
                rel="noopener"
                title={selected === index ? t.openImage.replace('{label}', label) : undefined}
                aria-current={selected === index || undefined}
                aria-controls={chapterId + '-screen'}
                onClick={event => {
                  if (selected === index || !shouldInterceptNavigation(event)) return;
                  event.preventDefault();
                  setSelected(index);
                }}
              >
                <Icon size={17} aria-hidden="true" />
                {label}
                <ChevronRight size={16} aria-hidden="true" />
              </a>
            </h3>
            <p>{description}</p>
          </div>
        ))}
      </div>
      <div id={chapterId + '-screen'}>
        <Demo key={current.id} {...current} />
      </div>
    </article>
  );
}

export function Features() {
  const t = useHomeText();
  return (
    <section id="orchestration" className="demo-chapters" aria-label={t.workspaceFeatures}>
      {demoChapters(t).map(chapter => <Chapter key={chapter.items[0].id} {...chapter} />)}
    </section>
  );
}
