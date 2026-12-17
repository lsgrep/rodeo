import { useScreenshot } from '../localAccess';
import { useLayoutEffect, useMemo, useState } from 'react';
import {
  Background,
  BaseEdge,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  useUpdateNodeInternals,
  type Node,
  type NodeProps,
  type Edge,
  type EdgeProps,
  type XYPosition,
} from '@xyflow/react';
import {
  ArrowRightLeft,
  CircleAlert,
  CircleCheck,
  Database,
  Focus,
  Globe,
  GitBranch,
  Minus,
  Plus,
  Layers,
  ShieldCheck,
  ShieldQuestion,
  Cable,
  Waypoints,
  Telescope,
  KeyRound,
  Hammer,
  Rocket,
  ChartNoAxesCombined,
} from 'lucide-react';
import '@xyflow/react/dist/base.css';
import { buildWorkflowGraph, progressFor } from './actionGraph';
import type { ActionPlan, GoalResult, WorkRecord, SupervisorPass } from '@rodeo/protocol';
import { WorkMark } from './ActivityMotion';
import { RodeoMark } from './Icons';
import { buildRunGraph, bundleSources, type DecisionVertex } from './decisionGraph';
import { layoutDecisions } from './decisionLayout';

type Item = Node<
  { vertex: DecisionVertex; selected: boolean; vertical: boolean; input: boolean; output: boolean },
  'decision'
>;
type Link = Edge<{ points: XYPosition[]; vertical: boolean }, 'path'>;
const taskIcons = {
  check: Database,
  comparison: GitBranch,
  investigate: Telescope,
  acquire: KeyRound,
  design: GitBranch,
  implement: Hammer,
  evaluate: ShieldCheck,
  release: Rocket,
  observe: ChartNoAxesCombined,
};
const icons = {
  resultPlan: ChartNoAxesCombined,
  result: ChartNoAxesCombined,
  task: Waypoints,
  tools: Cable,
  action: RodeoMark,
  pivot: ArrowRightLeft,
  proposal: GitBranch,
  source: Database,
  check: ShieldCheck,
  blocker: CircleAlert,
  outcome: CircleCheck,
};
function DecisionNode({ id, data }: NodeProps<Item>) {
  const { vertex, vertical } = data;
  const screenshot = useScreenshot(vertex.source?.screenshotId);
  const { kind, card, tools } = vertex;
  const update = useUpdateNodeInternals();
  useLayoutEffect(() => {
    update(id);
  }, [update, id, vertical, data.input, data.output]);
  const Icon = vertex.members
    ? Layers
    : card.state === 'error'
      ? CircleAlert
      : kind === 'check' && card.state === 'partial'
        ? ShieldQuestion
        : vertex.task
          ? taskIcons[vertex.task.kind]
          : vertex.source?.browserSummary
            ? Globe
            : icons[kind];
  return (
    <div
      className={[
        'dc-node',
        'dc-' + kind,
        'dc-' + card.state,
        vertex.task?.read ? 'dc-read' : '',
        data.selected ? 'chosen' : '',
      ].join(' ')}
    >
      {data.input && <Handle type="target" position={vertical ? Position.Top : Position.Left} />}
      <div className="dc-label">
        <Icon size={15} />
        <b>{vertex.caption}</b>
        {vertex.task?.read ? <span>{vertex.badge}</span> : card.by && <span>{card.by}</span>}
        {card.state === 'live' && <WorkMark signal={{ state: 'live', label: 'Running' }} size={16} />}
      </div>
      {screenshot && (
        <img
          className="dc-screenshot"
          draggable={false}
          alt=""
          loading="lazy"
          src={screenshot}
        />
      )}
      <strong>{card.title}</strong>
      {tools?.length ? (
        <div className="dc-reports">
          {tools.map((label) => (
            <div key={label}>{label}</div>
          ))}
        </div>
      ) : (
        !vertex.task?.read && card.detail && <div className="dc-detail">{card.detail}</div>
      )}
      {!vertex.task?.read && vertex.badge && <div className="dc-badge">{vertex.badge}</div>}
      {data.output && <Handle type="source" position={vertical ? Position.Bottom : Position.Right} />}
    </div>
  );
}
function Path({ sourceX, sourceY, targetX, targetY, data, markerEnd, style }: EdgeProps<Link>) {
  let path = 'M' + sourceX + ',' + sourceY;
  let x = sourceX,
    y = sourceY;
  for (const next of [...(data?.points ?? []), { x: targetX, y: targetY }]) {
    const midX = (x + next.x) / 2,
      midY = (y + next.y) / 2;
    path += data?.vertical
      ? ' C' + x + ',' + midY + ' ' + next.x + ',' + midY
      : ' C' + midX + ',' + y + ' ' + midX + ',' + next.y;
    x = next.x;
    y = next.y;
    path += ' ' + x + ',' + y;
  }
  return <BaseEdge path={path} markerEnd={markerEnd} style={style} />;
}
const nodeTypes = { decision: DecisionNode };
const edgeTypes = { path: Path };
type Props = {
  data: WorkRecord;
  selected?: SupervisorPass;
  run: number;
  results?: GoalResult[];
  plan?: ActionPlan;
  taskId?: string;
  page?: DecisionVertex['page'];
  highlightId?: string;
  highlight?: DecisionVertex['kind'];
  sourceId?: string;
  followLatest: () => void;
  inspect: (node: DecisionVertex) => void;
};
export function DecisionCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <DecisionMap {...props} />
    </ReactFlowProvider>
  );
}

function DecisionMap({
  run,
  results,
  plan,
  taskId,
  data,
  selected,
  page,
  highlightId,
  highlight,
  sourceId,
  inspect,
  followLatest,
}: Props) {
  const flow = useReactFlow<Item, Link>();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const percent = useStore((s) => Math.round(s.transform[2] * 100));
  const [follow, setFollow] = useState(true);
  const [hover, setHover] = useState<string>();
  const [expanded, expand] = useState(false);
  const [anchor, setAnchor] = useState<string>();
  const vertical = width > 0 && width < 500;
  const model = useMemo(
    () => (selected ? buildWorkflowGraph(data, selected, plan, results) : buildRunGraph(data, run)),
    [data, selected, plan, run, results]
  );
  const compact = useMemo(() => bundleSources(model), [model]);
  const visible = expanded ? model : compact;
  const graph = useMemo(() => layoutDecisions(visible, vertical), [visible, vertical]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n.node]));
  const inputs = new Set(graph.edges.map((edge) => edge.target));
  const outputs = new Set(graph.edges.map((edge) => edge.source));
  const chosen = taskId
    ? graph.nodes.find((n) => n.node.task?.id === taskId)
    : page
      ? graph.nodes.find(({ node }) => node.page === page && (!node.round || node.round === run))
      : highlight &&
        graph.nodes.find(
          ({ node }) =>
            node.pass?.id === highlightId &&
            node.kind === highlight &&
            (!sourceId || node.source?.id === sourceId)
        );
  const active = hover || (chosen && chosen.id);
  const nodes: Item[] = graph.nodes.map(({ node, ...geometry }) => ({
    ...geometry,
    type: 'decision',
    ariaRole: 'button',
    ariaLabel: [node.caption, node.card.title, node.card.by, node.card.detail].filter(Boolean).join(' · '),
    data: {
      vertex: node,
      selected: !!chosen && chosen.id === node.id,
      vertical,
      input: inputs.has(node.id),
      output: outputs.has(node.id),
    },
  }));
  const edges: Link[] = graph.edges.map(({ source, target, relation, points }) => {
    const to = byId.get(target)!;
    const live = to.card.state === 'live';
    const linked = active && (source === active || target === active);
    const ink =
      live || linked
        ? 'var(--accent-bright)'
        : to.kind === 'blocker' || to.card.state === 'error'
          ? 'var(--warn)'
          : relation === 'compares' || relation === 'cites'
            ? 'var(--iv-line)'
            : to.card.state === 'done'
              ? 'var(--success)'
              : 'var(--iv-line)';
    return {
      id: source + '->' + target,
      source,
      target,
      type: 'path',
      data: { points, vertical },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: ink },
      style: { stroke: ink, strokeWidth: linked || live ? 2.4 : 1.7, opacity: linked || live ? 1 : 0.8 },
      className: 'dc-link-' + relation,
      animated: live,
    };
  });

  // Follow the active work at reading size. Only an explicit fit may zoom
  // further out. Polling never takes control back from a manual pan.
  const nextTask = plan && progressFor(data, plan).next;
  const pendingReview =
    nextTask?.kind === 'design' &&
    nextTask.attempts.at(-1)?.status === 'done' &&
    nextTask.attempts.at(-1)?.round;
  const focus =
    chosen ||
    (anchor && graph.nodes.find((n) => n.id === anchor)) ||
    graph.nodes.findLast((n) => n.node.card.state === 'live') ||
    (pendingReview && graph.nodes.find((n) => n.node.page === 'review' && n.node.round === pendingReview)) ||
    (nextTask && graph.nodes.find((n) => n.node.task?.id === nextTask.id)) ||
    graph.nodes.at(-1)!;
  const { x, y } = focus.position;
  const available = Math.max(80, height - (width <= 620 ? 122 : 78));
  const fit = Math.min((width - 48) / graph.width, (available - 32) / graph.height);
  const readingZoom = fit >= 0.7 ? fit : 0.84;
  const minZoom = Math.max(0.01, Math.min(0.25, fit));
  function center(all = false) {
    if (!width || !height) return;
    const zoom = Math.min(1.12, Math.max(all ? minZoom : readingZoom, fit));
    const offset = (room: number, span: number, anchor: number) =>
      span * zoom <= room - 40
        ? (room - span * zoom) / 2
        : Math.min(20, Math.max(room - 20 - span * zoom, room / 2 - anchor * zoom));
    void flow.setViewport({
      zoom,
      x: offset(width, graph.width, x + focus.width / 2),
      y: offset(available, graph.height, y + focus.height / 2),
    });
  }
  useLayoutEffect(() => {
    if (follow) center();
  }, [width, height, graph.width, graph.height, focus.id, x, y, follow, flow]);
  function open(node: Item) {
    setFollow(true);
    setHover(undefined);
    if (node.data.vertex.members) {
      expand(true);
      setAnchor(node.data.vertex.members[0].id);
    } else {
      setAnchor(undefined);
      inspect(node.data.vertex);
    }
  }
  return (
    <ReactFlow<Item, Link>
      className="decision-flow"
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      nodesConnectable={false}
      nodesDraggable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      minZoom={minZoom}
      maxZoom={2}
      panOnScroll
      zoomOnScroll={false}
      onMoveStart={(event) => {
        if (event) setFollow(false);
      }}
      onNodeMouseEnter={(_, node) => setHover(node.id)}
      onNodeMouseLeave={() => setHover(undefined)}
      onNodeClick={(_, node) => open(node)}
      onKeyDown={(event) => {
        const el = event.target as HTMLElement;
        if (!el.classList.contains('react-flow__node') || !['Enter', ' '].includes(event.key)) return;
        const node = nodes.find((n) => n.id === el.dataset.id);
        if (node) {
          event.preventDefault();
          open(node);
        }
      }}
    >
      <Background gap={22} size={1.05} color="var(--iv-dot)" />
      {fit < readingZoom && width > 720 && (
        <MiniMap<Item>
          pannable
          zoomable
          nodeColor={(node) =>
            node.data.vertex.card.state === 'done' ? 'var(--accent-bright)' : 'var(--warn)'
          }
          maskColor="color-mix(in srgb, var(--bg-canvas) 60%, transparent)"
          style={{ width: 150, height: 54, background: 'var(--bg-panel)' }}
        />
      )}
      <div className="iv-zoom">
        {model !== compact && (
          <button
            aria-label={expanded ? 'Group sources' : 'Expand sources'}
            title={expanded ? 'Group sources' : 'Expand sources'}
            aria-pressed={expanded}
            onClick={() => {
              expand(!expanded);
              setAnchor(undefined);
              setFollow(true);
            }}
          >
            <Layers size={15} />
          </button>
        )}
        <button
          aria-label="Zoom out"
          onClick={() => {
            setFollow(false);
            void flow.zoomOut();
          }}
        >
          <Minus size={15} />
        </button>
        <button
          aria-label="Fit canvas"
          title="Fit canvas"
          onClick={() => {
            setFollow(false);
            center(true);
          }}
        >
          {percent}%
        </button>
        <button
          aria-label="Zoom in"
          onClick={() => {
            setFollow(false);
            void flow.zoomIn();
          }}
        >
          <Plus size={15} />
        </button>
        <button
          aria-label="Follow latest step"
          title="Follow latest step"
          aria-pressed={follow && !chosen && !anchor}
          onClick={() => {
            setAnchor(undefined);
            setFollow(true);
            followLatest();
            center();
          }}
        >
          <Focus size={15} />
        </button>
      </div>
    </ReactFlow>
  );
}
