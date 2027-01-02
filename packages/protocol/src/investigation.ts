import type { ProviderId } from './index.js';

export const investigators = ['claude', 'codex', 'agy'] as const satisfies readonly ProviderId[];
export type Investigator = (typeof investigators)[number];

// Each review is a fresh CLI invocation. Prefer a different provider when available.
export function reviewProviders(installed: Investigator[], author?: Investigator) {
  const others = installed.filter((id) => id !== author);
  return others.length ? others : installed;
}

export const evidenceReads = [
  'inspect',
  'analytics',
  'discover',
  'search',
  'attribution',
  'accounts',
  'postgres',
  'index',
  'browser',
  'events',
] as const;

export interface EvidenceRead {
  action: (typeof evidenceReads)[number];
  argument: string;
}

export interface EvidenceSource {
  nativeReference?: string;
  browserSummary?: string;
  screenshotId?: string;
  caution?: string;
  id: string;
  label: string;
  text: string;
  kind: 'report' | 'repository' | 'observation' | 'context';
  seriesId?: string;
  entryId?: string;
}
