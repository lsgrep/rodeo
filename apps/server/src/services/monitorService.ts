import { exec } from 'node:child_process';
import fs from 'node:fs';
import type { ActiveMonitor, ServerWsMessage, SoloSession } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { SwarmOrchestrator } from '../orchestrator/swarmOrchestrator.js';

export class MonitorService {
  private interval?: NodeJS.Timeout;

  constructor(
    private db: RodeoDb,
    private orchestrator: SwarmOrchestrator,
    private broadcast: (msg: ServerWsMessage) => void
  ) {}

  public startLoop() {
    // Poll armed monitors every 5 minutes
    this.interval = setInterval(() => {
      for (const m of this.db.listMonitors()) {
        if (m.enabled) {
          void this.evaluateMonitor(m.id, false);
        }
      }
    }, 5 * 60_000);
  }

  public stopLoop() {
    if (this.interval) clearInterval(this.interval);
  }

  public toggleMonitor(id: string): ActiveMonitor {
    const m = this.db.getMonitor(id);
    if (!m) throw new Error('Monitor not found');
    const updated: ActiveMonitor = {
      ...m,
      enabled: !m.enabled,
      lastStatus: !m.enabled ? 'Armed & watching' : 'Paused',
    };
    this.db.upsertMonitor(updated);
    this.broadcast({ type: 'state.updated' });
    return updated;
  }

  public async evaluateMonitor(
    id: string,
    forceDispatch = true
  ): Promise<{ triggered: boolean; session?: SoloSession; output: string }> {
    const m = this.db.getMonitor(id);
    if (!m) throw new Error('Monitor not found');

    const cwd = fs.existsSync(m.targetRepo) ? m.targetRepo : this.db.defaultRepoPath;
    const cmd = m.checkCommand || 'git status --short';

    const checkResult = await new Promise<{ code: number; output: string }>((resolve) => {
      exec(cmd, { cwd, timeout: 30_000 }, (err, stdout, stderr) => {
        const combined = `${stdout}\n${stderr}`.trim();
        resolve({
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          output: combined.slice(0, 3000),
        });
      });
    });

    const now = new Date().toISOString();
    const shouldDispatch =
      forceDispatch ||
      (m.triggerType === 'command' && checkResult.code !== 0) ||
      (m.triggerType === 'git_status' && checkResult.output.length > 0);

    if (!shouldDispatch) {
      this.db.upsertMonitor({
        ...m,
        lastCheckedAt: now,
        lastStatus: `Healthy (${new Date().toLocaleTimeString()})`,
      });
      this.broadcast({ type: 'state.updated' });
      return { triggered: false, output: checkResult.output };
    }

    const renderedPrompt = m.promptTemplate.replace(
      '{{OUTPUT}}',
      checkResult.output || '(Triggered manually with empty command output — inspect workspace state)'
    );

    const session = await this.orchestrator.dispatchSolo({
      provider: m.dispatchProvider,
      title: `Watchdog: ${m.title}`,
      prompt: renderedPrompt,
      repoPath: cwd,
      origin: 'watchdog',
      useWorktree: true,
    });

    this.db.upsertMonitor({
      ...m,
      lastCheckedAt: now,
      lastStatus: `Triggered → ${session.branchName || session.id}`,
      triggerCount: m.triggerCount + 1,
    });
    this.broadcast({ type: 'state.updated' });
    this.broadcast({
      type: 'toast',
      message: `Watchdog "${m.title}" dispatched ${m.dispatchLabel}!`,
      level: 'warn',
    });

    return { triggered: true, session, output: checkResult.output };
  }
}
