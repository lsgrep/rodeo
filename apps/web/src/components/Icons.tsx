import React, { useId } from 'react';
import { agentNames, type ProjectEmblem, type ProjectIcon, type ProjectIconShape, type ProviderId } from '@rodeo/protocol';

export type IconName =
  | 'rodeoMark'
  | 'inbox'
  | 'goal'
  | 'routine'
  | 'run'
  | 'check'
  | 'search'
  | 'project'
  | 'ship'
  | 'deploy'
  | 'ci'
  | 'cron'
  | 'manual'
  | 'audit'
  | 'branch'
  | 'terminal'
  | 'diff'
  | 'checkCircle'
  | 'pauseGate'
  | 'plus'
  | 'arrowRight'
  | 'close'
  | 'refresh'
  | 'trash'
  | 'spark'
  | 'rules';

export function RodeoMark({ size = 18 }: { size?: number }) {
  return <RodeoIcon name="rodeoMark" size={size} />;
}

export function RunWord() {
  return (
    <span className="studio-run-word" aria-hidden="true">
      <svg viewBox="1 2 29 28" fill="currentColor" className="studio-run-mark">
        <path d="M1 18C3.5 9 12 2 21 2C27 2 30 5 30 10C30 15 26 19 19 20C21 23 25 27 30 30C22 30 14 25 9 16C19 16 24 13 24 10C24 8 22.5 7 20 7C14 7 7 12 1 18ZM1 30L7.6 18.6Q9 21 11.3 23.7Q7 29 1 30Z" />
      </svg>
      <span>un</span>
    </span>
  );
}

export function RodeoIcon({
  name,
  size = 16,
  className = '',
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}) {
  const s = { width: size, height: size, flexShrink: 0, ...style };
  switch (name) {
    case 'rodeoMark':
      return <span aria-hidden="true" className={`rodeo-mark ${className}`} style={s} />;
    case 'inbox':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M3.5 11.5h3.3l1.3 2h3.8l1.3-2h3.3v3.8a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7v-3.8Z" fill="currentColor" fillOpacity="0.15" />
          <path d="M3.5 11.5 5.4 4.8A1.6 1.6 0 0 1 7 3.6h6a1.6 1.6 0 0 1 1.6 1.2l1.9 6.7" />
          <circle cx="10" cy="7.5" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'goal':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="10" cy="10" r="6.8" fill="currentColor" fillOpacity="0.1" />
          <circle cx="10" cy="10" r="3.4" fill="currentColor" fillOpacity="0.18" />
          <path d="M10 10 15.6 4.4" />
          <path d="M12.7 4.2h3.1v3.1" />
        </svg>
      );
    case 'routine':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M4.2 9.2A5.8 5.8 0 0 1 14.6 6" />
          <path d="M15.8 10.8A5.8 5.8 0 0 1 5.4 14" />
          <polyline points="12.5 5.8 15 6.1 14.7 3.6" />
          <polyline points="7.5 14.2 5 13.9 5.3 16.4" />
          <path d="M10.4 7.1 8.6 10.2h2.6l-.8 2.7" fill="currentColor" fillOpacity="0.16" />
        </svg>
      );
    case 'run':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <rect x="2.8" y="3.4" width="14.4" height="13.2" rx="2.8" fill="currentColor" fillOpacity="0.12" />
          <polygon points="8.2 7.2 13.2 10 8.2 12.8" fill="currentColor" fillOpacity="0.28" />
        </svg>
      );
    case 'check':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <rect x="2.8" y="3.4" width="14.4" height="13.2" rx="2.8" fill="currentColor" fillOpacity="0.11" />
          <path d="M5.4 10.4h2.1l1.5-3.2 2.1 5.6 1.6-2.4h1.9" />
        </svg>
      );
    case 'search':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="9.1" cy="9.1" r="5.3" fill="currentColor" fillOpacity="0.13" />
          <path d="m13.1 13.1 3.6 3.6" />
        </svg>
      );
    case 'project':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <polygon points="10 3.2 16.6 6.7 10 10.2 3.4 6.7" fill="currentColor" fillOpacity="0.18" />
          <polyline points="3.4 10.3 10 13.8 16.6 10.3" />
          <polyline points="3.4 13.6 10 17.1 16.6 13.6" />
        </svg>
      );
    case 'ship':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="6.2" cy="14" r="2.1" fill="currentColor" fillOpacity="0.2" />
          <path d="M7.8 12.5 14.6 5.7" />
          <polyline points="10.4 5.4 14.9 5.4 14.9 9.9" />
        </svg>
      );
    case 'deploy':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M10 3.2c2.9 1.6 4.4 4.5 4.2 8.1l-4.2 2.4-4.2-2.4C5.6 7.7 7.1 4.8 10 3.2Z" fill="currentColor" fillOpacity="0.16" />
          <circle cx="10" cy="8.4" r="1.3" fill="currentColor" stroke="none" />
          <path d="M7.6 14.8 6.4 17m4.8-2.2 1.2 2.2" />
        </svg>
      );
    case 'ci':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="10" cy="10" r="2.3" fill="currentColor" fillOpacity="0.28" />
          <path d="M5.6 5.6a6.2 6.2 0 0 0 0 8.8m8.8-8.8a6.2 6.2 0 0 1 0 8.8" />
          <path d="M3.4 3.6a9.2 9.2 0 0 0 0 12.8m13.2-12.8a9.2 9.2 0 0 1 0 12.8" strokeOpacity="0.55" />
        </svg>
      );
    case 'cron':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="10" cy="10.3" r="6.3" fill="currentColor" fillOpacity="0.12" />
          <polyline points="10 6.8 10 10.4 12.6 11.9" />
          <path d="M14.5 3.6 16.6 5.4" />
        </svg>
      );
    case 'manual':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <rect x="3.2" y="4.2" width="13.6" height="11.6" rx="2.6" fill="currentColor" fillOpacity="0.12" />
          <path d="m7.2 8.2 2.2 2-2.2 2m3.6 0h2.4" />
        </svg>
      );
    case 'audit':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M10 2.9 15.8 5.2v4.6c0 3.7-2.4 6.3-5.8 7.5-3.4-1.2-5.8-3.8-5.8-7.5V5.2L10 2.9Z" fill="currentColor" fillOpacity="0.14" />
          <polyline points="7.6 10.1 9.3 11.8 12.6 8.4" />
        </svg>
      );
    case 'branch':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="6.2" cy="5.5" r="1.9" />
          <circle cx="6.2" cy="14.5" r="1.9" />
          <circle cx="13.8" cy="7.5" r="1.9" fill="currentColor" fillOpacity="0.22" />
          <path d="M6.2 7.4v5.2m7.6-3.2c0 2.5-2 3.1-7.6 3.1" />
        </svg>
      );
    case 'terminal':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <rect x="2.6" y="3.6" width="14.8" height="12.8" rx="2.4" fill="currentColor" fillOpacity="0.11" />
          <polyline points="6.2 8 8.8 10.2 6.2 12.4" />
          <line x1="10.4" y1="12.4" x2="13.8" y2="12.4" />
        </svg>
      );
    case 'diff':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <rect x="3.2" y="3" width="13.6" height="14" rx="2.4" fill="currentColor" fillOpacity="0.11" />
          <path d="M10 6.2v4.4M7.8 8.4h4.4M7.8 13.4h4.4" />
        </svg>
      );
    case 'checkCircle':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="10" cy="10" r="6.8" fill="currentColor" fillOpacity="0.15" />
          <polyline points="7.2 10.2 9.1 12.1 13 8.1" />
        </svg>
      );
    case 'pauseGate':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <circle cx="10" cy="10" r="6.8" fill="currentColor" fillOpacity="0.14" />
          <line x1="8.3" y1="7.5" x2="8.3" y2="12.5" />
          <line x1="11.7" y1="7.5" x2="11.7" y2="12.5" />
        </svg>
      );
    case 'plus':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={className} style={s}>
          <path d="M10 4.5v11M4.5 10h11" />
        </svg>
      );
    case 'arrowRight':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M4.5 10h11m-4.2-4.2L15.5 10l-4.2 4.2" />
        </svg>
      );
    case 'close':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className={className} style={s}>
          <path d="m6 6 8 8m0-8-8 8" />
        </svg>
      );
    case 'refresh':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M15.8 9.2A5.8 5.8 0 1 0 14.3 14" />
          <polyline points="16.2 5.4 16 9.4 12 9.2" />
        </svg>
      );
    case 'trash':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M4.5 6h11M8 6V4.4h4V6m-5.8 0 .7 9.8a1.4 1.4 0 0 0 1.4 1.3h3.4a1.4 1.4 0 0 0 1.4-1.3L13.8 6" />
        </svg>
      );
    case 'spark':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M10 2.8 11.9 8.1 17.2 10 11.9 11.9 10 17.2 8.1 11.9 2.8 10 8.1 8.1 10 2.8Z" fill="currentColor" fillOpacity="0.18" />
        </svg>
      );
    case 'rules':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <rect x="4" y="3.2" width="12" height="13.6" rx="2.2" fill="currentColor" fillOpacity="0.12" />
          <line x1="7.2" y1="7.4" x2="12.8" y2="7.4" />
          <line x1="7.2" y1="10.4" x2="12.8" y2="10.4" />
          <line x1="7.2" y1="13.4" x2="10.6" y2="13.4" />
        </svg>
      );
  }
}

function renderVectorShape(shape: ProjectIconShape, color: string, index: number) {
  switch (shape.kind) {
    case 'path':
      return (
        <path
          key={index}
          d={shape.d}
          fill={shape.fill ? color : 'none'}
          fillOpacity={shape.fill ? (shape.fillOpacity ?? 0.18) : undefined}
          stroke={shape.stroke === false ? 'none' : color}
        />
      );
    case 'circle':
      return (
        <circle
          key={index}
          cx={shape.cx}
          cy={shape.cy}
          r={shape.r}
          fill={shape.fill ? color : 'none'}
          fillOpacity={shape.fill ? (shape.fillOpacity ?? 0.2) : undefined}
          stroke={shape.stroke === false ? 'none' : color}
        />
      );
    case 'rect':
      return (
        <rect
          key={index}
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
          fill={shape.fill ? color : 'none'}
          fillOpacity={shape.fill ? (shape.fillOpacity ?? 0.18) : undefined}
          stroke={shape.stroke === false ? 'none' : color}
        />
      );
    case 'polygon':
      return (
        <polygon
          key={index}
          points={shape.points}
          fill={shape.fill ? color : 'none'}
          fillOpacity={shape.fill ? (shape.fillOpacity ?? 0.18) : undefined}
          stroke={shape.stroke === false ? 'none' : color}
        />
      );
    case 'line':
      return <line key={index} x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} stroke={color} />;
  }
}

export function ProjectEmblemIcon({
  emblem = 'generic',
  icon,
  size = 15,
}: {
  emblem?: ProjectEmblem | 'all';
  icon?: ProjectIcon;
  size?: number;
}) {
  const s = { width: size, height: size, flexShrink: 0 };
  if (emblem === 'all') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" style={s}>
        <rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1.3" fill="currentColor" fillOpacity="0.2" />
        <rect x="9" y="2.2" width="4.8" height="4.8" rx="1.3" />
        <rect x="2.2" y="9" width="4.8" height="4.8" rx="1.3" />
        <rect x="9" y="9" width="4.8" height="4.8" rx="1.3" fill="currentColor" fillOpacity="0.2" />
      </svg>
    );
  }
  if (icon?.kind === 'image') {
    return (
      <img
        src={icon.dataUrl}
        alt=""
        aria-hidden="true"
        style={{ ...s, objectFit: 'contain', borderRadius: Math.max(2, Math.round(size * 0.2)) }}
      />
    );
  }
  if (icon?.kind === 'vector') {
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={s}
      >
        {icon.shapes.map((shape, index) => renderVectorShape(shape, icon.color, index))}
      </svg>
    );
  }
  if (emblem === 'overlay') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="var(--series-visitors)" strokeWidth="1.45" style={s}>
        <rect x="2.4" y="4.6" width="7.8" height="7.8" rx="2.2" fill="var(--series-visitors)" fillOpacity="0.18" />
        <rect x="5.8" y="2.4" width="7.8" height="7.8" rx="2.2" fill="var(--series-visitors)" fillOpacity="0.28" />
      </svg>
    );
  }
  if (emblem === 'segue') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="var(--success)" strokeWidth="1.55" strokeLinecap="round" style={s}>
        <path d="M3 11.5c3.2 0 3.2-7 6.8-7h3.2" />
        <polyline points="10.6 2.5 13.2 4.5 10.6 6.5" />
        <circle cx="3.2" cy="11.5" r="1.4" fill="var(--success)" stroke="none" />
      </svg>
    );
  }
  if (emblem === 'nuance') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="var(--agy)" strokeWidth="1.45" style={s}>
        <circle cx="8" cy="8" r="5.4" fill="var(--agy)" fillOpacity="0.16" />
        <path d="M5.2 10.8V5.2l5.6 5.6V5.2" />
      </svg>
    );
  }
  if (emblem === 'babylon') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="var(--warn)" strokeWidth="1.45" strokeLinejoin="round" style={s}>
        <path d="M3 13h10M4.5 13V9h7v4M6.2 9V5.5h3.6V9" fill="var(--warn)" fillOpacity="0.16" />
      </svg>
    );
  }
  if (emblem === 'rodeo') {
    return <RodeoIcon name="rodeoMark" size={size} style={{ color: 'var(--project-rodeo)' }} />;
  }
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" strokeWidth="1.45" style={s}>
      <polygon points="8 2.4 13.6 5.4 8 8.4 2.4 5.4" fill="var(--text-muted)" fillOpacity="0.18" />
      <polyline points="2.4 9 8 12 13.6 9" />
    </svg>
  );
}

const PROVIDER_COLORS: Record<ProviderId, string> = {
  claude: 'var(--claude)',
  codex: 'var(--codex)',
  agy: 'var(--agy)',
};

/** Brand glyph for an agent CLI. Inherits `currentColor` unless `tinted`. */
export function ProviderGlyph({
  provider,
  size = 12.5,
  tinted = false,
}: {
  provider: ProviderId;
  size?: number;
  tinted?: boolean;
}) {
  const style = { width: size, height: size, flexShrink: 0, color: tinted ? PROVIDER_COLORS[provider] : undefined };
  if (provider === 'codex') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" aria-hidden="true" style={style}>
        <polygon points="8 2 13.2 5 13.2 11 8 14 2.8 11 2.8 5" fill="currentColor" fillOpacity="0.18" />
        <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (provider === 'agy') {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" aria-hidden="true" style={style}>
        <polygon points="8 2.2 13.6 12.8 8 10.3 2.4 12.8" fill="currentColor" fillOpacity="0.2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" style={style}>
      <path d="M8 2.2v11.6M2.2 8h11.6M4 4l8 8m0-8-8 8" />
    </svg>
  );
}

export function ProviderTag({
  provider,
  label,
}: {
  provider: ProviderId | 'shell' | 'user' | 'system';
  label?: string;
}) {
  if (provider === 'shell') {
    return (
      <span className="provider-tag pt-shell">
        <RodeoIcon name="ship" size={12.5} />
        <span>{label || 'Zero-AI'}</span>
      </span>
    );
  }
  const id: ProviderId = provider === 'codex' || provider === 'agy' ? provider : 'claude';
  return (
    <span className={'provider-tag pt-' + id}>
      <ProviderGlyph provider={id} />
      <span>{label || agentNames[id]}</span>
    </span>
  );
}

export function GoalSparkline({
  points,
  strokeColor = 'var(--accent-bright)',
}: {
  points: number[];
  strokeColor?: string;
}) {
  const gradId = useId();
  const safe = points && points.length >= 2 ? points : [12, 16];
  const w = 104;
  const h = 28;
  const pad = 3;
  const min = Math.min(...safe);
  const max = Math.max(...safe);
  const span = max - min || 1;

  const coords = safe.map((v, i) => {
    const x = pad + (i / (safe.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - min) / span) * (h - pad * 2);
    return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
  });

  const linePath = 'M ' + coords.map((c) => `${c[0]},${c[1]}`).join(' L ');
  const areaPath = `${linePath} L ${coords[coords.length - 1][0]},${h} L ${coords[0][0]},${h} Z`;
  const last = coords[coords.length - 1];

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ overflow: 'visible', flexShrink: 0 }}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.32" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last[0]} cy={last[1]} r="2.6" fill={strokeColor} />
    </svg>
  );
}
