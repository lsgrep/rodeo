export interface ParsedDeepLink {
  /** Local HTTP path to load if navigating via URL, e.g. `/arena` or `/arena#runs/123`. */
  urlPath: string;
  /** Optional SPA view/route hint for in-place navigation without full reload. */
  view?: string;
}

const KNOWN_VIEWS = new Set([
  'inbox',
  'goals',
  'pipelines',
  'routines',
  'runs',
  'system',
  'logs',
  'usage',
  'checks',
  'projects',
  'gitlab',
  'jira',
  'upgrades',
]);

/**
 * Parse a `rodeo://` deep link URL into a safe local path on the Rodeo server.
 * Examples:
 * - `rodeo://inbox` -> `{ urlPath: '/arena#inbox', view: 'inbox' }`
 * - `rodeo://runs/abc123` -> `{ urlPath: '/arena#runs/abc123', view: 'runs' }`
 * - `rodeo://arena` -> `{ urlPath: '/arena' }`
 * - `rodeo://settings` -> `{ urlPath: '/arena#system', view: 'system' }`
 */
export function parseDeepLink(rawUrl: string): ParsedDeepLink | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'rodeo:') return null;

    const host = parsed.hostname.toLowerCase();
    const rest = parsed.pathname.replace(/^\/+/, '');
    const hash = parsed.hash;

    if (!host || host === 'open' || host === 'arena') {
      if (rest) {
        return { urlPath: `/arena#${rest}${hash}` };
      }
      return { urlPath: `/arena${hash}` };
    }

    if (host === 'settings' || host === 'agents') {
      return { urlPath: '/arena#system', view: 'system' };
    }

    if (KNOWN_VIEWS.has(host)) {
      const target = rest ? `${host}/${rest}` : host;
      return { urlPath: `/arena#${target}${hash}`, view: host };
    }

    return { urlPath: '/arena' };
  } catch {
    return null;
  }
}
