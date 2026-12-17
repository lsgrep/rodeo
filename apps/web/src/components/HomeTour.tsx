import React, { useState } from 'react';
import { Maximize2, Network } from 'lucide-react';

export interface ProductShowcaseStage {
  id: 'goal-canvas' | 'pipeline-strategy' | 'quick-launch' | 'run-review';
  step: string;
  label: string;
  kicker: string;
  routeLabel: string;
  alt: string;
  caption: string;
}

export const PRODUCT_STAGES: ProductShowcaseStage[] = [
  {
    id: 'goal-canvas',
    step: '01',
    label: 'Goal runs',
    kicker: 'Map & timeline',
    routeLabel: 'Goals · Orchestration',
    alt: 'Goal map connecting a checkout retry problem to a verified finding, a proposed fix and its review',
    caption:
      'Choose a run to see what changed. Follow the map from the original problem to each finding, or switch to Timeline to read the decisions in order.',
  },
  {
    id: 'quick-launch',
    step: '02',
    label: 'Quick Launch',
    kicker: 'Solo or pipeline',
    routeLabel: 'Inbox · Quick Launch',
    alt: 'Inbox prompt asking for independent checkout fixes with Codex and an isolated worktree selected',
    caption:
      'Pick an agent, model, effort and worktree. Quick Launch keeps your settings for a Solo run or proposes a pipeline for you to approve before work starts.',
  },
  {
    id: 'pipeline-strategy',
    step: '03',
    label: 'Pipeline editor',
    kicker: 'Blind review',
    routeLabel: 'Pipelines · Strategy',
    alt: 'Pipeline canvas with Codex and Claude working in parallel, an Antigravity judge and three checkout criteria',
    caption:
      'Edit stages, agents and approval points on the canvas. Here, Codex and Claude Code work in separate worktrees and Antigravity reviews both solutions without author names.',
  },
  {
    id: 'run-review',
    step: '04',
    label: 'Remote review',
    kicker: 'Runs & diffs',
    routeLabel: 'Runs · Remote workspace',
    alt: 'Checkout diff in a remote workspace with round-trip latency, transcript and terminal tabs, and a follow-up composer',
    caption:
      'Check the device name and connection latency, inspect the diff, then use @ in a follow-up to bring in another run. Open Details for more run actions.',
  },
];

export function Tour() {
  const [selected, setSelected] = useState(0);
  const current = PRODUCT_STAGES[selected];

  return (
    <section className="workbench-section" aria-label="Workspace demos">
      <div className="workbench-frame">
        <div className="workbench-topbar">
          <div className="workbench-window-meta">
            <span className="wb-traffic" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="wb-daemon-id">{current.routeLabel}</span>
          </div>

          <div className="workbench-tabs" role="group" aria-label="Rodeo product views">
            {PRODUCT_STAGES.map((stage, idx) => (
              <button
                key={stage.id}
                type="button"
                aria-pressed={idx === selected}
                data-shot={`/demos/${stage.id}-dark.webp`}
                onClick={() => setSelected(idx)}
                className="workbench-tab"
              >
                <span className="wb-tab-num">{stage.step}</span>
                <span>{stage.label}</span>
              </button>
            ))}
          </div>

          <div className="workbench-agents-pill" aria-label="Connected local CLIs">
            <span className="wb-cli-dot wb-cli-claude">claude</span>
            <span className="wb-cli-dot wb-cli-codex">codex</span>
            <span className="wb-cli-dot wb-cli-agy">agy</span>
          </div>
        </div>

        <div className="product-shot-stage">
          {['dark', 'light'].map((variant) => {
            const src = `/demos/${current.id}-${variant}.webp`;
            return (
              <a
                key={src}
                className={`product-shot-link product-shot-${variant}`}
                href={src}
                target="_blank"
                rel="noopener"
                aria-label={`Open ${current.label} at full size in a new tab`}
                aria-describedby="tour-description"
              >
                <img className="product-shot" src={src} width={1360} height={850} alt={current.alt} />
                <Maximize2 size={15} aria-hidden="true" />
              </a>
            );
          })}
        </div>

        <div className="workbench-footer">
          <div className="wb-footer-kicker">
            <Network size={14} aria-hidden="true" />
            <span>{current.kicker}</span>
          </div>
          <p id="tour-description" aria-live="polite">
            {current.caption}
          </p>
        </div>
      </div>
    </section>
  );
}
