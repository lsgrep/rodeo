import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Database,
  Gauge,
  Globe,
  HardDrive,
  Radio,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  Wifi,
  Zap,
} from 'lucide-react';
import type {
  AdminHealthSnapshot,
  HealthSeverity,
  Project,
  RelayProbeResult,
} from '@rodeo/protocol';
import { api, wsHub } from '../api';
import { uiText } from '../workspaceText';
import { LoadingScene } from './ActivityMotion';
import { Picker, Segments } from './Controls';
import { RodeoIcon } from './Icons';
import { ActionButton, Button } from './ui/button';
import { Input } from './ui/input';

type RefreshInterval = '5000' | '15000' | 'paused';
type SectionFilter = 'all' | 'relays' | 'perf' | 'system' | 'errors';

interface PingSample {
  at: number;
  ms: number | null;
  ok: boolean;
}

const MAX_PING_HISTORY = 24;

const shortTime = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

export function computePingSummary(samples: PingSample[]) {
  const okSamples = samples.filter((s): s is PingSample & { ms: number } => s.ok && s.ms !== null);
  if (!okSamples.length) {
    return {
      latest: null as number | null,
      min: null as number | null,
      avg: null as number | null,
      p95: null as number | null,
      jitter: null as number | null,
      lossPercent: samples.length ? 100 : 0,
    };
  }
  const values = okSamples.map((s) => s.ms);
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  const avg = sum / values.length;
  let diffSum = 0;
  for (let i = 1; i < values.length; i++) {
    diffSum += Math.abs(values[i] - values[i - 1]);
  }
  const jitter = values.length > 1 ? diffSum / (values.length - 1) : 0;
  const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  const failures = samples.length - okSamples.length;
  return {
    latest: values[values.length - 1],
    min: sorted[0],
    avg: Math.round(avg * 10) / 10,
    p95: sorted[p95Idx],
    jitter: Math.round(jitter * 10) / 10,
    lossPercent: samples.length ? Math.round((failures / samples.length) * 1000) / 10 : 0,
  };
}

function severityLabel(status: HealthSeverity): string {
  if (status === 'critical') return uiText('Critical');
  if (status === 'degraded') return uiText('Degraded');
  return uiText('Healthy');
}

function speedFillWidth(ep: RelayProbeResult): number {
  const rtt = ep.tcpRttMs ?? ep.httpRttMs;
  if (!ep.reachable || rtt === null) return 100;
  // Lower RTT = fuller speed bar (0ms -> 100%, 400ms+ -> 12%)
  return Math.max(12, Math.min(100, Math.round(100 - (rtt / 400) * 88)));
}

function PingSparkline({ samples }: { samples: PingSample[] }) {
  const width = 360;
  const height = 76;
  const padY = 8;
  const padX = 6;
  const valid = samples.map((s) => (s.ok && s.ms !== null ? s.ms : null));
  const numeric = valid.filter((v): v is number => v !== null);
  const maxVal = Math.max(20, ...numeric);

  if (!samples.length) {
    return (
      <div className="admin-empty">
        <Wifi size={16} aria-hidden="true" />
        <span>{uiText('Waiting for first ping sample…')}</span>
      </div>
    );
  }

  const stepX = samples.length > 1 ? (width - padX * 2) / (samples.length - 1) : 0;
  const points: Array<{ x: number; y: number; ok: boolean; ms: number | null }> = samples.map((s, i) => {
    const x = samples.length > 1 ? padX + i * stepX : width / 2;
    const val = s.ok && s.ms !== null ? s.ms : maxVal;
    const y = height - padY - (val / maxVal) * (height - padY * 2);
    return { x, y, ok: s.ok, ms: s.ms };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath =
    points.length > 1
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(height - padY).toFixed(1)} L ${points[0].x.toFixed(1)} ${(height - padY).toFixed(1)} Z`
      : '';

  return (
    <svg
      className="admin-sparkline-svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={uiText('Live API ping latency history')}
    >
      <line x1={padX} y1={padY} x2={width - padX} y2={padY} className="admin-sparkline-grid" />
      <line x1={padX} y1={height / 2} x2={width - padX} y2={height / 2} className="admin-sparkline-grid" />
      <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} className="admin-sparkline-grid" />
      {areaPath && <path d={areaPath} className="admin-sparkline-area" />}
      {points.length > 1 && <path d={linePath} className="admin-sparkline-line" />}
      {points.map((p, idx) => (
        <circle
          key={idx}
          cx={p.x}
          cy={p.y}
          r={idx === points.length - 1 ? 3.2 : 2}
          className="admin-sparkline-dot"
          data-error={!p.ok}
        >
          <title>{p.ok && p.ms !== null ? `${p.ms} ms` : 'Ping failed'}</title>
        </circle>
      ))}
    </svg>
  );
}

export function AdminHealth({
  projects,
  onOpenLogs,
}: {
  projects: Project[];
  onOpenLogs: () => void;
}) {
  const [data, setData] = useState<AdminHealthSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [interval, setIntervalMode] = useState<RefreshInterval>('5000');
  const [section, setSection] = useState<SectionFilter>('all');
  const [pings, setPings] = useState<PingSample[]>([]);
  const [routeQuery, setRouteQuery] = useState('');
  const [errorLevel, setErrorLevel] = useState<'' | 'error' | 'warning'>('');
  const [errorQuery, setErrorQuery] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const pingInFlight = useRef(false);

  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects]
  );

  const runPing = useCallback(async () => {
    if (pingInFlight.current) return;
    pingInFlight.current = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const res = await api.pingMachine(controller.signal);
      setPings((prev) => [...prev, { at: Date.now(), ms: res.ms, ok: true }].slice(-MAX_PING_HISTORY));
    } catch {
      setPings((prev) => [...prev, { at: Date.now(), ms: null, ok: false }].slice(-MAX_PING_HISTORY));
    } finally {
      window.clearTimeout(timer);
      pingInFlight.current = false;
    }
  }, []);

  const fetchHealth = useCallback(async (forceProbe = false) => {
    try {
      const snapshot = await api.getAdminHealth(forceProbe);
      setData(snapshot);
      setForbidden(false);
      setError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load admin health telemetry.';
      if (/founder access required/i.test(msg)) {
        setForbidden(true);
        setData(null);
        setError(null);
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.all([fetchHealth(false), runPing()]);
  }, [fetchHealth, runPing]);

  useEffect(() => {
    if (interval === 'paused') return;
    const ms = Number(interval);
    const id = window.setInterval(() => {
      if (document.hidden) return;
      void fetchHealth(false);
      void runPing();
    }, ms);
    return () => window.clearInterval(id);
  }, [interval, fetchHealth, runPing]);

  const pingStats = useMemo(() => computePingSummary(pings), [pings]);
  const transportMeasurement = wsHub.transportMeasurement;

  const filteredRoutes = useMemo(() => {
    if (!data) return [];
    const q = routeQuery.trim().toLowerCase();
    if (!q) return data.http.slowestRoutes;
    return data.http.slowestRoutes.filter(
      (r) => r.route.toLowerCase().includes(q) || r.method.toLowerCase().includes(q)
    );
  }, [data, routeQuery]);

  const filteredErrors = useMemo(() => {
    if (!data) return [];
    const q = errorQuery.trim().toLowerCase();
    return data.errors.recent.filter((entry) => {
      if (errorLevel && entry.level !== errorLevel) return false;
      if (!q) return true;
      const proj = entry.projectId ? projectNames.get(entry.projectId) ?? entry.projectId : '';
      return [entry.source, entry.level, entry.message, proj].join(' ').toLowerCase().includes(q);
    });
  }, [data, errorLevel, errorQuery, projectNames]);

  const bestRelay = useMemo(() => {
    if (!data) return null;
    return data.relays.endpoints.find((ep) => ep.reachable) ?? null;
  }, [data]);

  const reachableRelaysCount = useMemo(
    () => (data ? data.relays.endpoints.filter((ep) => ep.reachable).length : 0),
    [data]
  );

  const showRelays = section === 'all' || section === 'relays';
  const showPerf = section === 'all' || section === 'perf';
  const showSystem = section === 'all' || section === 'system';
  const showErrors = section === 'all' || section === 'errors';

  if (forbidden) {
    return (
      <div className="view-container system-overview admin-health">
        <div className="admin-card" role="alert">
          <div className="admin-card-head">
            <h2 className="admin-card-title">
              <ShieldAlert size={16} aria-hidden="true" />
              {uiText('Founder access required')}
            </h2>
          </div>
          <p className="admin-card-sub">
            {uiText('This /admin surface is restricted to the founder account. Sign in with the authorized account (or set RODEO_ADMIN=1 locally) to view system telemetry.')}
          </p>
          <div>
            <Button variant="outline" size="sm" onClick={() => { window.location.href = '/arena'; }}>
              {uiText('Back to workspace')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="view-container system-overview admin-health">
      <div className="page-head">
        <div>
          <div className="admin-title-row">
            <h2 className="page-title">
              <Activity size={19} aria-hidden="true" />
              {uiText('Admin & System Health')}
            </h2>
            {data && (
              <span className="admin-pill" data-tone={data.overallStatus} role="status">
                <span className="admin-pill-dot" aria-hidden="true" />
                {severityLabel(data.overallStatus)}
              </span>
            )}
          </div>
          <p className="page-sub">
            {uiText('Relay speeds, live pings, HTTP error rates, and host runtime health.')}
          </p>
        </div>

        <div className="admin-header-actions">
          <Segments
            label={uiText('Auto-refresh interval')}
            value={interval}
            onChange={setIntervalMode}
            options={[
              { value: '5000', label: '5s' },
              { value: '15000', label: '15s' },
              { value: 'paused', label: uiText('Paused') },
            ]}
          />
          <ActionButton
            variant="outline"
            size="sm"
            busyLabel={uiText('Probing…')}
            onFailure={setError}
            action={async () => {
              await Promise.all([fetchHealth(true), runPing()]);
            }}
          >
            <Radio size={13} aria-hidden="true" />
            {uiText('Probe relays')}
          </ActionButton>
          <ActionButton
            variant="outline"
            size="sm"
            busyLabel={uiText('Refreshing…')}
            onFailure={setError}
            action={async () => {
              await Promise.all([fetchHealth(false), runPing()]);
            }}
          >
            <RefreshCw size={13} aria-hidden="true" />
            {uiText('Refresh')}
          </ActionButton>
        </div>
      </div>

      {error && (
        <div className="admin-banner" data-tone="error" role="alert">
          <div className="admin-banner-body">
            <div className="admin-banner-title">
              <ShieldAlert size={14} aria-hidden="true" />
              {uiText('Telemetry request failed')}
            </div>
            <span>{error}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setError(null)}>
            {uiText('Dismiss')}
          </Button>
        </div>
      )}

      {data && data.issues.length > 0 && (
        <div className="admin-banner" data-tone={data.overallStatus} role="alert">
          <div className="admin-banner-body">
            <div className="admin-banner-title">
              <AlertTriangle size={14} aria-hidden="true" />
              {data.overallStatus === 'critical'
                ? uiText('Critical health issues detected')
                : uiText('System health advisories')}
            </div>
            <ul className="admin-banner-list">
              {data.issues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {loading && !data ? (
        <div className="workspace-loading" role="status">
          <LoadingScene>{uiText('Collecting system health telemetry…')}</LoadingScene>
        </div>
      ) : data && (
        <>
          {/* TOP KPI STRIP */}
          <div className="admin-kpi-grid" role="region" aria-label={uiText('Key health metrics')}>
            <div className="admin-kpi">
              <div className="admin-kpi-head">
                <span>{uiText('API Ping')}</span>
                <Wifi size={13} aria-hidden="true" />
              </div>
              <div
                className="admin-kpi-value"
                data-tone={
                  pingStats.latest === null
                    ? 'degraded'
                    : pingStats.latest <= 80
                      ? 'healthy'
                      : pingStats.latest <= 250
                        ? 'degraded'
                        : 'critical'
                }
              >
                {formatMs(pingStats.latest)}
              </div>
              <div className="admin-kpi-sub">
                {pingStats.avg !== null
                  ? `avg ${formatMs(pingStats.avg)} · jitter ${formatMs(pingStats.jitter)}`
                  : uiText('Measuring…')}
              </div>
            </div>

            <div className="admin-kpi">
              <div className="admin-kpi-head">
                <span>{uiText('Best Relay')}</span>
                <Globe size={13} aria-hidden="true" />
              </div>
              <div
                className="admin-kpi-value"
                data-tone={
                  !bestRelay
                    ? 'critical'
                    : bestRelay.speedGrade === 'fast'
                      ? 'healthy'
                      : bestRelay.speedGrade === 'slow'
                        ? 'degraded'
                        : undefined
                }
              >
                {bestRelay ? formatMs(bestRelay.tcpRttMs ?? bestRelay.httpRttMs) : uiText('Offline')}
              </div>
              <div className="admin-kpi-sub">
                {`${reachableRelaysCount}/${data.relays.endpoints.length} reachable · ${data.relays.mesh.connected ? 'Mesh on' : 'Mesh off'}`}
              </div>
            </div>

            <div className="admin-kpi">
              <div className="admin-kpi-head">
                <span>{uiText('HTTP p95')}</span>
                <Zap size={13} aria-hidden="true" />
              </div>
              <div
                className="admin-kpi-value"
                data-tone={
                  data.http.latencyMs.p95 >= 1000
                    ? 'critical'
                    : data.http.latencyMs.p95 >= 350
                      ? 'degraded'
                      : undefined
                }
              >
                {formatMs(data.http.latencyMs.p95)}
              </div>
              <div className="admin-kpi-sub">
                {`${data.http.requestsPerMin} req/min · ${data.http.totalRequests.toLocaleString()} total`}
              </div>
            </div>

            <div className="admin-kpi">
              <div className="admin-kpi-head">
                <span>{uiText('Error Rate')}</span>
                <AlertTriangle size={13} aria-hidden="true" />
              </div>
              <div
                className="admin-kpi-value"
                data-tone={
                  data.http.serverErrorCount > 0 && data.http.errorRatePercent >= 10
                    ? 'critical'
                    : data.http.errorCount > 0
                      ? 'degraded'
                      : 'healthy'
                }
              >
                {data.http.errorRatePercent}%
              </div>
              <div className="admin-kpi-sub">
                {`${data.http.serverErrorCount} 5xx · ${data.http.clientErrorCount} 4xx · ${data.errors.totalErrors} log err`}
              </div>
            </div>

            <div className="admin-kpi">
              <div className="admin-kpi-head">
                <span>{uiText('Event Loop p95')}</span>
                <Gauge size={13} aria-hidden="true" />
              </div>
              <div
                className="admin-kpi-value"
                data-tone={
                  data.system.eventLoop.p95Ms >= 250
                    ? 'critical'
                    : data.system.eventLoop.p95Ms >= 100
                      ? 'degraded'
                      : 'healthy'
                }
              >
                {formatMs(data.system.eventLoop.p95Ms)}
              </div>
              <div className="admin-kpi-sub">
                {`mean ${formatMs(data.system.eventLoop.meanMs)} · max ${formatMs(data.system.eventLoop.maxMs)}`}
              </div>
            </div>

            <div className="admin-kpi">
              <div className="admin-kpi-head">
                <span>{uiText('Memory & Load')}</span>
                <Cpu size={13} aria-hidden="true" />
              </div>
              <div
                className="admin-kpi-value"
                data-tone={
                  data.system.memory.systemUsedPercent >= 95
                    ? 'critical'
                    : data.system.memory.systemUsedPercent >= 88
                      ? 'degraded'
                      : undefined
                }
              >
                {formatBytes(data.system.memory.rssBytes)}
              </div>
              <div className="admin-kpi-sub">
                {`Host ${data.system.memory.systemUsedPercent}% · Load ${data.system.loadAvg[0]}`}
              </div>
            </div>
          </div>

          {/* SECTION FILTER BAR */}
          <div className="admin-toolbar">
            <Segments
              label={uiText('Admin health sections')}
              value={section}
              onChange={setSection}
              options={[
                { value: 'all', label: uiText('All') },
                { value: 'relays', label: uiText('Relays & Pings') },
                { value: 'perf', label: uiText('API Perf') },
                { value: 'system', label: uiText('System') },
                { value: 'errors', label: `${uiText('Errors')} (${data.errors.totalErrors})` },
              ]}
            />
            <div className="admin-toolbar-right">
              <span>
                {uiText('Updated')} {shortTime.format(new Date(data.collectedAt))}
              </span>
              {confirmReset ? (
                <>
                  <ActionButton
                    variant="destructive"
                    size="sm"
                    busyLabel={uiText('Resetting…')}
                    onFailure={setError}
                    action={async () => {
                      const next = await api.resetAdminHealth();
                      setData(next);
                      setPings([]);
                      setConfirmReset(false);
                    }}
                  >
                    {uiText('Confirm reset')}
                  </ActionButton>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmReset(false)}>
                    {uiText('Cancel')}
                  </Button>
                </>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => setConfirmReset(true)}>
                  <RotateCcw size={13} aria-hidden="true" />
                  {uiText('Reset counters')}
                </Button>
              )}
            </div>
          </div>

          {/* RELAYS & MESH SPEEDS */}
          {showRelays && (
            <section className="admin-card" aria-label={uiText('Relays and mesh status')}>
              <div className="admin-card-head">
                <div>
                  <h3 className="admin-card-title">
                    <Globe size={15} aria-hidden="true" />
                    {uiText('Relays & Mesh Speeds')}
                  </h3>
                  <p className="admin-card-sub">
                    {uiText('Directory')}: <span className="admin-mono">{data.relays.directoryUrl}</span>
                    {' · '}
                    {data.relays.directoryReachable
                      ? uiText('Directory reachable')
                      : `${uiText('Directory unreachable')}${data.relays.directoryError ? ` (${data.relays.directoryError})` : ''}`}
                  </p>
                </div>
                <span
                  className="admin-pill"
                  data-tone={
                    data.relays.mesh.connected
                      ? 'healthy'
                      : data.relays.mesh.enabled
                        ? 'degraded'
                        : undefined
                  }
                >
                  <span className="admin-pill-dot" aria-hidden="true" />
                  {data.relays.mesh.connected
                    ? uiText('Mesh Connected')
                    : data.relays.mesh.enabled
                      ? uiText('Mesh Reconnecting')
                      : uiText('Mesh Disabled')}
                </span>
              </div>

              <div className="admin-mesh-strip">
                <span className="admin-mesh-item">
                  {uiText('Active Relay')}:{' '}
                  <strong className="admin-mono">{data.relays.mesh.activeRelay ?? '—'}</strong>
                </span>
                <span className="admin-mesh-item">
                  {uiText('Transport')}:{' '}
                  <strong>
                    {data.relays.mesh.connected
                      ? data.relays.mesh.webTransport
                        ? 'WebTransport + WS'
                        : 'WebSocket'
                      : '—'}
                  </strong>
                </span>
                <span className="admin-mesh-item">
                  {uiText('Mesh Addr')}:{' '}
                  <strong className="admin-mono">{data.relays.mesh.addr ?? '—'}</strong>
                </span>
                <span className="admin-mesh-item">
                  {uiText('Peers')}:{' '}
                  <strong>
                    {data.relays.mesh.peersReady}/{data.relays.mesh.peersTotal} {uiText('ready')}
                  </strong>
                </span>
                {transportMeasurement && (
                  <span className="admin-mesh-item">
                    {uiText('Browser Gateway RTT')}:{' '}
                    <strong>{transportMeasurement.ms} ms</strong>
                  </span>
                )}
              </div>

              {data.relays.mesh.error && (
                <div className="admin-banner" data-tone="degraded" role="alert">
                  <div className="admin-banner-body">
                    <div className="admin-banner-title">
                      <AlertTriangle size={14} aria-hidden="true" />
                      {uiText('Mesh sidecar error')}
                    </div>
                    <span className="admin-mono">{data.relays.mesh.error}</span>
                  </div>
                </div>
              )}

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>{uiText('Relay')}</th>
                      <th>{uiText('Endpoint')}</th>
                      <th>{uiText('Source')}</th>
                      <th>{uiText('Status')}</th>
                      <th>{uiText('Speed')}</th>
                      <th className="num">{uiText('TCP RTT')}</th>
                      <th className="num">{uiText('HTTP /healthz')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.relays.endpoints.map((ep) => (
                      <tr key={ep.url}>
                        <td>
                          <strong>{ep.id}</strong>
                          {ep.region && <span className="admin-card-sub"> · {ep.region}</span>}
                        </td>
                        <td className="admin-mono">{ep.url}</td>
                        <td>
                          <span className="admin-pill">{ep.source}</span>
                        </td>
                        <td>
                          <span
                            className="admin-pill"
                            data-tone={
                              !ep.reachable
                                ? 'offline'
                                : ep.status === 'draining'
                                  ? 'warning'
                                  : 'healthy'
                            }
                          >
                            {ep.reachable ? ep.status : uiText('unreachable')}
                          </span>
                        </td>
                        <td>
                          <div className="admin-speed-cell">
                            <div className="admin-speed-track" aria-hidden="true">
                              <div
                                className="admin-speed-fill"
                                data-grade={ep.speedGrade}
                                style={{ width: `${speedFillWidth(ep)}%` }}
                              />
                            </div>
                            <span className="admin-pill" data-tone={ep.speedGrade}>
                              {ep.speedGrade}
                            </span>
                          </div>
                        </td>
                        <td className="num">{formatMs(ep.tcpRttMs)}</td>
                        <td className="num">
                          {ep.httpRttMs !== null ? formatMs(ep.httpRttMs) : ep.error ? ep.error : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {data.relays.mesh.peers.length > 0 && (
                <div className="admin-peers-list" aria-label={uiText('Connected mesh peers')}>
                  {data.relays.mesh.peers.map((peer) => (
                    <span className="admin-peer-chip" key={peer.deviceId}>
                      <span
                        className="admin-pill-dot"
                        style={{ color: peer.ready ? 'var(--success)' : 'var(--warn)' }}
                        aria-hidden="true"
                      />
                      <strong>{peer.name}</strong>
                      <span className="admin-mono">{peer.addr}</span>
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* LIVE PINGS & HTTP LATENCY */}
          {(showRelays || showPerf) && (
            <div className="admin-two-col">
              {showRelays && (
                <section className="admin-card" aria-label={uiText('Live API ping')}>
                  <div className="admin-card-head">
                    <div>
                      <h3 className="admin-card-title">
                        <Wifi size={15} aria-hidden="true" />
                        {uiText('Live Client → Server Ping')}
                      </h3>
                      <p className="admin-card-sub">
                        {uiText('Round-trip probe against /api/health (last 24 samples)')}
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => void runPing()}>
                      <Zap size={13} aria-hidden="true" />
                      {uiText('Ping now')}
                    </Button>
                  </div>

                  <div className="admin-sparkline-box">
                    <PingSparkline samples={pings} />
                    <div className="admin-stat-row">
                      <div className="admin-stat-cell">
                        <span>{uiText('Latest')}</span>
                        <strong>{formatMs(pingStats.latest)}</strong>
                      </div>
                      <div className="admin-stat-cell">
                        <span>{uiText('Min / Avg')}</span>
                        <strong>
                          {formatMs(pingStats.min)} / {formatMs(pingStats.avg)}
                        </strong>
                      </div>
                      <div className="admin-stat-cell">
                        <span>{uiText('p95 / Jitter')}</span>
                        <strong>
                          {formatMs(pingStats.p95)} / {formatMs(pingStats.jitter)}
                        </strong>
                      </div>
                      <div className="admin-stat-cell">
                        <span>{uiText('Loss')}</span>
                        <strong>{pingStats.lossPercent}%</strong>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {showPerf && (
                <section className="admin-card" aria-label={uiText('Server HTTP performance')}>
                  <div className="admin-card-head">
                    <div>
                      <h3 className="admin-card-title">
                        <Zap size={15} aria-hidden="true" />
                        {uiText('API Throughput & Latency')}
                      </h3>
                      <p className="admin-card-sub">
                        {uiText('Rolling 1-minute buckets · p50/p95/p99 across API routes')}
                      </p>
                    </div>
                    <span className="admin-pill" data-tone="accent">
                      {data.http.requestsPerMin} req/min
                    </span>
                  </div>

                  <div className="admin-sparkline-box">
                    {data.http.recentBuckets.length > 0 ? (
                      <div className="admin-bars-chart" role="img" aria-label={uiText('Recent request latency per minute')}>
                        {(() => {
                          const maxP95 = Math.max(10, ...data.http.recentBuckets.map((b) => b.p95Ms));
                          return data.http.recentBuckets.map((bucket) => (
                            <div
                              key={bucket.timestamp}
                              className="admin-bar-col"
                              title={`${shortTime.format(new Date(bucket.timestamp))} · ${bucket.requests} req · p95 ${bucket.p95Ms} ms · ${bucket.errors} err`}
                            >
                              <div
                                className="admin-bar-fill"
                                data-errors={bucket.errors > 0}
                                style={{ height: `${Math.max(8, Math.round((bucket.p95Ms / maxP95) * 100))}%` }}
                              />
                            </div>
                          ));
                        })()}
                      </div>
                    ) : (
                      <div className="admin-empty">
                        <span>{uiText('No API traffic recorded since last reset.')}</span>
                      </div>
                    )}
                    <div className="admin-stat-row">
                      <div className="admin-stat-cell">
                        <span>{uiText('p50')}</span>
                        <strong>{formatMs(data.http.latencyMs.p50)}</strong>
                      </div>
                      <div className="admin-stat-cell">
                        <span>{uiText('p95')}</span>
                        <strong>{formatMs(data.http.latencyMs.p95)}</strong>
                      </div>
                      <div className="admin-stat-cell">
                        <span>{uiText('p99')}</span>
                        <strong>{formatMs(data.http.latencyMs.p99)}</strong>
                      </div>
                      <div className="admin-stat-cell">
                        <span>{uiText('Max')}</span>
                        <strong>{formatMs(data.http.latencyMs.max)}</strong>
                      </div>
                    </div>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* SLOWEST ROUTES TABLE */}
          {showPerf && (
            <section className="admin-card" aria-label={uiText('Slowest API routes')}>
              <div className="admin-card-head">
                <div>
                  <h3 className="admin-card-title">
                    <Server size={15} aria-hidden="true" />
                    {uiText('Slowest API Routes')}
                  </h3>
                  <p className="admin-card-sub">
                    {uiText('Ranked by p95 response latency since')} {shortTime.format(new Date(data.http.startedAt))}
                  </p>
                </div>
                <Input
                  type="search"
                  aria-label={uiText('Filter API routes')}
                  placeholder={uiText('Filter routes…')}
                  value={routeQuery}
                  onChange={(e) => setRouteQuery(e.target.value)}
                  style={{ maxWidth: 220 }}
                />
              </div>

              {filteredRoutes.length > 0 ? (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>{uiText('Method')}</th>
                        <th>{uiText('Route')}</th>
                        <th className="num">{uiText('Calls')}</th>
                        <th className="num">{uiText('Errors')}</th>
                        <th className="num">{uiText('Avg')}</th>
                        <th className="num">{uiText('p95')}</th>
                        <th className="num">{uiText('Max')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRoutes.map((r) => (
                        <tr key={`${r.method} ${r.route}`}>
                          <td>
                            <span className="admin-pill">{r.method}</span>
                          </td>
                          <td className="admin-mono">{r.route}</td>
                          <td className="num">{r.count.toLocaleString()}</td>
                          <td className="num">
                            {r.errors > 0 ? (
                              <span className="admin-pill" data-tone="error">
                                {r.errors}
                              </span>
                            ) : (
                              '0'
                            )}
                          </td>
                          <td className="num">{formatMs(r.avgMs)}</td>
                          <td className="num">
                            <strong>{formatMs(r.p95Ms)}</strong>
                          </td>
                          <td className="num">{formatMs(r.maxMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="admin-empty">
                  <span>
                    {data.http.slowestRoutes.length
                      ? uiText('No routes match this filter.')
                      : uiText('No API route timings recorded yet.')}
                  </span>
                </div>
              )}
            </section>
          )}

          {/* SYSTEM LEVEL HEALTH */}
          {showSystem && (
            <div className="admin-two-col">
              <section className="admin-card" aria-label={uiText('Host and Node runtime health')}>
                <div className="admin-card-head">
                  <h3 className="admin-card-title">
                    <Cpu size={15} aria-hidden="true" />
                    {uiText('Host & Runtime Health')}
                  </h3>
                  <span className="admin-pill">
                    {data.system.platform} · {data.system.arch}
                  </span>
                </div>

                <div className="admin-kv-list">
                  <div className="admin-kv">
                    <span>{uiText('Hostname')}</span>
                    <strong className="admin-mono">{data.system.hostname}</strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('Node.js')}</span>
                    <strong className="admin-mono">{data.system.nodeVersion}</strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('Server / Host Uptime')}</span>
                    <strong>
                      {formatUptime(data.system.uptimeSec)} / {formatUptime(data.system.osUptimeSec)}
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('CPU Cores · Load Avg (1m / 5m / 15m)')}</span>
                    <strong>
                      {data.system.cpuCount} cores · {data.system.loadAvg.join(' / ')}
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('Event Loop (mean / p95 / p99 / max)')}</span>
                    <strong>
                      {formatMs(data.system.eventLoop.meanMs)} / {formatMs(data.system.eventLoop.p95Ms)} /{' '}
                      {formatMs(data.system.eventLoop.p99Ms)} / {formatMs(data.system.eventLoop.maxMs)}
                    </strong>
                  </div>
                </div>

                <div className="admin-meter">
                  <div className="admin-kv">
                    <span>{uiText('Host Memory')}</span>
                    <strong>
                      {formatBytes(data.system.memory.systemTotalBytes - data.system.memory.systemFreeBytes)} /{' '}
                      {formatBytes(data.system.memory.systemTotalBytes)} ({data.system.memory.systemUsedPercent}%)
                    </strong>
                  </div>
                  <div
                    className="admin-meter-track"
                    role="meter"
                    aria-label={uiText('Host memory usage')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={data.system.memory.systemUsedPercent}
                  >
                    <div
                      className="admin-meter-fill"
                      data-tone={
                        data.system.memory.systemUsedPercent >= 95
                          ? 'danger'
                          : data.system.memory.systemUsedPercent >= 88
                            ? 'warn'
                            : undefined
                      }
                      style={{ width: `${Math.min(100, data.system.memory.systemUsedPercent)}%` }}
                    />
                  </div>
                </div>

                <div className="admin-meter">
                  <div className="admin-kv">
                    <span>{uiText('Node Heap · RSS')}</span>
                    <strong>
                      {formatBytes(data.system.memory.heapUsedBytes)} / {formatBytes(data.system.memory.heapTotalBytes)} (RSS{' '}
                      {formatBytes(data.system.memory.rssBytes)})
                    </strong>
                  </div>
                  <div
                    className="admin-meter-track"
                    role="meter"
                    aria-label={uiText('Node heap usage')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={data.system.memory.heapUsedPercent}
                  >
                    <div
                      className="admin-meter-fill"
                      data-tone={data.system.memory.heapUsedPercent >= 90 ? 'warn' : undefined}
                      style={{ width: `${Math.min(100, data.system.memory.heapUsedPercent)}%` }}
                    />
                  </div>
                </div>
              </section>

              <section className="admin-card" aria-label={uiText('Database and realtime health')}>
                <div className="admin-card-head">
                  <h3 className="admin-card-title">
                    <Database size={15} aria-hidden="true" />
                    {uiText('Database & Realtime')}
                  </h3>
                  <span className="admin-pill" data-tone={data.database.queryLatencyMs < 50 ? 'healthy' : 'degraded'}>
                    SQLite {formatMs(data.database.queryLatencyMs)}
                  </span>
                </div>

                <div className="admin-kv-list">
                  <div className="admin-kv">
                    <span>{uiText('Database File · Mode')}</span>
                    <strong className="admin-mono">
                      {data.database.name} ({data.database.journalMode.toUpperCase()})
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('DB Size · WAL Size')}</span>
                    <strong>
                      {formatBytes(data.database.sizeBytes)} · {formatBytes(data.database.walSizeBytes)}
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('Projects · Routines · Open Inbox')}</span>
                    <strong>
                      {data.database.counts.projects} · {data.database.counts.routines} · {data.database.counts.inboxOpen}
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('Runs (Total · Active · Failed 24h)')}</span>
                    <strong>
                      {data.database.counts.runs.toLocaleString()} · {data.database.counts.activeRuns} ·{' '}
                      {data.database.counts.failedRuns24h}
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('WebSocket Clients · Progress Streams')}</span>
                    <strong>
                      {data.realtime.wsClients} · {data.realtime.wsProgressStreams}
                    </strong>
                  </div>
                  <div className="admin-kv">
                    <span>{uiText('Active PTYs · State Revision')}</span>
                    <strong>
                      {data.realtime.activePtys} · #{data.realtime.stateRevision}
                    </strong>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* ERRORS & WARNINGS */}
          {showErrors && (
            <section className="admin-card" aria-label={uiText('Recent errors and warnings')}>
              <div className="admin-card-head">
                <div>
                  <h3 className="admin-card-title">
                    <HardDrive size={15} aria-hidden="true" />
                    {uiText('Errors & Warnings')}
                  </h3>
                  <p className="admin-card-sub">
                    {`${data.errors.totalErrors} ${uiText('errors')} · ${data.errors.totalWarnings} ${uiText('warnings')} ${uiText('in the latest 500 system events')}`}
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={onOpenLogs}>
                  {uiText('Open full logs')} <RodeoIcon name="arrowRight" size={13} />
                </Button>
              </div>

              {data.errors.bySource.length > 0 && (
                <div className="admin-source-pills">
                  {data.errors.bySource.map((item) => (
                    <span
                      key={item.source}
                      className="admin-pill"
                      data-tone={item.errors > 0 ? 'error' : 'warning'}
                    >
                      {item.source}: {item.errors} err
                      {item.warnings > 0 ? ` · ${item.warnings} warn` : ''}
                    </span>
                  ))}
                </div>
              )}

              <div className="admin-error-filters">
                <Input
                  type="search"
                  aria-label={uiText('Filter errors and warnings')}
                  placeholder={uiText('Filter errors & warnings…')}
                  value={errorQuery}
                  onChange={(e) => setErrorQuery(e.target.value)}
                />
                <Picker
                  label={uiText('Error level')}
                  value={errorLevel}
                  onChange={(v) => setErrorLevel(v as '' | 'error' | 'warning')}
                  options={[
                    { value: '', label: uiText('All issues') },
                    { value: 'error', label: uiText('Errors only') },
                    { value: 'warning', label: uiText('Warnings only') },
                  ]}
                />
              </div>

              {filteredErrors.length > 0 ? (
                <ol className="admin-error-list" aria-label={uiText('Error and warning feed')}>
                  {filteredErrors.map((entry) => {
                    const projectName =
                      entry.projectId && entry.projectId !== 'all'
                        ? projectNames.get(entry.projectId) ?? entry.projectId
                        : '';
                    return (
                      <li key={entry.id} className="admin-error-item" data-level={entry.level}>
                        <time className="admin-error-time" dateTime={entry.createdAt}>
                          {shortTime.format(new Date(entry.createdAt))}
                        </time>
                        <span className="admin-pill" data-tone={entry.level}>
                          {entry.level}
                        </span>
                        <span className="admin-pill">{entry.source}</span>
                        <span className="admin-error-msg" title={entry.message}>
                          {projectName ? `${projectName} · ` : ''}
                          {entry.message}
                        </span>
                        <span className="admin-error-time">
                          {entry.durationMs !== null ? formatMs(entry.durationMs) : ''}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="admin-empty">
                  <span>
                    {data.errors.recent.length
                      ? uiText('No errors or warnings match these filters.')
                      : uiText('No errors or warnings recorded. Everything looks healthy.')}
                  </span>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
