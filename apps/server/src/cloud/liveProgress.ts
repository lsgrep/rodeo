import type { LiveRunProgress, Pipeline } from '@rodeo/protocol';

export const pipelineID = /^pipe-[a-f0-9]{8}$/;

// A run headline can contain a full command. Only send a category, never
// the matching text, paths, arguments or arbitrary tool names.
export function phaseOf(progress: Pick<LiveRunProgress, 'phase' | 'headline' | 'recentSteps'>) {
  const { phase } = progress;
  if (phase === 'responding') return 'reply';
  if (phase === 'starting') return 'start';
  if (phase === 'done') return 'finish';
  if (phase === 'tool_result' && progress.headline.endsWith('Applied file edit')) return 'edit';
  if (phase !== 'tool_running') return 'think';
  const tool = progress.recentSteps?.at(-1)?.toolName;
  const hint = progress.headline.slice(0, 180);
  // A Read or Edit tool can target a test file without running tests.
  if (/^(read|view)$/i.test(tool ?? '')) return 'read';
  if (/^(edit|write|multiedit|apply_patch)$/i.test(tool ?? '')) return 'edit';
  if (/^(search|grep|glob|find)$/i.test(tool ?? '')) return 'search';
  if (/\b(test|tests|pytest|jest|vitest|xctest|tsc|typecheck|lint)\b/i.test(hint)) return 'test';
  if (/\b(build|xcodebuild|archive|compile|make|swiftc)\b/i.test(hint)) return 'build';
  if (/\b(search|grep|glob|rg|find)\b/i.test(hint)) return 'search';
  if (/\b(edit|write|multiedit|apply_patch)\b/i.test(hint)) return 'edit';
  if (/\b(read|cat|sed|head|tail)\b/i.test(hint)) return 'read';
  return 'tool';
}

export type LiveItem = {
  id: string;
  agent?: string;
  phase: string;
  topic?: string;
  operation?: string;
  title?: string;
  steps?: number;
  pipeline?: {
    pattern: Pipeline['pattern'];
    stage: number;
    stages: number;
    done: number;
    total: number;
    workers: number;
    failed: number;
  };
};

export function pipelineItem(pipeline: Pipeline): LiveItem | undefined {
  const index = pipeline.stages.findIndex(s => s.id === pipeline.activeStageId);
  const stage = pipeline.stages[index];
  if (!stage || pipeline.status !== 'running') return;
  const count = (status: string) => stage.tasks.filter(t => t.status === status).length;
  return {
    id: pipeline.id,
    phase: stage.status === 'completed' ? 'advance' : stage.kind,
    pipeline: {
      pattern: pipeline.pattern, stage: index + 1, stages: pipeline.stages.length,
      done: count('completed'), total: stage.tasks.length, workers: count('running'), failed: count('failed'),
    },
  };
}

// Show approvals first, then cover distinct providers before repeating a
// provider. Counts include the entire device, even when only three rows fit.
export function liveDetails(items: LiveItem[]) {
  const pipes = items.filter(item => item.pipeline);
  const solos = items.filter(item => !item.pipeline);
  const agents: Record<string, number> = {};
  for (const item of solos) {
    const key = item.agent ?? 'other';
    agents[key] = (agents[key] ?? 0) + 1;
  }
  const visible = new Set<LiveItem>();
  const add = (item: LiveItem) => { if (visible.size < 3) visible.add(item); };
  for (const item of solos) {
    if (item.phase === 'approval' && (!pipes.length || visible.size < 2)) add(item);
  }
  if (pipes.length) add(pipes[0]);
  const seen = new Set([...visible].filter(item => !item.pipeline).map(item => item.agent));
  for (const item of solos) {
    if (!seen.has(item.agent)) add(item);
    seen.add(item.agent);
  }
  for (const item of items) add(item);
  return { pipelines: pipes.length, items: [...visible], agents: items.length > 3 ? agents : undefined };
}
