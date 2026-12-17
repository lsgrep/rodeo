import { Textarea } from './ui/textarea';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Picker, agentOptions, workspaceOptions } from './Controls';
import { useState } from 'react';
import {
  compileRsiBlueprint,
  type ProviderId,
  type RsiBlueprint,
  type RsiLoop,
  type WorkspaceMode,
} from '@rodeo/protocol';
import { api } from '../api';
import { formatRelativeAndDate } from '../utils/time';

interface RsiLoopsSectionProps {
  loops: RsiLoop[];
  defaultRepoPath: string;
  onLaunchedSession: (sessionId: string, toastMsg: string) => void;
  onOpenSession: (sessionId: string) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
}

const BLUEPRINT_FIELDS: {
  key: keyof Omit<RsiBlueprint, 'focusPresets'>;
  icon: string;
  label: string;
  hint: string;
  rows: number;
}[] = [
  {
    key: 'objective',
    icon: '🎯',
    label: '1. Objective & Optimization Metric',
    hint: 'Target metric(s) to improve (e.g., recall/lead-time, online/offline parity, p99 latency) and hard trade-off bounds.',
    rows: 2,
  },
  {
    key: 'groundTruthHarvest',
    icon: '📊',
    label: '2. Phase 1 — Ground-Truth & Error Harvest',
    hint: 'Queries/CLIs to pull ground-truth labels, production outcomes, false negatives, false positives, or drift cohorts.',
    rows: 4,
  },
  {
    key: 'traceForensics',
    icon: '🔬',
    label: '3. Phase 2 — Execution Trace & Telemetry Forensics',
    hint: 'How to join run logs, Langfuse traces, VictoriaLogs/VictoriaMetrics, and code paths to isolate root cause.',
    rows: 4,
  },
  {
    key: 'mutationRules',
    icon: '🧬',
    label: '4. Phase 3 — Allowed Mutation Surface & Anti-Overfitting',
    hint: 'Editable modules/prompts, modular boundaries, version manifests, and anti-overfitting constraints.',
    rows: 4,
  },
  {
    key: 'fitnessGates',
    icon: '🛡️',
    label: '5. Phase 4 — Strict Fitness & Backtest Gates',
    hint: 'Unit test commands, zero-lookahead historical replay checks, negative-control & alert/latency budget caps.',
    rows: 4,
  },
  {
    key: 'promotionGate',
    icon: '🚀',
    label: '6. Phase 5 — Promotion Gate & RSI Scorecard',
    hint: 'Draft GitLab MR rule (never auto-merge to master) and required Before-vs-After RSI Scorecard fields.',
    rows: 3,
  },
];

const STARTER_ARCHETYPES: Record<string, { label: string; tag: string; blueprint: RsiBlueprint }> = {
  detector: {
    label: '🕵️ Agentic / Rule Detector (DBX Labels + Langfuse + Replay Gate)',
    tag: 'True Labels • Langfuse Traces • Replay & Volume Gate',
    blueprint: {
      objective:
        'Improve detector recall and lead time on confirmed positive cases while keeping false positives and daily investigation slot/alert volume bounded.',
      groundTruthHarvest:
        '1. Query ground-truth case outcome tables and detector findings over `[END_UTC - 14d, END_UTC)`.\n2. Select top 1–2 systemic missed/late cases or low-precision checks.',
      traceForensics:
        '1. Join findings with `risk_detector_run_log` (`session_id`, `skills_commit`, `trace_id`) and fetch Langfuse trace/observations (`$LANGFUSE_HOST/api/public/traces/<trace_id>`).\n2. Replay VictoriaLogs/Databricks windows to classify Entry A probe blind spot vs Entry B prompt/skill disambiguation.',
      mutationRules:
        '1. Branch `feature/<ticket-or-slug>` off the default branch.\n2. Keep modular boundaries intact, never hardcode entity IDs/IPs, add unit regression tests, and bump rule/version manifests.',
      fitnessGates:
        '1. Unit & job-binding test suite passes 100%.\n2. Zero-lookahead replay (`RISK_DETECTOR_STOP_AT_UTC`) catches target case earlier with 0 negative-control regressions and bounded daily alert volume.',
      promotionGate:
        'Never auto-merge to `master`. Push branch, open Draft GitLab MR (`glab mr create --draft`), and output Before-vs-After RSI Scorecard.',
      focusPresets: [{ label: 'Full 14d Cycle', focusText: '' }],
    },
  },
  ml_parity: {
    label: '📉 ML Serving / Feature Parity (Drift Cohorts + VLogs/VMetrics + Parity Gate)',
    tag: 'DBX Drift Cohorts • VLogs/VMetrics • Parity & Latency Gate',
    blueprint: {
      objective:
        'Reduce online-vs-offline feature/score mismatches, null/fallback regressions, or timeout drops without degrading p99 latency.',
      groundTruthHarvest:
        '1. Query online-vs-offline monitoring SQL in Databricks over a fixed past UTC window (isolating shadow traffic).\n2. Rank top mismatch cohorts or fallback spikes.',
      traceForensics:
        '1. Reconstruct expected batch, streaming (Chronon/Flink), and request features from source events.\n2. Correlate with VictoriaLogs, VictoriaMetrics, and local service code.',
      mutationRules:
        '1. Branch `feature/<ticket-or-slug>` off the default branch.\n2. Trace 1 hop upstream and downstream, conform to design specs, and add unit/integration tests.',
      fitnessGates:
        '1. All unit & integration tests pass 100%.\n2. Cohort verification confirms parity fix with 0 regression on bulk/single serving paths and latency budgets.',
      promotionGate:
        'Never auto-merge. Push branch, create Draft GitLab MR (`glab mr create --draft`), and report Before-vs-After Parity Scorecard.',
      focusPresets: [{ label: 'Top 7d Drift Cohort', focusText: '' }],
    },
  },
  pipeline_reliability: {
    label: '⚙️ Streaming / Pipeline Reliability (Error Telemetry + Cost/SLO Gate)',
    tag: 'VLogs/VMetrics • Pipeline Source • Test & SLO Gate',
    blueprint: {
      objective:
        'Eliminate recurring pipeline failures, data-freshness SLA breaches, or resource bottlenecks while preserving output schema contracts.',
      groundTruthHarvest:
        '1. Query recent failed/delayed runs, watermark lags, and error rates from VictoriaLogs, VictoriaMetrics, and run metadata over `[END_UTC - 7d, END_UTC)`.\n2. Pick the highest-impact recurring root cause.',
      traceForensics:
        '1. Correlate job logs, upstream sensor/partition schedules, SQL write modes, and OTel metrics against local repo source.',
      mutationRules:
        '1. Branch `feature/<ticket-or-slug>` off the default branch.\n2. Apply minimal safe-by-default fix with unit tests; preserve backward-compatible schemas.',
      fitnessGates:
        '1. Local unit/compile/DAG validation suite passes 100%.\n2. Dry-run / historical partition replay confirms clean execution and unchanged downstream contract.',
      promotionGate:
        'Never auto-merge. Push branch, open Draft GitLab MR (`glab mr create --draft`), and report RSI Reliability Scorecard.',
      focusPresets: [{ label: 'Last 7d SLA & Failure Sweep', focusText: '' }],
    },
  },
};

function BlueprintFieldsEditor({
  blueprint,
  onChange,
}: {
  blueprint: RsiBlueprint;
  onChange: (next: RsiBlueprint) => void;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
      {BLUEPRINT_FIELDS.map((f) => (
        <div
          key={f.key}
          style={{
            gridColumn: f.key === 'objective' || f.key === 'promotionGate' ? '1 / -1' : undefined,
            background: 'var(--bg-base)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '8px 10px',
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
            {f.icon} {f.label}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 5 }}>{f.hint}</div>
          <Textarea
            rows={f.rows}
            className="mono"
            style={{ width: '100%', fontSize: 11.5, lineHeight: 1.45 }}
            value={blueprint[f.key]}
            onChange={(e) => onChange({ ...blueprint, [f.key]: e.target.value })}
          />
        </div>
      ))}
    </div>
  );
}

export function RsiLoopsSection({
  loops,
  defaultRepoPath,
  onLaunchedSession,
  onOpenSession,
  onRefresh,
  onToast,
}: RsiLoopsSectionProps) {
  const [focusMap, setFocusMap] = useState<Record<string, string>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [previewCompiledId, setPreviewCompiledId] = useState<string | null>(null);
  const [draftBlueprints, setDraftBlueprints] = useState<Record<string, RsiBlueprint>>({});
  const [draftRepos, setDraftRepos] = useState<Record<string, string>>({});
  const [draftProviders, setDraftProviders] = useState<Record<string, ProviderId>>({});
  const [draftWorkspaces, setDraftWorkspaces] = useState<Record<string, WorkspaceMode>>({});
  const [runningId, setRunningId] = useState<string | null>(null);

  // New Structured RSI Loop Builder state
  const [newOpen, setNewOpen] = useState(false);
  const [archetypeKey, setArchetypeKey] = useState<string>('detector');
  const [newTitle, setNewTitle] = useState('');
  const [newGoalHint, setNewGoalHint] = useState('');
  const [newTag, setNewTag] = useState(STARTER_ARCHETYPES.detector.tag);
  const [newDesc, setNewDesc] = useState('');
  const [newRepo, setNewRepo] = useState(defaultRepoPath);
  const [newProvider, setNewProvider] = useState<ProviderId>('claude');
  const [newWorkspace, setNewWorkspace] = useState<WorkspaceMode>('worktree');
  const [newBlueprint, setNewBlueprint] = useState<RsiBlueprint>(
    STARTER_ARCHETYPES.detector.blueprint
  );
  const [draftingAi, setDraftingAi] = useState(false);

  const handleRun = async (loop: RsiLoop) => {
    if (runningId) return;
    setRunningId(loop.id);
    try {
      // If user edited blueprint inline without clicking Save first, persist it before running
      if (draftBlueprints[loop.id] || draftRepos[loop.id]) {
        await api.saveRsiLoop({
          id: loop.id,
          title: loop.title,
          tag: loop.tag,
          description: loop.description,
          provider: draftProviders[loop.id] || loop.provider,
          targetRepo: draftRepos[loop.id] || loop.targetRepo,
          workspaceMode: draftWorkspaces[loop.id] || loop.workspaceMode,
          blueprint: draftBlueprints[loop.id] || loop.blueprint,
        });
      }
      const focusOverride = (focusMap[loop.id] || '').trim();
      const provider = draftProviders[loop.id] || loop.provider || 'claude';
      const workspaceMode = draftWorkspaces[loop.id] || loop.workspaceMode || 'worktree';
      const res = await api.runRsiLoop(loop.id, {
        focusOverride: focusOverride || undefined,
        provider,
        workspaceMode,
      });
      setFocusMap((prev) => ({ ...prev, [loop.id]: '' }));
      onLaunchedSession(
        res.solo.id,
        `🧬 Launched RSI Cycle "${loop.title}" (${provider.toUpperCase()} • ${workspaceMode})`
      );
    } catch (err: any) {
      onToast(`Failed to start RSI loop: ${err?.message || 'Unknown error'}`);
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div style={{ marginBottom: 22 }}>
      <div className="section-heading" style={{ marginTop: 0 }}>
        <span>🧬 Structured Recursive Self-Improvement (RSI) Loops ({loops.length})</span>
        <Button variant="default" size="sm" onClick={() => setNewOpen((v) => !v)}>
          {newOpen ? '✕ Cancel' : '+ New Structured RSI Loop'}
        </Button>
      </div>

      {newOpen && (
        <div
          className="card"
          style={{
            marginBottom: 14,
            borderColor: 'rgba(124, 92, 255, 0.5)',
            background: 'var(--bg-panel)',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 10,
              marginBottom: 10,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <div className="card-title">Create Structured 6-Pillar RSI Loop</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Every RSI loop follows the same 6 structured phases: Objective → Ground-Truth Harvest → Trace Forensics → Constrained Mutation → Fitness Gate → Promotion Gate.
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Archetype:</span>
              <Picker
                value={archetypeKey}
                onChange={(next) => {
                  const k = next;
                  setArchetypeKey(k);
                  const arch = STARTER_ARCHETYPES[k];
                  if (arch) {
                    setNewTag(arch.tag);
                    setNewBlueprint(arch.blueprint);
                  }
                }}
                label="Starter"
                options={Object.entries(STARTER_ARCHETYPES).map(([value, v]) => ({
                  value,
                  label: v.label,
                }))}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1.1fr 1.4fr auto', gap: 8, alignItems: 'end' }}>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>System / Loop Title</label>
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g., Flink-Chronon Streaming Lag & Cost RSI"
              />
            </div>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>1-Line Goal Hint (for AI Blueprint Drafter)</label>
              <Input
                value={newGoalHint}
                onChange={(e) => setNewGoalHint(e.target.value)}
                placeholder="e.g., Reduce Chronon streaming watermark lag & OOM restarts using VLogs/VMetrics"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={draftingAi || (!newTitle.trim() && !newGoalHint.trim())}
              onClick={async () => {
                setDraftingAi(true);
                try {
                  const drafted = await api.draftRsiBlueprint({
                    title: newTitle.trim() || newGoalHint.trim(),
                    targetRepo: newRepo.trim() || defaultRepoPath,
                    goalHint: newGoalHint.trim() || newTitle.trim(),
                  });
                  setNewTag(drafted.tag);
                  setNewDesc(drafted.description);
                  setNewBlueprint(drafted.blueprint);
                  onToast(drafted.warning ?? 'Drafted all six phases from the repository.');
                } catch (err: any) {
                  onToast(`Draft failed: ${err?.message}`);
                } finally {
                  setDraftingAi(false);
                }
              }}
            >
              {draftingAi ? '✨ Drafting…' : '✨ Auto-Draft 6 Phases'}
            </Button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.5fr 1fr 0.7fr 0.7fr',
              gap: 8,
              marginTop: 8,
              marginBottom: 10,
            }}
          >
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>Target Repository Path</label>
              <Input className="mono" value={newRepo} onChange={(e) => setNewRepo(e.target.value)} />
            </div>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>Badge Tag</label>
              <Input value={newTag} onChange={(e) => setNewTag(e.target.value)} />
            </div>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>Agent</label>
              <Picker
                value={newProvider}
                onChange={(next) => setNewProvider(next as ProviderId)}
                label="Agent"
                options={agentOptions}
              />
            </div>
            <div className="form-group" style={{ marginTop: 0 }}>
              <label>Workspace</label>
              <Picker
                value={newWorkspace}
                onChange={(next) => setNewWorkspace(next as WorkspaceMode)}
                label="Workspace"
                options={workspaceOptions}
              />
            </div>
          </div>

          <BlueprintFieldsEditor blueprint={newBlueprint} onChange={setNewBlueprint} />

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
            <Button variant="outline" size="sm" onClick={() => setNewOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="default" size="sm"
              onClick={async () => {
                if (!newTitle.trim()) {
                  onToast('Enter a Loop Title first');
                  return;
                }
                await api.saveRsiLoop({
                  title: newTitle.trim(),
                  tag: newTag.trim(),
                  description: newDesc.trim() || newBlueprint.objective.slice(0, 150),
                  provider: newProvider,
                  targetRepo: newRepo.trim() || defaultRepoPath,
                  workspaceMode: newWorkspace,
                  blueprint: newBlueprint,
                });
                setNewOpen(false);
                setNewTitle('');
                setNewGoalHint('');
                setNewDesc('');
                await onRefresh();
                onToast('Saved structured RSI Loop!');
              }}
            >
              💾 Save Structured RSI Loop
            </Button>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {loops.map((loop) => {
          const isOpen = expandedId === loop.id;
          const isPreview = previewCompiledId === loop.id;
          const bp = draftBlueprints[loop.id] ?? loop.blueprint;
          const repoVal = draftRepos[loop.id] ?? loop.targetRepo;
          const provVal = draftProviders[loop.id] ?? loop.provider;
          const wsVal = draftWorkspaces[loop.id] ?? loop.workspaceMode;
          const focusVal = focusMap[loop.id] ?? '';
          const repoBase = repoVal.replace(/\/+$/, '').split('/').pop() || repoVal;
          const presets =
            bp.focusPresets && bp.focusPresets.length > 0
              ? bp.focusPresets
              : [{ label: 'Full Default Cycle', focusText: '' }];
          const compiledPreview = compileRsiBlueprint(
            { title: loop.title, targetRepo: repoVal },
            bp,
            focusVal || undefined
          );

          return (
            <div
              className="card"
              key={loop.id}
              style={{
                border: '1px solid rgba(124, 92, 255, 0.38)',
                background:
                  'linear-gradient(145deg, rgba(124, 92, 255, 0.08), rgba(21, 25, 35, 0.97) 52%)',
              }}
            >
              <div className="card-top" style={{ alignItems: 'flex-start', gap: 12 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="card-title" style={{ fontSize: 14.5 }}>
                      🧬 {loop.title}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        padding: '2px 8px',
                        borderRadius: 999,
                        background: 'rgba(25, 195, 125, 0.14)',
                        border: '1px solid rgba(25, 195, 125, 0.35)',
                        color: '#6ee7b7',
                      }}
                    >
                      {loop.tag}
                    </span>
                  </div>
                  <p className="card-desc" style={{ marginTop: 5, marginBottom: 8 }}>
                    {bp.objective || loop.description}
                  </p>

                  {/* Universal 6-Pillar Summary Strip */}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                    {BLUEPRINT_FIELDS.map((f) => (
                      <span
                        key={f.key}
                        className="tool-chip"
                        style={{ marginTop: 0, fontSize: 10.5, cursor: 'pointer' }}
                        onClick={() => setExpandedId(isOpen ? null : loop.id)}
                        title={bp[f.key]}
                      >
                        {f.icon} {f.label.replace(/^\d+\.\s*(Phase \d+\s*—\s*)?/, '')}
                      </span>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <Picker
                    value={provVal}
                    onChange={(next) =>
                      setDraftProviders((p) => ({ ...p, [loop.id]: next as ProviderId }))
                    }
                    label="Agent"
                    options={agentOptions}
                  />
                  <Picker
                    value={wsVal}
                    onChange={(next) =>
                      setDraftWorkspaces((p) => ({
                        ...p,
                        [loop.id]: next as WorkspaceMode,
                      }))
                    }
                    label="Workspace"
                    options={workspaceOptions}
                  />
                </div>
              </div>

              {/* On-Demand Focus / Window Steer + 1-Click Run */}
              <div
                style={{
                  background: 'var(--bg-base)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '9px 11px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    marginBottom: 7,
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
                    Optional Cycle Focus / Window Override:
                  </span>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    {presets.map((pr, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={`filter-chip ${focusVal === pr.focusText ? 'active' : ''}`}
                        style={{ fontSize: 10.5, padding: '1px 7px' }}
                        onClick={() => setFocusMap((p) => ({ ...p, [loop.id]: pr.focusText }))}
                      >
                        {pr.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Input
                    style={{ flex: 1, fontSize: 12.5, padding: '7px 10px' }}
                    value={focusVal}
                    onChange={(e) => setFocusMap((p) => ({ ...p, [loop.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handleRun(loop);
                      }
                    }}
                    placeholder="Leave blank for default harvest window, or specify a UTC range / failure cohort / check ID…"
                  />
                  <Button
                    type="button"
                    variant="default"
                    disabled={runningId !== null}
                    onClick={() => void handleRun(loop)}
                    style={{ flexShrink: 0 }}
                  >
                    {runningId === loop.id ? '🧬 Launching…' : '⚡ Run RSI Cycle'}
                  </Button>
                </div>
              </div>

              {/* Structured 6-Pillar Blueprint Editor / Compiled Preview */}
              {isOpen && (
                <div
                  style={{
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      marginBottom: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        className={`filter-chip ${!isPreview ? 'active' : ''}`}
                        onClick={() => setPreviewCompiledId(null)}
                      >
                        🧩 Structured 6-Pillar Spec
                      </button>
                      <button
                        type="button"
                        className={`filter-chip ${isPreview ? 'active' : ''}`}
                        onClick={() => setPreviewCompiledId(loop.id)}
                      >
                        👁️ Compiled Prompt Preview
                      </button>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <Button
                        type="button"
                        variant="outline" size="sm"
                        onClick={() => {
                          void navigator.clipboard?.writeText(compiledPreview);
                          onToast('Copied compiled RSI prompt to clipboard');
                        }}
                      >
                        📋 Copy Compiled Prompt
                      </Button>
                      <Button
                        type="button"
                        variant="default" size="sm"
                        onClick={async () => {
                          await api.saveRsiLoop({
                            id: loop.id,
                            title: loop.title,
                            tag: loop.tag,
                            description: bp.objective.slice(0, 160),
                            provider: provVal,
                            targetRepo: repoVal,
                            workspaceMode: wsVal,
                            blueprint: bp,
                          });
                          await onRefresh();
                          onToast('Saved structured RSI Blueprint!');
                        }}
                      >
                        💾 Save Blueprint
                      </Button>
                    </div>
                  </div>

                  <div className="form-group" style={{ marginTop: 0, marginBottom: 8 }}>
                    <label>Target Repository Path</label>
                    <Input
                      className="mono"
                      style={{ width: '100%', fontSize: 11.5 }}
                      value={repoVal}
                      onChange={(e) => setDraftRepos((p) => ({ ...p, [loop.id]: e.target.value }))}
                    />
                  </div>

                  {isPreview ? (
                    <pre
                      className="mono"
                      style={{
                        background: '#0b0e15',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: '10px 12px',
                        fontSize: 11.5,
                        lineHeight: 1.5,
                        whiteSpace: 'pre-wrap',
                        maxHeight: 340,
                        overflowY: 'auto',
                        color: '#dce4f5',
                      }}
                    >
                      {compiledPreview}
                    </pre>
                  ) : (
                    <BlueprintFieldsEditor
                      blueprint={bp}
                      onChange={(nextBp) =>
                        setDraftBlueprints((prev) => ({ ...prev, [loop.id]: nextBp }))
                      }
                    />
                  )}
                </div>
              )}

              {/* Card Footer */}
              <div className="card-meta" style={{ marginTop: 10 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span className="mono">📂 {repoBase}</span>
                  <span>
                    Runs: <strong>{loop.runCount || 0}x</strong>
                  </span>
                  {loop.lastRunAt && <span>🕒 Last run {formatRelativeAndDate(loop.lastRunAt)}</span>}
                </span>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    onClick={() => setExpandedId(isOpen ? null : loop.id)}
                  >
                    {isOpen ? '▲ Hide Blueprint' : '🧩 Edit 6-Pillar Blueprint'}
                  </Button>
                  {loop.lastSessionId && (
                    <Button
                      type="button"
                      variant="outline" size="sm"
                      style={{ color: '#c4b5fd', borderColor: 'rgba(124, 92, 255, 0.45)' }}
                      onClick={() => onOpenSession(loop.lastSessionId!)}
                    >
                      📜 Open Latest RSI Session →
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline" size="sm"
                    title="Remove this RSI loop"
                    onClick={async () => {
                      await api.deleteRsiLoop(loop.id);
                      await onRefresh();
                      onToast(`Removed "${loop.title}"`);
                    }}
                  >
                    🗑️
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
