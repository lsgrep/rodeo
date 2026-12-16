import type { Playbook, ServerWsMessage } from '@rodeo/protocol';
import type { RodeoDb } from '../db/database.js';
import type { SwarmOrchestrator } from '../orchestrator/swarmOrchestrator.js';
import { ensureWorkspacesTrusted } from '../adapters/agentBootstrap.js';

export class PlaybookScheduler {
  private timer?: NodeJS.Timeout;
  private lastFiredMinute = new Map<string, string>();

  constructor(
    private db: RodeoDb,
    private orchestrator: SwarmOrchestrator,
    private broadcast: (msg: ServerWsMessage) => void
  ) {}

  public start() {
    this.timer = setInterval(() => {
      this.tick();
    }, 30_000);
  }

  public stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private tick() {
    const now = new Date();
    const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;

    for (const pb of this.db.listPlaybooks()) {
      if (!pb.cronSchedule || pb.cronSchedule === 'off') continue;
      if (this.lastFiredMinute.get(pb.id) === minuteKey) continue;

      if (this.shouldFire(pb, now)) {
        this.lastFiredMinute.set(pb.id, minuteKey);
        const repo = pb.defaultRepoPath || this.db.defaultRepoPath;
        ensureWorkspacesTrusted([repo]);
        this.broadcast({
          type: 'toast',
          message: `⏱ Scheduled Playbook firing unattended: "${pb.title}"`,
          level: 'info',
        });
        void this.orchestrator.invokePlaybook(pb, repo);
      }
    }
  }

  private shouldFire(pb: Playbook, now: Date): boolean {
    const sched = pb.cronSchedule;
    const min = now.getMinutes();
    const hr = now.getHours();
    const day = now.getDay(); // 0=Sun, 1=Mon...

    if (sched === 'every-30m') return min === 0 || min === 30;
    if (sched === 'hourly') return min === 0;
    if (sched === 'every-4h') return min === 0 && hr % 4 === 0;
    if (sched === 'daily-09:00') return hr === 9 && min === 0;
    if (sched === 'weekdays-09:00') return day >= 1 && day <= 5 && hr === 9 && min === 0;
    if (sched === 'weekly-mon-09:00') return day === 1 && hr === 9 && min === 0;
    return false;
  }
}
