import { uiText } from '../workspaceText';
import React, { useId } from 'react';
import { Github, Gitlab, GitPullRequest } from 'lucide-react';
import { agentName, isAcp, type RunProvider, type ProjectEmblem, type ProjectIcon, type ProjectIconShape, type ProviderId } from '@rodeo/protocol';

export type IconName =
  | 'rodeoMark'
  | 'inbox'
  | 'goal'
  | 'pipeline'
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
  | 'plug'
  | 'github'
  | 'gitlab'
  | 'pullRequest'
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
  | 'rules'
  | 'sliders';

export function RodeoMark({ size = 18 }: { size?: number }) {
  return <RodeoIcon name="rodeoMark" size={size} />;
}

export function RunWord() {
  const label = uiText('Run');
  if (label !== 'Run') return <span aria-hidden="true">{label}</span>;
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
    case 'pipeline':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s} aria-hidden="true">
          <path d="M10 7v3m-5 3v-1.5A1.5 1.5 0 0 1 6.5 10h7a1.5 1.5 0 0 1 1.5 1.5V13" />
          <rect x="7.75" y="2.5" width="4.5" height="4.5" rx="1.2" fill="currentColor" fillOpacity="0.22" />
          <rect x="2.75" y="13" width="4.5" height="4.5" rx="1.2" />
          <rect x="12.75" y="13" width="4.5" height="4.5" rx="1.2" />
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
    case 'plug':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M7.2 3.4v3.4m5.6-3.4v3.4" />
          <path d="M5.4 6.8h9.2v2.7a4.6 4.6 0 0 1-4.6 4.6 4.6 4.6 0 0 1-4.6-4.6V6.8Z" fill="currentColor" fillOpacity="0.15" />
          <path d="M10 14.1v2.8" />
        </svg>
      );
    case 'github':
      return <Github className={className} style={s} aria-hidden="true" />;
    case 'gitlab':
      return <Gitlab className={className} style={s} aria-hidden="true" />;
    case 'pullRequest':
      return <GitPullRequest className={className} style={s} aria-hidden="true" />;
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
    case 'sliders':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={className} style={s}>
          <path d="M3.2 6.6h5.4m4.4 0h3.8M3.2 13.4h3.2m4.4 0h6" />
          <circle cx="10.8" cy="6.6" r="2.1" fill="currentColor" fillOpacity="0.2" />
          <circle cx="8.6" cy="13.4" r="2.1" fill="currentColor" fillOpacity="0.2" />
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

/** Brand mark for an agent CLI. Inherits `currentColor` unless `tinted`. */
export type PlatformId = 'apple' | 'linux' | 'windows' | 'cli' | 'android';

/** Brand mark for an OS or distribution target. Inherits `currentColor`. */
export function PlatformGlyph({
  platform,
  size = 15,
  className = '',
}: {
  platform: PlatformId;
  size?: number;
  className?: string;
}) {
  const style = { width: size, height: size, flexShrink: 0 };
  switch (platform) {
    case 'apple':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className} style={style}>
          <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43Zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45Z" />
        </svg>
      );
    case 'windows':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className} style={style}>
          <path d="M2.5 4.8 11 3.6v8H2.5v-6.8Zm9.8-1.4L21.5 2v9.6h-9.2V3.4ZM2.5 12.8H11v8l-8.5-1.2v-6.8Zm9.8 0h9.2v9.6l-9.2-1.4v-8.2Z" />
        </svg>
      );
    case 'linux':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className} style={style}>
          <path d="M12.02 2c-2.6 0-4.25 1.93-4.25 4.65 0 1.32.27 2.43.27 3.1 0 .93-.67 1.77-1.38 2.79-.86 1.24-1.7 2.57-1.7 4.02 0 1.47.72 2.45 1.77 3.06-.42.44-.74.98-.74 1.54 0 .74.66 1.18 1.82 1.18 1.24 0 2.24-.47 2.84-1.02.42.08.87.12 1.35.12.48 0 .93-.04 1.35-.12.6.55 1.6 1.02 2.84 1.02 1.16 0 1.82-.44 1.82-1.18 0-.56-.32-1.1-.74-1.54 1.05-.61 1.77-1.59 1.77-3.06 0-1.45-.84-2.78-1.7-4.02-.71-1.02-1.38-1.86-1.38-2.79 0-.67.27-1.78.27-3.1C16.27 3.93 14.62 2 12.02 2Zm-1.75 4.7a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7Zm3.5 0a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7Zm-1.75 2.15c1.12 0 2.12.48 2.12 1.02 0 .56-1 1.08-2.12 1.08s-2.12-.52-2.12-1.08c0-.54 1-1.02 2.12-1.02Zm0 3.35c1.92 0 3.55 1.88 3.55 4.35 0 1.65-.92 2.9-2.25 3.32-.4-.28-.85-.47-1.3-.47s-.9.19-1.3.47c-1.33-.42-2.25-1.67-2.25-3.32 0-2.47 1.63-4.35 3.55-4.35Z" />
        </svg>
      );
    case 'android':
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className} style={style}>
          <path d="M17.6 9.48 19.44 6.3a.45.45 0 0 0-.16-.61.45.45 0 0 0-.62.16l-1.87 3.24a11.3 11.3 0 0 0-9.58 0L5.34 5.85a.45.45 0 0 0-.62-.16.45.45 0 0 0-.16.61L6.4 9.48C3.3 11.25 1.28 14.44 1 18h22c-.28-3.56-2.3-6.75-5.4-8.52ZM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z" />
        </svg>
      );
    case 'cli':
      return (
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={className}
          style={style}
        >
          <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" fill="currentColor" fillOpacity="0.1" />
          <polyline points="6.2 8 8.8 10.2 6.2 12.4" />
          <line x1="10.5" y1="12.4" x2="14" y2="12.4" />
        </svg>
      );
  }
}

export function ProviderGlyph({
  provider,
  size = 12.5,
  tinted = false,
}: {
  provider: RunProvider;
  size?: number;
  tinted?: boolean;
}) {
  const gradId = useId();
  if (isAcp(provider)) {
    return (
      <svg
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ width: size, height: size, flexShrink: 0, color: tinted ? 'var(--accent-bright)' : undefined }}
      >
        <path d="M7.2 3.3v3.3m5.6-3.3v3.3" />
        <path d="M5.3 6.6h9.4v2.8a4.7 4.7 0 0 1-9.4 0V6.6Z" fill="currentColor" fillOpacity="0.18" />
        <path d="M10 14.1v2.8" />
      </svg>
    );
  }
  const style = { width: size, height: size, flexShrink: 0, color: tinted ? PROVIDER_COLORS[provider] : undefined };
  if (provider === 'codex') {
    // OpenAI Codex cloud-terminal mark: scalloped cloud silhouette framing a crisp `>_` prompt.
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={style}>
        <path
          d="M6.4 18.8a4.3 4.3 0 0 1-2.5-7.8A4.8 4.8 0 0 1 9.8 4.3a5.1 5.1 0 0 1 9.1 2.1 4.4 4.4 0 0 1 .9 8.6 4.7 4.7 0 0 1-7.4 4.4 4.6 4.6 0 0 1-6-.6Z"
          fill="currentColor"
          fillOpacity={tinted ? '0.22' : '0.17'}
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <path
          d="m8.2 10 2.5 2.4-2.5 2.4m4.4.3h3.2"
          stroke="currentColor"
          strokeWidth="1.95"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (provider === 'agy') {
    // Google Antigravity sculpted parabolic `A` arch ribbon.
    const archPath =
      'M12 2.5C8.8 2.5 7 6.5 5.2 12.1 4 15.9 2.9 18.4 2.1 19.7c-.5.7-.1 1.7.8 1.7 1 0 2.3-1.4 4-4 1.7-2.6 3.1-4.6 5.1-4.6s3.4 2 5.1 4.6c1.7 2.6 3 4 4 4 .9 0 1.3-1 .8-1.7-.8-1.3-1.9-3.8-3.1-7.6C17 6.5 15.2 2.5 12 2.5Z';
    return (
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={style}>
        {tinted && (
          <defs>
            <linearGradient id={gradId} x1="4" y1="3" x2="18" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#69c779" />
              <stop offset="28%" stopColor="#f07e63" />
              <stop offset="68%" stopColor="currentColor" />
              <stop offset="100%" stopColor="currentColor" />
            </linearGradient>
          </defs>
        )}
        <path d={archPath} fill={tinted ? `url(#${gradId})` : 'currentColor'} />
      </svg>
    );
  }
  // Claude organic 12-ray asymmetric sunburst mark.
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" style={style}>
      <circle cx="12" cy="12" r="2.85" fill="currentColor" />
      <path
        d="M12 12 7.5 3.1M12 12l1.6-9.4M12 12l6.8-6.7M12 12l9.4-1.6M12 12l9.5 1.5M12 12l7.5 5.4M12 12l4.4 8.2M12 12l-1.2 9.6M12 12l-4.9 8.1M12 12l-7.6 5.6M12 12l-9.5-.5M12 12 4.1 6.6"
        stroke="currentColor"
        strokeWidth="2.05"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function effortRank(level?: string): 0 | 1 | 2 | 3 | 4 {
  switch (level) {
    case 'minimal':
    case 'low':
      return 1;
    case 'medium':
      return 2;
    case 'high':
      return 3;
    case 'xhigh':
    case 'max':
    case 'ultra':
      return 4;
    default:
      return 0;
  }
}

/** 4-bar ascending reasoning depth meter for Effort selection and model triggers. */
export function EffortGauge({
  level,
  size = 12.5,
  className = '',
}: {
  level?: string;
  size?: number;
  className?: string;
}) {
  const rank = effortRank(level);
  const bars = [
    { x: 1.8, y: 9.8, h: 4.2 },
    { x: 5.3, y: 7.6, h: 6.4 },
    { x: 8.8, y: 5.2, h: 8.8 },
    { x: 12.3, y: 2.6, h: 11.4 },
  ];
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ width: size, height: size, flexShrink: 0 }}
    >
      {bars.map((bar, idx) => (
        <rect
          key={idx}
          x={bar.x}
          y={bar.y}
          width="2.2"
          height={bar.h}
          rx="1.05"
          fill="currentColor"
          fillOpacity={rank === 0 ? (idx < 2 ? 0.55 : 0.22) : idx < rank ? 1 : 0.22}
        />
      ))}
    </svg>
  );
}

export function ProviderTag({
  provider,
  label,
}: {
  provider: RunProvider | 'shell' | 'user' | 'system';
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
  const id = provider === 'user' || provider === 'system' ? 'claude' : provider;
  return (
    <span className={'provider-tag pt-' + id}>
      <ProviderGlyph provider={id} />
      <span>{label || agentName(id)}</span>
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
