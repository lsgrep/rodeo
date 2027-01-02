import { DictationSettings } from './Dictation';
import { AgentLibrary } from './AgentLibrary';
import { uiText } from '../workspaceText';
import { ActionButton, Button } from './ui/button';
import { AgentSettings, providers } from './AgentSettings';
import React, { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { hasCronSchedule, initialMrReview } from '@rodeo/protocol';
import type {
  AgentQuota,
  DashboardSnapshot,
  ProviderId,
  QuotaWindow,
  SearchStats,
} from '@rodeo/protocol';
import { WorkspaceTransfer } from './WorkspaceTransfer';
import { ToolInventory } from './ToolInventory';
import { TrustedDevicesPanel } from './TrustedDevicesPanel';
import { SystemLogs } from './SystemLogs';
import { api } from '../api';
import { formatMessageTimestamp } from '../utils/time';
import { RodeoIcon, type IconName } from './Icons';

type Destination = 'logs' | 'upgrades' | 'routines' | 'runs' | 'inbox';

const shortTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const resetDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function formatAmount(value: number, currency?: string) {
  return value.toLocaleString(
    undefined,
    currency ? { style: 'currency', currency } : { maximumFractionDigits: 6 }
  );
}

const creditLabels = {
  unlimited: 'Unlimited',
  available: 'Available',
  none: 'None',
  unavailable: 'Not reported',
};

function CreditBalance({ credits, provider }: Pick<AgentQuota, 'credits' | 'provider'>) {
  if (!credits) return null;
  return (
    <div className="system-line quota-credits">
      <span>{provider === 'agy' ? uiText('AI credits') : uiText('Credits')}</span>
      {credits === 'unavailable' && provider === 'claude' ? (
        <a
          href="https://claude.ai/settings/usage"
          target="_blank"
          rel="noopener noreferrer"
          aria-label={uiText('Check in Claude (credit balance, opens in a new tab)')}
        >
          {uiText('Check in Claude')} <ExternalLink size={12} aria-hidden="true" />
        </a>
      ) : (
        <strong>
          {typeof credits === 'string'
            ? creditLabels[credits]
            : formatAmount(credits.balance, credits.currency) + ' left'}
        </strong>
      )}
    </div>
  );
}

function ExtraUsage({ usage }: { usage: NonNullable<AgentQuota['extraUsage']> }) {
  return (
    <div className="system-line quota-credits">
      <span>{uiText('Extra usage')}</span>
      <strong>
        {usage === 'disabled' ? uiText('Disabled') : (
          <>
            {formatAmount(usage.used, usage.currency)}
            {usage.limit != null && ' of ' + formatAmount(usage.limit, usage.currency)} {uiText('used')}</>
        )}
      </strong>
    </div>
  );
}

function WindowUsage({ limit, group }: { limit: QuotaWindow; group: string }) {
  const { remainingPercent: left, disabled, resetsAt, label } = limit;
  const reset = resetsAt ? Date.parse(resetsAt) : NaN;
  const expired = reset <= Date.now();
  const available = !disabled && !expired && left != null;
  return (
    <div className="quota-window">
      <div className="system-line">
        <span>{label}</span>
        <strong className={!available ? 'quota-unknown' : left <= 10 ? 'quota-low' : ''}>
          {disabled
            ? uiText('Disabled')
            : expired
              ? uiText('Awaiting reset')
              : available
                ? left + '% left'
                : uiText('Unavailable')}
        </strong>
      </div>
      {available && (
        <div
          className="quota-track"
          role="meter"
          aria-label={group + ' ' + label + ' remaining'}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={left}
          aria-valuetext={left + '% left'}
          data-low={left <= 10}
        >
          <div style={{ width: left + '%' }} />
        </div>
      )}
      {!disabled && !expired && Number.isFinite(reset) && (
        <small>
          {uiText('Resets')}{' '}
          <time dateTime={resetsAt} title={formatMessageTimestamp(resetsAt)}>
            {resetDate.format(reset)}
          </time>
        </small>
      )}
    </div>
  );
}

export function QuotaUsage({ quota, model }: { quota?: AgentQuota | null; model?: string }) {
  const checked = quota && Date.parse(quota.checkedAt);
  const groups = quota?.groups ?? [];
  const family = quota?.provider === 'agy' && model?.match(/^(gemini|claude|gpt)\b/i)?.[1].toLowerCase();
  const first = (family && groups.find((g) => g.name.toLowerCase().includes(family))) || groups[0];
  // Providers can report many separate limits. Keep the primary windows aligned across cards.
  const extra = first
    ? [{ ...first, windows: first.windows.slice(2) }, ...groups.filter((g) => g !== first)].filter(
        (g) => g.windows.length
      )
    : [];
  const extraCount = extra.reduce((sum, group) => sum + group.windows.length, 0);
  const groupName = first && !['Codex', 'Claude'].includes(first.name) ? first.name : '';
  const hasUsage =
    first ||
    quota?.extraUsage ||
    quota?.resetCredits != null ||
    (quota?.credits && quota.credits !== 'unavailable');
  const low = extra.some((group) =>
    group.windows.some(
      (w) =>
        !w.disabled &&
        w.remainingPercent != null &&
        w.remainingPercent <= 10 &&
        (!w.resetsAt || Date.parse(w.resetsAt) > Date.now())
    )
  );
  return (
    <div className="quota-body">
      <div className="system-line agent-quota-label">
        <span className="quota-group-name" title={groupName || undefined}>
          {uiText('Host quota')}{groupName && <small> · {groupName.replace(/ models$/i, '')}</small>}
        </span>
        {checked != null && Number.isFinite(checked) && (
          <small className="quota-time">
            {uiText('Checked')}{' '}
            <time dateTime={quota?.checkedAt} title={formatMessageTimestamp(quota?.checkedAt)}>
              {shortTime.format(checked)}
            </time>
          </small>
        )}
      </div>
      {quota === undefined ? (
        <div className="quota-loading" role="status">
          {uiText('Checking quota…')}</div>
      ) : !quota ? (
        <p className="quota-notice">{uiText('Quota unavailable. Refresh to retry.')}</p>
      ) : (
        <>
          <CreditBalance credits={quota.credits} provider={quota.provider} />
          {first && (
            <section>
              {first.windows.slice(0, 2).map((w) => (
                <WindowUsage key={w.label} group={first.name} limit={w} />
              ))}
            </section>
          )}
          {quota.resetCredits != null && (
            <div className="system-line quota-credits">
              <span>{uiText('Reset credits')}</span>
              <strong>{quota.resetCredits.toLocaleString()} {uiText('left')}</strong>
            </div>
          )}
          {quota.extraUsage && <ExtraUsage usage={quota.extraUsage} />}
          {extraCount > 0 && (
            <details className="quota-extra">
              <summary>
                {extraCount} {uiText('more')} {extraCount === 1 ? uiText('limit') : uiText('limits')}
                {low && <span className="quota-low">{uiText('Low quota')}</span>}
              </summary>
              {extra.map(({ name, windows }) => (
                <section key={name}>
                  {name !== first.name && <h4>{name}</h4>}
                  {windows.map((w) => (
                    <WindowUsage key={w.label} group={name} limit={w} />
                  ))}
                </section>
              ))}
            </details>
          )}
          {(quota.notice || !hasUsage) && (
            <p className="quota-notice">{quota.notice || uiText('No limits reported.')}</p>
          )}
        </>
      )}
    </div>
  );
}

export function SystemOverview({
  snapshot,
  navigate,
  refreshSnapshot,
  pushToast,
}: {
  snapshot: DashboardSnapshot;
  navigate: (to: Destination) => void;
  refreshSnapshot: () => Promise<void>;
  pushToast: (text: string) => void;
}) {
  const [quotas, setQuotas] = useState<Partial<Record<ProviderId, AgentQuota | null>>>({});
  const [stats, setStats] = useState<SearchStats | null>();
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    async function refresh(force: boolean) {
      setRefreshing(true);
      await Promise.all([
        refreshSnapshot(),
        api
          .getSearchStats()
          .catch(() => null)
          .then((data) => {
            if (active) setStats(data);
          }),
        ...providers.map(async (provider) => {
          const quota = await api.getQuota(provider, force).catch(() => null);
          if (active) setQuotas((prev) => ({ ...prev, [provider]: quota }));
        }),
      ]);
      if (active) setRefreshing(false);
    }
    void refresh(revision > 0);
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh(true);
    }, 120000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [revision, refreshSnapshot]);
  const schedules = snapshot.routines.filter(hasCronSchedule);
  const scheduled = schedules.filter((r) => r.enabled);
  const panels: {
    title: string;
    to: Destination;
    icon: IconName;
    rows: [string, number | string][];
  }[] = [
    {
      title: uiText('Configuration'),
      to: 'upgrades',
      icon: 'spark',
      rows: [
        ['System version', snapshot.systemVersion ? 'v' + snapshot.systemVersion : 'Unavailable'],
        ['Projects', snapshot.projects.length],
        ['Goals', snapshot.goals.length],
        ['Code review checks', (snapshot.mrReview ?? initialMrReview).checks.filter((c) => c.enabled).length + ' active'],
        ['Shared rules', snapshot.rules.length],
      ],
    },
    {
      title: uiText('Scheduler'),
      to: 'routines',
      icon: 'cron',
      rows: [
        ['Active schedules', scheduled.length + ' of ' + schedules.length],
        ['Manual routines', snapshot.routines.filter((r) => r.triggerKind === 'manual').length],
        ['Catch up on wake', scheduled.filter((r) => r.catchUpOnWake).length],
        ['GitHub remotes', snapshot.projects.filter((p) => p.githubRemote).length],
      ],
    },
    {
      title: uiText('Inbox'),
      to: 'inbox',
      icon: 'inbox',
      rows: [
        ['Inbox items', snapshot.inbox.filter(item => item.status === 'open' || item.status === 'unread').length],
        ['Pending approvals', snapshot.approvals.filter((a) => a.status === 'pending').length],
        ['Default autonomy', snapshot.bootstrap?.defaultAutonomy ?? '—'],
      ],
    },
    {
      title: uiText('Session index'),
      to: 'runs',
      icon: 'search',
      rows: [
        [
          'Status',
          stats === undefined
            ? 'Checking…'
            : !stats
              ? 'Unavailable'
              : stats.indexingInProgress
                ? 'Indexing'
                : 'Idle',
        ],
        ['Sessions', stats?.indexedSessions.toLocaleString() ?? '—'],
        ['Turns', stats?.indexedTurns.toLocaleString() ?? '—'],
        ['Last indexed', formatMessageTimestamp(stats?.lastIndexedAt) || '—'],
      ],
    },
  ];
  return (
    <div className="view-container system-overview">
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name="audit" size={19} /> {uiText('System')}</h2>
          <p className="page-sub">{uiText('Workspace settings and activity across all projects.')}</p>
        </div>
        <div className="system-refresh">
          <span>{uiText('Quotas refresh every 2 min')}</span>
          <WorkspaceTransfer projectCount={snapshot.projects.length} onImported={() => setRevision(n => n + 1)} />
          <ActionButton
            variant="outline"
            size="sm"
            title={uiText('Rescan ~/.claude, ~/.codex, and Antigravity sessions')}
            busyLabel="Scanning…"
            onFailure={pushToast}
            action={async () => {
              const { projectSuggestions = 0, iconsUpdated = 0 } = await api.rescanDisk();
              await refreshSnapshot();
              setStats(await api.getSearchStats().catch(() => null));
              const parts = ['Rescanned sessions'];
              if (iconsUpdated) parts.push(`${iconsUpdated} project ${iconsUpdated === 1 ? 'icon' : 'icons'} updated`);
              if (projectSuggestions) parts.push(`${projectSuggestions} suggested ${projectSuggestions === 1 ? 'project' : 'projects'}`);
              pushToast(parts.length > 1 ? parts.join(' · ') : 'Rescanned CLI sessions & project icons');
            }}
          >
            <RodeoIcon name="refresh" size={14} /> {uiText('Rescan')}</ActionButton>
          <Button
            variant="outline"
            size="sm"
            busyLabel={refreshing && 'Checking…'}
            onClick={() => setRevision((n) => n + 1)}
          >
            <RodeoIcon name="refresh" size={14} /> {uiText('Refresh')}</Button>
        </div>
      </div>
      <AgentSettings snapshot={snapshot} revision={revision} refreshSnapshot={refreshSnapshot}>
        {(provider, model) => <QuotaUsage quota={quotas[provider]} model={model} />}
      </AgentSettings>
      <DictationSettings />
      <TrustedDevicesPanel revision={revision} />
      <AgentLibrary projects={snapshot.projects} />
      <ToolInventory revision={revision} />
      <SystemLogs projects={snapshot.projects} openLogs={() => navigate('logs')} />
      <h3 className="system-heading">{uiText('Workspace status')}</h3>
      <div className="system-grid">
        {panels.map((panel) => (
          <button
            key={panel.to}
            className="card card-interactive system-panel"
            onClick={() => navigate(panel.to)}
          >
            <span className="system-line">
              <b>
                <RodeoIcon name={panel.icon} />
                {panel.title}
              </b>
              <RodeoIcon name="arrowRight" size={14} />
            </span>
            {panel.rows.map(([name, value]) => (
              <span className="system-line" key={name}>
                {name}
                <strong>{value}</strong>
              </span>
            ))}
          </button>
        ))}
      </div>
    </div>
  );
}
