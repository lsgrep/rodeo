export type SurfaceRoute = 'home' | 'arena';

export const ARENA_PATH = '/arena';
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
  'projects',
  'system',
  'usage',
  'token-usage',
  'upgrades',
  'logs',
  'gitlab',
  'jira',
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
