import { Button } from './ui/button';
import { useHomeText } from '../homeLocales/context';
import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, CircleDot, Minus, Scale, ShieldCheck } from 'lucide-react';

export type MatrixStatus = 'shipped' | 'partial' | 'none';
export type MatrixCategory = 'outcomes' | 'context' | 'execution' | 'reach';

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

const STATUS_META: Record<
  MatrixStatus,
  {
    label: 'shipped' | 'partial' | 'none';
    className: string;
    Icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  }
> = {
  shipped: { label: 'shipped', className: 'matrix-badge-shipped', Icon: CheckCircle2 },
  partial: { label: 'partial', className: 'matrix-badge-partial', Icon: CircleDot },
  none: { label: 'none', className: 'matrix-badge-none', Icon: Minus },
};

function CellContent({ cell }: { cell: MatrixCell }) {
  const t = useHomeText();
  const { label, className, Icon } = STATUS_META[cell.status];
  return (
    <div className="matrix-cell-inner">
      <span className={`matrix-badge ${className}`}>
        <Icon size={12} aria-hidden="true" />
        <span>{t[label]}</span>
      </span>
      <span className="matrix-cell-detail">{cell.detail}</span>
    </div>
  );
}

export function ComparisonMatrix() {
  const t = useHomeText();
  const COMPARISON_COLUMNS = [
    {
      key: 'rodeo',
      name: 'Rodeo',
      examples: t.localAgents,
      highlight: true,
    },
    {
      key: 'providerApps',
      name: t.providers,
      examples: 'Claude Code · Codex app · Antigravity',
      highlight: false,
    },
    {
      key: 'ideForge',
      name: t.ide,
      examples: 'Cursor · GitHub Agent HQ',
      highlight: false,
    },
    {
      key: 'ossLaunchers',
      name: t.oss,
      examples: 'T3 Code · Paradev · Emdash',
      highlight: false,
    },
    {
      key: 'analyticsAgents',
      name: t.analytics,
      examples: 'PostHog AI · Amplitude',
      highlight: false,
    },
  ] as const;

  const COMPARISON_ROWS: ComparisonRow[] = [
    {
      id: 'parallel-worktrees',
      category: 'execution',
      capability: t.trees,
      whyItMatters: t.treesWhy,
      rodeo: {
        status: 'shipped',
        detail: t.treesRodeo,
      },
      providerApps: {
        status: 'shipped',
        detail: t.treesProvider,
      },
      ideForge: {
        status: 'shipped',
        detail: t.treesIde,
      },
      ossLaunchers: {
        status: 'shipped',
        detail: t.treesOss,
      },
      analyticsAgents: {
        status: 'none',
        detail: t.treesAnalytics,
      },
    },
    {
      id: 'multi-vendor-byo',
      category: 'execution',
      capability: t.vendors,
      whyItMatters: t.vendorsWhy,
      rodeo: {
        status: 'shipped',
        detail: t.vendorsRodeo,
      },
      providerApps: {
        status: 'none',
        detail: t.vendorsProvider,
      },
      ideForge: {
        status: 'partial',
        detail: t.vendorsIde,
      },
      ossLaunchers: {
        status: 'shipped',
        detail: t.vendorsOss,
      },
      analyticsAgents: {
        status: 'none',
        detail: t.vendorsAnalytics,
      },
    },
    {
      id: 'project-context',
      category: 'context',
      capability: t.contextName,
      whyItMatters: t.contextWhy,
      rodeo: { status: 'shipped', detail: t.contextRodeo },
      providerApps: { status: 'partial', detail: t.contextProvider },
      ideForge: { status: 'partial', detail: t.contextIde },
      ossLaunchers: { status: 'partial', detail: t.contextOss },
      analyticsAgents: { status: 'partial', detail: t.contextAnalytics },
    },
    {
      id: 'workspace-mentions',
      category: 'context',
      capability: t.mentions,
      whyItMatters: t.mentionsWhy,
      rodeo: { status: 'shipped', detail: t.mentionsRodeo },
      providerApps: { status: 'partial', detail: t.mentionsProvider },
      ideForge: { status: 'partial', detail: t.mentionsIde },
      ossLaunchers: { status: 'partial', detail: t.mentionsOss },
      analyticsAgents: { status: 'partial', detail: t.mentionsAnalytics },
    },
    {
      id: 'agent-context-handoffs',
      category: 'context',
      capability: t.transfer,
      whyItMatters: t.transferWhy,
      rodeo: { status: 'shipped', detail: t.transferRodeo },
      providerApps: { status: 'partial', detail: t.transferProvider },
      ideForge: { status: 'partial', detail: t.transferIde },
      ossLaunchers: { status: 'partial', detail: t.transferOss },
      analyticsAgents: { status: 'partial', detail: t.transferAnalytics },
    },
    {
      id: 'blind-cross-vendor-judge',
      category: 'outcomes',
      differentiator: true,
      capability: t.judgeName,
      whyItMatters: t.judgeWhy,
      rodeo: {
        status: 'shipped',
        detail: t.judgeRodeo,
      },
      providerApps: {
        status: 'none',
        detail: t.judgeProvider,
      },
      ideForge: {
        status: 'partial',
        detail: t.judgeIde,
      },
      ossLaunchers: {
        status: 'none',
        detail: t.judgeOss,
      },
      analyticsAgents: {
        status: 'none',
        detail: t.judgeAnalytics,
      },
    },
    {
      id: 'verified-product-evidence',
      category: 'outcomes',
      differentiator: true,
      capability: t.proof,
      whyItMatters: t.proofWhy,
      rodeo: {
        status: 'shipped',
        detail: t.proofRodeo,
      },
      providerApps: {
        status: 'partial',
        detail: t.proofMcp,
      },
      ideForge: {
        status: 'partial',
        detail: t.proofMcp,
      },
      ossLaunchers: {
        status: 'none',
        detail: t.proofOss,
      },
      analyticsAgents: {
        status: 'partial',
        detail: t.proofAnalytics,
      },
    },
    {
      id: 'exclude-self-reports',
      category: 'outcomes',
      differentiator: true,
      capability: t.metrics,
      whyItMatters: t.metricsWhy,
      rodeo: {
        status: 'shipped',
        detail: t.metricsRodeo,
      },
      providerApps: {
        status: 'none',
        detail: t.metricsPrompt,
      },
      ideForge: {
        status: 'none',
        detail: t.metricsPrompt,
      },
      ossLaunchers: {
        status: 'none',
        detail: t.metricsOss,
      },
      analyticsAgents: {
        status: 'partial',
        detail: t.metricsAnalytics,
      },
    },
    {
      id: 'post-release-attribution',
      category: 'outcomes',
      differentiator: true,
      capability: t.loop,
      whyItMatters: t.loopWhy,
      rodeo: {
        status: 'shipped',
        detail: t.loopRodeo,
      },
      providerApps: {
        status: 'none',
        detail: t.loopProvider,
      },
      ideForge: {
        status: 'none',
        detail: t.loopIde,
      },
      ossLaunchers: {
        status: 'none',
        detail: t.loopOss,
      },
      analyticsAgents: {
        status: 'partial',
        detail: t.loopAnalytics,
      },
    },
    {
      id: 'cross-cli-search-quota',
      category: 'execution',
      capability: t.history,
      whyItMatters: t.historyWhy,
      rodeo: {
        status: 'shipped',
        detail: t.historyRodeo,
      },
      providerApps: {
        status: 'none',
        detail: t.historyProvider,
      },
      ideForge: {
        status: 'none',
        detail: t.historyIde,
      },
      ossLaunchers: {
        status: 'partial',
        detail: t.historyOss,
      },
      analyticsAgents: {
        status: 'none',
        detail: t.historyAnalytics,
      },
    },
    {
      id: 'remote-access',
      category: 'reach',
      capability: t.reachName,
      whyItMatters: t.reachWhy,
      rodeo: {
        status: 'shipped',
        detail: t.reachRodeo,
      },
      providerApps: {
        status: 'shipped',
        detail: t.reachProvider,
      },
      ideForge: {
        status: 'shipped',
        detail: t.reachIde,
      },
      ossLaunchers: {
        status: 'partial',
        detail: t.reachOss,
      },
      analyticsAgents: {
        status: 'shipped',
        detail: t.reachAnalytics,
      },
    },
    {
      id: 'platform-team-footprint',
      category: 'reach',
      capability: t.platform,
      whyItMatters: t.platformWhy,
      rodeo: {
        status: 'partial',
        detail: t.platformRodeo,
      },
      providerApps: {
        status: 'shipped',
        detail: t.platformProvider,
      },
      ideForge: {
        status: 'shipped',
        detail: t.platformIde,
      },
      ossLaunchers: {
        status: 'shipped',
        detail: t.platformOss,
      },
      analyticsAgents: {
        status: 'shipped',
        detail: t.platformAnalytics,
      },
    },
  ];

  const LENSES: Array<{ id: 'all' | MatrixCategory; label: string; count: number }> = [
    { id: 'all', label: t.allFeatures, count: COMPARISON_ROWS.length },
    {
      id: 'context',
      label: t.projectContext,
      count: COMPARISON_ROWS.filter((r) => r.category === 'context').length,
    },
    {
      id: 'outcomes',
      label: t.verification,
      count: COMPARISON_ROWS.filter((r) => r.category === 'outcomes').length,
    },
    {
      id: 'execution',
      label: t.execution,
      count: COMPARISON_ROWS.filter((r) => r.category === 'execution').length,
    },
    {
      id: 'reach',
      label: t.platforms,
      count: COMPARISON_ROWS.filter((r) => r.category === 'reach').length,
    },
  ];

  const [lens, setLens] = useState<'all' | MatrixCategory>('all');
  // Lead with what sets Rodeo apart. Array.sort keeps the rest in order.
  const orderedRows = [...COMPARISON_ROWS].sort((a, b) => Number(!!b.differentiator) - Number(!!a.differentiator));
  const visibleRows = lens === 'all' ? orderedRows : COMPARISON_ROWS.filter((row) => row.category === lens);

  return (
    <section id="comparison" className="home-section comparison-section" aria-labelledby="comparison-title">
      <div className="comparison-head-row">
        <div className="section-header">
          <span className="section-kicker">
            <Scale size={13} aria-hidden="true" /> {t.comparison}
          </span>
          <h2 id="comparison-title">{t.comparisonTitle}</h2>
          <p className="section-lead">{t.comparisonIntro}</p>
        </div>

        <div className="matrix-legend" aria-label={t.legend}>
          <span className="matrix-badge matrix-badge-shipped">
            <CheckCircle2 size={12} aria-hidden="true" /> {t.shipped}
          </span>
          <span className="matrix-badge matrix-badge-partial">
            <CircleDot size={12} aria-hidden="true" /> {t.scoped}
          </span>
          <span className="matrix-badge matrix-badge-none">
            <Minus size={12} aria-hidden="true" /> {t.none}
          </span>
        </div>
      </div>

      <div className="matrix-filter-bar" role="group" aria-label={t.filter}>
        {LENSES.map((item) => (
          <Button
            key={item.id}
            variant="ghost"
            className="matrix-filter-btn"
            aria-pressed={lens === item.id}
            onClick={() => setLens(item.id)}
          >
            <span>{item.label}</span>
            <span className="matrix-filter-count">{item.count}</span>
          </Button>
        ))}
      </div>

      <div className="matrix-scroll-frame" role="region" aria-labelledby="comparison-title" tabIndex={0}>
        <table className="comparison-table">
          <thead>
            <tr>
              <th scope="col" className="matrix-col-capability">
                <span>{t.capability}</span>
                <small>{t.diagnosis}</small>
              </th>
              {COMPARISON_COLUMNS.map((col) => (
                <th key={col.key} scope="col" className={col.highlight ? 'matrix-col-rodeo' : 'matrix-col-peer'}>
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
                    {row.differentiator && <span className="matrix-moat-pill">{t.core}</span>}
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

      <div className="fit-guide-grid" aria-label={t.fit}>
        <article className="fit-card fit-card-strong">
          <div className="fit-card-head">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>{t.choose}</span>
          </div>
          <h3>{t.chooseTitle}</h3>
          <ul>
            <li>{t.plans}</li>
            <li>{t.reviewer}</li>
            <li>{t.ledger}</li>
          </ul>
        </article>

        <article className="fit-card fit-card-honest">
          <div className="fit-card-head">
            <AlertCircle size={17} aria-hidden="true" />
            <span>{t.requirements}</span>
          </div>
          <h3>{t.machine}</h3>
          <ul>
            <li>{t.requiredCli}</li>
            <li>{t.runner}</li>
            <li>{t.requiredRemote}</li>
          </ul>
        </article>
      </div>
    </section>
  );
}
