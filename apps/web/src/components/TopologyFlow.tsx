import { uiText } from '../workspaceText';
import { useLayoutEffect } from 'react';
import {
  Background,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type ReactFlowProps,
} from '@xyflow/react';
import { Maximize, Minus, Plus } from 'lucide-react';
import '@xyflow/react/dist/base.css';
import './topology.css';

type Bounds = {
  width: number;
  height: number;
  boxes: { id: string; x: number; y: number; width: number; height: number }[];
};

export function TopologyFlow<N extends Node, E extends Edge>({
  graph,
  focusId,
  allowOverview,
  ...props
}: ReactFlowProps<N, E> & { graph: Bounds; focusId?: string; allowOverview?: boolean }) {
  const flow = useReactFlow<N, E>();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  const percent = useStore((s) => Math.round(s.transform[2] * 100));
  // Frame the whole topology at reading size; wide plans keep the brief in view
  // and pan sideways instead of shrinking below legibility.
  const frame = () => {
    if (!width || !height) return;
    const room = { x: width - 64, y: height - 64 };
    const fit = Math.min(room.x / graph.width, room.y / graph.height);
    const zoom = Math.min(1, Math.max(0.85, fit));
    const fits = graph.width * zoom <= room.x;
    const root = graph.boxes[0];
    const top = root ? Math.min(32, height / 2 - (root.y + root.height / 2) * zoom) : 32;
    void flow.setViewport({
      zoom,
      x: fits ? (width - graph.width * zoom) / 2 : 32,
      y: Math.max(top, (height - graph.height * zoom) / 2),
    });
  };
  useLayoutEffect(frame, [width, height, graph.width, graph.height, flow]);

  // Keep the selected column on screen, e.g. a stage just added past the edge.
  useLayoutEffect(() => {
    const box = graph.boxes.find((b) => b.id === focusId);
    if (!box || !width || !height) return;
    const { x, y, zoom } = flow.getViewport();
    const left = x + box.x * zoom;
    const right = x + (box.x + box.width) * zoom;
    const top = y + box.y * zoom;
    const bottom = top + box.height * zoom;
    const nextX =
      left < 16 ? 32 - box.x * zoom : right > width - 16 ? width - 32 - (box.x + box.width) * zoom : x;
    const nextY =
      top < 16 || box.height * zoom > height - 64
        ? 32 - box.y * zoom
        : bottom > height - 16
          ? height - 32 - (box.y + box.height) * zoom
          : y;
    if (nextX !== x || nextY !== y) void flow.setViewport({ x: nextX, y: nextY, zoom }, { duration: 200 });
  }, [focusId, graph, width, height, flow]);

  return (
    <ReactFlow<N, E>
      className="topology-flow"
      {...props}
      nodesConnectable={false}
      nodesDraggable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      deleteKeyCode={null}
      minZoom={allowOverview ? 0.05 : 0.35}
      maxZoom={1.6}
      zoomOnScroll={false}
      preventScrolling={false}
    >
      <Background gap={22} size={1} color="var(--topology-dot)" />
      <div className="topology-zoom nopan">
        <button type="button" aria-label={uiText('Zoom out')} onClick={() => void flow.zoomOut()}>
          <Minus size={14} />
        </button>
        <button type="button" aria-label={uiText('Reset zoom')} title={uiText('Reset zoom')} onClick={frame}>
          {percent}%
        </button>
        <button type="button" aria-label={uiText('Zoom in')} onClick={() => void flow.zoomIn()}>
          <Plus size={14} />
        </button>
        {allowOverview && (
          <button
            type="button"
            aria-label={uiText('Fit full map')}
            title={uiText('Fit full map')}
            onClick={() => void flow.fitView({ padding: 0.1, maxZoom: 1, duration: 200 })}
          >
            <Maximize size={13} />
          </button>
        )}
      </div>
    </ReactFlow>
  );
}
