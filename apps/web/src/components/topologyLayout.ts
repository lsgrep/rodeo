import type { PipelineStage } from '@rodeo/protocol';

// Geometry shared with topology.css. Columns share a top
// edge and every handle sits at HANDLE_Y, so links stay straight no matter how
// many agents a stage holds.
export const HANDLE_Y = 21;
export const TOPOLOGY_GAP = 96;
export const TOPOLOGY_WIDTH = { brief: 230, stage: 264, add: 130 };
const BRIEF_HEIGHT = 150;
const ADD_HEIGHT = 132;
const STAGE_HEAD = 70;
const TASK_HEIGHT = 66;
const TASK_GAP = 8;
const STAGE_PAD = 10;
const ADD_AGENT = 38;

export type TopologyBox = {
  id: string;
  kind: 'brief' | 'stage' | 'add';
  stageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TopologyLink = { id: string; source: string; target: string; stageIndex: number };

export function stageLocked(stage: PipelineStage): boolean {
  return stage.status === 'completed' || stage.status === 'running';
}

export function stageNumberless(title: string): string {
  return title.replace(/^\s*\d+\.\s*/, '');
}

export function topologyStageHeight(count: number) {
  const tasks = count * (TASK_HEIGHT + TASK_GAP) - TASK_GAP;
  return STAGE_HEAD + Math.max(0, tasks) + STAGE_PAD;
}

export function layoutTopology(stages: PipelineStage[]) {
  const boxes: TopologyBox[] = [];
  let x = 0;
  const place = (box: Omit<TopologyBox, 'x' | 'y'>) => {
    boxes.push({ ...box, x, y: 0 });
    x += box.width + TOPOLOGY_GAP;
  };
  place({ id: 'brief', kind: 'brief', stageIndex: -1, width: TOPOLOGY_WIDTH.brief, height: BRIEF_HEIGHT });
  stages.forEach((stage, stageIndex) =>
    place({
      id: stage.id,
      kind: 'stage',
      stageIndex,
      width: TOPOLOGY_WIDTH.stage,
      height: topologyStageHeight(stage.tasks.length) + (stageLocked(stage) ? 0 : ADD_AGENT),
    })
  );
  place({ id: 'add', kind: 'add', stageIndex: stages.length, width: TOPOLOGY_WIDTH.add, height: ADD_HEIGHT });

  const links: TopologyLink[] = boxes.slice(1).map((box, i) => ({
    id: `${boxes[i].id}->${box.id}`,
    source: boxes[i].id,
    target: box.id,
    stageIndex: box.stageIndex,
  }));
  const last = boxes[boxes.length - 1];
  return {
    boxes,
    links,
    width: last.x + last.width,
    height: Math.max(...boxes.map((b) => b.height)),
  };
}

/** Short labels for what happens on the way into stage `index`. */
export function linkCues(stages: PipelineStage[], index: number): string[] {
  const stage = stages[index];
  const prev = stages[index - 1];
  if (!stage) return [];
  const cues: string[] = [];
  if (stage.gate === 'pause_before' || prev?.gate === 'pause_after') cues.push('Pause');
  if (prev?.dynamicExpand) cues.push('Re-plans');
  if (prev) {
    cues.push(
      stage.visibility === 'upstream'
        ? 'Sees results'
        : stage.visibility === 'blinded_anonymized'
          ? 'Anonymized'
          : 'Blinded'
    );
  }
  return cues;
}
