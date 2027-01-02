import { uiText } from '../workspaceText';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  agentName,
  type AgentDefaults,
  type LiveRunProgress,
  type Pipeline,
  type PipelinePattern,
  type Project,
  type ProviderId, type RunProvider, type AcpAgent,
  type ShipCommand,
  type WorkItem,
} from '@rodeo/protocol';
import { api } from '../api';
import { ticketSearchText } from '../workQueue';
import { SessionTicket } from './SessionTicket';
import { formatMessageTimestamp, formatRelativeOnly } from '../utils/time';
import { RunWave } from './ActivityMotion';
import { Picker, Segments, projectOptions } from './Controls';
import { ProjectEmblemIcon, ProviderGlyph, ProviderTag, RodeoIcon, type IconName } from './Icons';
import { PipelineWorkspace } from './PipelineWorkspace';
import { Button } from './ui/button';
import { DeleteItem } from './DeleteItem';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';

type StatusFilter = 'all' | 'active' | 'done';

const STATUS_META: Record<
  Pipeline['status'],
  { label: string; tone: 'gate' | 'running' | 'done' | 'error' }
> = {
  draft: { get label() { return uiText('Approve Gate'); }, tone: 'gate' },
  paused_at_gate: { get label() { return uiText('Stage Gate'); }, tone: 'gate' },
  awaiting_pick: { get label() { return uiText('Pick Winner'); }, tone: 'gate' },
  running: { get label() { return uiText('Running'); }, tone: 'running' },
  completed: { get label() { return uiText('Completed'); }, tone: 'done' },
  error: { get label() { return uiText('Failed'); }, tone: 'error' },
  closed: { get label() { return uiText('Closed'); }, tone: 'done' },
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
      return { label: uiText('Changes Requested'), tone: 'error' };
    }
    const hasIntegrateStage = pipeline.stages.some(
      (s) => (s.kind === 'integrate' || s.kind === 'synthesize') && s.status === 'completed'
    );
    if (hasIntegrateStage) {
      return { label: uiText('Review Decision'), tone: 'gate' };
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
  icon: IconName;
  title: string;
  badge: string;
  desc: string;
}[] = [
  {
    id: 'auto',
    icon: 'spark',
    get title() { return uiText('Auto Architect'); },
    badge: 'Recommended',
    desc: 'Rodeo inspects your objective & repository to design the sharpest multi-stage topology automatically.',
  },
  {
    id: 'compare',
    icon: 'audit',
    get title() { return uiText('Compare Agents'); },
    badge: 'Blinded Judge',
    desc: 'Run Claude, Codex, and Antigravity independently on the same question or problem, then compare or run an impartial Judge.',
  },
  {
    id: 'split_integrate',
    icon: 'branch',
    get title() { return uiText('Split & Integrate'); },
    badge: 'Parallel Worktrees',
    desc: 'Decompose work across disjoint modules in isolated git worktrees, then merge and verify cleanly.',
  },
  {
    id: 'sequential',
    icon: 'checkCircle',
    get title() { return uiText('Plan → Build → Verify'); },
    badge: '3-Stage Handoff',
    desc: 'Lead Architect freezes the file-level plan, Implementer codes in a worktree, Verifier audits.',
  },
];

function uniqueProviders(pipeline: Pipeline): RunProvider[] {
  const seen = new Set<RunProvider>();
  for (const s of pipeline.stages) {
    for (const t of s.tasks) {
      if (t.provider && t.provider !== 'deferred') {
        seen.add(t.provider);
      }
    }
  }
  return [...seen];
}

export function PipelinesPage({
  pipelines: recentPipelines,
  workItems,
  acpAgents,
  agentDefaults,
  agentModels,
  projects,
  activeProject,
  projectFilter,
  selectedId,
  onSelect,
  onOlderPipeline,
  onDelete,
  liveProgressMap,
  defaultProvider,
  refreshSnapshot,
  onSwitchedToSolo,
  onShipPromoted,
  notify,
}: {
  pipelines: Pipeline[];
  workItems?: WorkItem[];
  acpAgents?: AcpAgent[];
  agentDefaults?: AgentDefaults;
  agentModels?: Partial<Record<ProviderId, string[]>>;
  projects: Project[];
  activeProject: string;
  projectFilter: ReactNode;
  selectedId: string;
  onSelect: (id: string) => void;
  onOlderPipeline: (pipeline: Pipeline) => void;
  onDelete: (id: string) => void;
  liveProgressMap: Record<string, LiveRunProgress>;
  defaultProvider: ProviderId;
  refreshSnapshot: () => Promise<void>;
  onSwitchedToSolo: (runOrSoloId: string) => void;
  onShipPromoted?: (project: Project, cmd: ShipCommand, worktreePath: string) => void;
  notify: (msg: string) => void;
}) {
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 859px)').matches
  );
  const rail = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 859px)');
    const resize = () => setNarrow(media.matches);
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [composing, setComposing] = useState(false);
  useEffect(() => setComposing(false), [selectedId]);

  const showDetail = composing || !!selectedId;
  useEffect(() => {
    if (!narrow) return;
    if (showDetail) back.current?.focus();
    else if (opener.current) {
      const target = opener.current.isConnected ? opener.current : rail.current?.querySelector('button');
      target?.focus();
      opener.current = null;
    }
  }, [narrow, showDetail]);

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
  const objectiveTooLong = draftObjective.trim().length > 20000;

  useEffect(() => {
    if (activeProject !== 'all') setDraftProjId(activeProject);
    else if (!draftProjId && projects[0]?.id) setDraftProjId(projects[0].id);
  }, [activeProject, projects, draftProjId]);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  // The @ picker includes older pipelines outside the dashboard's recent window,
  // and /api/snapshot returns compact pipeline summaries without task prompts/excerpts.
  const recent = recentPipelines.find(p => p.id === selectedId);
  const [retry, setRetry] = useState(0);
  const recentCompact = Boolean(recent && (recent as Pipeline & { compact?: boolean }).compact);
  const fetchId = !composing && selectedId && (!recent || recentCompact) ? selectedId : '';
  const fetchRevision = recent?.updatedAt ?? '';
  const [lookup, setLookup] = useState<{ id: string; updatedAt: string; pipeline?: Pipeline }>();
  useEffect(() => {
    if (!fetchId) return;
    let active = true;
    api.getPipeline(fetchId).then(
      ({ pipeline }) => {
        if (!active) return;
        setLookup({ id: fetchId, updatedAt: pipeline.updatedAt, pipeline });
        if (!recent) onOlderPipeline(pipeline);
      },
      () => { if (active) setLookup({ id: fetchId, updatedAt: fetchRevision }); }
    );
    return () => { active = false; };
  }, [fetchId, fetchRevision, recent, onOlderPipeline, retry]);
  const lookupFailed = lookup?.id === fetchId && lookup.updatedAt === fetchRevision && !lookup.pipeline;
  const hydrated = lookup?.id === selectedId ? lookup.pipeline : undefined;
  const pipelines = useMemo(() => {
    if (!hydrated) return recentPipelines;
    if (!recent) return [hydrated, ...recentPipelines];
    return recentPipelines.map((p) => (p.id === hydrated.id ? hydrated : p));
  }, [hydrated, recent, recentPipelines]);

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
        const hay = `${p.title} ${ticketSearchText(p.ticket)} ${p.objective} ${p.strategySummary ?? ''} ${projectMap.get(p.projectId)?.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [pipelines, activeProject, statusFilter, search, projectMap]);

  const selected = selectedId ? hydrated ?? recent : narrow ? undefined : filtered[0] ?? pipelines[0];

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
    if (!objective || objectiveTooLong || creating) return;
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
      await refreshSnapshot();
      onSelect(res.pipeline.id);
      setComposing(false);
      notify(uiText('Drafted Pipeline at Approve Gate — review stages & launch when ready'));
    } catch (err: any) {
      notify(err?.message || uiText('Could not draft pipeline.'));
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
      <div className="studio-layout pipelines-layout" data-detail={showDetail}>
        {/* LEFT RAIL: DEDICATED PIPELINE DIRECTORY */}
        <div ref={rail} className="studio-list pipelines-rail">
          <div className="run-search">
            <div className="run-list-head">
              <h2>
                {uiText('Pipelines')} <span>{filtered.length}</span>
              </h2>
              <Button
                variant={composing ? 'outline' : 'default'}
                size="sm"
                onClick={event => { opener.current = event.currentTarget; setComposing(v => !v); }}
              >
                <RodeoIcon name={composing ? 'close' : 'plus'} size={13} />
                <span>{composing ? uiText('Close') : uiText('New')}</span>
              </Button>
            </div>
            {projectFilter}
            <Segments
              label={uiText('Pipeline status')}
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
                aria-label={uiText('Filter pipelines')}
                placeholder={uiText('Filter pipelines…')}
              />
            </label>
          </div>

          {!filtered.length && (
            <div className="pipelines-empty-rail">
              <p className="transcript-empty">{uiText('No matching pipelines.')}</p>
              {!composing && (
                <Button variant="outline" size="sm" onClick={event => { opener.current = event.currentTarget; setComposing(true); }}>
                  <RodeoIcon name="plus" size={13} /> {uiText('Draft your first Pipeline')}</Button>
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
                onClick={event => {
                  opener.current = event.currentTarget;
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
                    <span key={prov} className="pipeline-rail-glyph" title={agentName(prov)}>
                      <ProviderGlyph provider={prov} size={11.5} tinted />
                    </span>
                  ))}
                  <span className="pipeline-rail-flow">
                    {p.ticket && <b className="ticket-ref" title={p.ticket.title}>{p.ticket.reference} · </b>}
                    {p.strategySummary || `${p.stages.length} stages`}
                  </span>
                </span>

                <span className="run-caption">
                  <span>
                    {uiText('Stage')} {Math.min(p.stages.length, doneStages + (p.status === 'completed' ? 0 : 1))}/
                    {p.stages.length}
                    {activeTasks.length > 0 ? ` · ${activeTasks.length} active` : ''}
                  </span>
                  {p.status === 'running' ? (
                    <span className="run-activity">
                      <RunWave /> {uiText('Running')}</span>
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
          {narrow && showDetail && (
            <Button ref={back} className="pipeline-back" variant="ghost" size="sm"
              disabled={creating} onClick={() => { setComposing(false); onSelect(''); }}>
              {uiText('← Pipelines')}
            </Button>
          )}
          {narrow && !showDetail ? null : fetchId && !hydrated ? (
            lookupFailed ? (
              <div className="transcript-empty" role="alert">
                <p>{uiText('Could not load this pipeline. It may have been deleted.')}</p>
                <Button variant="outline" size="sm" onClick={() => { setLookup(undefined); setRetry(n => n + 1); }}>
                  {uiText('Retry')}
                </Button>
              </div>
            ) : <p className="transcript-empty" role="status">{uiText('Loading pipeline…')}</p>
          ) : composing || !selected ? (
            <div className="studio-body">
              <div className="pipeline-composer-card">
                <div className="pipeline-composer-head">
                  <div>
                    <h2>
                      <RodeoIcon name="pipeline" size={18} style={{ color: 'var(--accent-bright)' }} />
                      <span>{uiText('New Multi-Agent Pipeline')}</span>
                    </h2>
                    <p>
                      {uiText('Orchestrate multiple agents across stages — independent evaluations with a blinded Judge, parallel worktree buildouts with clean integration, or sequential plan-build-verify. Every pipeline pauses at the')} <strong>{uiText('Approve Gate')}</strong> {uiText('first so you control the topology.')}</p>
                  </div>
                </div>

                <div className="pipeline-composer-field">
                  <label htmlFor="pipeline-objective">{uiText('Mission / Objective')}</label>
                  <Textarea
                    id="pipeline-objective"
                    rows={4}
                    value={draftObjective}
                    disabled={creating}
                    onChange={(e) => setDraftObjective(e.target.value)}
                    placeholder={uiText('e.g. Have Claude, Codex, and Antigravity independently evaluate how we could monetize Rodeo as a product, then compare tradeoffs — or split a multi-module feature across parallel worktrees…')}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handleCreatePipeline();
                      }
                    }}
                  />
                  {objectiveTooLong && (
                    <p role="alert">{uiText('Limit the objective to 20,000 characters.')}</p>
                  )}
                </div>

                <div className="pipeline-composer-field">
                  <label>{uiText('Orchestration Topology')}</label>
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
                          <span className="meta-inline" style={{ color: 'var(--text-primary)' }}>
                            <RodeoIcon name={card.icon} size={14} style={{ color: 'var(--accent-bright)' }} />
                            <strong>{card.title}</strong>
                          </span>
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
                      label={uiText('Project')}
                      value={draftProjId}
                      onChange={setDraftProjId}
                      options={projectOptions(projects)}
                    />
                    <Segments
                      label={uiText('Workspace policy')}
                      value={draftWorkspace}
                      onChange={setDraftWorkspace}
                      options={[
                        { value: 'smart', label: uiText('Smart (Auto)') },
                        { value: 'readonly', label: uiText('Read-Only Evaluation') },
                        { value: 'isolated_worktrees', label: uiText('Isolated Worktrees') },
                      ]}
                    />
                  </div>

                  <Button
                    variant="default"
                    disabled={!draftObjective.trim() || objectiveTooLong || creating}
                    busyLabel={creating && 'Designing Topology…'}
                    onClick={() => void handleCreatePipeline()}
                  >
                    <RodeoIcon name="pauseGate" size={14} /> {uiText('Draft Pipeline → Approve Gate')}</Button>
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
                    <SessionTicket key={selected.id} ticket={selected.ticket} items={workItems}
                      pendingAssignment={selected.status === 'draft' ? selected.githubIssue?.reference : undefined}
                      save={async url => {
                        await api.setRunTicket(selected.id, url);
                        const { pipeline } = await api.getPipeline(selected.id);
                        setLookup({ id: selected.id, updatedAt: pipeline.updatedAt, pipeline });
                        await refreshSnapshot();
                      }} />
                    <span className="pipeline-meta-group">
                      {completedStages}/{selected.stages.length} {uiText('stages')}</span>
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
                        <RodeoIcon name="ship" size={13} /> {uiText('Ship Promoted')}</Button>
                    )}

                  <DeleteItem
                    compact
                    kind="pipeline"
                    title={displayPipelineTitle(selected)}
                    text={uiText('Delete pipeline')}
                    description={uiText('This stops the pipeline and cleans up its temporary worktrees.')}
                    remove={async () => {
                      const deletedTitle = selected.title;
                      await api.deletePipeline(selected.id);
                      onDelete(selected.id);
                      await refreshSnapshot();
                      onSelect('');
                      notify(`Deleted pipeline "${deletedTitle}"`);
                    }}
                  />
                </div>
              </div>

              <div className="studio-body pipelines-studio-body">
                <PipelineWorkspace
                  pipeline={selected}
                  acpAgents={acpAgents}
                  agentDefaults={agentDefaults}
                  agentModels={agentModels}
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
