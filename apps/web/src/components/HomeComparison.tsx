import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CircleDot,
  Minus,
  Scale,
  ShieldCheck,
} from 'lucide-react';

export type MatrixStatus = 'shipped' | 'partial' | 'none';
export type MatrixCategory = 'outcomes' | 'execution' | 'reach';

export interface MatrixCell {
  status: MatrixStatus;
  detail: string;
}

export interface ComparisonRow {
  id: string;
  category: MatrixCategory;
  differentiator?: boolean;
  capability: string;
  whyItMatters: string;
  rodeo: MatrixCell;
  providerApps: MatrixCell;
  ideForge: MatrixCell;
  ossLaunchers: MatrixCell;
  analyticsAgents: MatrixCell;
}

export const COMPARISON_COLUMNS = [
  {
    key: 'rodeo',
    name: 'Rodeo',
    examples: 'Local agents, pipelines & goals',
    highlight: true,
  },
  {
    key: 'providerApps',
    name: 'Provider Apps',
    examples: 'Claude Code · Codex app · Antigravity',
    highlight: false,
  },
  {
    key: 'ideForge',
    name: 'IDE & Forge Suites',
    examples: 'Cursor · GitHub Agent HQ',
    highlight: false,
  },
  {
    key: 'ossLaunchers',
    name: 'OSS Launchers',
    examples: 'T3 Code · Paradev · Emdash',
    highlight: false,
  },
  {
    key: 'analyticsAgents',
    name: 'Analytics Agents',
    examples: 'PostHog AI · Amplitude',
    highlight: false,
  },
] as const;

export const COMPARISON_ROWS: ComparisonRow[] = [
  {
    id: 'parallel-worktrees',
    category: 'execution',
    capability: 'Parallel isolated Git worktrees',
    whyItMatters: 'Separate candidate edits without branch or working-tree collisions.',
    rodeo: {
      status: 'shipped',
      detail: 'Isolated, shared, or integration stage worktrees',
    },
    providerApps: {
      status: 'shipped',
      detail: 'Built-in --worktree & per-thread worktrees',
    },
    ideForge: {
      status: 'shipped',
      detail: 'Local worktrees & remote cloud branches',
    },
    ossLaunchers: {
      status: 'shipped',
      detail: 'Per-task local worktrees across CLIs',
    },
    analyticsAgents: {
      status: 'none',
      detail: 'No repository execution',
    },
  },
  {
    id: 'multi-vendor-byo',
    category: 'execution',
    capability: 'Multi-vendor CLIs with 0% token markup',
    whyItMatters: 'Run competing frontier models on subscriptions you already own.',
    rodeo: {
      status: 'shipped',
      detail: 'Drives local Claude Code, Codex & Antigravity CLIs',
    },
    providerApps: {
      status: 'none',
      detail: 'Single vendor’s own agent & models only',
    },
    ideForge: {
      status: 'partial',
      detail: 'Multi-model, gated by seat plans or usage credits',
    },
    ossLaunchers: {
      status: 'shipped',
      detail: 'BYO CLI subscriptions with zero markup',
    },
    analyticsAgents: {
      status: 'none',
      detail: 'Hosted analytics SaaS',
    },
  },
  {
    id: 'blind-cross-vendor-judge',
    category: 'outcomes',
    differentiator: true,
    capability: 'Blind cross-vendor judging & hybrid synthesis',
    whyItMatters: 'Prevent model self-preference and fluent prose from beating passing checks.',
    rodeo: {
      status: 'shipped',
      detail: 'Randomized, author-redacted judge across CLIs + synthesis',
    },
    providerApps: {
      status: 'none',
      detail: 'Single-vendor self-review only',
    },
    ideForge: {
      status: 'partial',
      detail: 'Cursor judges in-IDE runs; GitHub leaves comparison to user',
    },
    ossLaunchers: {
      status: 'none',
      detail: 'Manual side-by-side human diffing',
    },
    analyticsAgents: {
      status: 'none',
      detail: 'Scores product A/B variants only',
    },
  },
  {
    id: 'verified-product-evidence',
    category: 'outcomes',
    differentiator: true,
    capability: 'Product & infra evidence with independent verifier',
    whyItMatters: 'Falsify root-cause guesses on real data before writing code.',
    rodeo: {
      status: 'shipped',
      detail: 'GA4, Search Console, read-only Postgres, Chromium & fresh verifier',
    },
    providerApps: {
      status: 'partial',
      detail: 'Raw MCP tool calls without independent verifier gate',
    },
    ideForge: {
      status: 'partial',
      detail: 'Raw MCP tool calls without independent verifier gate',
    },
    ossLaunchers: {
      status: 'none',
      detail: 'Terminal & Git diff context only',
    },
    analyticsAgents: {
      status: 'partial',
      detail: 'Own event store only; no repo or VM verification',
    },
  },
  {
    id: 'exclude-self-reports',
    category: 'outcomes',
    differentiator: true,
    capability: 'Hard gate blocking agent self-reported metrics',
    whyItMatters: 'Agents routinely claim an issue or metric improved without primary proof.',
    rodeo: {
      status: 'shipped',
      detail: 'Agent-reported numbers never satisfy goal targets',
    },
    providerApps: {
      status: 'none',
      detail: 'Prompt instructions only; no ledger rule',
    },
    ideForge: {
      status: 'none',
      detail: 'Prompt instructions only; no ledger rule',
    },
    ossLaunchers: {
      status: 'none',
      detail: 'No metric or verification ledger',
    },
    analyticsAgents: {
      status: 'partial',
      detail: 'Telemetry-sourced, unlinked to agent claims',
    },
  },
  {
    id: 'post-release-attribution',
    category: 'outcomes',
    differentiator: true,
    capability: 'Post-release Goal → Action → Result loop',
    whyItMatters: 'Verify whether a shipped diff moved the target metric or stayed inconclusive.',
    rodeo: {
      status: 'shipped',
      detail: 'Dated pre/post readings, overlap checks & automatic problem reopen',
    },
    providerApps: {
      status: 'none',
      detail: 'Stops at commit or merged PR',
    },
    ideForge: {
      status: 'none',
      detail: 'Stops at PR review & merge',
    },
    ossLaunchers: {
      status: 'none',
      detail: 'Stops at PR merge',
    },
    analyticsAgents: {
      status: 'partial',
      detail: 'Controlled experiments, unlinked to candidate code runs',
    },
  },
  {
    id: 'cross-cli-search-quota',
    category: 'execution',
    capability: 'Cross-vendor history search & zero-prompt quota view',
    whyItMatters: 'Find past diagnoses across every CLI and schedule routines within rate limits.',
    rodeo: {
      status: 'shipped',
      detail: 'SQLite FTS5 across Claude, Codex & agy + live CLI quota check',
    },
    providerApps: {
      status: 'none',
      detail: 'Searches own vendor transcripts only',
    },
    ideForge: {
      status: 'none',
      detail: 'Scoped to IDE or forge sessions',
    },
    ossLaunchers: {
      status: 'partial',
      detail: 'Unified thread lists in select apps',
    },
    analyticsAgents: {
      status: 'none',
      detail: 'Analytics chat history only',
    },
  },
  {
    id: 'remote-access',
    category: 'reach',
    capability: 'Remote access to active work',
    whyItMatters: 'Review work and respond to an agent while away from your desk.',
    rodeo: {
      status: 'shipped',
      detail: 'Open a connected workspace from the rdo.run dashboard',
    },
    providerApps: {
      status: 'shipped',
      detail: 'Hosted cloud sandboxes, cron triggers & web/mobile',
    },
    ideForge: {
      status: 'shipped',
      detail: 'Cloud agents, iOS & Slack/GitHub steering',
    },
    ossLaunchers: {
      status: 'partial',
      detail: 'Remote relay or SSH in T3 Code & Paradev',
    },
    analyticsAgents: {
      status: 'shipped',
      detail: 'Always-on hosted cloud',
    },
  },
  {
    id: 'platform-team-footprint',
    category: 'reach',
    capability: 'Cross-platform OS, issue queues & multiplayer',
    whyItMatters: 'Match your team’s OS, issue tracker, and shared review workflow.',
    rodeo: {
      status: 'partial',
      detail: 'macOS and Linux with GitLab & Jira queues. Goals require Apple Silicon.',
    },
    providerApps: {
      status: 'shipped',
      detail: 'macOS, Windows, Linux & web',
    },
    ideForge: {
      status: 'shipped',
      detail: 'Cross-platform + shared multiplayer team threads',
    },
    ossLaunchers: {
      status: 'shipped',
      detail: 'Mostly cross-platform + GitHub/Linear/Jira intake',
    },
    analyticsAgents: {
      status: 'shipped',
      detail: 'Browser-based team workspaces',
    },
  },
];

const LENSES: Array<{ id: 'all' | MatrixCategory; label: string; count: number }> = [
  { id: 'all', label: 'All features', count: COMPARISON_ROWS.length },
  {
    id: 'outcomes',
    label: 'Verification & outcomes',
    count: COMPARISON_ROWS.filter((r) => r.category === 'outcomes').length,
  },
  {
    id: 'execution',
    label: 'Multi-vendor execution',
    count: COMPARISON_ROWS.filter((r) => r.category === 'execution').length,
  },
  {
    id: 'reach',
    label: 'Remote access & platforms',
    count: COMPARISON_ROWS.filter((r) => r.category === 'reach').length,
  },
];

const STATUS_META: Record<
  MatrixStatus,
  {
    label: string;
    className: string;
    Icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  }
> = {
  shipped: { label: 'Shipped', className: 'matrix-badge-shipped', Icon: CheckCircle2 },
  partial: { label: 'Partial', className: 'matrix-badge-partial', Icon: CircleDot },
  none: { label: 'Not built in', className: 'matrix-badge-none', Icon: Minus },
};

function CellContent({ cell }: { cell: MatrixCell }) {
  const { label, className, Icon } = STATUS_META[cell.status];
  return (
    <div className="matrix-cell-inner">
      <span className={`matrix-badge ${className}`}>
        <Icon size={12} aria-hidden="true" />
        <span>{label}</span>
      </span>
      <span className="matrix-cell-detail">{cell.detail}</span>
    </div>
  );
}

export function ComparisonMatrix() {
  const [lens, setLens] = useState<'all' | MatrixCategory>('all');
  const visibleRows = lens === 'all' ? COMPARISON_ROWS : COMPARISON_ROWS.filter((row) => row.category === lens);

  return (
    <section id="comparison" className="home-section comparison-section" aria-labelledby="comparison-title">
      <div className="comparison-head-row">
        <div className="section-header">
          <span className="section-kicker">
            <Scale size={13} aria-hidden="true" /> Comparison
          </span>
          <h2 id="comparison-title">Which parts of your workflow does Rodeo cover?</h2>
          <p className="section-lead">
            Compare how tools run agents, check their work and measure results. Features vary by product and plan.
          </p>
        </div>

        <div className="matrix-legend" aria-label="Matrix status legend">
          <span className="matrix-badge matrix-badge-shipped">
            <CheckCircle2 size={12} aria-hidden="true" /> Shipped
          </span>
          <span className="matrix-badge matrix-badge-partial">
            <CircleDot size={12} aria-hidden="true" /> Partial / scoped
          </span>
          <span className="matrix-badge matrix-badge-none">
            <Minus size={12} aria-hidden="true" /> Not built in
          </span>
        </div>
      </div>

      <div className="matrix-filter-bar" role="group" aria-label="Filter comparison capabilities">
        {LENSES.map((item) => (
          <button
            key={item.id}
            type="button"
            className="matrix-filter-btn"
            aria-pressed={lens === item.id}
            onClick={() => setLens(item.id)}
          >
            <span>{item.label}</span>
            <span className="matrix-filter-count">{item.count}</span>
          </button>
        ))}
      </div>

      <div className="matrix-scroll-frame" role="region" aria-labelledby="comparison-title" tabIndex={0}>
        <table className="comparison-table">
          <thead>
            <tr>
              <th scope="col" className="matrix-col-capability">
                <span>Workflow capability</span>
                <small>From diagnosis to post-release proof</small>
              </th>
              {COMPARISON_COLUMNS.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  className={col.highlight ? 'matrix-col-rodeo' : 'matrix-col-peer'}
                >
                  <span>{col.name}</span>
                  <small>{col.examples}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={row.id} className={row.differentiator ? 'matrix-row-moat' : undefined}>
                <th scope="row" className="matrix-cap-cell">
                  <div className="matrix-cap-head">
                    <strong>{row.capability}</strong>
                    {row.differentiator && <span className="matrix-moat-pill">Core differentiator</span>}
                  </div>
                  <p>{row.whyItMatters}</p>
                </th>
                <td className="matrix-rodeo-cell">
                  <CellContent cell={row.rodeo} />
                </td>
                <td>
                  <CellContent cell={row.providerApps} />
                </td>
                <td>
                  <CellContent cell={row.ideForge} />
                </td>
                <td>
                  <CellContent cell={row.ossLaunchers} />
                </td>
                <td>
                  <CellContent cell={row.analyticsAgents} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="fit-guide-grid" aria-label="Product fit and current gaps">
        <article className="fit-card fit-card-strong">
          <div className="fit-card-head">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>CHOOSE RODEO WHEN</span>
          </div>
          <h3>You want to follow a change from diagnosis to release.</h3>
          <ul>
            <li>Run Claude Code, Codex or Antigravity with your existing subscriptions and no token markup.</li>
            <li>Ask a fresh reviewer to check evidence and compare anonymous proposals.</li>
            <li>Keep a local record of decisions, releases and measurements in SQLite.</li>
          </ul>
        </article>

        <article className="fit-card fit-card-honest">
          <div className="fit-card-head">
            <AlertCircle size={17} aria-hidden="true" />
            <span>Setup requirements</span>
          </div>
          <h3>What you’ll need on your machine</h3>
          <ul>
            <li>Use macOS or Linux with Git, Node.js 24+ and at least one signed-in agent CLI. Interactive terminals need Python 3.</li>
            <li>Goals and investigations run in disposable VMs on an Apple Silicon Mac with Apple Container.</li>
            <li>For remote access, connect your computer to your Rodeo account and keep it awake and online.</li>
          </ul>
        </article>
      </div>
    </section>
  );
}
