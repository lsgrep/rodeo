import { useEffect, useMemo, useState } from 'react';
import {
  agentNames,
  buildPipelinePreset,
  type LiveRunProgress,
  type Pipeline,
  type PipelineJudgment,
  type PipelinePattern,
  type PipelineStage,
  type PipelineStageKind,
  type PipelineTask,
  type PipelineTaskProvider,
  type ProviderId,
  type SoloSession,
  type StageGateMode,
  type StageWorkspacePolicy,
} from '@rodeo/protocol';
import { api } from '../api';
import { Picker, Segments, agentOptions } from './Controls';
import { ProviderGlyph, ProviderTag, RodeoIcon } from './Icons';
import { MarkdownView } from './MarkdownView';
import { Transcript } from './Transcript';
import { WorkspaceDiff } from './WorkspaceDiff';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import './pipeline.css';

const TASK_PROVIDER_OPTIONS = [
  ...agentOptions,
  {
    value: 'deferred' as PipelineTaskProvider,
    label: 'Decide Judge Later',
    detail: 'Pause after solutions finish so you can choose who judges.',
  },
];

const WORKSPACE_POLICY_OPTIONS: { value: StageWorkspacePolicy; label: string }[] = [
  { value: 'readonly', label: 'Read-Only Analysis' },
  { value: 'isolated_worktrees', label: 'Isolated Worktrees' },
  { value: 'integration_worktree', label: 'Integration Worktree' },
  { value: 'shared_worktree', label: 'Shared Worktree' },
];

const STAGE_GATE_OPTIONS: { value: StageGateMode; label: string }[] = [
  { value: 'auto', label: 'Auto-continue' },
  { value: 'pause_before', label: 'Pause before stage' },
  { value: 'pause_after', label: 'Pause after stage' },
];

const STAGE_KIND_OPTIONS: { value: PipelineStageKind; label: string }[] = [
  { value: 'work', label: 'Solve / Analyze' },
  { value: 'judge', label: 'Judge / Audit' },
  { value: 'integrate', label: 'Integrate' },
  { value: 'synthesize', label: 'Synthesize' },
];

type ReaderTab = 'report' | 'files' | 'diff' | 'transcript';

function stripStructuredBlocks(text?: string): string {
  if (!text) return '';
  return text
    .replace(/\n*`?RODEO_JUDGE_JSON:`?\s*(?:```(?:json)?\s*)?\{[\s\S]*$/i, '')
    .replace(/\n*`?RODEO_APPROACH_JSON:`?\s*(?:```(?:json)?\s*)?\{[\s\S]*$/i, '')
    .trim();
}

function shortCriterionTitle(criterion: string | undefined, idx: number): string {
  if (!criterion) return `Criterion ${idx + 1}`;
  const dashSplit = criterion.split(/\s+[—–-]\s+/)[0]?.trim();
  if (dashSplit && dashSplit.length <= 44) return dashSplit;
  const colonSplit = criterion.split(':')[0]?.trim();
  if (colonSplit && colonSplit.length <= 44) return colonSplit;
  return criterion.length > 44 ? `${criterion.slice(0, 42)}…` : criterion;
}

function verdictLabel(v: 'pass' | 'partial' | 'fail', isAudit: boolean): string {
  if (v === 'pass') return 'Pass';
  if (v === 'fail') return isAudit ? 'Changes Required' : 'Fail';
  return 'Partial';
}

function workspaceBadgeLabel(policy: StageWorkspacePolicy): string {
  switch (policy) {
    case 'readonly':
      return 'Read-only';
    case 'isolated_worktrees':
      return 'Isolated worktrees';
    case 'integration_worktree':
      return 'Integration branch';
    case 'shared_worktree':
      return 'Shared worktree';
  }
}

function cleanRoleLabel(label: string): string {
  return label.replace(/\s+Workstream$/i, '').trim() || label;
}

function customDirectiveOnly(instruction: string, objective: string): string | null {
  const trimmed = instruction.trim();
  if (!trimmed) return null;
  if (/^Implement the required changes for\s+"/i.test(trimmed)) return null;
  if (/^Combine the parallel workstream patches into this clean integration worktree/i.test(trimmed))
    return null;
  if (/^Audit the integrated diff and check evidence/i.test(trimmed)) return null;
  if (trimmed.toLowerCase() === objective.trim().toLowerCase()) return null;
  return trimmed;
}

function describeOrchestrationDecision(pipeline: Pipeline): {
  explanation: string;
  hasDownstreamIntegration: boolean;
} {
  const workStages = pipeline.stages.filter((s) => s.kind === 'work');
  const integrateStage = pipeline.stages.find(
    (s) => s.kind === 'integrate' || s.kind === 'synthesize'
  );
  const judgeStage = pipeline.stages.find((s) => s.kind === 'judge');
  const firstWork = workStages[0];
  const scopedTasks =
    firstWork?.tasks.filter((t) => t.allowedPaths && t.allowedPaths.length > 0) || [];

  if (integrateStage && scopedTasks.length >= 2) {
    const scopeList = scopedTasks
      .map((t) => {
        const prov = t.provider && t.provider !== 'deferred' ? agentNames[t.provider] : 'Agent';
        return `${prov} (${t.allowedPaths!.join(', ')})`;
      })
      .join(', ');
    const integratorTask = integrateStage.tasks[0];
    const integratorName =
      integratorTask?.provider && integratorTask.provider !== 'deferred'
        ? agentNames[integratorTask.provider]
        : 'Integrator';
    const auditorTask = judgeStage?.tasks[0];
    const auditorName =
      auditorTask?.provider && auditorTask.provider !== 'deferred'
        ? agentNames[auditorTask.provider]
        : undefined;
    return {
      hasDownstreamIntegration: true,
      explanation: `Partitioned across ${scopedTasks.length} isolated worktrees — ${scopeList} — merged into one branch by ${integratorName}${
        auditorName ? `, and audited by ${auditorName}.` : '.'
      }`,
    };
  }

  if (pipeline.plannerSource === 'ai' && pipeline.planRationale) {
    return {
      hasDownstreamIntegration: Boolean(integrateStage),
      explanation: pipeline.planRationale,
    };
  }

  if (firstWork && firstWork.tasks.length >= 2 && !integrateStage) {
    const names = firstWork.tasks
      .map((t) => (t.provider && t.provider !== 'deferred' ? agentNames[t.provider] : t.label))
      .join(', ');
    return {
      hasDownstreamIntegration: false,
      explanation: `${names} tackled the objective independently without seeing each other's work (${workspaceBadgeLabel(
        firstWork.workspacePolicy
      ).toLowerCase()})${
        judgeStage ? ', followed by an anonymized blinded Judge evaluation.' : '.'
      }`,
    };
  }

  return {
    hasDownstreamIntegration: Boolean(integrateStage),
    explanation:
      pipeline.planRationale ||
      `Staged multi-agent execution across ${pipeline.stages.length} stages on ${pipeline.baseBranch}.`,
  };
}

function isAuditJudgment(stage: PipelineStage, j: PipelineJudgment): boolean {
  if (j.mode === 'audit') return true;
  if (j.mode === 'comparison') return false;
  return (
    stage.visibility !== 'blinded_anonymized' &&
    j.scores.length <= 1 &&
    Object.keys(j.blindMap || {}).length === 0
  );
}

interface PipelineWorkspaceProps {
  pipeline: Pipeline;
  liveProgressMap: Record<string, LiveRunProgress>;
  defaultProvider: ProviderId;
  onUpdated: () => Promise<void> | void;
  onSwitchedToSolo?: (runOrSoloId: string) => void;
  notify: (msg: string) => void;
}

export function PipelineWorkspace({
  pipeline,
  liveProgressMap,
  defaultProvider,
  onUpdated,
  onSwitchedToSolo,
  notify,
}: PipelineWorkspaceProps) {
  const [editingTopology, setEditingTopology] = useState(pipeline.status === 'draft');
  const [localStages, setLocalStages] = useState<PipelineStage[]>(pipeline.stages);
  const [localCriteria, setLocalCriteria] = useState<string[]>(pipeline.criteria);
  const [localChecks, setLocalChecks] = useState<string[]>(pipeline.checkCommands);
  const [localObjective, setLocalObjective] = useState(pipeline.objective);
  const [dirtyPlan, setDirtyPlan] = useState(false);

  const [iterateInput, setIterateInput] = useState('');
  const [iterateProvider, setIterateProvider] = useState<ProviderId>(defaultProvider);
  const [iterating, setIterating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [executing, setExecuting] = useState(false);

  const [judgeChoice, setJudgeChoice] = useState<ProviderId>(defaultProvider);
  const [judgeFocus, setJudgeFocus] = useState('');
  const [synthProvider, setSynthProvider] = useState<ProviderId>(defaultProvider);

  // Full-width Deliverable / File / Diff / Transcript Inspector (never crushes overview into 500px!)
  const [inspectedTaskId, setInspectedTaskId] = useState<string | null>(null);
  const [readerTab, setReaderTab] = useState<ReaderTab>('report');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [filePreview, setFilePreview] = useState<{
    loading: boolean;
    path: string;
    content: string;
    truncated?: boolean;
    binary?: boolean;
    entries?: string[];
    error?: string;
  } | null>(null);
  const [inspectedSolo, setInspectedSolo] = useState<SoloSession | null>(null);

  const allTasks = useMemo(() => pipeline.stages.flatMap((s) => s.tasks), [pipeline.stages]);
  const taskById = useMemo(() => new Map(allTasks.map((t) => [t.id, t])), [allTasks]);
  const completedOrActiveTasks = useMemo(
    () =>
      allTasks.filter(
        (t) =>
          t.status === 'completed' ||
          t.status === 'running' ||
          t.status === 'failed' ||
          Boolean(t.resultExcerpt)
      ),
    [allTasks]
  );

  const orchestrationMeta = useMemo(() => describeOrchestrationDecision(pipeline), [pipeline]);

  // Reset inspector when switching to a different pipeline
  useEffect(() => {
    setInspectedTaskId(null);
  }, [pipeline.id]);

  useEffect(() => {
    setLocalStages(pipeline.stages);
    setLocalCriteria(pipeline.criteria);
    setLocalChecks(pipeline.checkCommands);
    setLocalObjective(pipeline.objective);
    setDirtyPlan(false);
    if (pipeline.status === 'draft') {
      setEditingTopology(true);
    } else if (pipeline.status === 'running') {
      setEditingTopology(false);
    }
  }, [pipeline.id, pipeline.planRevision, pipeline.status, pipeline.updatedAt]);

  // Allow Escape key to return from Full-Width Inspector back to Pipeline Overview
  useEffect(() => {
    if (!inspectedTaskId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setInspectedTaskId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedTaskId]);

  const inspectedTask = inspectedTaskId ? taskById.get(inspectedTaskId) : undefined;
  const inspectedStage = useMemo(
    () =>
      inspectedTask
        ? pipeline.stages.find((s) => s.tasks.some((t) => t.id === inspectedTask.id))
        : undefined,
    [pipeline.stages, inspectedTask]
  );

  useEffect(() => {
    if (!inspectedTask?.sessionId || readerTab !== 'transcript') return;
    let cancelled = false;
    void api
      .getSessionDetail(inspectedTask.sessionId)
      .then((res) => {
        if (!cancelled && res.kind === 'solo') {
          setInspectedSolo(res.solo);
        }
      })
      .catch(() => {
        if (!cancelled) setInspectedSolo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectedTask?.id, inspectedTask?.sessionId, readerTab, pipeline.updatedAt]);

  useEffect(() => {
    if (!inspectedTask || readerTab !== 'files') return;
    const files = inspectedTask.approachCard?.filesChanged || [];
    const targetPath = selectedFilePath || files[0] || '';
    if (!targetPath) {
      setFilePreview(null);
      return;
    }
    let cancelled = false;
    setFilePreview({ loading: true, path: targetPath, content: '' });
    void api
      .getPipelineTaskFile(pipeline.id, inspectedTask.id, targetPath)
      .then((res) => {
        if (cancelled) return;
        if (res.isDirectory && res.entries && res.entries.length === 1) {
          setSelectedFilePath(res.entries[0]);
          return;
        }
        setFilePreview({
          loading: false,
          path: res.path,
          content: res.content,
          truncated: res.truncated,
          binary: res.binary,
          entries: res.entries,
        });
      })
      .catch((err: any) => {
        if (!cancelled) {
          setFilePreview({
            loading: false,
            path: targetPath,
            content: '',
            error: err?.message || 'Could not load deliverable file.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pipeline.id, inspectedTask?.id, readerTab, selectedFilePath]);

  const openTaskInReader = (task: PipelineTask, tab: ReaderTab, filePath?: string) => {
    setInspectedTaskId(task.id);
    setReaderTab(tab);
    if (filePath) {
      setSelectedFilePath(filePath);
    } else if (tab === 'files') {
      setSelectedFilePath(task.approachCard?.filesChanged?.[0] || '');
    }
  };

  const applyPreset = async (pattern: PipelinePattern) => {
    setSaving(true);
    try {
      const built = buildPipelinePreset({
        idPrefix: pipeline.id,
        pattern,
        objective: localObjective,
        criteria: localCriteria,
        wantsDynamicDiscoveryFirst: pattern === 'dynamic',
      });
      await api.updatePipelinePlan(pipeline.id, {
        pattern,
        strategySummary: built.strategySummary,
        objective: localObjective,
        criteria: built.criteria,
        checkCommands: localChecks,
        stages: built.stages,
        note: `Switched topology shape to ${pattern}`,
      });
      await onUpdated();
      notify(`Switched topology to ${pattern.replace('_', ' & ')}`);
    } catch (err: any) {
      notify(err?.message || 'Could not switch preset.');
    } finally {
      setSaving(false);
    }
  };

  const savePlanEdits = async (note = 'Updated pipeline topology') => {
    setSaving(true);
    try {
      await api.updatePipelinePlan(pipeline.id, {
        objective: localObjective,
        criteria: localCriteria.map((c) => c.trim()).filter(Boolean),
        checkCommands: localChecks,
        stages: localStages,
        note,
      });
      setDirtyPlan(false);
      await onUpdated();
      notify(`Saved Pipeline Plan (v${pipeline.planRevision + 1})`);
    } catch (err: any) {
      notify(err?.message || 'Could not save plan.');
    } finally {
      setSaving(false);
    }
  };

  const handleStartOrResume = async (approveStageId?: string) => {
    setExecuting(true);
    try {
      if (dirtyPlan) {
        await api.updatePipelinePlan(pipeline.id, {
          objective: localObjective,
          criteria: localCriteria.map((c) => c.trim()).filter(Boolean),
          checkCommands: localChecks,
          stages: localStages,
          note: 'Saved edits before execution',
        });
        setDirtyPlan(false);
      }
      await api.executePipeline(
        pipeline.id,
        approveStageId ? { approveGateForStageId: approveStageId } : undefined
      );
      setEditingTopology(false);
      await onUpdated();
      notify(pipeline.status === 'draft' ? 'Executing Pipeline…' : 'Resumed Pipeline stage…');
    } catch (err: any) {
      notify(err?.message || 'Could not execute pipeline.');
    } finally {
      setExecuting(false);
    }
  };

  const handleIterateWithAi = async () => {
    const prompt = iterateInput.trim();
    if (!prompt || iterating) return;
    setIterating(true);
    try {
      await api.iteratePipelineTopology(pipeline.id, prompt, iterateProvider);
      setIterateInput('');
      await onUpdated();
      notify('Updated pipeline topology from your instructions');
    } catch (err: any) {
      notify(err?.message || 'Topology iteration failed.');
    } finally {
      setIterating(false);
    }
  };

  const handleRunJudge = async (addAsSecondOpinion = false) => {
    setExecuting(true);
    try {
      await api.runPipelineJudge(pipeline.id, {
        provider: judgeChoice,
        instruction: judgeFocus.trim() || undefined,
        addAsSecondOpinion,
      });
      setJudgeFocus('');
      await onUpdated();
      notify(`Dispatched ${agentNames[judgeChoice]} as Judge`);
    } catch (err: any) {
      notify(err?.message || 'Could not start Judge.');
    } finally {
      setExecuting(false);
    }
  };

  const handlePromote = async (task: PipelineTask) => {
    try {
      await api.promotePipelineTask(pipeline.id, task.id, true);
      await onUpdated();
      notify(`Promoted "${task.label}" as the Pipeline deliverable`);
    } catch (err: any) {
      notify(err?.message || 'Could not promote solution.');
    }
  };

  const handleSynthesize = async (sourceTaskIds?: string[], planText?: string) => {
    setExecuting(true);
    try {
      await api.synthesizePipeline(pipeline.id, {
        provider: synthProvider,
        sourceTaskIds,
        instruction: planText,
        autoExecute: true,
      });
      await onUpdated();
      notify(`Dispatched ${agentNames[synthProvider]} to execute revision / synthesis stage`);
    } catch (err: any) {
      notify(err?.message || 'Could not start synthesis stage.');
    } finally {
      setExecuting(false);
    }
  };

  const updateStage = (sIdx: number, fn: (stage: PipelineStage) => PipelineStage) => {
    setLocalStages((prev) => prev.map((s, i) => (i === sIdx ? fn(s) : s)));
    setDirtyPlan(true);
  };

  const addParallelTask = (sIdx: number) => {
    updateStage(sIdx, (stage) => {
      const usedProviders = stage.tasks.map((t) => t.provider);
      const nextProv: ProviderId =
        (['claude', 'codex', 'agy'] as ProviderId[]).find((p) => !usedProviders.includes(p)) ||
        'claude';
      const nextNum = stage.tasks.length + 1;
      const newTask: PipelineTask = {
        id: `${stage.id}-t${Date.now().toString(36).slice(-4)}`,
        label:
          stage.kind === 'judge'
            ? `${agentNames[nextProv]} Judge`
            : `${agentNames[nextProv]} Contender ${nextNum}`,
        provider: nextProv,
        instruction: stage.tasks[0]?.instruction || 'Solve the stage objective independently.',
        status: 'draft',
      };
      return { ...stage, tasks: [...stage.tasks, newTask] };
    });
  };

  const addStage = (kind: PipelineStageKind) => {
    const nextNum = localStages.length + 1;
    const sid = `${pipeline.id}-s${nextNum}-${Date.now().toString(36).slice(-3)}`;
    const newStage: PipelineStage = {
      id: sid,
      title:
        kind === 'judge'
          ? `${nextNum}. Blinded Judge Review`
          : kind === 'synthesize'
            ? `${nextNum}. Synthesize Hybrid`
            : `${nextNum}. Implementation Stage`,
      kind,
      workspacePolicy:
        kind === 'judge'
          ? 'readonly'
          : kind === 'synthesize'
            ? 'integration_worktree'
            : 'isolated_worktrees',
      visibility:
        kind === 'judge' ? 'blinded_anonymized' : kind === 'work' ? 'blinded' : 'upstream',
      gate: kind === 'judge' ? 'pause_before' : 'auto',
      continueRule: kind === 'work' ? 'min_two_settled' : 'all_succeeded',
      status: 'pending',
      tasks: [
        {
          id: `${sid}-t1`,
          label: kind === 'judge' ? 'Arbiter / Judge' : `${agentNames[defaultProvider]} Task`,
          provider: kind === 'judge' ? 'deferred' : defaultProvider,
          instruction:
            kind === 'judge'
              ? 'Compare anonymized upstream candidates against the acceptance criteria and recommend a winner or synthesis plan.'
              : 'Implement the stage deliverable and verify all changes.',
          status: 'draft',
        },
      ],
    };
    setLocalStages((prev) => [...prev, newStage]);
    setDirtyPlan(true);
  };

  const activeGateStage = pipeline.stages.find((s) => s.id === pipeline.activeStageId);
  const waitingForJudgePick =
    pipeline.status === 'paused_at_gate' &&
    activeGateStage &&
    (activeGateStage.kind === 'judge' ||
      activeGateStage.tasks.some((t) => !t.provider || t.provider === 'deferred'));

  // Only show an expandable prompt block if the objective is multi-line or longer than the header title
  const hasExtendedPrompt =
    pipeline.objective.includes('\n') || pipeline.objective.trim().length > 130;

  /* ============================================================================
   * MODE B: FULL-WIDTH DELIVERABLE, FILE, DIFF & TRANSCRIPT INSPECTOR
   * ============================================================================ */
  if (inspectedTask) {
    const inspectedFiles = inspectedTask.approachCard?.filesChanged || [];
    const inspectedReportMarkdown = stripStructuredBlocks(
      inspectedTask.resultExcerpt || inspectedTask.judgment?.comparisonSummary || ''
    );

    return (
      <div className="pipeline-inspector-full">
        <div className="pipeline-inspector-topbar">
          <div className="meta-inline" style={{ gap: 10, flexWrap: 'wrap' }}>
            <Button variant="outline" size="sm" onClick={() => setInspectedTaskId(null)}>
              ← Overview
            </Button>

            <div className="pipeline-reader-switcher" role="tablist" aria-label="Switch agent">
              {completedOrActiveTasks.map((t) => {
                const active = t.id === inspectedTask.id;
                const provName =
                  t.provider && t.provider !== 'deferred' ? agentNames[t.provider] : '';
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="pipeline-agent-tab"
                    data-active={active}
                    onClick={() => {
                      setInspectedTaskId(t.id);
                      if (readerTab === 'files') {
                        const nextFiles = t.approachCard?.filesChanged || [];
                        setSelectedFilePath(nextFiles[0] || '');
                        if (nextFiles.length === 0) setReaderTab('report');
                      }
                    }}
                  >
                    {t.provider && t.provider !== 'deferred' && (
                      <ProviderGlyph provider={t.provider} size={13} tinted />
                    )}
                    <span>
                      {provName ? `${provName} · ` : ''}
                      {cleanRoleLabel(t.label)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <Segments
            label="Inspector view"
            value={readerTab}
            onChange={(next) => {
              setReaderTab(next);
              if (next === 'files' && !selectedFilePath && inspectedFiles[0]) {
                setSelectedFilePath(inspectedFiles[0]);
              }
            }}
            options={[
              { value: 'report', label: 'Report' },
              ...(inspectedFiles.length > 0
                ? [{ value: 'files' as ReaderTab, label: `Files (${inspectedFiles.length})` }]
                : []),
              ...(inspectedTask.worktreePath
                ? [{ value: 'diff' as ReaderTab, label: 'Diff' }]
                : []),
              { value: 'transcript', label: 'Transcript' },
            ]}
          />
        </div>

        <div className="pipeline-inspector-canvas">
          {readerTab === 'report' && (
            <div className="pipeline-doc-sheet">
              <div className="pipeline-doc-meta">
                <div className="meta-inline" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {inspectedTask.provider && inspectedTask.provider !== 'deferred' && (
                    <ProviderTag provider={inspectedTask.provider} />
                  )}
                  <strong>{inspectedTask.label}</strong>
                  {inspectedStage && <span className="tag-soft">{inspectedStage.title}</span>}
                </div>
                {inspectedFiles.length > 0 && (
                  <div className="meta-inline" style={{ gap: 5, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Files:</span>
                    {inspectedFiles.map((fp) => (
                      <button
                        key={fp}
                        type="button"
                        className="pipeline-file-chip mono"
                        onClick={() => openTaskInReader(inspectedTask, 'files', fp)}
                      >
                        {fp}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {inspectedReportMarkdown ? (
                <MarkdownView content={inspectedReportMarkdown} />
              ) : inspectedTask.approachCard ? (
                <MarkdownView
                  content={[
                    `### Summary\n${inspectedTask.approachCard.summary}`,
                    `### Approach\n${inspectedTask.approachCard.mechanism}`,
                    `### Caveats & Risks\n${inspectedTask.approachCard.tradeoffs}`,
                  ].join('\n\n')}
                />
              ) : (
                <div className="transcript-empty">No report output recorded yet.</div>
              )}
            </div>
          )}

          {readerTab === 'files' && (
            <div className="pipeline-doc-sheet">
              {inspectedFiles.length > 0 && (
                <div className="pipeline-reader-filebar">
                  {inspectedFiles.map((fp) => (
                    <button
                      key={fp}
                      type="button"
                      className="pipeline-file-chip mono"
                      data-active={selectedFilePath === fp || filePreview?.path === fp}
                      onClick={() => setSelectedFilePath(fp)}
                    >
                      {fp}
                    </button>
                  ))}
                </div>
              )}

              {!filePreview || filePreview.loading ? (
                <div className="transcript-empty">Loading deliverable file…</div>
              ) : filePreview.error ? (
                <div className="transcript-empty">{filePreview.error}</div>
              ) : filePreview.entries && filePreview.entries.length > 0 ? (
                <div className="pipeline-reader-prose">
                  <div className="pipeline-eyebrow">Files inside {filePreview.path}</div>
                  <div className="pipeline-file-chips">
                    {filePreview.entries.map((entry) => (
                      <button
                        key={entry}
                        type="button"
                        className="pipeline-file-chip mono"
                        onClick={() => setSelectedFilePath(entry)}
                      >
                        {entry}
                      </button>
                    ))}
                  </div>
                </div>
              ) : filePreview.binary ? (
                <div className="transcript-empty">Binary file ({filePreview.path}).</div>
              ) : /\.(md|mdx|markdown)$/i.test(filePreview.path) ? (
                <div className="pipeline-reader-prose">
                  <div className="mono pipeline-file-heading">{filePreview.path}</div>
                  <MarkdownView content={filePreview.content} />
                </div>
              ) : (
                <div className="pipeline-reader-prose">
                  <div className="mono pipeline-file-heading">{filePreview.path}</div>
                  <pre className="pipeline-code-preview">{filePreview.content}</pre>
                </div>
              )}
            </div>
          )}

          {readerTab === 'diff' &&
            (inspectedTask.worktreePath ? (
              <WorkspaceDiff
                key={inspectedTask.worktreePath + '-' + pipeline.updatedAt}
                path={inspectedTask.worktreePath}
                base={
                  inspectedTask.baseCommitOverride ||
                  pipeline.baseCommit ||
                  pipeline.baseBranch
                }
                updatedAt={pipeline.updatedAt}
                onOpenFile={(relPath) => openTaskInReader(inspectedTask, 'files', relPath)}
              />
            ) : (
              <div className="transcript-empty">
                This stage ran in read-only mode (no git worktree diff).
              </div>
            ))}

          {readerTab === 'transcript' &&
            (inspectedSolo ? (
              <div className="reading-column">
                <Transcript
                  messages={inspectedSolo.messages || []}
                  highlight=""
                  mode="compact"
                  live={
                    inspectedTask.sessionId ? liveProgressMap[inspectedTask.sessionId] : undefined
                  }
                />
              </div>
            ) : (
              <div className="transcript-empty">Loading agent execution transcript…</div>
            ))}
        </div>
      </div>
    );
  }

  /* ============================================================================
   * MODE A: FULL-WIDTH PIPELINE OVERVIEW (ZERO CRAMPING, ALL PARALLEL AGENTS IN 1 ROW)
   * ============================================================================ */
  return (
    <div className="pipeline-overview-canvas">
      {/* 1. COMPACT SINGLE-ROW STAGE STEPPER & STRATEGY LINE (NO NESTED META-BOX WALL) */}
      <div className="pipeline-overview-top">
        <div
          className="pipeline-stepper-grid"
          style={{
            gridTemplateColumns: `repeat(${Math.max(1, pipeline.stages.length)}, minmax(0, 1fr))`,
          }}
          aria-label="Pipeline stages"
        >
          {pipeline.stages.map((s) => {
            const judgeVerdict =
              s.kind === 'judge' ? s.tasks.find((t) => t.judgment)?.judgment?.verdict : undefined;
            const stepState =
              judgeVerdict === 'request_changes' ? 'changes_requested' : s.status;
            return (
              <button
                key={s.id}
                type="button"
                className="pipeline-step-card"
                data-state={stepState}
                onClick={() => {
                  document
                    .getElementById(`pipeline-stage-${s.id}`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                <div className="pipeline-step-title">
                  <strong>{s.title}</strong>
                  <span className="pipeline-step-dot" data-state={stepState} />
                </div>
                <div className="pipeline-step-sub">
                  {workspaceBadgeLabel(s.workspacePolicy)} ·{' '}
                  {s.tasks.length === 1 ? '1 agent' : `${s.tasks.length} parallel`}
                  {stepState === 'changes_requested'
                    ? ' · Changes requested'
                    : s.status === 'completed'
                      ? ' · Done'
                      : s.status === 'running'
                        ? ' · Running'
                        : ''}
                </div>
              </button>
            );
          })}
        </div>

        <div className="pipeline-strategy-bar">
          <div className="pipeline-strategy-copy">
            <span>{orchestrationMeta.explanation}</span>
            {pipeline.criteria.length > 0 && !editingTopology && (
              <span className="pipeline-inline-criteria">
                {' '}
                Criteria:{' '}
                {pipeline.criteria.map((c, idx) => (
                  <span key={idx} title={c}>
                    {idx > 0 ? ' · ' : ''}
                    <strong>{idx + 1}.</strong> {shortCriterionTitle(c, idx)}
                  </span>
                ))}
              </span>
            )}
          </div>

          <div className="pipeline-banner-actions">
            {pipeline.status === 'draft' && (
              <Button
                variant="ghost"
                size="sm"
                disabled={executing || saving}
                onClick={async () => {
                  setExecuting(true);
                  try {
                    const res = await api.convertPipelineToSolo(
                      pipeline.id,
                      defaultProvider,
                      true
                    );
                    await onUpdated();
                    notify(`Switched to Solo Run (${agentNames[defaultProvider]})`);
                    onSwitchedToSolo?.(res.run?.id || res.targetId);
                  } catch (err: any) {
                    notify(err?.message || 'Could not switch to Solo run.');
                  } finally {
                    setExecuting(false);
                  }
                }}
              >
                Run as Solo ({agentNames[defaultProvider]})
              </Button>
            )}

            {pipeline.status === 'draft' &&
              pipeline.planHistory &&
              pipeline.planHistory.length > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={async () => {
                    const prevRev = pipeline.planHistory!.at(-2)?.revision;
                    if (!prevRev) return;
                    await api.restorePipelineRevision(pipeline.id, prevRev);
                    await onUpdated();
                    notify(`Restored plan revision v${prevRev}`);
                  }}
                >
                  Undo (v{pipeline.planHistory.at(-2)?.revision})
                </Button>
              )}

            {pipeline.status !== 'draft' && pipeline.status !== 'running' && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setEditingTopology((v) => !v)}
              >
                {editingTopology ? 'Done Editing' : 'Edit Topology'}
              </Button>
            )}

            {dirtyPlan && (
              <Button
                variant="outline"
                size="sm"
                busyLabel={saving && 'Saving…'}
                onClick={() => void savePlanEdits()}
              >
                Save Edits
              </Button>
            )}

            {pipeline.status === 'running' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  await api.stopPipeline(pipeline.id);
                  await onUpdated();
                  notify('Paused active pipeline stage');
                }}
              >
                Stop Stage
              </Button>
            ) : pipeline.status === 'draft' ? (
              <Button
                variant="default"
                size="sm"
                busyLabel={executing && 'Launching…'}
                onClick={() => void handleStartOrResume()}
              >
                <RodeoIcon name="checkCircle" size={13.5} /> Approve &amp; Launch
              </Button>
            ) : pipeline.status === 'paused_at_gate' && !waitingForJudgePick ? (
              <Button
                variant="default"
                size="sm"
                busyLabel={executing && 'Continuing…'}
                onClick={() => void handleStartOrResume(activeGateStage?.id)}
              >
                <RodeoIcon name="run" size={13.5} /> Continue Stage
              </Button>
            ) : null}
          </div>
        </div>

        {hasExtendedPrompt && !editingTopology && (
          <details className="pipeline-prompt-disclosure">
            <summary>Show full problem prompt</summary>
            <div className="pipeline-prompt-full">{pipeline.objective}</div>
          </details>
        )}
      </div>

      {/* ABOVE-THE-FOLD OUTCOME / DECISION CALLOUT WHEN A JUDGE OR RELEASE AUDIT HAS COMPLETED */}
      {!editingTopology &&
        (() => {
          const latestJudgeStage = [...pipeline.stages]
            .reverse()
            .find((s) => s.kind === 'judge' && s.tasks.some((t) => Boolean(t.judgment)));
          const jt = latestJudgeStage?.tasks.find((t) => Boolean(t.judgment));
          const j = jt?.judgment;
          if (!latestJudgeStage || !jt || !j) return null;
          const auditMode = isAuditJudgment(latestJudgeStage, j);
          const isChangesRequested =
            j.verdict === 'request_changes' || j.recommendation.action === 'request_changes';
          return (
            <div
              className="pipeline-top-verdict"
              data-verdict={isChangesRequested ? 'request_changes' : 'approve'}
            >
              <div className="pipeline-top-verdict-main">
                <div className="meta-inline" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span
                    className="pipeline-decision-badge"
                    data-verdict={isChangesRequested ? 'request_changes' : 'approve'}
                  >
                    {auditMode
                      ? isChangesRequested
                        ? 'Changes Requested'
                        : 'Approved'
                      : j.recommendation.action === 'synthesize'
                        ? 'Synthesize Hybrid'
                        : 'Judge Verdict'}
                  </span>
                  {jt.provider && jt.provider !== 'deferred' && (
                    <ProviderTag provider={jt.provider} />
                  )}
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {jt.label}
                  </span>
                </div>
                <div className="pipeline-top-verdict-text">
                  {j.headline || j.rationale}
                </div>
              </div>

              <div className="meta-inline" style={{ gap: 6, flexShrink: 0 }}>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openTaskInReader(jt, 'report')}
                >
                  Read Full {auditMode ? 'Audit' : 'Verdict'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    document
                      .getElementById(`pipeline-stage-${latestJudgeStage.id}`)
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                >
                  Actions ↓
                </Button>
              </div>
            </div>
          );
        })()}

      {/* DEFERRED JUDGE PICKER GATE */}
      {waitingForJudgePick && (
        <div className="pipeline-judge-card">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                Choose Which Agent Will Judge the Candidate Solutions
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Candidates are anonymized (Candidate A, B, …) in randomized order alongside check
                evidence.
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Picker
                className="compact-select"
                label="Judge agent"
                value={judgeChoice}
                onChange={(v) => setJudgeChoice(v as ProviderId)}
                options={agentOptions}
              />
              <Button
                variant="default"
                size="sm"
                busyLabel={executing && 'Judging…'}
                onClick={() => void handleRunJudge(false)}
              >
                <RodeoIcon name="audit" size={13.5} /> Run {agentNames[judgeChoice]} as Judge
              </Button>
            </div>
          </div>
          <Input
            value={judgeFocus}
            onChange={(e) => setJudgeFocus(e.target.value)}
            placeholder="Optional judging focus (e.g. 'Prioritize unit economics realism, simplicity, and concrete evidence')…"
          />
        </div>
      )}

      {/* TOPOLOGY EDITOR (DRAFT OR EXPLICIT EDITING ONLY) */}
      {editingTopology && (
        <>
          {pipeline.status === 'draft' && (
            <div className="pipeline-preset-bar">
              <div className="pipeline-preset-pills">
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginRight: 4 }}>
                  Quick Reshape:
                </span>
                {(
                  [
                    ['compare', 'Compare Agents + Blinded Judge'],
                    ['dynamic', 'Discovery → Parallel Build'],
                    ['split_integrate', 'Split Scopes & Integrate'],
                    ['sequential', 'Plan → Build → Verify'],
                  ] as [PipelinePattern, string][]
                ).map(([pat, label]) => (
                  <button
                    key={pat}
                    type="button"
                    className="pipeline-pill"
                    data-active={pipeline.pattern === pat}
                    disabled={saving}
                    onClick={() => void applyPreset(pat)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Repo: {pipeline.repoPath.split('/').pop()} ({pipeline.baseBranch})
              </span>
            </div>
          )}

          <div className="pipeline-iterate-bar">
            <RodeoIcon name="spark" size={14} style={{ color: 'var(--accent-bright)' }} />
            <Input
              style={{ flex: 1, minWidth: 240 }}
              value={iterateInput}
              onChange={(e) => setIterateInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleIterateWithAi();
                }
              }}
              placeholder="Reshape topology in any language (e.g. 'Make Stage 1 read-only with Claude, Codex & Antigravity, then synthesize')…"
            />
            <Picker
              className="compact-select"
              label="Planner"
              value={iterateProvider}
              onChange={(v) => setIterateProvider(v as ProviderId)}
              options={agentOptions}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!iterateInput.trim() || iterating}
              busyLabel={iterating && 'Reshaping…'}
              onClick={() => void handleIterateWithAi()}
            >
              Reshape Topology
            </Button>
          </div>

          <div className="pipeline-stage-card">
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>
              Problem Statement &amp; Evaluation Criteria
            </div>
            <Textarea
              rows={2}
              value={localObjective}
              disabled={pipeline.status !== 'draft'}
              onChange={(e) => {
                setLocalObjective(e.target.value);
                setDirtyPlan(true);
              }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
                Evaluation Criteria
              </div>
              {localCriteria.map((crit, cIdx) => (
                <div key={cIdx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {cIdx + 1}.
                  </span>
                  <Input
                    style={{ flex: 1 }}
                    value={crit}
                    onChange={(e) => {
                      const val = e.target.value;
                      setLocalCriteria((prev) => prev.map((x, i) => (i === cIdx ? val : x)));
                      setDirtyPlan(true);
                    }}
                  />
                  {localCriteria.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setLocalCriteria((prev) => prev.filter((_, i) => i !== cIdx));
                        setDirtyPlan(true);
                      }}
                    >
                      <RodeoIcon name="close" size={13} />
                    </Button>
                  )}
                </div>
              ))}
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setLocalCriteria((prev) => [...prev, 'New acceptance criterion']);
                    setDirtyPlan(true);
                  }}
                >
                  <RodeoIcon name="plus" size={12.5} /> Add Criterion
                </Button>
              </div>
            </div>

            {!!pipeline.availableChecks?.length && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Automated Verification Checks
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {pipeline.availableChecks.map((cmd) => {
                    const active = localChecks.includes(cmd);
                    return (
                      <button
                        key={cmd}
                        type="button"
                        className="pipeline-pill mono"
                        data-active={active}
                        onClick={() => {
                          setLocalChecks((prev) =>
                            prev.includes(cmd) ? prev.filter((c) => c !== cmd) : [...prev, cmd]
                          );
                          setDirtyPlan(true);
                        }}
                      >
                        {active ? '✓ ' : '+ '}
                        {cmd}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {localStages.map((stage, sIdx) => {
            const locked = stage.status === 'completed' || stage.status === 'running';
            return (
              <div key={stage.id} className="pipeline-stage-card">
                <div className="pipeline-stage-head">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flex: 1,
                      minWidth: 200,
                    }}
                  >
                    <Input
                      value={stage.title}
                      disabled={locked}
                      onChange={(e) =>
                        updateStage(sIdx, (s) => ({ ...s, title: e.target.value }))
                      }
                      style={{ fontWeight: 600, maxWidth: 340 }}
                    />
                    {locked && <span className="tag-soft">Locked ({stage.status})</span>}
                  </div>
                  {!locked && (
                    <div className="pipeline-stage-controls">
                      <Picker
                        className="compact-select"
                        label="Kind"
                        value={stage.kind}
                        onChange={(kind) =>
                          updateStage(sIdx, (s) => ({
                            ...s,
                            kind: kind as PipelineStageKind,
                            visibility:
                              kind === 'judge'
                                ? 'blinded_anonymized'
                                : kind === 'work'
                                  ? 'blinded'
                                  : 'upstream',
                            workspacePolicy:
                              kind === 'judge'
                                ? 'readonly'
                                : kind === 'synthesize' || kind === 'integrate'
                                  ? 'integration_worktree'
                                  : s.workspacePolicy,
                          }))
                        }
                        options={STAGE_KIND_OPTIONS}
                      />
                      <Picker
                        className="compact-select"
                        label="Workspace"
                        value={stage.workspacePolicy}
                        onChange={(ws) =>
                          updateStage(sIdx, (s) => ({
                            ...s,
                            workspacePolicy: ws as StageWorkspacePolicy,
                          }))
                        }
                        options={WORKSPACE_POLICY_OPTIONS}
                      />
                      <Picker
                        className="compact-select"
                        label="Gate"
                        value={stage.gate}
                        onChange={(g) =>
                          updateStage(sIdx, (s) => ({ ...s, gate: g as StageGateMode }))
                        }
                        options={STAGE_GATE_OPTIONS}
                      />
                      {sIdx < localStages.length - 1 && (
                        <button
                          type="button"
                          className="pipeline-pill"
                          data-active={Boolean(stage.dynamicExpand)}
                          onClick={() =>
                            updateStage(sIdx, (s) => ({
                              ...s,
                              dynamicExpand: !s.dynamicExpand,
                              dynamicPolicy: !s.dynamicExpand ? 'pause_for_approval' : undefined,
                            }))
                          }
                        >
                          {stage.dynamicExpand ? '⚡ Dynamic Adapt On' : '+ Dynamic Adapt'}
                        </button>
                      )}
                      <Button variant="outline" size="sm" onClick={() => addParallelTask(sIdx)}>
                        <RodeoIcon name="plus" size={12.5} /> Add Agent
                      </Button>
                      {localStages.length > 1 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setLocalStages((prev) => prev.filter((_, i) => i !== sIdx));
                            setDirtyPlan(true);
                          }}
                        >
                          <RodeoIcon name="trash" size={13} />
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                <div className="pipeline-task-grid">
                  {stage.tasks.map((task, tIdx) => (
                    <div key={task.id} className="pipeline-task-card">
                      <div className="pipeline-task-head">
                        <Picker
                          className="compact-select"
                          label="Agent"
                          disabled={locked}
                          value={(task.provider || 'claude') as PipelineTaskProvider}
                          onChange={(prov) =>
                            updateStage(sIdx, (s) => ({
                              ...s,
                              gate:
                                prov === 'deferred' && s.gate === 'auto'
                                  ? 'pause_before'
                                  : s.gate,
                              tasks: s.tasks.map((t, i) =>
                                i === tIdx
                                  ? {
                                      ...t,
                                      provider: prov,
                                      label:
                                        prov === 'deferred'
                                          ? 'Judge (Choose Later)'
                                          : stage.kind === 'judge'
                                            ? `${agentNames[prov]} Judge`
                                            : `${agentNames[prov]} Contender`,
                                    }
                                  : t
                              ),
                            }))
                          }
                          options={stage.kind === 'judge' ? TASK_PROVIDER_OPTIONS : agentOptions}
                        />
                        <Input
                          value={task.label}
                          disabled={locked}
                          onChange={(e) =>
                            updateStage(sIdx, (s) => ({
                              ...s,
                              tasks: s.tasks.map((t, i) =>
                                i === tIdx ? { ...t, label: e.target.value } : t
                              ),
                            }))
                          }
                          style={{ flex: 1, minWidth: 120 }}
                        />
                        {!locked && stage.tasks.length > 1 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              updateStage(sIdx, (s) => ({
                                ...s,
                                tasks: s.tasks.filter((_, i) => i !== tIdx),
                              }))
                            }
                          >
                            <RodeoIcon name="close" size={12.5} />
                          </Button>
                        )}
                      </div>
                      <Textarea
                        rows={2}
                        disabled={locked}
                        value={task.instruction}
                        onChange={(e) =>
                          updateStage(sIdx, (s) => ({
                            ...s,
                            tasks: s.tasks.map((t, i) =>
                              i === tIdx ? { ...t, instruction: e.target.value } : t
                            ),
                          }))
                        }
                        placeholder="Assigned perspective, role directive, or scope…"
                      />
                      {stage.kind === 'work' && (
                        <Input
                          disabled={locked}
                          value={(task.allowedPaths || []).join(', ')}
                          onChange={(e) => {
                            const paths = e.target.value
                              .split(',')
                              .map((p) => p.trim())
                              .filter(Boolean);
                            updateStage(sIdx, (s) => ({
                              ...s,
                              tasks: s.tasks.map((t, i) =>
                                i === tIdx
                                  ? { ...t, allowedPaths: paths.length ? paths : undefined }
                                  : t
                              ),
                            }));
                          }}
                          placeholder="Optional file scope globs (e.g. apps/server/**, docs/**)"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="outline" size="sm" onClick={() => addStage('work')}>
                <RodeoIcon name="plus" size={13} /> Add Work Stage
              </Button>
              <Button variant="outline" size="sm" onClick={() => addStage('judge')}>
                <RodeoIcon name="plus" size={13} /> Add Judge / Audit Stage
              </Button>
              <Button variant="outline" size="sm" onClick={() => addStage('synthesize')}>
                <RodeoIcon name="plus" size={13} /> Add Synthesis Stage
              </Button>
            </div>

            {pipeline.status === 'draft' && (
              <Button
                variant="default"
                busyLabel={executing && 'Approving & Launching…'}
                onClick={() => void handleStartOrResume()}
              >
                <RodeoIcon name="checkCircle" size={14} /> Approve Gate &amp; Launch Pipeline
              </Button>
            )}
          </div>
        </>
      )}

      {/* 2. EXECUTION STAGES — FULL WIDTH SO ALL PARALLEL AGENTS FIT SIDE-BY-SIDE IN ONE ROW */}
      {pipeline.status !== 'draft' &&
        pipeline.stages.map((stage, stageIdx) => {
          if (stage.status === 'pending' && editingTopology) return null;

          const hasLaterCompletedIntegration = pipeline.stages
            .slice(stageIdx + 1)
            .some(
              (later) =>
                (later.kind === 'integrate' || later.kind === 'synthesize') &&
                later.status === 'completed'
            );

          /* ---- DECISION / JUDGE / RELEASE AUDIT STAGE ---- */
          if (stage.kind === 'judge') {
            const judgeTasks = stage.tasks.filter(
              (t) => t.judgment || t.status === 'running' || t.status === 'failed'
            );
            if (judgeTasks.length === 0) return null;

            return (
              <section
                key={stage.id}
                id={`pipeline-stage-${stage.id}`}
                className="pipeline-decision-section"
              >
                {judgeTasks.map((jt) => {
                  const j = jt.judgment;
                  const live = jt.sessionId ? liveProgressMap[jt.sessionId] : undefined;
                  const auditMode = j ? isAuditJudgment(stage, j) : false;
                  const isChangesRequested =
                    j?.verdict === 'request_changes' ||
                    j?.recommendation.action === 'request_changes';
                  const targetTask =
                    j?.recommendation.action === 'promote'
                      ? taskById.get(j.recommendation.taskId)
                      : j?.recommendation.action === 'request_changes' && j.recommendation.taskId
                        ? taskById.get(j.recommendation.taskId)
                        : j?.scores[0]?.taskId
                          ? taskById.get(j.scores[0].taskId)
                          : undefined;

                  return (
                    <div
                      key={jt.id}
                      className="pipeline-decision-card"
                      data-verdict={
                        isChangesRequested
                          ? 'request_changes'
                          : j?.verdict === 'synthesize'
                            ? 'synthesize'
                            : 'approve'
                      }
                    >
                      <div className="pipeline-decision-head">
                        <div className="meta-inline" style={{ flexWrap: 'wrap', gap: 8 }}>
                          <span
                            className="pipeline-decision-badge"
                            data-verdict={isChangesRequested ? 'request_changes' : 'approve'}
                          >
                            {auditMode
                              ? isChangesRequested
                                ? 'Audit Decision · Changes Requested'
                                : 'Audit Decision · Approved'
                              : j?.recommendation.action === 'synthesize'
                                ? 'Judge Decision · Synthesize Hybrid'
                                : j?.recommendation.action === 'tie'
                                  ? 'Judge Decision · Tie'
                                  : targetTask
                                    ? `Judge Recommendation · ${targetTask.label}`
                                    : 'Judge Evaluation'}
                          </span>
                          {jt.provider && jt.provider !== 'deferred' && (
                            <ProviderTag provider={jt.provider} />
                          )}
                          <strong>
                            {stage.title} · {jt.label}
                          </strong>
                        </div>

                        <div className="meta-inline" style={{ gap: 6 }}>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openTaskInReader(jt, 'report')}
                          >
                            {auditMode ? 'Read Full Audit →' : 'Read Full Judge Report →'}
                          </Button>
                          {jt.sessionId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openTaskInReader(jt, 'transcript')}
                            >
                              Transcript
                            </Button>
                          )}
                        </div>
                      </div>

                      {jt.status === 'running' && (
                        <div className="pipeline-live-box">
                          <div className="pipeline-live-head">
                            <span className="live-dot" />
                            <span>
                              {live?.headline ||
                                'Evaluating upstream deliverables against acceptance criteria…'}
                            </span>
                          </div>
                        </div>
                      )}

                      {jt.error && (
                        <div style={{ fontSize: 12, color: 'var(--warn)' }}>{jt.error}</div>
                      )}

                      {j && (
                        <>
                          <div className="pipeline-decision-headline">
                            <MarkdownView content={j.headline || j.rationale} />
                          </div>

                          {auditMode ? (
                            <>
                              {j.scores[0] && (
                                <div className="pipeline-criteria-grid">
                                  {j.scores[0].verdicts.map((v, vi) => (
                                    <div
                                      key={vi}
                                      className="pipeline-criterion-verdict-card"
                                      data-verdict={v}
                                    >
                                      <div className="pipeline-criterion-top">
                                        <strong>
                                          {vi + 1}.{' '}
                                          {shortCriterionTitle(pipeline.criteria[vi], vi)}
                                        </strong>
                                        <span className="pipeline-verdict-chip" data-verdict={v}>
                                          {verdictLabel(v, true)}
                                        </span>
                                      </div>
                                      <div className="pipeline-criterion-text">
                                        {pipeline.criteria[vi] || `Criterion ${vi + 1}`}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {j.recommendation.action === 'request_changes' &&
                                j.recommendation.requiredChanges.length > 0 && (
                                  <div className="pipeline-required-changes">
                                    <div className="pipeline-eyebrow">
                                      Issues Flagged Before Promotion
                                    </div>
                                    <ul>
                                      {j.recommendation.requiredChanges.map((item, idx) => (
                                        <li key={idx}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}
                            </>
                          ) : (
                            <>
                              <div className="pipeline-prose-compact">
                                <MarkdownView content={j.comparisonSummary} />
                              </div>

                              <div style={{ overflowX: 'auto' }}>
                                <table className="pipeline-score-table">
                                  <thead>
                                    <tr>
                                      <th>Rank</th>
                                      <th>Agent</th>
                                      <th>Criteria Rubric</th>
                                      <th>Strengths</th>
                                      <th>Weaknesses &amp; Risks</th>
                                      <th>Action</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {j.scores.map((sc) => {
                                      const candTask = taskById.get(sc.taskId);
                                      const wasAnonymized =
                                        Object.keys(j.blindMap || {}).length > 0;
                                      return (
                                        <tr key={sc.taskId}>
                                          <td className="mono">#{sc.rank}</td>
                                          <td>
                                            <div
                                              style={{
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: 3,
                                              }}
                                            >
                                              <div className="meta-inline">
                                                {candTask?.provider &&
                                                  candTask.provider !== 'deferred' && (
                                                    <ProviderTag provider={candTask.provider} />
                                                  )}
                                                <strong>{candTask?.label || sc.taskId}</strong>
                                              </div>
                                              {wasAnonymized && (
                                                <span
                                                  className="mono"
                                                  style={{
                                                    fontSize: 10.5,
                                                    color: 'var(--text-muted)',
                                                  }}
                                                >
                                                  Blinded as {sc.candidateLabel}
                                                </span>
                                              )}
                                            </div>
                                          </td>
                                          <td>
                                            <div className="pipeline-verdict-stack">
                                              {sc.verdicts.map((v, vi) => (
                                                <span
                                                  key={vi}
                                                  className="pipeline-verdict-chip"
                                                  data-verdict={v}
                                                  title={
                                                    pipeline.criteria[vi] || `Criterion ${vi + 1}`
                                                  }
                                                >
                                                  {vi + 1}.{' '}
                                                  {shortCriterionTitle(pipeline.criteria[vi], vi)}:{' '}
                                                  {verdictLabel(v, false)}
                                                </span>
                                              ))}
                                            </div>
                                          </td>
                                          <td>{sc.strengths}</td>
                                          <td>{sc.weaknesses}</td>
                                          <td>
                                            <div
                                              style={{
                                                display: 'flex',
                                                gap: 6,
                                                flexWrap: 'wrap',
                                              }}
                                            >
                                              {candTask && (
                                                <Button
                                                  variant="ghost"
                                                  size="sm"
                                                  onClick={() =>
                                                    openTaskInReader(candTask, 'report')
                                                  }
                                                >
                                                  Read
                                                </Button>
                                              )}
                                              {candTask && candTask.worktreePath && (
                                                <Button
                                                  variant={
                                                    pipeline.promotedTaskId === candTask.id
                                                      ? 'outline'
                                                      : 'default'
                                                  }
                                                  size="sm"
                                                  disabled={
                                                    pipeline.promotedTaskId === candTask.id
                                                  }
                                                  onClick={() => void handlePromote(candTask)}
                                                >
                                                  {pipeline.promotedTaskId === candTask.id
                                                    ? 'Promoted'
                                                    : 'Promote'}
                                                </Button>
                                              )}
                                            </div>
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            </>
                          )}

                          <div className="pipeline-decision-actions">
                            {isChangesRequested ? (
                              <>
                                <div
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    flexWrap: 'wrap',
                                  }}
                                >
                                  <Picker
                                    className="compact-select"
                                    label="Reviser"
                                    value={synthProvider}
                                    onChange={(v) => setSynthProvider(v as ProviderId)}
                                    options={agentOptions}
                                  />
                                  <Button
                                    variant="default"
                                    size="sm"
                                    busyLabel={executing && 'Dispatching…'}
                                    onClick={() =>
                                      void handleSynthesize(
                                        targetTask ? [targetTask.id] : undefined,
                                        `Address every issue raised in ${jt.label}'s audit and re-verify all checks:\n${
                                          j.recommendation.action === 'request_changes' &&
                                          j.recommendation.requiredChanges.length > 0
                                            ? j.recommendation.requiredChanges
                                                .map((c, i) => `${i + 1}. ${c}`)
                                                .join('\n')
                                            : j.headline || j.rationale
                                        }`
                                      )
                                    }
                                  >
                                    <RodeoIcon name="spark" size={13} /> Dispatch Revision Stage
                                  </Button>
                                </div>

                                {targetTask && pipeline.promotedTaskId !== targetTask.id && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => void handlePromote(targetTask)}
                                  >
                                    Accept &amp; Promote {targetTask.label} Anyway
                                  </Button>
                                )}
                              </>
                            ) : (
                              <>
                                {targetTask &&
                                  pipeline.promotedTaskId !== targetTask.id &&
                                  targetTask.worktreePath && (
                                    <Button
                                      variant="default"
                                      size="sm"
                                      onClick={() => void handlePromote(targetTask)}
                                    >
                                      <RodeoIcon name="checkCircle" size={13.5} /> Promote{' '}
                                      {auditMode ? 'Approved Deliverable' : 'Recommended Winner'} (
                                      {targetTask.label})
                                    </Button>
                                  )}

                                <div
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                  }}
                                >
                                  <Picker
                                    className="compact-select"
                                    label="Synthesizer"
                                    value={synthProvider}
                                    onChange={(v) => setSynthProvider(v as ProviderId)}
                                    options={agentOptions}
                                  />
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    busyLabel={executing && 'Synthesizing…'}
                                    onClick={() =>
                                      void handleSynthesize(
                                        j.recommendation.action === 'synthesize'
                                          ? j.recommendation.sourceTaskIds
                                          : undefined,
                                        j.recommendation.action === 'synthesize'
                                          ? j.recommendation.plan
                                          : undefined
                                      )
                                    }
                                  >
                                    <RodeoIcon name="spark" size={13} /> Synthesize Hybrid
                                  </Button>
                                </div>
                              </>
                            )}

                            <div
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 6,
                                marginLeft: 'auto',
                              }}
                            >
                              <Picker
                                className="compact-select"
                                label="2nd Opinion"
                                value={judgeChoice}
                                onChange={(v) => setJudgeChoice(v as ProviderId)}
                                options={agentOptions}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                busyLabel={executing && 'Judging…'}
                                onClick={() => void handleRunJudge(true)}
                              >
                                + Second Opinion
                              </Button>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </section>
            );
          }

          /* ---- WORK / INTEGRATE / SYNTHESIZE STAGE ---- */
          const cols =
            stage.tasks.length >= 3
              ? 'pipeline-task-grid cols-3'
              : stage.tasks.length === 2
                ? 'pipeline-task-grid cols-2'
                : 'pipeline-task-grid cols-1';

          return (
            <section
              key={stage.id}
              id={`pipeline-stage-${stage.id}`}
              className="pipeline-stage-section"
            >
              <div className="pipeline-stage-titlebar">
                <div className="meta-inline" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <strong>{stage.title}</strong>
                  <span className="pipeline-stage-sub">
                    {workspaceBadgeLabel(stage.workspacePolicy)} ·{' '}
                    {stage.visibility === 'blinded'
                      ? 'Independent workstreams'
                      : 'Reconciles upstream outputs'}
                    {hasLaterCompletedIntegration ? ' · Merged in Stage 2' : ''}
                  </span>
                </div>
              </div>

              {stage.dynamicAdaptationNote && (
                <div style={{ fontSize: 12, color: 'var(--accent-bright)' }}>
                  ⚡ Rodeo adapted this stage from upstream findings: {stage.dynamicAdaptationNote}
                </div>
              )}

              <div className={cols}>
                {stage.tasks.map((task) => {
                  const live = task.sessionId ? liveProgressMap[task.sessionId] : undefined;
                  const isPromoted = pipeline.promotedTaskId === task.id;
                  const files = task.approachCard?.filesChanged || [];
                  const passedChecks = (task.checks || []).filter(
                    (c) => c.status === 'pass'
                  ).length;
                  const failedChecks = (task.checks || []).filter(
                    (c) => c.status === 'fail'
                  ).length;
                  const canDirectlyPromote =
                    task.status === 'completed' &&
                    !isPromoted &&
                    Boolean(task.worktreePath) &&
                    !hasLaterCompletedIntegration;
                  const customDirective = customDirectiveOnly(
                    task.instruction,
                    pipeline.objective
                  );

                  return (
                    <article
                      key={task.id}
                      className="pipeline-task-card"
                      data-promoted={isPromoted}
                      data-running={task.status === 'running'}
                    >
                      {/* CLEAN 1-LINE CARD HEADER (NO REDUNDANT PILL SOUP) */}
                      <div className="pipeline-task-head">
                        <div className="meta-inline" style={{ gap: 7, minWidth: 0 }}>
                          {task.provider && task.provider !== 'deferred' && (
                            <ProviderTag provider={task.provider} />
                          )}
                          <strong className="pipeline-task-role">
                            {cleanRoleLabel(task.label)}
                          </strong>
                        </div>

                        <div className="meta-inline" style={{ gap: 6 }}>
                          {isPromoted && (
                            <span
                              className="tag-soft"
                              style={{ color: 'var(--success)', fontWeight: 600 }}
                            >
                              ★ Promoted
                            </span>
                          )}
                          {task.allowedPaths && task.allowedPaths.length > 0 && (
                            <span className="mono pipeline-scope-text">
                              {task.allowedPaths.join(', ')}
                            </span>
                          )}
                          {!!task.checks?.length && (
                            <span
                              className="pipeline-check-badge mono"
                              data-status={failedChecks > 0 ? 'fail' : 'pass'}
                              title={
                                (task.checks || [])
                                  .map((c) => `${c.command}: ${c.status}`)
                                  .join('\n') +
                                (task.repairNote ? `\nAuto-repaired: ${task.repairNote}` : '')
                              }
                            >
                              {failedChecks > 0
                                ? `✗ ${failedChecks}`
                                : `✓ ${passedChecks}/${task.checks.length}`}
                            </span>
                          )}
                          {task.status === 'failed' && (
                            <span className="tag-soft" style={{ color: 'var(--warn)' }}>
                              failed
                            </span>
                          )}
                        </div>
                      </div>

                      {customDirective && (
                        <div className="pipeline-custom-directive">{customDirective}</div>
                      )}

                      {task.status === 'running' && (
                        <div className="pipeline-live-box">
                          <div className="pipeline-live-head">
                            <span className="live-dot" />
                            <span>{live?.headline || 'Starting agent session…'}</span>
                            {live?.stepCount ? (
                              <span className="mono pipeline-live-steps">
                                {live.stepCount} {live.stepCount === 1 ? 'step' : 'steps'}
                              </span>
                            ) : null}
                          </div>
                          {live?.toolSummary && (
                            <div className="mono pipeline-live-tool">{live.toolSummary}</div>
                          )}
                          {live?.detail && (
                            <div className="pipeline-live-detail">
                              {live.detail.slice(0, 220)}
                            </div>
                          )}
                        </div>
                      )}

                      {task.error && (
                        <div style={{ fontSize: 12, color: 'var(--warn)' }}>{task.error}</div>
                      )}

                      {/* CORE FINDING + COLLAPSIBLE DETAILS */}
                      {task.approachCard && (
                        <div className="pipeline-finding-body">
                          <div className="pipeline-finding-lead">
                            <MarkdownView content={task.approachCard.summary} />
                          </div>

                          {(task.approachCard.mechanism || task.approachCard.tradeoffs) && (
                            <details className="pipeline-more-details">
                              <summary>Approach &amp; caveats</summary>
                              <div className="pipeline-more-content">
                                {task.approachCard.mechanism && (
                                  <div>
                                    <strong>Approach:</strong> {task.approachCard.mechanism}
                                  </div>
                                )}
                                {task.approachCard.tradeoffs && (
                                  <div>
                                    <strong>Caveats:</strong> {task.approachCard.tradeoffs}
                                  </div>
                                )}
                              </div>
                            </details>
                          )}
                        </div>
                      )}

                      {/* CLICKABLE DELIVERABLE FILE PILLS */}
                      {files.length > 0 && (
                        <div className="pipeline-file-chips">
                          {files.slice(0, 4).map((fp) => (
                            <button
                              key={fp}
                              type="button"
                              className="pipeline-file-chip mono"
                              title={`Open ${fp}`}
                              onClick={() => openTaskInReader(task, 'files', fp)}
                            >
                              {fp.split('/').pop() || fp}
                            </button>
                          ))}
                          {files.length > 4 && (
                            <button
                              type="button"
                              className="pipeline-file-chip mono"
                              onClick={() => openTaskInReader(task, 'files', files[0])}
                            >
                              +{files.length - 4} more
                            </button>
                          )}
                        </div>
                      )}

                      {!!task.scopeViolations?.length && (
                        <div style={{ fontSize: 11.5, color: 'var(--warn)' }}>
                          Out-of-scope edits: {task.scopeViolations.join(', ')}
                        </div>
                      )}

                      <div className="pipeline-task-footer">
                        <div className="meta-inline" style={{ gap: 6, flexWrap: 'wrap' }}>
                          {(task.resultExcerpt || task.approachCard) && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openTaskInReader(task, 'report')}
                            >
                              Read Report
                            </Button>
                          )}
                          {files.length > 0 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openTaskInReader(task, 'files', files[0])}
                            >
                              Files ({files.length})
                            </Button>
                          )}
                          {task.worktreePath && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openTaskInReader(task, 'diff')}
                            >
                              Diff
                            </Button>
                          )}
                          {task.sessionId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openTaskInReader(task, 'transcript')}
                            >
                              Transcript
                            </Button>
                          )}
                        </div>

                        {canDirectlyPromote && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handlePromote(task)}
                          >
                            Promote
                          </Button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
    </div>
  );
}
