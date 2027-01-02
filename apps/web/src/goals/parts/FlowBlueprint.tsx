import type { ClaimFlow } from '@rodeo/protocol';
import { uiText } from '../../workspaceText';
import { fill } from './words';

function BlueprintFrame({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <div className="gp-blueprint-frame" aria-hidden="true">
      <svg className="gp-blueprint-svg" viewBox="0 0 360 132" fill="none">
        <defs>
          <linearGradient id={`gp-bp-glow-${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.13" />
            <stop offset="0.65" stopColor="var(--accent)" stopOpacity="0.03" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`gp-bp-spine-${id}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.45" />
            <stop offset="1" stopColor="var(--success)" stopOpacity="0.95" />
          </linearGradient>
        </defs>

        <rect x="1" y="1" width="358" height="130" rx="10" fill={`url(#gp-bp-glow-${id})`} stroke="var(--border)" />

        {/* Orthographic reference grid */}
        <g stroke="var(--border)" strokeOpacity="0.55" strokeWidth="1">
          <line x1="48" y1="1" x2="48" y2="131" strokeDasharray="2 4" />
          <line x1="124" y1="1" x2="124" y2="131" strokeDasharray="2 4" />
          <line x1="204" y1="1" x2="204" y2="131" strokeDasharray="2 4" />
          <line x1="278" y1="1" x2="278" y2="131" strokeDasharray="2 4" />
          <line x1="1" y1="66" x2="359" y2="66" strokeOpacity="0.35" />
        </g>

        {/* Corner registration ticks */}
        <g stroke="var(--text-muted)" strokeOpacity="0.38" strokeWidth="1">
          <path d="M 10 15 V 10 H 15" />
          <path d="M 350 15 V 10 H 345" />
          <path d="M 10 117 V 122 H 15" />
          <path d="M 350 117 V 122 H 345" />
        </g>

        {children}
      </svg>
    </div>
  );
}

function OriginNode({ x = 48, y = 66 }: { x?: number; y?: number }) {
  return (
    <g>
      <circle cx={x} cy={y} r="7.5" fill="var(--bg-elevated)" stroke="var(--accent-bright)" strokeWidth="1.6" />
      <circle cx={x} cy={y} r="2.8" fill="var(--accent-bright)" />
    </g>
  );
}

function ContainerNode({
  x,
  y,
  color = 'var(--accent-bright)',
}: {
  x: number;
  y: number;
  color?: string;
}) {
  return (
    <g>
      <rect
        x={x - 10}
        y={y - 10}
        width="20"
        height="20"
        rx="5"
        fill="var(--bg-elevated)"
        stroke="var(--border-strong)"
        strokeWidth="1.2"
      />
      <circle cx={x} cy={y} r="3.4" fill={color} />
    </g>
  );
}

function GateDiamond({
  x,
  y = 66,
  tone = 'accent',
  lens = true,
}: {
  x: number;
  y?: number;
  tone?: 'accent' | 'warn' | 'good';
  lens?: boolean;
}) {
  const stroke =
    tone === 'warn' ? 'var(--warn)' : tone === 'good' ? 'var(--success)' : 'var(--accent-bright)';
  const fillColor =
    tone === 'warn'
      ? 'color-mix(in srgb, var(--warn) 18%, var(--bg-elevated))'
      : tone === 'good'
        ? 'color-mix(in srgb, var(--success) 18%, var(--bg-elevated))'
        : 'var(--accent-soft)';
  return (
    <g>
      {lens && (
        <>
          <circle cx={x} cy={y} r="28" stroke={stroke} strokeOpacity="0.24" strokeDasharray="3 3" />
          <circle cx={x} cy={y} r="17" fill="var(--bg-elevated)" stroke="var(--border-strong)" />
        </>
      )}
      <path d={`M ${x} ${y - 8} L ${x + 8} ${y} L ${x} ${y + 8} L ${x - 8} ${y} Z`} fill={fillColor} stroke={stroke} strokeWidth="1.5" />
    </g>
  );
}

function TerminalCheck({ x = 326, y = 66 }: { x?: number; y?: number }) {
  return (
    <g>
      <circle
        cx={x}
        cy={y}
        r="9.5"
        fill="color-mix(in srgb, var(--success) 16%, var(--bg-elevated))"
        stroke="var(--success)"
        strokeWidth="1.6"
      />
      <path
        d={`M ${x - 3.8} ${y + 0.2} L ${x - 1.1} ${y + 2.9} L ${x + 4.2} ${y - 2.6}`}
        stroke="var(--success)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
}

function SchematicArtwork({ flowKey }: { flowKey: string }) {
  switch (flowKey) {
    case 'direct-verify':
      return (
        <BlueprintFrame id="direct">
          {/* Primary single-container direct spine */}
          <path d="M 48 66 H 252" stroke="var(--accent-bright)" strokeWidth="1.8" />
          <path d="M 252 66 H 326" stroke="url(#gp-bp-spine-direct)" strokeWidth="2.3" />
          {/* Elastic fallback decomposition arc only if direct fails */}
          <path
            d="M 252 74 C 252 106, 136 108, 136 78"
            stroke="var(--text-muted)"
            strokeOpacity="0.5"
            strokeWidth="1.2"
            strokeDasharray="3 3"
          />
          <OriginNode x={48} y={66} />
          <ContainerNode x={146} y={66} color="var(--codex, var(--accent-bright))" />
          <GateDiamond x={252} y={66} />
          <TerminalCheck x={326} y={66} />
        </BlueprintFrame>
      );

    case 'compete-select':
      return (
        <BlueprintFrame id="compete">
          {/* Two competing vendor trajectories */}
          <path
            d="M 48 66 C 86 66, 102 34, 152 34 C 202 34, 218 66, 254 66"
            stroke="var(--claude, var(--accent-bright))"
            strokeWidth="1.8"
          />
          <path
            d="M 48 66 C 86 66, 102 98, 152 98 C 202 98, 218 66, 254 66"
            stroke="var(--codex, var(--accent))"
            strokeWidth="1.6"
            strokeOpacity="0.72"
            strokeDasharray="4 3"
          />
          <path d="M 254 66 H 326" stroke="url(#gp-bp-spine-compete)" strokeWidth="2.3" />
          <OriginNode x={48} y={66} />
          <ContainerNode x={152} y={34} color="var(--claude, var(--accent-bright))" />
          <ContainerNode x={152} y={98} color="var(--codex, var(--accent))" />
          <GateDiamond x={254} y={66} />
          <TerminalCheck x={326} y={66} />
        </BlueprintFrame>
      );

    case 'cherny-flow':
      return (
        <BlueprintFrame id="cherny">
          <path d="M 48 66 H 96" stroke="var(--accent-bright)" strokeWidth="1.7" />
          <path d="M 96 66 C 122 66, 134 30, 174 30 C 214 30, 228 66, 258 66" stroke="var(--claude, var(--accent-bright))" strokeWidth="1.6" />
          <path d="M 96 66 H 258" stroke="var(--codex, var(--accent))" strokeWidth="1.6" />
          <path d="M 96 66 C 122 66, 134 102, 174 102 C 214 102, 228 66, 258 66" stroke="var(--agy, var(--accent-bright))" strokeWidth="1.6" />
          <path d="M 258 66 H 326" stroke="url(#gp-bp-spine-cherny)" strokeWidth="2.3" />
          <OriginNode x={48} y={66} />
          <circle cx={96} cy={66} r="5" fill="var(--bg-elevated)" stroke="var(--border-strong)" strokeWidth="1.4" />
          <ContainerNode x={174} y={30} color="var(--claude, var(--accent-bright))" />
          <ContainerNode x={174} y={66} color="var(--codex, var(--accent))" />
          <ContainerNode x={174} y={102} color="var(--agy, var(--accent-bright))" />
          <GateDiamond x={258} y={66} />
          <TerminalCheck x={326} y={66} />
        </BlueprintFrame>
      );

    case 'hill-climb':
      return (
        <BlueprintFrame id="climb">
          {/* Target threshold ceiling & guardrail floor */}
          <line x1="68" y1="30" x2="310" y2="30" stroke="var(--success)" strokeOpacity="0.45" strokeDasharray="3 3" />
          <line x1="68" y1="104" x2="310" y2="104" stroke="var(--danger)" strokeOpacity="0.35" strokeDasharray="2 3" />
          {/* Ratcheting score trajectory */}
          <path
            d="M 48 86 H 96 C 118 86, 126 62, 156 62 H 184 C 208 62, 220 36, 256 36 H 326"
            stroke="url(#gp-bp-spine-climb)"
            strokeWidth="2.1"
          />
          {/* Discarded lower-scoring candidate */}
          <path
            d="M 96 86 C 118 86, 130 96, 158 96"
            stroke="var(--text-muted)"
            strokeOpacity="0.5"
            strokeWidth="1.25"
            strokeDasharray="3 3"
          />
          <circle cx={158} cy={96} r="3" fill="var(--bg-panel)" stroke="var(--text-muted)" />
          <OriginNode x={48} y={86} />
          <ContainerNode x={156} y={62} color="var(--accent-bright)" />
          <GateDiamond x={256} y={36} lens={false} tone="good" />
          <TerminalCheck x={326} y={36} />
        </BlueprintFrame>
      );

    case 'supervised-parts':
      return (
        <BlueprintFrame id="supervised">
          <path d="M 48 66 H 116" stroke="var(--accent-bright)" strokeWidth="1.7" />
          <path d="M 116 66 C 142 66, 154 36, 190 36 C 224 36, 236 66, 264 66" stroke="var(--accent-bright)" strokeWidth="1.6" />
          <path d="M 116 66 C 142 66, 154 96, 190 96 C 224 96, 236 66, 264 66" stroke="var(--accent)" strokeWidth="1.6" />
          <path d="M 264 66 H 326" stroke="url(#gp-bp-spine-supervised)" strokeWidth="2.3" />
          <OriginNode x={48} y={66} />
          {/* Owner Plan Approval Gate */}
          <GateDiamond x={116} y={66} tone="warn" />
          <ContainerNode x={190} y={36} color="var(--claude, var(--accent-bright))" />
          <ContainerNode x={190} y={96} color="var(--codex, var(--accent))" />
          <GateDiamond x={264} y={66} lens={false} />
          <TerminalCheck x={326} y={66} />
        </BlueprintFrame>
      );

    default:
      // autonomous-solve: Origin -> Premise Probe (+ pruned false branch) -> Claim DAG -> Cross-vendor lens -> Branch
      return (
        <BlueprintFrame id="solve">
          <path d="M 48 66 H 106" stroke="var(--accent-bright)" strokeWidth="1.75" />
          {/* Falsified premise branch held cleanly at x=148 */}
          <path
            d="M 106 66 C 120 66, 128 24, 152 24"
            stroke="var(--text-muted)"
            strokeOpacity="0.55"
            strokeWidth="1.25"
            strokeDasharray="3 3"
          />
          <circle cx={152} cy={24} r="3.5" fill="var(--bg-panel)" stroke="var(--text-muted)" />
          {/* Verified premise fanning into Claim DAG containers */}
          <path d="M 106 66 C 136 66, 148 42, 184 42 C 220 42, 234 66, 262 66" stroke="var(--claude, var(--accent-bright))" strokeWidth="1.7" />
          <path d="M 106 66 C 136 66, 148 94, 184 94 C 220 94, 234 66, 262 66" stroke="var(--codex, var(--accent))" strokeWidth="1.7" />
          <path d="M 262 66 H 326" stroke="url(#gp-bp-spine-solve)" strokeWidth="2.3" />
          <OriginNode x={48} y={66} />
          <GateDiamond x={106} y={66} lens={false} />
          <ContainerNode x={184} y={42} color="var(--claude, var(--accent-bright))" />
          <ContainerNode x={184} y={94} color="var(--codex, var(--accent))" />
          <GateDiamond x={262} y={66} />
          <TerminalCheck x={326} y={66} />
        </BlueprintFrame>
      );
  }
}

export function FlowBlueprint({ flow }: { flow: ClaimFlow }) {
  const specs: string[] = [
    uiText('Isolated containers'),
    uiText('Cross-vendor check'),
  ];
  if (flow.probeFirst) specs.push(uiText('Premise probe'));
  if (flow.elastic) specs.push(uiText('Elastic split'));
  if (flow.candidates && flow.candidates > 1) {
    specs.push(fill(uiText('%@× parallel candidates'), flow.candidates));
  }
  if (flow.nearMissChallenge) specs.push(uiText('Near-miss challenge'));
  if (flow.requirePositiveControl) specs.push(uiText('Positive-control guard'));
  if (flow.gate === 'pause_on_plan') specs.push(uiText('Pauses on plan'));

  return (
    <div className="gp-blueprint">
      <SchematicArtwork flowKey={flow.key} />
      <div className="gp-spec-pills" aria-label={uiText('Execution guarantees')}>
        {specs.map((spec) => (
          <span key={spec} className="gp-spec-pill">
            {spec}
          </span>
        ))}
      </div>
    </div>
  );
}
