import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { isAcp, type LiveRunProgress, type Pipeline, type RunProvider, type SoloSession } from '@rodeo/protocol';
import type { RunStats } from '../orchestrator/sessionOrchestrator.js';
import { meshSockets } from '../runtime/access.js';
import type { CloudAccount } from './account.js';
import type { Mesh } from './mesh.js';
import { liveDetails, phaseOf, pipelineID, pipelineItem, type LiveItem } from './liveProgress.js';
import { runOperation, runTopic, shortTitle } from './runLabels.js';
import { FileStorage } from './fileStorage.js';

type RunEvent = 'approval' | 'finished' | 'failed';
type Session = Pick<SoloSession, 'id' | 'status' | 'isInternalSubrun'> & { provider?: RunProvider };
type Details = Partial<RunStats> & { provider?: RunProvider; review?: 'plan' | 'command' | 'browser' };
const soloID = /^solo-[a-f0-9]{8}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

// Only built-in agent labels can appear on the lock screen.
// Custom agent names can include private project or account details.
function agent(provider?: RunProvider) {
  if (provider === 'codex' || provider === 'claude' || provider === 'agy') return provider;
  if (isAcp(provider)) return 'acp';
}

// What a settled turn means to its owner. Phone alerts and the browser sound share this.
export function runEvent(solo: Session): RunEvent | undefined {
  if (solo.isInternalSubrun) return;
  switch (solo.status) {
    case 'ready':
    case 'completed': return 'finished';
    case 'error': return 'failed';
    case 'awaiting_approval': return 'approval';
  }
}

// The phone registers its token directly with the gateway. This host only
// remembers which paired device was opted in, never a phone token or APNs key.
export class RunAlerts {
  private readonly settings: FileStorage;
  private revision = 0;
  private readonly runs = new Map<string, { item: LiveItem; startedAt: number; approval?: boolean }>();
  private batch?: string;
  private timer?: NodeJS.Timeout;
  private due?: 'start' | 'change' | 'progress' | 'heartbeat';
  private liveDelivery = Promise.resolve();

  constructor(
    home: string,
    private account: Pick<CloudAccount, 'status' | 'accessToken'>,
    private mesh: Pick<Mesh, 'status'>,
    private request = fetch,
  ) {
    this.settings = new FileStorage(join(home, 'notifications.json'));
  }

  async enable(device: string, live = false, titles = false) {
    const status = await this.account.status();
    if (!status.signedIn || status.device?.id !== device || !this.mesh.status().connected) return false;
    if (this.settings.getItem('device') !== device) this.settings.setItem('device', device);
    this.revision++;
    // A hint from the paired phone. Check the actual gateway preference
    // before sending a title, even after a restart or an offline sign-out.
    if (titles && this.settings.getItem('titles') !== device) this.settings.setItem('titles', device);
    if (live) {
      this.settings.setItem('live', device);
      if (this.runs.size) this.scheduleLive();
    }
    return true;
  }

  // A queue handoff keeps the original timer. Frequent changes coalesce, and
  // quick turns finish before the first Live Activity needs to appear.
  running(id: string, provider: RunProvider | null, title?: string, prompt?: string) {
    if (!soloID.test(id) && !uuid.test(id)) return;
    this.track(id, provider ? {
      id, agent: agent(provider), phase: 'start',
      topic: runTopic(prompt) ?? runTopic(title), title: shortTitle(title),
    } : undefined);
  }

  progress(progress: Pick<LiveRunProgress, 'targetId' | 'phase' | 'stepCount' | 'headline' | 'recentSteps'>) {
    const run = this.runs.get(progress.targetId);
    if (!run || run.item.pipeline) return;
    let phase = phaseOf(progress);
    let operation = progress.phase === 'tool_running' ? runOperation(progress.headline) : undefined;
    // Agents pause between tools. Keep the last action instead of a generic planning label.
    if (phase === 'think' && progress.phase !== 'thinking' && run.item.phase !== 'start') {
      ({ phase, operation } = run.item);
    }
    const steps = Math.min(999999, Math.max(0, Math.trunc(progress.stepCount))) || undefined;
    if (run.item.phase === phase && run.item.steps === steps && run.item.operation === operation) return;
    run.item = { ...run.item, phase, steps, operation };
    if (!run.approval) this.scheduleLive(true);
  }

  approval(id: string, pending: boolean) {
    const run = this.runs.get(id);
    if (!run || run.approval === pending) return;
    run.approval = pending;
    this.scheduleLive();
  }

  pipeline(id: string, pipeline: Pipeline | null) {
    if (!pipelineID.test(id) || (pipeline && pipeline.id !== id)) return;
    const item = pipeline && pipelineItem(pipeline);
    this.track(id, item && pipeline ? { ...item, topic: runTopic(pipeline.title), title: shortTitle(pipeline.title) } : undefined);
  }

  private track(id: string, item?: LiveItem) {
    const prior = this.runs.get(id);
    if (item) {
      if (prior) {
        if (isDeepStrictEqual(prior.item, item)) return;
        prior.item = item;
      } else {
        this.runs.set(id, { item, startedAt: Math.floor(Date.now() / 1000) });
      }
    } else if (!this.runs.delete(id)) return;
    if (!this.runs.size) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.due = undefined;
      if (this.batch) this.publishLive();
      this.batch = undefined;
    } else {
      this.scheduleLive();
    }
  }

  // A stream of deltas must not keep pushing the deadline back. Make room
  // for structural changes while limiting routine progress to one per 20s.
  private scheduleLive(progress = false) {
    if (this.due === 'start' || this.due === 'change' || (progress && this.due === 'progress')) return;
    clearTimeout(this.timer);
    this.due = !this.batch ? 'start' : progress ? 'progress' : 'change';
    this.timer = setTimeout(() => this.publishLive(), !this.batch ? 5000 : progress ? 20_000 : 1000).unref();
  }

  private publishLive() {
    this.timer = undefined;
    this.due = undefined;
    const first = this.runs.values().next().value;
    const batch = this.batch ??= randomUUID();
    const state = {
      action: 'live', batch, count: this.runs.size,
      session: first?.item.id, agent: first?.item.agent, startedAt: first?.startedAt,
      details: first && liveDetails(Array.from(this.runs.values(), run =>
        run.approval ? { ...run.item, phase: 'approval' } : run.item)),
    };
    // Keep end behind start even when the last run stops during the HTTP call.
    this.liveDelivery = this.liveDelivery.then(async () => {
      if (state.count && this.batch !== batch) return;
      const device = this.settings.getItem('live');
      if (!device || device !== this.settings.getItem('device')) return;
      // Refresh the stale deadline after transient connectivity failures.
      await this.deliver(state).catch(() => {});
      if (this.batch === batch && !this.timer && this.runs.size && this.settings.getItem('live') === device) {
        this.due = 'heartbeat';
        this.timer = setTimeout(() => this.publishLive(), 180_000).unref();
      }
    }).catch(() => {});
  }

  settled(solo: Session, stats?: RunStats) {
    const event = runEvent(solo);
    if (!event) return;
    const details = { provider: solo.provider, ...stats };
    this.notify(event, solo.id, event === 'approval' ? { ...details, review: 'plan' } : details);
  }

  notify(event: RunEvent, session: string, details: Details = {}) {
    // Never hold a turn, retry a command or log a credential on a push failure.
    const item = this.runs.get(session)?.item;
    void this.deliver({
      action: 'event', event, topic: item?.topic, title: item?.title,
      session: soloID.test(session) || uuid.test(session) ? session : undefined,
      agent: agent(details.provider),
      elapsedSeconds: details.elapsedSeconds,
      changedFiles: event === 'finished' ? details.changedFiles : undefined,
      queuePaused: details.queuePaused || undefined,
      review: details.review,
    }).catch(() => {});
  }

  private async deliver(body: { action: string; title?: string; details?: ReturnType<typeof liveDetails> } & Record<string, unknown>) {
    const revision = this.revision;
    const device = this.settings.getItem('device');
    if (!device || !this.mesh.status().connected) return;
    if (body.action === 'live' && this.settings.getItem('live') !== device) return;
    const status = await this.account.status();
    if (!status.signedIn || status.device?.id !== device) return;
    const token = await this.account.accessToken();
    if (!token || !this.mesh.status().connected) return;
    const post = (payload: object, timeout = 10_000) => this.request('https://api.rdo.run/v1/push', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ ...payload, device }),
    });
    if (body.title || body.details?.items.some(item => item.title)) {
      let include = false;
      if (this.settings.getItem('titles') === device) {
        try {
          const prefs = await post({ action: 'previews' }, 2500);
          if (prefs.ok) {
            include = (await prefs.json()).titles === true;
            if (!include && revision === this.revision) this.settings.removeItem('titles');
          }
        } catch {
          // Keep delivering the public description if preview lookup fails.
        }
      }
      if (!include || revision !== this.revision) {
        delete body.title;
        if (body.details) body.details.items = body.details.items.map(({ title, ...item }) => item);
      }
    }
    if (!this.mesh.status().connected || this.settings.getItem('device') !== device) return;
    const res = await post(body);
    if (res.ok && (await res.json()).active === false && revision === this.revision) {
      this.settings.removeItem('live');
      if (body.action === 'event') this.settings.removeItem('device');
    }
  }
}

export function registerRunAlerts(app: FastifyInstance, alerts: RunAlerts) {
  app.post<{ Body: { device?: string; live?: string; titles?: string } }>('/api/notifications/enable', async (req, reply) => {
    const device = req.body?.device;
    if (!meshSockets.has(req.raw.socket) || !device || !(await alerts.enable(device, req.body.live === 'yes', req.body.titles === 'yes'))) {
      return reply.code(403).send({ error: 'Reconnect to this machine before enabling notifications.' });
    }
    return { ok: true };
  });
}
