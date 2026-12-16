import { Button } from './ui/button';
import { Picker } from './Controls';
import { useState } from 'react';
import type { AutonomyMode, ProviderId, Swarm, SwarmEscalation } from '@rodeo/protocol';
import { wsHub } from '../api';
import { PtyTerminal } from './PtyTerminal';

export type SwarmSlotId = 'master' | `member:${number}` | 'zsh';

interface SwarmSlotDescriptor {
  slotId: SwarmSlotId;
  ptyBaseKey: string;
  title: string;
  provider: ProviderId | 'zsh';
  nativeSessionId?: string;
  status: string;
  cwd: string;
  isMaster?: boolean;
}

interface SwarmTuiInspectorProps {
  swarm: Swarm;
  selectedSlot: SwarmSlotId;
  onSelectSlot: (slot: SwarmSlotId) => void;
  gridMode: boolean;
  onToggleGridMode: (grid: boolean) => void;
  autonomyMode: AutonomyMode;
  onChangeAutonomy: (m: AutonomyMode) => void;
  openEscalations: SwarmEscalation[];
  onResolveAuthEscalation: (escId: string) => void;
  pendingCommand?: string;
  onClearPendingCommand?: () => void;
}

function badgeClass(provider: ProviderId | 'zsh'): string {
  if (provider === 'claude') return 'p-badge p-claude';
  if (provider === 'codex') return 'p-badge p-codex';
  if (provider === 'agy') return 'p-badge p-agy';
  return 'p-badge';
}

export function SwarmTuiInspector({
  swarm,
  selectedSlot,
  onSelectSlot,
  gridMode,
  onToggleGridMode,
  autonomyMode,
  onChangeAutonomy,
  openEscalations,
  onResolveAuthEscalation,
  pendingCommand,
  onClearPendingCommand,
}: SwarmTuiInspectorProps) {
  const [epochs, setEpochs] = useState<Record<string, number>>({});
  const [forcedInteractive, setForcedInteractive] = useState<Record<string, boolean>>({});

  const masterProvider: ProviderId = swarm.masterProvider || 'agy';

  const slots: SwarmSlotDescriptor[] = [
    {
      slotId: 'master',
      ptyBaseKey: `${swarm.id}:master`,
      title: 'Rodeo',
      provider: masterProvider,
      nativeSessionId: swarm.masterSessionId,
      status: swarm.masterStatus || 'idle',
      cwd: swarm.worktreePath,
      isMaster: true,
    },
    ...swarm.members.map((m, idx) => ({
      slotId: `member:${idx}` as SwarmSlotId,
      ptyBaseKey: `${swarm.id}:member:${idx}`,
      title: m.role,
      provider: m.provider,
      nativeSessionId: m.nativeSessionId,
      status: m.status,
      cwd: m.worktreePath || swarm.worktreePath,
    })),
    {
      slotId: 'zsh',
      ptyBaseKey: `${swarm.id}:zsh`,
      title: '$_ Worktree Shell (zsh)',
      provider: 'zsh',
      status: 'ready',
      cwd: swarm.worktreePath,
    },
  ];

  const activeSlot = slots.find((s) => s.slotId === selectedSlot) || slots[0];

  const respawnSlot = (slot: SwarmSlotDescriptor, interactive = false) => {
    wsHub.send({ type: 'pty.kill', ptyKey: slot.ptyBaseKey });
    if (interactive) {
      setForcedInteractive((prev) => ({ ...prev, [slot.slotId]: true }));
    }
    setEpochs((prev) => ({ ...prev, [slot.slotId]: (prev[slot.slotId] || 0) + 1 }));
  };

  // Slots displayed in Multi-TUI Grid: Supervisor + all Workers!
  const gridSlots = slots.filter((s) => s.slotId !== 'zsh');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 }}>
      {/* Top Control & Auth Helper Bar */}
      <div
        className="card"
        style={{
          padding: '8px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          background: 'var(--bg-panel)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {/* Slot Selector Tabs */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {slots.map((s) => {
              const isSelected = !gridMode && s.slotId === activeSlot.slotId;
              return (
                <button
                  key={s.slotId}
                  onClick={() => {
                    onToggleGridMode(false);
                    onSelectSlot(s.slotId);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '5px 10px',
                    borderRadius: 6,
                    fontSize: 11.5,
                    fontWeight: isSelected ? 700 : 500,
                    background: isSelected ? 'var(--accent-bg)' : 'var(--bg-card)',
                    border: isSelected
                      ? '1px solid var(--accent)'
                      : '1px solid var(--border)',
                    color: isSelected ? '#e0d6ff' : 'var(--text-primary)',
                  }}
                >
                  <span className={badgeClass(s.provider)} style={{ padding: '1px 5px', fontSize: 10 }}>
                    {s.provider.toUpperCase()}
                  </span>
                  <span>{s.title}</span>
                  {s.nativeSessionId && (
                    <span className="mono" style={{ fontSize: 10.5, color: '#b8a5ff' }}>
                      #{s.nativeSessionId.slice(0, 6)}
                    </span>
                  )}
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background:
                        s.status === 'running'
                          ? 'var(--warn)'
                          : s.status === 'awaiting_approval'
                            ? 'var(--danger)'
                            : 'var(--success)',
                    }}
                  />
                </button>
              );
            })}
          </div>

          {/* Grid vs Single Toggle + Autonomy */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Button
              size="sm" variant={gridMode ? 'default' : 'outline'}
              onClick={() => onToggleGridMode(!gridMode)}
              title="Watch Rodeo and all worker terminals side by side"
            >
              {gridMode ? '□ Single Focused TUI' : `⊞ All Swarm TUIs Grid (${gridSlots.length})`}
            </Button>

            <Picker
              value={autonomyMode}
              onChange={(next) => onChangeAutonomy(next as AutonomyMode)}
              label="Autonomy"
              className="compact-select"
              options={[
                { value: 'autonomous', label: 'Automatic' },
                { value: 'supervised', label: 'Standard prompts' },
              ]}
            />
          </div>
        </div>

        {/* Quick Auth Helper Row */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            paddingTop: 6,
            borderTop: '1px solid var(--border-subtle)',
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--warn)', fontWeight: 600 }}>🔑 Quick Auth Shell:</span>
            {[
              ['gcloud Reauth', 'gcloud auth login && gcloud auth application-default login'],
              ['Databricks Login', 'databricks auth login'],
              ['GitHub gh', 'gh auth login'],
              ['GitLab glab', 'glab auth login'],
            ].map(([lbl, cmd]) => (
              <Button
                key={lbl}
                variant="outline" size="sm"
                style={{ padding: '2px 7px', fontSize: 10.5 }}
                onClick={() => {
                  onToggleGridMode(false);
                  onSelectSlot('zsh');
                  wsHub.send({ type: 'pty.input', ptyKey: `${swarm.id}:zsh`, data: `${cmd}\n` });
                }}
              >
                {lbl}
              </Button>
            ))}
          </div>

          {openEscalations.map((esc) => (
            <Button
              key={esc.id}
              variant="success" size="sm"
              onClick={() => onResolveAuthEscalation(esc.id)}
            >
              ✓ Auth Done — Resume Swarm
            </Button>
          ))}
        </div>
      </div>

      {/* GRID VIEW: SUPERVISOR + ALL WORKER TUIs SIDE BY SIDE */}
      {gridMode ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))',
            gap: 10,
            flex: 1,
            overflowY: 'auto',
          }}
        >
          {gridSlots.map((slot) => {
            const ep = epochs[slot.slotId] || 0;
            return (
              <div
                key={`${slot.slotId}:${ep}`}
                className="terminal-window"
                style={{
                  minHeight: 280,
                  borderColor: slot.isMaster ? 'rgba(124, 92, 255, 0.5)' : '#22293a',
                }}
              >
                <div className="terminal-topbar">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    <span className={badgeClass(slot.provider)}>
                      {slot.provider.toUpperCase()}
                    </span>
                    <strong style={{ color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {slot.title}
                    </strong>
                    <span className="mono" style={{ fontSize: 10.5, color: '#b8a5ff' }}>
                      {slot.nativeSessionId ? `#${slot.nativeSessionId.slice(0, 8)}` : '(fresh)'}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        color: slot.status === 'running' ? 'var(--warn)' : 'var(--success)',
                      }}
                    >
                      ● {slot.status}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                    {slot.status === 'running' && (
                      <Button
                        variant="outline" size="sm"
                        style={{ padding: '1px 6px', fontSize: 10.5 }}
                        onClick={() => respawnSlot(slot, true)}
                        title="Stop headless turn and take manual interactive TUI control"
                      >
                        ⌨️ Take Control
                      </Button>
                    )}
                    <Button
                      variant="outline" size="sm"
                      style={{ padding: '1px 6px', fontSize: 10.5 }}
                      onClick={() => respawnSlot(slot, false)}
                    >
                      ↻
                    </Button>
                    <Button
                      variant="outline" size="sm"
                      style={{ padding: '1px 6px', fontSize: 10.5 }}
                      onClick={() => {
                        onSelectSlot(slot.slotId);
                        onToggleGridMode(false);
                      }}
                    >
                      ⤢ Focus
                    </Button>
                  </div>
                </div>
                <PtyTerminal
                  ptyKey={slot.ptyBaseKey}
                  provider={slot.provider}
                  cwd={slot.cwd}
                  nativeSessionId={slot.nativeSessionId}
                  autonomyMode={autonomyMode}
                  forceInteractive={Boolean(forcedInteractive[slot.slotId])}
                  minHeight={240}
                />
              </div>
            );
          })}
        </div>
      ) : (
        /* SINGLE FOCUSED TUI VIEW */
        <div
          key={`${activeSlot.slotId}:${epochs[activeSlot.slotId] || 0}`}
          className="terminal-window"
          style={{ flex: 1 }}
        >
          <div className="terminal-topbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span className={badgeClass(activeSlot.provider)}>
                {activeSlot.provider.toUpperCase()}
              </span>
              <strong style={{ color: 'var(--text-primary)' }}>{activeSlot.title}</strong>
              <span className="mono" style={{ color: '#b8a5ff', fontSize: 11 }}>
                {activeSlot.provider === 'zsh'
                  ? 'Interactive Shell'
                  : activeSlot.nativeSessionId
                    ? `--resume ${activeSlot.nativeSessionId}`
                    : '(New / Pending First Turn Session)'}
              </span>
              <span className="mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                in {activeSlot.cwd}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {activeSlot.status === 'running' && (
                <Button
                  variant="default" size="sm"
                  onClick={() => respawnSlot(activeSlot, true)}
                >
                  ⌨️ Take Interactive TUI Control
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={() => respawnSlot(activeSlot, false)}>
                ↻ Respawn PTY
              </Button>
            </div>
          </div>

          <PtyTerminal
            ptyKey={activeSlot.ptyBaseKey}
            provider={activeSlot.provider}
            cwd={activeSlot.cwd}
            nativeSessionId={activeSlot.nativeSessionId}
            autonomyMode={autonomyMode}
            forceInteractive={Boolean(forcedInteractive[activeSlot.slotId])}
            initialCommand={activeSlot.slotId === 'zsh' ? pendingCommand : undefined}
            onInitialCommandSent={onClearPendingCommand}
          />
        </div>
      )}
    </div>
  );
}
