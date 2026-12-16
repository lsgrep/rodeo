import { Textarea } from './ui/textarea';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Picker, agentOptions, workspaceOptions } from './Controls';
import { useMemo, useState } from 'react';
import type {
  Playbook,
  ProviderId,
  TaskCategory,
  TaskClarificationChoice,
  TaskMasterRoutePlan,
  WorkspaceMode,
} from '@rodeo/protocol';
import { api } from '../api';

interface TaskMasterBoxProps {
  playbooks: Playbook[];
  defaultRepoPath: string;
  variant?: 'hero' | 'modal';
  onLaunched: (targetKind: 'swarm' | 'solo', targetId: string, summaryToast: string) => void;
  onOpenExistingSession?: (sessionId: string) => void;
  onClose?: () => void;
}

const CATEGORY_META: Record<TaskCategory, { icon: string; label: string; color: string }> = {
  code_review: { icon: '🔍', label: 'Code / MR Review', color: '#5b8def' },
  fraud_or_ato_hunt: { icon: '🕵️', label: 'Fraud / ATO Hunt', color: '#f5a524' },
  incident_or_debug: { icon: '🚨', label: 'Incident / Triage', color: '#f31260' },
  feature_or_bugfix: { icon: '🛠️', label: 'Feature / Bugfix', color: '#19c37d' },
  oncall_or_ops: { icon: '📟', label: 'Oncall / Estate Ops', color: '#b8a5ff' },
  doc_or_proposal: { icon: '📝', label: 'Spec / Proposal', color: '#e07a5f' },
  quick_question: { icon: '⚡', label: 'Quick Investigation', color: '#9aa5bc' },
};

function detectInstantClientSignals(text: string): string[] {
  const chips: string[] = [];
  const glMr = text.match(/https?:\/\/[^\s/]+\/([^\s]+?)\/-\/merge_requests\/(\d+)/i);
  if (glMr) {
    const slug = glMr[1].split('/').pop() || glMr[1];
    chips.push(`🔗 GitLab MR !${glMr[2]} (${slug})`);
  }
  const ghPr = text.match(/https?:\/\/github\.com\/[^/\s]+\/([^/\s]+)\/pull\/(\d+)/i);
  if (ghPr) {
    chips.push(`🔗 GitHub PR #${ghPr[2]} (${ghPr[1]})`);
  }
  const jiras = Array.from(new Set(Array.from(text.matchAll(/\b([A-Z]{2,6}-\d{2,6})\b/g)).map((m) => m[1].toUpperCase())));
  for (const k of jiras.slice(0, 3)) {
    chips.push(`🎫 ${k}`);
  }
  if (/\b(#risk|#mlp|slack|thread|from\s+#|hey\s+team)\b/i.test(text)) {
    chips.push('💬 Slack Context');
  }
  if (/\b(exception|traceback|error:|timeout|oom|failed|lag)\b/i.test(text)) {
    chips.push('🚨 Error / Incident Signal');
  }
  return chips;
}

function repoBasename(p: string): string {
  if (!p) return 'repo';
  const parts = p.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || p;
}

export function TaskMasterBox({
  playbooks,
  defaultRepoPath,
  variant = 'hero',
  onLaunched,
  onOpenExistingSession,
  onClose,
}: TaskMasterBoxProps) {
  const [rawInput, setRawInput] = useState('');
  const [preferredProvider, setPreferredProvider] = useState<ProviderId>(() => {
    const saved = window.localStorage.getItem('rodeo.preferredProvider');
    return saved === 'claude' || saved === 'agy' || saved === 'codex' ? saved : 'claude';
  });
  const [busyMode, setBusyMode] = useState<'none' | 'dispatch' | 'preview' | 'launching'>('none');
  const [plan, setPlan] = useState<TaskMasterRoutePlan | null>(null);
  const [showTweak, setShowTweak] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const liveSignals = useMemo(() => detectInstantClientSignals(rawInput), [rawInput]);

  const describePlanTarget = (p: TaskMasterRoutePlan) => {
    if (p.executionKind === 'playbook') {
      const pb = playbooks.find((x) => x.id === p.playbookId);
      return `Playbook: ${pb?.title || p.playbookId}`;
    }
    if (p.executionKind === 'swarm') {
      return '3-Agent Supervised Swarm';
    }
    if (p.executionKind === 'continue_session') {
      return `Continue Session (${p.continueSessionId?.slice(0, 8)})`;
    }
    return `Solo ${(p.soloProvider || 'claude').toUpperCase()}`;
  };

  const handleIntake = async (autoDispatch: boolean, overrideInput?: string) => {
    const text = (overrideInput ?? rawInput).trim();
    if (!text || busyMode !== 'none') return;
    setErrorMsg('');
    setBusyMode(autoDispatch ? 'dispatch' : 'preview');
    try {
      const res = await api.taskMasterIntake(text, autoDispatch, preferredProvider);
      if (res.dispatched && res.targetId && res.targetKind) {
        const summary = `🧠 Task Master → ${describePlanTarget(res.plan)} in ${repoBasename(res.plan.targetRepoPath)}`;
        setRawInput('');
        setPlan(null);
        setShowTweak(false);
        onLaunched(res.targetKind, res.targetId, summary);
      } else {
        setPlan(res.plan);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Task Master routing failed');
    } finally {
      setBusyMode('none');
    }
  };

  const handleExecuteCurrentPlan = async (overridePlan?: TaskMasterRoutePlan) => {
    const targetPlan = overridePlan || plan;
    if (!targetPlan || busyMode !== 'none') return;
    setErrorMsg('');
    setBusyMode('launching');
    try {
      const launched = await api.taskMasterExecutePlan({
        ...targetPlan,
        confidence: 'high',
      });
      const summary = `🧠 Task Master → ${describePlanTarget(targetPlan)} in ${repoBasename(targetPlan.targetRepoPath)}`;
      setRawInput('');
      setPlan(null);
      setShowTweak(false);
      onLaunched(launched.targetKind, launched.targetId, summary);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to launch routed plan');
    } finally {
      setBusyMode('none');
    }
  };

  const handleClarificationChoice = async (choice: TaskClarificationChoice) => {
    if (!plan) return;
    const updatedPlan: TaskMasterRoutePlan = {
      ...plan,
      confidence: 'high',
      targetRepoPath: choice.repoPath || plan.targetRepoPath || defaultRepoPath,
      synthesizedObjective: `${plan.synthesizedObjective}\n\nClarified Intent: ${choice.hint}`,
    };
    await handleExecuteCurrentPlan(updatedPlan);
  };

  const catMeta = plan ? CATEGORY_META[plan.category] || CATEGORY_META.quick_question : null;

  return (
    <div
      style={{
        background:
          variant === 'hero'
            ? 'linear-gradient(145deg, rgba(124, 92, 255, 0.11), rgba(21, 25, 35, 0.96) 55%)'
            : 'transparent',
        border: variant === 'hero' ? '1px solid rgba(124, 92, 255, 0.38)' : 'none',
        borderRadius: variant === 'hero' ? 12 : 0,
        padding: variant === 'hero' ? '14px 16px' : 0,
        marginBottom: variant === 'hero' ? 18 : 0,
        boxShadow: variant === 'hero' ? '0 8px 28px rgba(0, 0, 0, 0.26)' : 'none',
      }}
    >
      {/* Header Row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          marginBottom: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '3px 9px',
              borderRadius: 999,
              background: 'rgba(124, 92, 255, 0.2)',
              border: '1px solid rgba(124, 92, 255, 0.45)',
              color: '#d5caff',
              fontWeight: 700,
              fontSize: 11.5,
            }}
          >
            🧠 Task Master
          </span>
          <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            Paste any vague Slack message, GitLab MR URL, Jira key, or rough request — auto-categorized & routed.
          </span>
        </div>
      </div>

      {/* Universal Omnibox Textarea */}
      <div style={{ position: 'relative' }}>
        <Textarea
          autoFocus={variant === 'modal'}
          rows={variant === 'modal' ? 4 : 3}
          value={rawInput}
          onChange={(e) => {
            setRawInput(e.target.value);
            if (plan && !e.target.value.trim()) setPlan(null);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleIntake(true);
            }
          }}
          placeholder="Drop anything here: a Slack thread, GitHub PR / GitLab MR URL, ticket ID, error log, or one-liner… (⌘+Enter to Smart Route & Launch)"
          style={{
            width: '100%',
            resize: 'vertical',
            fontSize: 13,
            lineHeight: 1.45,
            padding: '10px 12px',
            background: 'var(--bg-base)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            color: 'var(--text-primary)',
          }}
        />
      </div>

      {/* Instant Signal Detection + Action Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          marginTop: 9,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minHeight: 22 }}>
          {liveSignals.length > 0 ? (
            liveSignals.map((sig, idx) => (
              <span
                key={idx}
                className="mono"
                style={{
                  fontSize: 10.5,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(25, 195, 125, 0.13)',
                  border: '1px solid rgba(25, 195, 125, 0.35)',
                  color: '#6ee7b7',
                }}
              >
                {sig}
              </span>
            ))
          ) : (
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Judges task weight automatically: spawns 1 fast agent for MR reviews / ATO hunts / scoped fixes; reserves Swarms for heavy multi-stage campaigns.
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Primary Agent:</span>
            <Picker
              value={preferredProvider}
              onChange={(next) => {
                const p = next as ProviderId;
                setPreferredProvider(p);
                window.localStorage.setItem('rodeo.preferredProvider', p);
                if (plan && plan.executionKind === 'solo') {
                  setPlan({ ...plan, soloProvider: p });
                }
              }}
              title="Default agent for Solo tasks (Claude Code uses local ~/.claude/skills & MCP)"
              label="Default agent"
              className="compact-select"
              options={agentOptions}
            />
          </div>
          {variant === 'modal' && onClose && (
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={!rawInput.trim() || busyMode !== 'none'}
            onClick={() => void handleIntake(false)}
            title="Let Task Master analyze & show the proposed route before launching"
          >
            {busyMode === 'preview' ? '🧠 Analyzing…' : '🔍 Preview Route'}
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={!rawInput.trim() || busyMode !== 'none'}
            onClick={() => void handleIntake(true)}
          >
            {busyMode === 'dispatch'
              ? '🧠 Routing & Launching…'
              : '⚡ Smart Route & Launch'}
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div
          style={{
            marginTop: 10,
            padding: '8px 10px',
            borderRadius: 6,
            background: 'rgba(243, 18, 96, 0.12)',
            border: '1px solid rgba(243, 18, 96, 0.35)',
            color: '#ff80ab',
            fontSize: 12,
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* Proposed Route / Clarification Card */}
      {plan && catMeta && (
        <div
          style={{
            marginTop: 12,
            padding: '12px 14px',
            borderRadius: 9,
            background: 'var(--bg-panel)',
            border:
              plan.confidence === 'needs_clarification'
                ? '1px solid rgba(245, 165, 36, 0.55)'
                : '1px solid rgba(124, 92, 255, 0.45)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.06)',
                  border: `1px solid ${catMeta.color}`,
                  color: catMeta.color,
                }}
              >
                {catMeta.icon} {catMeta.label}
              </span>

              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background:
                    plan.weight === 'heavy'
                      ? 'rgba(245, 165, 36, 0.14)'
                      : 'rgba(25, 195, 125, 0.14)',
                  border:
                    plan.weight === 'heavy'
                      ? '1px solid rgba(245, 165, 36, 0.4)'
                      : '1px solid rgba(25, 195, 125, 0.35)',
                  color: plan.weight === 'heavy' ? '#ffd384' : '#6ee7b7',
                }}
              >
                {plan.weight === 'heavy'
                  ? '🏋️ Heavy • Multi-Agent'
                  : plan.weight === 'light'
                    ? '🪶 Light • 1 Agent'
                    : '⚡ Standard • 1 Agent'}
              </span>

              <span className="s-pill s-running" style={{ fontSize: 11 }}>
                {describePlanTarget(plan)}
              </span>

              <span className="mono" style={{ fontSize: 11, color: '#b8a5ff' }}>
                📂 {repoBasename(plan.targetRepoPath)} ({plan.workspaceMode})
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {plan.executionKind === 'solo' ? (
                <Button
                  type="button"
                  variant="outline" size="sm"
                  onClick={() =>
                    setPlan({
                      ...plan,
                      weight: 'heavy',
                      executionKind:
                        plan.category === 'code_review'
                          ? 'playbook'
                          : plan.category === 'fraud_or_ato_hunt'
                            ? 'playbook'
                            : 'swarm',
                      playbookId:
                        plan.category === 'code_review'
                          ? 'pb-mlp-cross-review-mr'
                          : plan.category === 'fraud_or_ato_hunt'
                            ? 'pb-mlp-ato-ops-handoff'
                            : undefined,
                    })
                  }
                  title="Override judgment and run a full 3-agent Swarm / Playbook"
                >
                  🐝 Escalate to Swarm
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline" size="sm"
                  onClick={() =>
                    setPlan({
                      ...plan,
                      weight: 'standard',
                      executionKind: 'solo',
                      soloProvider: preferredProvider,
                      playbookId: undefined,
                    })
                  }
                  title="Override judgment and spawn 1 fast Solo agent instead of a Swarm"
                >
                  ⚡ Use 1 Agent Instead
                </Button>
              )}
              <Button
                type="button"
                variant="outline" size="sm"
                onClick={() => setShowTweak((v) => !v)}
              >
                {showTweak ? 'Hide Tweaks' : '⚙️ Tweak Route'}
              </Button>
              <Button
                type="button"
                variant="outline" size="sm"
                onClick={() => setPlan(null)}
              >
                ✕
              </Button>
            </div>
          </div>

          <div style={{ fontWeight: 700, fontSize: 13.5, marginTop: 8 }}>{plan.title}</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
            <strong>Why this route:</strong> {plan.reasoning}
          </div>

          {/* Clarification Question + 1-Click Choices */}
          {(plan.confidence === 'needs_clarification' ||
            (plan.clarificationChoices && plan.clarificationChoices.length > 0)) && (
            <div
              style={{
                marginTop: 10,
                padding: '9px 11px',
                borderRadius: 7,
                background: 'rgba(245, 165, 36, 0.09)',
                border: '1px solid rgba(245, 165, 36, 0.38)',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: '#ffd384', marginBottom: 7 }}>
                🤔 {plan.clarificationQuestion || 'Quick check — pick the closest match to launch immediately:'}
              </div>
              <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                {(plan.clarificationChoices || []).map((c, idx) => (
                  <Button
                    key={`${c.label}-${idx}`}
                    type="button"
                    variant="default" size="sm"
                    disabled={busyMode !== 'none'}
                    onClick={() => void handleClarificationChoice(c)}
                    title={c.hint}
                  >
                    ⚡ {c.label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* Related Historical Sessions (1-Click Jump or Continue) */}
          {plan.relatedSessions && plan.relatedSessions.length > 0 && (
            <div style={{ marginTop: 9, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Related history:</span>
              {plan.relatedSessions.map((rs) => (
                <div
                  key={rs.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 7px',
                    borderRadius: 6,
                    background: 'var(--bg-card)',
                    border: '1px solid var(--border)',
                    fontSize: 11,
                  }}
                >
                  <span
                    style={{ cursor: onOpenExistingSession ? 'pointer' : 'default', color: 'var(--text-primary)' }}
                    onClick={() => onOpenExistingSession?.(rs.id)}
                    title="Open historical session in Studio"
                  >
                    {rs.title.slice(0, 42)}
                  </span>
                  <button
                    type="button"
                    className="filter-chip"
                    style={{ fontSize: 10, padding: '1px 5px' }}
                    onClick={() =>
                      void handleExecuteCurrentPlan({
                        ...plan,
                        executionKind: 'continue_session',
                        continueSessionId: rs.id,
                      })
                    }
                    title="Send this request as a follow-up turn inside that existing session"
                  >
                    ↩ Continue
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Optional Power-User Tweak Drawer (Collapsed by Default) */}
          {showTweak && (
            <div
              style={{
                marginTop: 10,
                paddingTop: 10,
                borderTop: '1px solid var(--border)',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1.4fr',
                gap: 8,
              }}
            >
              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 3 }}>
                  Execution Mode
                </label>
                <Picker
                  value={
                    plan.executionKind === 'playbook'
                      ? `pb:${plan.playbookId}`
                      : plan.executionKind === 'swarm'
                        ? 'swarm'
                        : `solo:${plan.soloProvider || 'claude'}`
                  }
                  onChange={(next) => {
                    const v = next;
                    if (v === 'swarm') {
                      setPlan({ ...plan, executionKind: 'swarm', playbookId: undefined });
                    } else if (v.startsWith('pb:')) {
                      const pbId = v.slice(3);
                      const pb = playbooks.find((x) => x.id === pbId);
                      setPlan({
                        ...plan,
                        executionKind: 'playbook',
                        playbookId: pbId,
                        targetRepoPath: pb?.defaultRepoPath || plan.targetRepoPath,
                      });
                    } else if (v.startsWith('solo:')) {
                      const prov = v.slice(5) as ProviderId;
                      setPlan({
                        ...plan,
                        executionKind: 'solo',
                        soloProvider: prov,
                        playbookId: undefined,
                      });
                    }
                  }}
                  label="Execution mode"
                  options={[
                    ...agentOptions.map((o) => ({
                      ...o,
                      value: 'solo:' + o.value,
                      group: 'Solo agent',
                    })),
                    { value: 'swarm', label: 'Supervised swarm', group: 'Multi-agent' },
                    ...playbooks.map((pb) => ({
                      value: 'pb:' + pb.id,
                      label: pb.title,
                      group: 'Playbooks',
                    })),
                  ]}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 3 }}>
                  Workspace
                </label>
                <Picker
                  value={plan.workspaceMode}
                  onChange={(next) => setPlan({ ...plan, workspaceMode: next as WorkspaceMode })}
                  label="Workspace"
                  options={workspaceOptions}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', marginBottom: 3 }}>
                  Target Repository Path
                </label>
                <Input
                  className="mono"
                  style={{ width: '100%', fontSize: 11.5 }}
                  value={plan.targetRepoPath}
                  onChange={(e) => setPlan({ ...plan, targetRepoPath: e.target.value })}
                />
              </div>
            </div>
          )}

          {/* Confirm & Launch Footer */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
            <Button
              type="button"
              variant="default" size="sm"
              disabled={busyMode !== 'none'}
              onClick={() => void handleExecuteCurrentPlan()}
            >
              {busyMode === 'launching' ? '🚀 Launching…' : '🚀 Launch This Route'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
