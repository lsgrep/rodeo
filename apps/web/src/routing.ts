import { integrationIds, type ReferenceKind, type RoutineView } from '@rodeo/protocol';

export type SurfaceRoute = 'home' | 'arena' | 'admin';

export const ARENA_PATH = '/arena';
export const ADMIN_PATH = '/admin';
export const LEGACY_DASHBOARD_PATH = '/dashboard';

const WORKSPACE_ROOT_VIEWS = new Set([
  'inbox',
  'goals',
  'problems',
  'actions',
  'results',
  'pipelines',
  'routines',
  'runs',
  'checks',
  'memory',
  'projects',
  'system',
  'usage',
  'token-usage',
  'integrations',
  'upgrades',
  'logs',
  ...integrationIds,
]);

export function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed || '/';
}

// Remote and local workspaces share the same paths. Each Mac has its own host.
export function machineId(hostname: string): string | undefined {
  return /^([a-z0-9-]+)\.remote\.rdo\.run$/.exec(hostname)?.[1];
}

export function isArenaPathname(pathname: string): boolean {
  const clean = normalizePathname(pathname);
  return clean === ARENA_PATH || clean.startsWith(ARENA_PATH + '/');
}

export function isAdminPathname(pathname: string): boolean {
  const clean = normalizePathname(pathname);
  return clean === ADMIN_PATH || clean.startsWith(ADMIN_PATH + '/');
}

export function isLegacyDashboardPathname(pathname: string): boolean {
  const clean = normalizePathname(pathname);
  return clean === LEGACY_DASHBOARD_PATH || clean.startsWith(LEGACY_DASHBOARD_PATH + '/');
}

/**
 * Recognizes legacy root hash deep links such as `/#goals/g1`, `/#problems/p1`,
 * `/#runs/r1`, or `/#system` so existing bookmarks and docs redirect cleanly to
 * `/arena#...` without hijacking home-page section anchors like `/#faq`.
 */
export function isWorkspaceHash(hash: string): boolean {
  if (!hash || hash === '#') return false;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const head = raw.split('/')[0]?.trim().toLowerCase() ?? '';
  return WORKSPACE_ROOT_VIEWS.has(head);
}

export function resolveSurfaceRoute(
  pathname: string,
  search = '',
  hash = ''
): { surface: SurfaceRoute; redirectUrl?: string } {
  if (isAdminPathname(pathname)) {
    return { surface: 'admin' };
  }
  if (isArenaPathname(pathname)) {
    return { surface: 'arena' };
  }
  if (isLegacyDashboardPathname(pathname)) {
    return {
      surface: 'arena',
      redirectUrl: `${ARENA_PATH}${search}${hash}`,
    };
  }
  if (normalizePathname(pathname) === '/' && isWorkspaceHash(hash)) {
    return {
      surface: 'arena',
      redirectUrl: `${ARENA_PATH}${search}${hash}`,
    };
  }
  return { surface: 'home' };
}

export function arenaHref(hash = ''): string {
  if (!hash) return ARENA_PATH;
  return `${ARENA_PATH}${hash.startsWith('#') ? hash : `#${hash}`}`;
}

// Only link the ID captured with the mention. Titles can change or repeat, and
// older, truncated transcripts sometimes have a label but no usable ID.
export function referenceHref({ kind, id, details }: { kind: ReferenceKind; id?: string; details?: unknown }) {
  if (!id?.trim()) return;
  const key = encodeURIComponent(id);
  const parent = encodeURIComponent(id.split('/')[0]);
  switch (kind) {
    case 'pipeline': return '#pipelines/' + key;
    case 'run': return '#runs/' + key;
    case 'routine': return '#routines/' + key;
    case 'project': return '#projects/' + key;
    case 'repo': return '#projects/' + parent;
    case 'rule': return '#projects/rules/' + key;
    case 'report': return '#routines/reports/' + key;
    case 'inbox': return '#inbox/' + key;
    case 'goal': return '#goals/' + key;
    case 'metric': return '#goals/' + parent;
    case 'suggestion':
    case 'result':
    case 'action':
    case 'problem':
    case 'clue':
    case 'direction':
    case 'finding':
    case 'decision':
    case 'review':
    case 'proposal': {
      if (id.startsWith('claim:')) {
        const claimGoal = id.slice('claim:'.length).split('/')[0]?.trim();
        if (claimGoal) return '#goals/' + encodeURIComponent(claimGoal);
      }
      if (details && typeof details === 'object' && 'goalId' in details && typeof details.goalId === 'string') {
        return '#goals/' + encodeURIComponent(details.goalId);
      }
      return;
    }
    case 'agent': return '#system/agents';
    case 'provider': return '#system/' + key;
    case 'mr_review': return '#gitlab';
  }
}

// List pages use the same focus targets as workspace search. Retain the hash
// while data loads so links also work in a new tab and on Back/Forward.
export function cardRoute(hash: string) {
  const match = /^#(routines|projects|inbox|system)\/(?:(rules|reports)\/)?([^/]+)$/.exec(hash);
  if (!match) return;
  const [, view, nested, key] = match;
  if ((nested === 'rules' && view !== 'projects') || (nested === 'reports' && view !== 'routines')) return;
  try {
    const id = decodeURIComponent(key);
    const collection = nested ?? view;
    return { view, id, hash, collection, target: collection + '-' + id };
  } catch {
    return;
  }
}

/** The routine an address names, directly or by one of its results. */
export function routineFor<T extends Pick<RoutineView, 'id' | 'readings'>>(routines: T[], id?: string | null) {
  return routines.find((r) => r.id === id || r.readings.some((reading) => reading.id === id));
}

export function shouldInterceptNavigation(event: {
  defaultPrevented?: boolean;
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): boolean {
  if (event.defaultPrevented) return false;
  if (event.button !== undefined && event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  return true;
}

export function navigateSpa(href: string): void {
  const target = new URL(href, window.location.origin);
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = `${target.pathname}${target.search}${target.hash}`;
  if (current !== next) {
    window.history.pushState(null, '', next);
  }
  window.dispatchEvent(new Event('rodeo:navigate'));
}

// Run links keep their original /engine/<id> format. Only the goal itself
// creates a history entry, so Back leaves the workspace after browsing tabs.
export function workspacePage(hash: string) {
  if (hash.startsWith('#runs') || hash.startsWith('#pipelines')) return hash;
  return hash.split('/', hash.startsWith('#goals/') ? 2 : 1).join('/');
}

export const runViews = ['Map', 'Timeline', 'Problems', 'Actions', 'Results'] as const;
export type RunView = (typeof runViews)[number];

export function goalRoute(path?: string) {
  const [goalId, section, run, view] = path?.split('/') ?? [];
  const runId = section === 'engine' && run !== 'latest' ? run : undefined;
  const runView = section === 'engine' && runViews.find((v) => v.toLowerCase() === view);
  return { goalId, section, runId, runView: runView || 'Map' };
}

export function runSection(run?: string, view: RunView = 'Map') {
  if (view === 'Map') return 'engine/' + (run ?? 'latest');
  return 'engine/' + (run ?? 'latest') + '/' + view.toLowerCase();
}
