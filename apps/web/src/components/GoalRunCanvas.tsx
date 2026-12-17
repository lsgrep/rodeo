import { useCallback, useMemo, useState } from 'react';
import {
  BaseEdge,
  Handle,
  Position,
  ReactFlowProvider,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeHandle,
  type NodeProps,
  type OnNodesChange,
} from '@xyflow/react';
import {
  ChartNoAxesCombined,
  FileCheck,
  GitBranch,
  History,
  Route,
  ScanSearch,
  Sparkles,
  Target,
} from 'lucide-react';
import { TopologyFlow } from './TopologyFlow';
import { HANDLE_Y } from './topologyLayout';
import { layoutGoalMap, type GoalMap, type MapCard, type Selection } from './goalMap';

const icons = {
  goal: Target,
  finding: FileCheck,
  investigation: History,
  problem: ScanSearch,
  suggestion: Sparkles,
  action: GitBranch,
  result: ChartNoAxesCombined,
  move: Route,
};

type Layout = ReturnType<typeof layoutGoalMap>;
type Props = {
  map: GoalMap;
  selection?: Selection;
  select: (next?: Selection) => void;
};
type CardNode = Node<
  {
    card: MapCard;
    input: boolean;
    output: boolean;
    selected: boolean;
    selectedItem?: string;
    select: Props['select'];
  },
  'card'
>;
type Link = Edge<Layout['edges'][number]['data'], 'connection'>;

const handleSize = 8;
const handleStyle = { top: HANDLE_Y, width: handleSize, height: handleSize };
const handleBounds = { width: handleSize, height: handleSize, y: HANDLE_Y - handleSize / 2 };

function Card({ data }: NodeProps<CardNode>) {
  const { card, selected, selectedItem, select } = data;
  const Icon = icons[card.kind];
  const toggle = () => select(selected ? undefined : card.selection);
  return (
    <>
      {data.input && <Handle type="target" position={Position.Left} style={handleStyle} />}
      <div className="topology-stage rv-card nopan" data-selected={selected} data-tone={card.tone}>
        <button className="rv-card-main" aria-pressed={selected} onClick={toggle}>
          <span className="rv-card-label">
            <Icon size={13} />
            {'move' in card.selection && <b>{card.selection.move + 1}</b>}
            {card.heading}
            {card.kind === 'move' && <span>{card.status}</span>}
          </span>
          {card.message && <span className="rv-card-message">{card.message}</span>}
          {card.kind !== 'move' && card.status && <span className="rv-card-meta">{card.status}</span>}
        </button>
        {card.rows.map((row) => {
          const RowIcon = icons[row.kind];
          const active = row.item === selectedItem;
          return (
            <button
              className="rv-card-output"
              key={row.item}
              data-tone={row.tone}
              aria-pressed={active}
              onClick={() => select(active ? undefined : { item: row.item, cardId: card.id })}
            >
              <span className="rv-card-label">
                <RowIcon size={13} />
                {row.label}
              </span>
              <span className="rv-card-message">{row.text}</span>
            </button>
          );
        })}
      </div>
      {data.output && <Handle type="source" position={Position.Right} style={handleStyle} />}
    </>
  );
}

function Connection({ sourceX, sourceY, targetX, targetY, data }: EdgeProps<Link>) {
  let path = `M${sourceX},${sourceY}`;
  let x = sourceX;
  let y = sourceY;
  for (const next of [...(data?.points ?? []), { x: targetX, y: targetY }]) {
    const mid = (x + next.x) / 2;
    path += ` C${mid},${y} ${mid},${next.y} ${next.x},${next.y}`;
    x = next.x;
    y = next.y;
  }
  return <BaseEdge path={path} className={data?.dashed ? 'topology-link pending' : 'topology-link'} />;
}

const nodeTypes = { card: Card };
const edgeTypes = { connection: Connection };

function matches(a: Selection, b?: Selection) {
  if (!b) return false;
  if ('item' in a) return 'item' in b && a.item === b.item;
  if ('vertex' in a) return 'vertex' in b && a.vertex === b.vertex;
  return 'move' in b && a.move === b.move;
}

export function GoalRunCanvas({ map, selection, select }: Props) {
  const [heights, setHeights] = useState(() => new Map<string, number>());
  const measure = useCallback<OnNodesChange<CardNode>>((changes) => {
    setHeights((previous) => {
      let next = previous;
      for (const change of changes) {
        if (change.type !== 'dimensions' || !change.dimensions?.height) continue;
        if (next.get(change.id) === change.dimensions.height) continue;
        if (next === previous) next = new Map(previous);
        next.set(change.id, change.dimensions.height);
      }
      return next;
    });
  }, []);
  const graph = useMemo(() => layoutGoalMap(map, heights), [map, heights]);
  const [hover, setHover] = useState<string>();
  const selectedItem = selection && 'item' in selection ? selection.item : undefined;
  const selectedCard = selection && 'item' in selection ? selection.cardId : undefined;
  const focusId =
    selectedCard ??
    graph.boxes.find(
      ({ card }) =>
        matches(card.selection, selection) || (selectedItem && card.rows.some((r) => r.item === selectedItem))
    )?.id;
  const focus = hover ?? (focusId === 'goal' ? undefined : focusId);
  const highlighted = useMemo(() => {
    const path = new Set<string>();
    if (!focus || focus === 'goal') return path;
    // Walk upstream and downstream separately so sibling branches stay quiet.
    for (const forward of [true, false]) {
      const queue = new Set([focus]);
      for (const id of queue) {
        for (const edge of graph.edges) {
          if ((forward ? edge.source : edge.target) !== id) continue;
          path.add(edge.id);
          queue.add(forward ? edge.target : edge.source);
        }
      }
    }
    return path;
  }, [graph, focus]);
  // Hover only changes edge highlights. Keep the measured nodes intact and
  // supply their geometry on data refresh so React Flow never has to hide them.
  const nodes = useMemo<CardNode[]>(
    () =>
      graph.boxes.map(({ id, card, input, output, x, y, width, height }) => {
        const handles: NodeHandle[] = [];
        if (input)
          handles.push({ ...handleBounds, type: 'target', position: Position.Left, x: -handleSize / 2 });
        if (output)
          handles.push({
            ...handleBounds,
            type: 'source',
            position: Position.Right,
            x: width - handleSize / 2,
          });
        return {
          id,
          type: 'card',
          position: { x, y },
          width,
          initialHeight: height,
          handles,
          style: { pointerEvents: 'all' },
          data: { card, input, output, selected: matches(card.selection, selection), selectedItem, select },
        };
      }),
    [graph, selection, selectedItem, select]
  );
  const edges = graph.edges.map((e) => ({
    ...e,
    type: 'connection',
    className: highlighted.has(e.id) ? 'rv-highlight' : undefined,
  }));
  return (
    <div className="topology-canvas rv-map" aria-label="Goal map">
      <ReactFlowProvider>
        <TopologyFlow
          graph={graph}
          nodes={nodes}
          onNodesChange={measure}
          edges={edges}
          allowOverview
          focusId={focusId === 'goal' ? undefined : focusId}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodeMouseEnter={(_, node) => setHover(node.id)}
          onNodeMouseLeave={() => setHover(undefined)}
          onPaneClick={() => select(undefined)}
        />
      </ReactFlowProvider>
    </div>
  );
}
