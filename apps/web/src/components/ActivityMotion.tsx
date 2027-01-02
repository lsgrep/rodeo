import React from 'react';
import type { LiveRunProgress, RunRecord } from '@rodeo/protocol';

// Each path repeats after one viewBox width so the seam stays outside the frame.
export function RunWave() {
  return (
    <svg className="run-wave" width="22" height="14" viewBox="0 0 22 14" fill="none" stroke="currentColor" aria-hidden="true">
      <path opacity=".4" d="M0 7q5.5 9 11 0t11 0t11 0t11 0" />
      <path strokeWidth="1.7" d="M0 7c4 0 3-5 6-5s2 10 5 10 2-5 6-5h5c4 0 3-5 6-5s2 10 5 10 2-5 6-5h5" />
    </svg>
  );
}

// A traveling crest echoes the bars in the transcript's activity trace.
export function ReplyStatus({ label }: { label: string }) {
  return (
    <div className="reply-status" role="status">
      <svg width="43" height="20" viewBox="0 0 43 20" fill="currentColor" aria-hidden="true">
        {[6, 10, 16, 12, 20, 14, 16, 10, 6].map((height, i) => (
          <rect key={i} x={i * 5} y={10 - height / 2} width="3" height={height} rx="1.5"
            style={{ animationDelay: `${i * 90 - 1050}ms` }} />
        ))}
      </svg>
      {label}
    </div>
  );
}

export function Orbit() {
  return (
    <svg className="orbit" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" aria-hidden="true">
      <g transform="rotate(-32 10 10)">
        <ellipse cx="10" cy="10" rx="9" ry="6" strokeWidth="1.5" opacity=".25" />
        <ellipse cx="10" cy="10" rx="9" ry="6" strokeWidth="2.2" pathLength="100" strokeDasharray="32 68" strokeLinecap="round" />
      </g>
      <circle cx="10" cy="10" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

const slowWave = 'M0 24q18-14 36 0t36 0t36 0t36 0t36 0t36 0t36 0t36 0';

export function PingWave() {
  return (
    <svg className="loading-waves" width="36" height="16" viewBox="0 7 144 34" preserveAspectRatio="none" fill="none" aria-hidden="true">
      <path d={slowWave} stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function LoadingWaves() {
  return (
    <svg className="loading-waves" width="144" height="34" viewBox="0 12 144 34" preserveAspectRatio="none" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="1.6">
        <path opacity=".36" d={slowWave} />
        <path opacity=".65" d="M0 28c22 0 25 10 48 3s18-14 36-9 35 6 60 6c22 0 25 10 48 3s18-14 36-9 35 6 60 6" />
        <path d="M0 35c25 0 34-16 60-6s19 14 47 7 23-1 37-1c25 0 34-16 60-6s19 14 47 7 23-1 37-1" />
      </g>
    </svg>
  );
}

export function LoadingScene({ children }: { children: string }) {
  return (
    <span className="loading-scene">
      <LoadingWaves />
      {children}
    </span>
  );
}

export const phaseLabels = {
  starting: 'Starting',
  thinking: 'Thinking',
  tool_running: 'Using tool',
  tool_result: 'Reading result',
  responding: 'Responding',
  waiting_api: 'Waiting for API',
  done: '',
} satisfies Record<LiveRunProgress['phase'], string>;

export function runActivity(run: Pick<RunRecord, 'status'>, progress?: Pick<LiveRunProgress, 'phase'>) {
  if (progress) return phaseLabels[progress.phase];
  if (run.status === 'collaborating') return 'Collaborating';
  return run.status === 'running' ? 'Running' : '';
}

export function RunActivity({ label }: { label: string }) {
  return <span className="run-activity"><RunWave />{label}</span>;
}

// The inner shape identifies the state even with animations disabled.
export function WorkMark({ signal, size = 16 }: { signal: import('@rodeo/protocol').WorkSignal; size?: number }) {
  return (
    <svg className={'work-mark work-' + signal.state} width={size} height={size} viewBox="0 0 20 20"
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
      role="img" aria-label={signal.label}>
      <title>{signal.label}</title>
      <circle cx="10" cy="10" r="8.4" opacity=".3" />
      {signal.state === 'live' ? <>
        <circle className="work-track" cx="10" cy="10" r="8.4" strokeDasharray="15 38" />
        <g strokeWidth="2">
          <path className="work-bar" d="M6.5 8v4" />
          <path className="work-bar" d="M10 5.5v9" />
          <path className="work-bar" d="M13.5 7v6" />
        </g>
      </> : signal.state === 'review' ? <>
        <circle className="work-ripple" cx="10" cy="10" r="8.4" />
        <path className="work-core" d="M10 4.8 15.2 10 10 15.2 4.8 10Z" fill="currentColor" stroke="none" />
      </> : signal.state === 'error' ? <path d="M10 5.5v5m0 3.5v.2"/> :
        <path className="work-core" d="M8 7v6m4-6v6" strokeWidth="2"/>}
    </svg>
  );
}
