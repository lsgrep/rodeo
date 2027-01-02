import type { FastifyInstance } from 'fastify';
import type { DashboardSnapshot, InboxItem, ServerWsMessage, SoloSession } from '@rodeo/protocol';
import type { RodeoDb } from './db/database.js';
import type { GitService } from './git/gitService.js';
import type { SessionOrchestrator } from './orchestrator/sessionOrchestrator.js';
import type { ReferenceSource } from './services/launchReferences.js';
import type { RoutineEngine } from './services/routineEngine.js';

// Keep the existing flat response compatible with older dashboard clients.
type GoalsSnapshot = Pick<
  DashboardSnapshot,
  'goals' | 'investigationsEnabled' | 'goalParts' | 'workSignals'
>;

// The session host registers Goals at startup. Tests can supply a standalone host.
export type RegisterServerExtension = (host: {
  app: FastifyInstance;
  db: RodeoDb;
  git: GitService;
  orchestrator: Pick<SessionOrchestrator, 'dispatchSolo' | 'stopTarget' | 'waitForSolo'>;
  broadcast: (event: ServerWsMessage) => void;
  refreshReport: RoutineEngine['refreshReport'];
}) => {
  busy(): boolean;
  snapshot(solos: SoloSession[]): GoalsSnapshot;
  references(): ReferenceSource;
  resolveInboxItem?(
    item: InboxItem,
    body: { action: 'approve_resume' | 'spawn_fix' | 'acknowledge' | 'dismiss'; note?: string }
  ): Promise<{ ok: boolean; resumed?: boolean } | undefined>;
};
