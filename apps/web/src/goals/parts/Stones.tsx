import { AlertTriangle, ArrowRight, Check, CircleDashed, CircleHelp, Clock, FolderGit2, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { agentNames, type ClaimKind, type Investigator, type PartState } from '@rodeo/protocol';
import { ProviderGlyph } from '../../components/Icons';
import { uiText } from '../../workspaceText';
import { fill } from './words';

export interface Block {
  id: string;
  title: string;
  state: PartState | 'plan' | 'ghost';
  note?: string;
  misfit?: boolean;
  cap?: boolean;
  kind?: ClaimKind;
  agent?: Investigator;
  verifier?: Investigator;
  fileCount?: number;
  scopePath?: string;
  extraPaths?: number;
  checksTotal?: number;
  checksPassed?: number;
  checksFailed?: number;
  candidates?: number;
}

export interface DagEdge {
  from: string;
  to: string;
  toCap?: boolean;
}

export interface Picking {
  picked?: string;
  marked?: string[];
  far?: Set<string>;
  pick?: (id: string) => void;
}

interface PortBox {
  x: number;
  top: number;
  bottom: number;
}

function StateGlyph({ state, misfit }: { state: Block['state']; misfit?: boolean }) {
  if (misfit || state === 'broken') return <AlertTriangle size={13} aria-hidden="true" />;
  switch (state) {
    case 'done':
    case 'refuted':
      return <Check size={13} aria-hidden="true" />;
    case 'owner':
      return <CircleHelp size={13} aria-hidden="true" />;
    case 'observing':
      return <Clock size={13} aria-hidden="true" />;
    case 'working':
    case 'checking':
      return <Loader2 size={13} className="gp-spin" aria-hidden="true" />;
    default:
      return <CircleDashed size={13} aria-hidden="true" />;
  }
}

function fallbackNote(state: Block['state'], cap?: boolean): string {
  switch (state) {
    case 'done':
      return uiText('verified');
    case 'plan':
      return cap ? uiText('checks how parts fit') : uiText('proposed');
    case 'waiting':
      return cap ? uiText('waits for all parts') : uiText('waiting');
    default:
      return '';
  }
}

function CheckMeter({
  total,
  passed = 0,
  failed = 0,
}: {
  total: number;
  passed?: number;
  failed?: number;
}) {
  const capped = Math.min(6, total);
  const ratioPass = total > 0 ? Math.round((passed / total) * capped) : 0;
  const ratioFail = total > 0 ? Math.min(capped - ratioPass, Math.ceil((failed / total) * capped)) : 0;

  return (
    <span className="gp-check-meter" title={`${passed}/${total}`}>
      <span className="gp-check-pips" aria-hidden="true">
        {Array.from({ length: capped }, (_, idx) => {
          const status = idx < ratioPass ? 'pass' : idx < ratioPass + ratioFail ? 'fail' : 'pending';
          return <i key={idx} data-pip={status} />;
        })}
      </span>
      <span className="gp-check-count">
        {passed > 0 || failed > 0 ? `${passed}/${total}` : fill(uiText('%@ checks'), total)}
      </span>
    </span>
  );
}

function StoneCard({
  block,
  picking,
  far,
  onHover,
}: {
  block: Block;
  picking: Picking;
  far?: boolean;
  onHover: (id?: string) => void;
}) {
  const {
    id,
    title,
    state,
    note,
    cap,
    misfit,
    kind,
    agent,
    verifier,
    fileCount,
    scopePath,
    extraPaths,
    checksTotal,
    checksPassed,
    checksFailed,
    candidates,
  } = block;
  const marked = picking.marked?.includes(id);
  const kindBadge =
    kind === 'finding' ? uiText('Hypothesis') : kind === 'effect' ? uiText('External step') : undefined;
  const displayNote = note || fallbackNote(state, cap);

  return (
    <button
      type="button"
      className="gp-stone"
      data-node-id={id}
      data-state={state}
      data-cap={cap}
      data-misfit={misfit}
      data-marked={marked}
      data-far={far || undefined}
      aria-pressed={picking.picked === id}
      disabled={state === 'ghost' || !picking.pick}
      title={title}
      onMouseEnter={() => onHover(id)}
      onMouseLeave={() => onHover(undefined)}
      onFocus={() => onHover(id)}
      onBlur={() => onHover(undefined)}
      onClick={() => picking.pick?.(id)}
    >
      <div className="gp-stone-head">
        <span className="gp-stone-icon">
          <StateGlyph state={state} misfit={misfit} />
        </span>
        <span className="gp-stone-title">{title}</span>
        {(kindBadge || candidates) && (
          <span className="gp-stone-tags">
            {candidates && <em className="gp-stone-kind">{candidates}×</em>}
            {kindBadge && <em className="gp-stone-kind">{kindBadge}</em>}
          </span>
        )}
      </div>

      {(scopePath || checksTotal) && (
        <div className="gp-stone-telemetry">
          {scopePath && (
            <span className="gp-stone-scope">
              <FolderGit2 size={11} aria-hidden="true" />
              <code>{scopePath}</code>
              {extraPaths ? <ins>+{extraPaths}</ins> : null}
            </span>
          )}
          {!!checksTotal && (
            <CheckMeter total={checksTotal} passed={checksPassed} failed={checksFailed} />
          )}
        </div>
      )}

      <div className="gp-stone-foot">
        {note ? (
          <small>{note}</small>
        ) : (
          displayNote && <small className="gp-stone-fallback">{displayNote}</small>
        )}
        {(agent || verifier || fileCount) && (
          <span className="gp-stone-meta">
            {agent && (
              <span className="gp-stone-handoff">
                <span className="gp-stone-agent" title={agentNames[agent]}>
                  <ProviderGlyph provider={agent} size={11} tinted />
                  {agentNames[agent]}
                </span>
                {verifier && (
                  <>
                    <ArrowRight size={10} className="gp-handoff-arrow" aria-hidden="true" />
                    <span className="gp-stone-agent gp-stone-verifier" title={agentNames[verifier]}>
                      <ProviderGlyph provider={verifier} size={11} tinted />
                      {agentNames[verifier]}
                    </span>
                  </>
                )}
              </span>
            )}
            {!!fileCount && (
              <span>{fileCount === 1 ? uiText('1 file') : fill(uiText('%@ files'), fileCount)}</span>
            )}
          </span>
        )}
      </div>
    </button>
  );
}

export function Stones({
  rows,
  blocks,
  edges = [],
  parts = [],
  label,
  ...picking
}: Picking & {
  rows: string[][];
  blocks: Block[];
  edges?: DagEdge[];
  parts?: { id: string; needs: string[] }[];
  label: string;
}) {
  const boardRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<string>();
  const [ports, setPorts] = useState<Map<string, PortBox>>(new Map());
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const byId = useMemo(() => new Map(blocks.map((block) => [block.id, block])), [blocks]);
  const nonCapSteps = rows.filter((r) => !r.every((id) => byId.get(id)?.cap)).length;

  const activeFocus = picking.picked ?? hovered;
  const hoverFar = useMemo(() => {
    if (picking.marked?.length) return undefined;
    if (picking.picked) return picking.far;
    if (!hovered || !parts.length) return undefined;
    const byPart = new Map(parts.map((p) => [p.id, p]));
    if (!byPart.has(hovered)) return undefined;
    const down = new Set<string>();
    const visit = (id: string) => {
      if (down.has(id)) return;
      down.add(id);
      byPart.get(id)?.needs.forEach(visit);
    };
    visit(hovered);
    const up = new Set([hovered]);
    for (let s = 0; s !== up.size; ) {
      s = up.size;
      for (const p of parts) if (p.needs.some((id) => up.has(id))) up.add(p.id);
    }
    return new Set(parts.map((p) => p.id).filter((id) => !down.has(id) && !up.has(id)));
  }, [picking.marked, picking.picked, picking.far, hovered, parts]);

  useEffect(() => {
    const el = boardRef.current;
    if (!el || !edges.length) return;

    const measure = () => {
      const rootRect = el.getBoundingClientRect();
      if (!rootRect.width || !rootRect.height) return;
      const next = new Map<string, PortBox>();
      const nodes = el.querySelectorAll<HTMLElement>('[data-node-id]');
      nodes.forEach((node) => {
        const id = node.dataset.nodeId;
        if (!id) return;
        const r = node.getBoundingClientRect();
        next.set(id, {
          x: r.left - rootRect.left + r.width / 2,
          top: r.top - rootRect.top,
          bottom: r.bottom - rootRect.top,
        });
      });
      setCanvasSize({ w: Math.ceil(rootRect.width), h: Math.ceil(rootRect.height) });
      setPorts(next);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [rows, blocks, edges]);

  return (
    <div className="gp-dag-canvas" ref={boardRef}>
      {edges.length > 0 && canvasSize.w > 0 && ports.size > 1 && (
        <svg
          className="gp-dag-wires"
          width={canvasSize.w}
          height={canvasSize.h}
          viewBox={`0 0 ${canvasSize.w} ${canvasSize.h}`}
          aria-hidden="true"
        >
          {edges.map((edge) => {
            const p1 = ports.get(edge.from);
            const p2 = ports.get(edge.to);
            if (!p1 || !p2) return null;
            const fromBlock = byId.get(edge.from);
            const toBlock = byId.get(edge.to);
            const isMarked =
              picking.marked?.includes(edge.from) || picking.marked?.includes(edge.to);
            const isDim =
              !!hoverFar &&
              (hoverFar.has(edge.from) || (!edge.toCap && hoverFar.has(edge.to)));
            const isFocused =
              !!activeFocus &&
              !isDim &&
              (activeFocus === edge.from ||
                activeFocus === edge.to ||
                (!hoverFar?.has(edge.from) && (!edge.toCap ? !hoverFar?.has(edge.to) : activeFocus === edge.from)));
            const isDone =
              fromBlock?.state === 'done' &&
              (toBlock?.state === 'done' || toBlock?.state === 'working' || toBlock?.state === 'checking');
            const isActive =
              toBlock?.state === 'working' || toBlock?.state === 'checking';

            const tone = isMarked
              ? 'warn'
              : isFocused
                ? 'focus'
                : isDim
                  ? 'dim'
                  : isActive
                    ? 'live'
                    : isDone
                      ? 'done'
                      : 'pending';

            const dy = Math.max(16, (p2.top - p1.bottom) * 0.55);
            const d = `M ${p1.x.toFixed(1)} ${p1.bottom.toFixed(1)} C ${p1.x.toFixed(1)} ${(p1.bottom + dy).toFixed(1)}, ${p2.x.toFixed(1)} ${(p2.top - dy).toFixed(1)}, ${p2.x.toFixed(1)} ${p2.top.toFixed(1)}`;

            return (
              <g key={`${edge.from}->${edge.to}`} className="gp-dag-edge" data-tone={tone}>
                <path d={d} />
                <circle cx={p1.x} cy={p1.bottom} r={2.3} />
                <circle cx={p2.x} cy={p2.top} r={2.3} />
              </g>
            );
          })}
        </svg>
      )}

      <div className="gp-board" role="group" aria-label={label}>
        {rows.map((row, rowIndex) => {
          const rowBlocks = row.map((id) => byId.get(id)).filter((b): b is Block => !!b);
          if (!rowBlocks.length) return null;
          const isCapRow = rowBlocks.every((b) => b.cap);
          const stageCode = isCapRow
            ? uiText('JOIN')
            : nonCapSteps > 1
              ? `0${rowIndex + 1}`.slice(-2)
              : '01';
          const stageLabel = isCapRow
            ? uiText('Integration & final check')
            : nonCapSteps > 1
              ? fill(uiText('Stage %@'), rowIndex + 1)
              : uiText('Parallel workstreams');

          return (
            <div key={rowIndex} className="gp-stage-group" data-cap={isCapRow || undefined}>
              <div className="gp-stage-row">
                <div className="gp-stage-header">
                  <span className="gp-stage-code">{stageCode}</span>
                  <span className="gp-stage-label">{stageLabel}</span>
                </div>
                <div className="gp-stage-cards" data-single={rowBlocks.length === 1 || undefined}>
                  {rowBlocks.map((block) => (
                    <StoneCard
                      key={block.id}
                      block={block}
                      picking={picking}
                      far={hoverFar?.has(block.id)}
                      onHover={setHovered}
                    />
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
