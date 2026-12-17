import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  agentNames,
  type LiveRunProgress,
  type Pipeline,
  type PipelinePattern,
  type Project,
  type ProviderId,
  type ShipCommand,
} from '@rodeo/protocol';
import { api } from '../api';
import { formatMessageTimestamp, formatRelativeOnly } from '../utils/time';
import { RunWave } from './ActivityMotion';
import { Picker, Segments, projectOptions } from './Controls';
import { ProjectEmblemIcon, ProviderGlyph, ProviderTag, RodeoIcon } from './Icons';
import { PipelineWorkspace } from './PipelineWorkspace';
import { ActionButton, Button } from './ui/button';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

type StatusFilter = 'all' | 'active' | 'done';

const STATUS_META: Record<
  Pipeline['status'],
  { label: string; tone: 'gate' | 'running' | 'done' | 'error' }
> = {
  draft: { label: 'Approve Gate', tone: 'gate' },
  paused_at_gate: { label: 'Stage Gate', tone: 'gate' },
  awaiting_pick: { label: 'Pick Winner', tone: 'gate' },
  running: { label: 'Running', tone: 'running' },
  completed: { label: 'Completed', tone: 'done' },
  error: { label: 'Failed', tone: 'error' },
  closed: { label: 'Closed', tone: 'done' },
};

function resolvePipelineStatusMeta(pipeline: Pipeline): {
  label: string;
  tone: 'gate' | 'running' | 'done' | 'error';
} {
  if (pipeline.status === 'awaiting_pick') {
    const latestJudgment = pipeline.stages
      .filter((s) => s.kind === 'judge')
      .flatMap((s) => s.tasks)
      .map((t) => t.judgment)
      .findLast(Boolean);
    if (
      latestJudgment?.verdict === 'request_changes' ||
      latestJudgment?.recommendation.action === 'request_changes'
    ) {
      return { label: 'Changes Requested', tone: 'error' };
    }
    const hasIntegrateStage = pipeline.stages.some(
      (s) => (s.kind === 'integrate' || s.kind === 'synthesize') && s.status === 'completed'
    );
    if (hasIntegrateStage) {
      return { label: 'Review Decision', tone: 'gate' };
    }
  }
  return STATUS_META[pipeline.status];
}

function displayPipelineTitle(pipeline: Pipeline): string {
  const cleanObj = pipeline.objective.replace(/\s+/g, ' ').trim();
  const cleanTitle = pipeline.title.replace(/\s+/g, ' ').trim();
  if (cleanObj.length <= 130 && cleanObj.toLowerCase().startsWith(cleanTitle.toLowerCase())) {
    return cleanObj;
  }
  return cleanTitle || cleanObj.slice(0, 110);
}

const PATTERN_CARDS: {
  id: 'auto' | PipelinePattern;
  title: string;
  badge: string;
  desc: string;
}[] = [
  {
    id: 'auto',
    title: 'Auto Architect',
    badge: 'Recommended',
    desc: 'Rodeo inspects your objective & repository to design the sharpest multi-stage topology automatically.',
  },
  {
    id: 'compare',
    title: 'Compare Agents',
    badge: 'Blinded Judge',
    desc: 'Run Claude, Codex, and Antigravity independently on the same question or problem, then compare or run an impartial Judge.',
  },
  {
    id: 'split_integrate',
    title: 'Split & Integrate',
    badge: 'Parallel Worktrees',
    desc: 'Decompose work across disjoint modules in isolated git worktrees, then merge and verify cleanly.',
  },
  {
    id: 'sequential',
    title: 'Plan → Build → Verify',
    badge: '3-Stage Handoff',
    desc: 'Lead Architect freezes the file-level plan, Implementer codes in a worktree, Verifier audits.',
  },
];

function uniqueProviders(pipeline: Pipeline): ProviderId[] {
  const seen = new Set<ProviderId>();
  for (const s of pipeline.stages) {
    for (const t of s.tasks) {
      if (t.provider === 'claude' || t.provider === 'codex' || t.provider === 'agy') {
        seen.add(t.provider);
      }
    }
  }
  return [...seen];
}

export function PipelinesPage({
  pipelines,
  projects,
  activeProject,
  projectFilter,
  selectedId,
  onSelect,
  liveProgressMap,
  defaultProvider,
  refreshSnapshot,
  onSwitchedToSolo,
  onShipPromoted,
  notify,
}: {
  pipelines: Pipeline[];
  projects: Project[];
  activeProject: string;
  projectFilter: ReactNode;
  selectedId: string;
  onSelect: (id: string) => void;
  liveProgressMap: Record<string, LiveRunProgress>;
  defaultProvider: ProviderId;
  refreshSnapshot: () => Promise<void>;
  onSwitchedToSolo: (runOrSoloId: string) => void;
  onShipPromoted?: (project: Project, cmd: ShipCommand, worktreePath: string) => void;
  notify: (msg: string) => void;
}) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [composing, setComposing] = useState(false);

  // New Pipeline composer state
  const [draftProjId, setDraftProjId] = useState<string>(
    activeProject !== 'all' ? activeProject : projects[0]?.id || ''
  );
  const [draftObjective, setDraftObjective] = useState('');
  const [draftMode, setDraftMode] = useState<'auto' | PipelinePattern>('auto');
  const [draftWorkspace, setDraftWorkspace] = useState<'smart' | 'readonly' | 'isolated_worktrees'>(
    'smart'
  );
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (activeProject !== 'all') setDraftProjId(activeProject);
    else if (!draftProjId && projects[0]?.id) setDraftProjId(projects[0].id);
  }, [activeProject, projects, draftProjId]);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const statusCounts = useMemo(() => {
    const inProject = pipelines.filter((p) => activeProject === 'all' || p.projectId === activeProject);
    const done = inProject.filter((p) => ['completed', 'closed'].includes(p.status)).length;
    return { all: inProject.length, active: inProject.length - done, done };
  }, [pipelines, activeProject]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pipelines.filter((p) => {
      if (activeProject !== 'all' && p.projectId !== activeProject) return false;
      if (statusFilter === 'active' && ['completed', 'closed'].includes(p.status)) return false;
      if (statusFilter === 'done' && !['completed', 'closed'].includes(p.status)) return false;
      if (q) {
        const hay = `${p.title} ${p.objective} ${p.strategySummary ?? ''} ${projectMap.get(p.projectId)?.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pipelines, activeProject, statusFilter, search, projectMap]);

  const selected = useMemo(() => {
    if (composing) return undefined;
    return (
      pipelines.find((p) => p.id === selectedId) ||
      filtered[0] ||
      pipelines[0]
    );
  }, [composing, pipelines, selectedId, filtered]);

  useEffect(() => {
    if (!composing && selected && selected.id !== selectedId) {
      onSelect(selected.id);
    }
  }, [composing, selected, selectedId, onSelect]);

  // Periodically refresh while any pipeline in view is running
  const anyRunning = pipelines.some((p) => p.status === 'running');
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshSnapshot();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [anyRunning, refreshSnapshot]);

  async function handleCreatePipeline() {
    const objective = draftObjective.trim();
    if (!objective || creating) return;
    setCreating(true);
    try {
      const projId = draftProjId || projects[0]?.id;
      const res = await api.createPipelineDraft({
        projectId: projId,
        objective,
        ...(draftMode !== 'auto' ? { pattern: draftMode, useDynamicArchitect: false } : { useDynamicArchitect: true }),
        ...(draftWorkspace !== 'smart' ? { workspacePolicy: draftWorkspace } : {}),
      });
      setDraftObjective('');
      setComposing(false);
      await refreshSnapshot();
      onSelect(res.pipeline.id);
      notify('Drafted Pipeline at Approve Gate — review stages & launch when ready');
    } catch (err: any) {
      notify(err?.message || 'Could not draft pipeline.');
    } finally {
      setCreating(false);
    }
  }

  const selectedProject = selected ? projectMap.get(selected.projectId) : undefined;
  const selectedProviders = selected ? uniqueProviders(selected) : [];
  const completedStages = selected
    ? selected.stages.filter((s) => s.status === 'completed').length
    : 0;
  const gitShipCmd = selectedProject?.shipCommands.find((c) => c.kind === 'git_commit_push');

  return (
    <div className="view-flush pipelines-studio">
      <div className="studio-layout pipelines-layout">
        {/* LEFT RAIL: DEDICATED PIPELINE DIRECTORY */}
        <div className="studio-list pipelines-rail">
          <div className="run-search">
            <div className="run-list-head">
              <h2>
                Pipelines <span>{filtered.length}</span>
              </h2>
              <Button
                variant={composing ? 'outline' : 'default'}
                size="sm"
                onClick={() => setComposing((v) => !v)}
              >
                <RodeoIcon name={composing ? 'close' : 'plus'} size={13} />
                <span>{composing ? 'Close' : 'New'}</span>
              </Button>
            </div>
            {projectFilter}
            <Segments
              label="Pipeline status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: `All · ${statusCounts.all}` },
                { value: 'active', label: `Active · ${statusCounts.active}` },
                { value: 'done', label: `Done · ${statusCounts.done}` },
              ]}
            />
            <label>
              <RodeoIcon name="search" size={14} />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Filter pipelines"
                placeholder="Filter pipelines…"
              />
            </label>
          </div>

          {!filtered.length && (
            <div className="pipelines-empty-rail">
              <p className="transcript-empty">No matching pipelines.</p>
              {!composing && (
                <Button variant="outline" size="sm" onClick={() => setComposing(true)}>
                  <RodeoIcon name="plus" size={13} /> Draft your first Pipeline
                </Button>
              )}
            </div>
          )}

          {filtered.map((p) => {
            const proj = projectMap.get(p.projectId);
            const isSel = !composing && selected?.id === p.id;
            const providers = uniqueProviders(p);
            const doneStages = p.stages.filter((s) => s.status === 'completed').length;
            const meta = resolvePipelineStatusMeta(p);
            const shownTitle = displayPipelineTitle(p);
            const activeTasks = p.stages
              .flatMap((s) => s.tasks)
              .filter((t) => t.status === 'running' || (t.sessionId && liveProgressMap[t.sessionId]));

            return (
              <button
                key={p.id}
                type="button"
                className="run-item pipeline-rail-item"
                aria-current={isSel}
                onClick={() => {
                  setComposing(false);
                  onSelect(p.id);
                }}
              >
                <span className="run-source">
                  {proj && (
                    <span className="meta-inline" style={{ gap: 5 }}>
                      <ProjectEmblemIcon emblem={proj.emblem} icon={proj.icon} size={13} />
                      <span>{proj.name}</span>
                    </span>
                  )}
                  <time dateTime={p.updatedAt} title={formatMessageTimestamp(p.updatedAt)}>
                    {formatRelativeOnly(p.updatedAt) || '—'}
                  </time>
                </span>

                <strong title={shownTitle}>{shownTitle}</strong>

                <span className="pipeline-rail-agents">
                  {providers.map((prov) => (
                    <span key={prov} className="pipeline-rail-glyph" title={agentNames[prov]}>
                      <ProviderGlyph provider={prov} size={11.5} tinted />
                    </span>
                  ))}
                  <span className="pipeline-rail-flow">
                    {p.strategySummary || `${p.stages.length} stages`}
                  </span>
                </span>

                <span className="run-caption">
                  <span>
                    Stage {Math.min(p.stages.length, doneStages + (p.status === 'completed' ? 0 : 1))}/
                    {p.stages.length}
                    {activeTasks.length > 0 ? ` · ${activeTasks.length} active` : ''}
                  </span>
                  {p.status === 'running' ? (
                    <span className="run-activity">
                      <RunWave /> Running
                    </span>
                  ) : (
                    <span className={`pipeline-status-pill tone-${meta.tone}`}>{meta.label}</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* MAIN CANVAS: NEW PIPELINE COMPOSER OR DEDICATED MULTI-AGENT PIPELINE STAGE VIEW */}
        <div className="studio-center pipelines-main">
          {composing || !selected ? (
            <div className="studio-body">
              <div className="pipeline-composer-card">
                <div className="pipeline-composer-head">
                  <div>
                    <h2>
                      <RodeoIcon name="branch" size={18} style={{ color: 'var(--accent-bright)' }} />
                      <span>New Multi-Agent Pipeline</span>
                    </h2>
                    <p>
                      Orchestrate multiple agents across stages — independent evaluations with a blinded
                      Judge, parallel worktree buildouts with clean integration, or sequential plan-build-verify.
                      Every pipeline pauses at the <strong>Approve Gate</strong> first so you control the topology.
                    </p>
                  </div>
                </div>

                <div className="pipeline-composer-field">
                  <label htmlFor="pipeline-objective">Mission / Objective</label>
                  <Textarea
                    id="pipeline-objective"
                    rows={4}
                    value={draftObjective}
                    disabled={creating}
                    onChange={(e) => setDraftObjective(e.target.value)}
                    placeholder="e.g. Have Claude, Codex, and Antigravity independently evaluate how we could monetize Rodeo as a product, then compare tradeoffs — or split a multi-module feature across parallel worktrees…"
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handleCreatePipeline();
                      }
                    }}
                  />
                </div>

                <div className="pipeline-composer-field">
                  <label>Orchestration Topology</label>
                  <div className="pipeline-pattern-grid">
                    {PATTERN_CARDS.map((card) => (
                      <button
                        key={card.id}
                        type="button"
                        className="pipeline-pattern-card"
                        data-active={draftMode === card.id}
                        onClick={() => setDraftMode(card.id)}
                      >
                        <div className="pipeline-pattern-top">
                          <strong>{card.title}</strong>
                          <span className="tag-soft">{card.badge}</span>
                        </div>
                        <p>{card.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="pipeline-composer-bar">
                  <div className="meta-inline" style={{ gap: 10, flexWrap: 'wrap' }}>
                    <Picker
                      className="compact-select"
                      label="Project"
                      value={draftProjId}
                      onChange={setDraftProjId}
                      options={projectOptions(projects)}
                    />
                    <Segments
                      label="Workspace policy"
                      value={draftWorkspace}
                      onChange={setDraftWorkspace}
                      options={[
                        { value: 'smart', label: 'Smart (Auto)' },
                        { value: 'readonly', label: 'Read-Only Evaluation' },
                        { value: 'isolated_worktrees', label: 'Isolated Worktrees' },
                      ]}
                    />
                  </div>

                  <Button
                    variant="default"
                    disabled={!draftObjective.trim() || creating}
                    busyLabel={creating && 'Designing Topology…'}
                    onClick={() => void handleCreatePipeline()}
                  >
                    <RodeoIcon name="pauseGate" size={14} /> Draft Pipeline → Approve Gate
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="studio-header pipeline-mission-header">
                <div className="studio-identity">
                  <div className="meta-inline" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <span
                      className={`pipeline-status-pill tone-${resolvePipelineStatusMeta(selected).tone}`}
                    >
                      {resolvePipelineStatusMeta(selected).label}
                    </span>
                    {selectedProject && (
                      <span className="meta-inline" style={{ gap: 5 }}>
                        <ProjectEmblemIcon
                          emblem={selectedProject.emblem}
                          icon={selectedProject.icon}
                          size={13}
                        />
                        <span>{selectedProject.name}</span>
                      </span>
                    )}
                    <span className="run-branch" title={selected.promotedBranchName || selected.baseBranch}>
                      <RodeoIcon name="branch" size={12} />{' '}
                      {selected.promotedBranchName || selected.baseBranch || 'main'}
                    </span>
                    <span className="pipeline-meta-group">
                      {completedStages}/{selected.stages.length} stages
                    </span>
                    <span className="meta-inline" style={{ gap: 4 }}>
                      {selectedProviders.map((prov) => (
                        <ProviderTag key={prov} provider={prov} />
                      ))}
                    </span>
                  </div>
                  <h2 title={displayPipelineTitle(selected)}>{displayPipelineTitle(selected)}</h2>
                </div>

                <div className="studio-actions">
                  {selected.promotedWorktreePath &&
                    selectedProject &&
                    gitShipCmd &&
                    onShipPromoted && (
                      <Button
                        variant="ship"
                        size="sm"
                        onClick={() =>
                          onShipPromoted(
                            selectedProject,
                            gitShipCmd,
                            selected.promotedWorktreePath!
                          )
                        }
                      >
                        <RodeoIcon name="ship" size={13} /> Ship Promoted
                      </Button>
                    )}

                  <ActionButton
                    variant="ghost"
                    size="sm"
                    title="Delete pipeline and clean up its temporary worktrees"
                    busyLabel="Deleting…"
                    onFailure={notify}
                    action={async () => {
                      const deletedTitle = selected.title;
                      await api.deletePipeline(selected.id);
                      await refreshSnapshot();
                      notify(`Deleted pipeline "${deletedTitle}"`);
                    }}
                  >
                    <RodeoIcon name="trash" size={13.5} />
                  </ActionButton>
                </div>
              </div>

              <div className="studio-body pipelines-studio-body">
                <PipelineWorkspace
                  pipeline={selected}
                  liveProgressMap={liveProgressMap}
                  defaultProvider={defaultProvider}
                  onUpdated={refreshSnapshot}
                  onSwitchedToSolo={onSwitchedToSolo}
                  notify={notify}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
