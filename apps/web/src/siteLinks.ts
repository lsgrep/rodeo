export const siteOrigin = 'https://rdo.run';
export const repo = 'https://github.com/lsgrep/rodeo';

// Cloudflare caches demos for a day. Raise the revision when you replace a capture.
const stillRevision = 5;
const demoRevision = 6;

export function demoShot(id: string, variant: 'dark' | 'light' = 'dark') {
  return `/demos/${id}-${variant}-${stillRevision}.webp`;
}

export const demoClip = (id: string) => `/demos/${id}-${demoRevision}.gif`;
export const demoPoster = (id: string) => `/demos/${id}-${demoRevision}.webp`;

export const sitePaths = {
  remote: '/remote-access/',
  ios: '/ios/',
  docs: '/docs/',
  downloads: '/downloads/',
  changelog: '/changelog/',
  firstRun: '/docs/first-run/',
  handoff: '/docs/handoff/',
  parallel: '/docs/claude-code-and-codex/',
  schedule: '/docs/routines/',
  goal: '/docs/goal-runs/',
  cli: '/docs/cli/',
  about: '/about/',
  terms: '/terms/',
  privacy: '/privacy/',
};
