import { useMemo, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlowProvider,
  getStraightPath,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  CircleDashed,
  Combine,
  FileText,
  GitMerge,
  Hammer,
  Lock,
  Pause,
  Plus,
  Scale,
  Zap,
} from 'lucide-react';
import { TopologyFlow } from './TopologyFlow';
import type {
  PipelineStage,
  PipelineStageKind,
  PipelineTask,
  StageWorkspacePolicy,
} from '@rodeo/protocol';
import { ProviderGlyph } from './Icons';
import {
  TopologyInspector,
  type TopologyEditor,
  type TopologySelection,
} from './TopologyInspector';
import { HANDLE_Y, layoutTopology, linkCues, stageLocked, stageNumberless } from './topologyLayout';

const KIND = {
  work: { label: 'Solve', Icon: Hammer },
  judge: { label: 'Judge', Icon: Scale },
  integrate: { label: 'Integrate', Icon: GitMerge },
  synthesize: { label: 'Synthesize', Icon: Combine },
  verify: { label: 'Verify', Icon: Scale },
} satisfies Record<PipelineStageKind, { label: string; Icon: typeof Hammer }>;

const WORKSPACE: Record<StageWorkspacePolicy, string> = {
  readonly: 'Read-only',
  isolated_worktrees: 'Worktrees',
  integration_worktree: 'Integration',
  shared_worktree: 'Shared tree',
};

type Select = (next: TopologySelection) => void;
type BriefData = { objective: string; criteria: number; checks: number; selected: boolean; select: Select };
type StageData = {
  stage: PipelineStage;
  index: number;
  selection: TopologySelection;
  select: Select;
  addTask: (sIdx: number) => string;
};
type AddData = { add: (kind: PipelineStageKind) => string; select: Select };
type TopoNode =
  | Node<BriefData, 'brief'>
  | Node<StageData, 'stage'>
  | Node<AddData, 'add'>;
type TopoEdge = Edge<{ cues: string[]; pending: boolean }, 'cue'>;

const handleStyle = { top: HANDLE_Y };

function BriefNode({ data }: NodeProps<Node<BriefData, 'brief'>>) {
  return (
    <>
      <button
        type="button"
        className="topology-brief"
        data-selected={data.selected}
        onClick={() => data.select({ type: 'brief' })}
      >
        <span className="topology-node-eyebrow">
          <FileText size={13} /> Brief
        </span>
        <span className="topology-brief-text">{data.objective || 'Describe the problem…'}</span>
        <span className="topology-brief-meta">
          {data.criteria} criteria · {data.checks} checks
        </span>
      </button>
      <Handle type="source" position={Position.Right} style={handleStyle} isConnectable={false} />
    </>
  );
}

function TaskChip({ task, selected, onClick }: { task: PipelineTask; selected: boolean; onClick: () => void }) {
  const provider = task.provider && task.provider !== 'deferred' ? task.provider : undefined;
  return (
    <button
      type="button"
      className="topology-task"
      data-selected={selected}
      data-status={task.status}
      onClick={onClick}
    >
      <span className="topology-task-head">
        {provider ? (
          <ProviderGlyph provider={provider} size={13} tinted />
        ) : (
          <CircleDashed size={13} aria-label="Chosen later" />
        )}
        <b>{task.label}</b>
        <i className="topology-dot" aria-hidden="true" />
      </span>
      <span className="topology-task-text">{task.instruction}</span>
    </button>
  );
}

function StageNode({ data }: NodeProps<Node<StageData, 'stage'>>) {
  const { stage, index, selection, select } = data;
  const locked = stageLocked(stage);
  const { label, Icon } = KIND[stage.kind];
  return (
    <div
      className="topology-stage"
      data-kind={stage.kind}
      data-locked={locked}
      data-selected={selection.type === 'stage' && selection.stageId === stage.id}
    >
      <Handle type="target" position={Position.Left} style={handleStyle} isConnectable={false} />
      <button
        type="button"
        className="topology-stage-head"
        onClick={() => select({ type: 'stage', stageId: stage.id })}
      >
        <span className="topology-stage-title">
          <span className="topology-stage-num">{index + 1}</span>
          <b>{stageNumberless(stage.title)}</b>
          {locked && <Lock size={12} aria-label={`Locked (${stage.status})`} />}
        </span>
        <span className="topology-chips">
          <span>
            <Icon size={11} /> {label}
          </span>
          <span>{WORKSPACE[stage.workspacePolicy]}</span>
          {stage.gate !== 'auto' && (
            <span data-tone="warn">
              <Pause size={11} /> {stage.gate === 'pause_before' ? 'Before' : 'After'}
            </span>
          )}
          {stage.dynamicExpand && (
            <span data-tone="accent">
              <Zap size={11} /> Adapts
            </span>
          )}
        </span>
      </button>
      <div className="topology-tasks">
        {stage.tasks.map((task) => (
          <TaskChip
            key={task.id}
            task={task}
            selected={selection.type === 'task' && selection.taskId === task.id}
            onClick={() => select({ type: 'task', stageId: stage.id, taskId: task.id })}
          />
        ))}
      </div>
      {!locked && (
        <button
          type="button"
          className="topology-add-agent"
          onClick={() => select({ type: 'task', stageId: stage.id, taskId: data.addTask(index) })}
        >
          <Plus size={12} /> Agent
        </button>
      )}
      <Handle type="source" position={Position.Right} style={handleStyle} isConnectable={false} />
    </div>
  );
}

function AddNode({ data }: NodeProps<Node<AddData, 'add'>>) {
  const add = (kind: PipelineStageKind) => data.select({ type: 'stage', stageId: data.add(kind) });
  return (
    <div className="topology-add">
      <Handle type="target" position={Position.Left} style={handleStyle} isConnectable={false} />
      <span className="topology-node-eyebrow">
        <Plus size={13} /> Add stage
      </span>
      <button type="button" onClick={() => add('work')}>
        <Hammer size={12} /> Work
      </button>
      <button type="button" onClick={() => add('judge')}>
        <Scale size={12} /> Judge
      </button>
      <button type="button" onClick={() => add('synthesize')}>
        <Combine size={12} /> Synthesis
      </button>
    </div>
  );
}

function CueEdge({ id, sourceX, sourceY, targetX, targetY, data, markerEnd }: EdgeProps<TopoEdge>) {
  const [path, labelX, labelY] = getStraightPath({ sourceX, sourceY, targetX, targetY });
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        className={data?.pending ? 'topology-link pending' : 'topology-link'}
      />
      {!!data?.cues.length && (
        <EdgeLabelRenderer>
          <div
            className="topology-cues nodrag nopan"
            style={{ transform: `translate(-50%, 0) translate(${labelX}px, ${labelY + 9}px)` }}
          >
            {data.cues.map((cue) => (
              <span key={cue} data-tone={cue === 'Pause' ? 'warn' : undefined}>
                {cue}
              </span>
            ))}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { brief: BriefNode, stage: StageNode, add: AddNode };
const edgeTypes = { cue: CueEdge };

export function TopologyCanvas({ editor }: { editor: TopologyEditor }) {
  const [selection, select] = useState<TopologySelection>({ type: 'brief' });
  return (
    <div className="topology-editor">
      <div className="topology-canvas">
        <ReactFlowProvider>
          <TopologyMap editor={editor} selection={selection} select={select} />
        </ReactFlowProvider>
      </div>
      <TopologyInspector editor={editor} selection={selection} select={select} />
    </div>
  );
}

function TopologyMap({
  editor,
  selection,
  select,
}: {
  editor: TopologyEditor;
  selection: TopologySelection;
  select: Select;
}) {
  const { stages } = editor;
  const graph = useMemo(() => layoutTopology(stages), [stages]);

  const nodes: TopoNode[] = graph.boxes.map((box) => {
    const base = {
      id: box.id,
      position: { x: box.x, y: box.y },
      width: box.width,
      selectable: false,
      draggable: false,
      // React Flow mutes pointer events on non-selectable nodes; ours hold buttons.
      style: { pointerEvents: 'all' as const },
    };
    if (box.kind === 'brief') {
      return {
        ...base,
        type: 'brief',
        data: {
          objective: editor.objective,
          criteria: editor.criteria.length,
          checks: editor.checks.length,
          selected: selection.type === 'brief',
          select,
        },
      };
    }
    if (box.kind === 'add') {
      return { ...base, type: 'add', data: { add: editor.addStage, select } };
    }
    return {
      ...base,
      type: 'stage',
      data: { stage: stages[box.stageIndex], index: box.stageIndex, selection, select, addTask: editor.addTask },
    };
  });
  const edges: TopoEdge[] = graph.links.map((link) => ({
    id: link.id,
    source: link.source,
    target: link.target,
    type: 'cue',
    focusable: false,
    data: { cues: linkCues(stages, link.stageIndex), pending: link.target === 'add' },
  }));

  return (
    <TopologyFlow
      graph={graph}
      focusId={selection.type === 'brief' ? 'brief' : selection.stageId}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
    />
  );
}
