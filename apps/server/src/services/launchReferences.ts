import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { z } from 'zod';
import {
  agentNames,
  launchPromptBlocks,
  referenceNames,
  savesReadings,
  type LaunchReference,
  type ReferenceInspection,
  type ReferenceKind,
  type ProviderId,
  type Routine,
  type RoutineReading,
  type RunRecord,
} from '@rodeo/protocol';
import { pipelineReference, runReference } from './launchHistory.js';
import type { RodeoDb } from '../db/database.js';

interface ResolvedReference {
  details: unknown;
  truncated?: boolean;
  snapshot?: unknown;
  contents?: string;
}
type Entry = LaunchReference & { resolve: () => ResolvedReference };
const clean = (value: string) => value.replace(/[\[\]\s]+/g, ' ').trim();
const shorten = (value: string, n: number) => (value.length > n ? value.slice(0, n - 1) + '…' : value);

type AddReference = (
  kind: ReferenceKind,
  id: string,
  label: string,
  details: () => unknown,
  projectId?: string,
  parent?: string
) => void;

export interface ReferenceSource {
  projectDetails?(projectId: string): Record<string, unknown>;
  addReferences(add: AddReference): void;
}

const readingDetails = ({ createdAt, status, summary, measuredValue, report }: RoutineReading) => ({
  createdAt,
  status,
  summary,
  measuredValue,
  report,
});
const routineDetails = (r: Routine, latest?: RoutineReading) => ({
  description: r.description,
  enabled: r.enabled,
  trigger: r.triggerKind,
  schedule: r.cronExpr,
  command: r.checkCommand,
  sources: r.reportSources,
  onFail: r.onFail,
  provider: r.provider,
  lastStatus: r.lastStatus,
  latest: latest && readingDetails(latest),
  prompt: r.promptTemplate,
  steps: r.steps,
});

// Only labels go to the picker. Resolve data again on submission using the original IDs.
export function launchReferences(db: RodeoDb, source?: ReferenceSource) {
  const entries: Entry[] = [];
  const projects = db.listProjects(false);
  const names = new Map(projects.map((p) => [p.id, p.name]));
  function addReference(
    kind: ReferenceKind,
    id: string,
    label: string,
    resolve: Entry['resolve'],
    projectId?: string,
    parent?: string
  ) {
    const title = shorten(clean(label) || id, 100);
    const context = [names.get(projectId ?? ''), parent].filter(Boolean).join(' · ');
    const token = `@[${referenceNames[kind]} · ${title}]`;
    entries.push({ kind, id, title, context, projectId, token, resolve });
  }
  const add: AddReference = (kind, id, label, details, projectId, parent) => {
    addReference(kind, id, label, () => ({ details: details() }), projectId, parent);
  };
  for (const p of projects) {
    add(
      'project',
      p.id,
      p.name,
      () => ({
        primaryRepo: p.primaryRepo,
        repos: p.repos,
        ciStatus: p.ciStatus,
        ...source?.projectDetails?.(p.id),
      }),
      p.id
    );
    for (const repo of p.repos) add('repo', p.id + '/' + repo, basename(repo), () => ({ repo }), p.id);
  }
  source?.addReferences(add);
  const routines = db.listRoutines();
  const readingsByRoutine =
    routines.some(savesReadings) && typeof db.listRecentReadingsByRoutine === 'function'
      ? db.listRecentReadingsByRoutine(30, false)
      : undefined;
  for (const r of routines) {
    const readings = savesReadings(r)
      ? readingsByRoutine
        ? readingsByRoutine.get(r.id) ?? []
        : db.listReadings(r.id)
      : [];
    add('routine', r.id, r.title, () => routineDetails(r, readings[0]), r.projectId);
    for (const e of readings)
      add('report', e.id, r.title + ' · ' + e.createdAt.slice(0, 16), () => readingDetails(e), r.projectId);
  }
  for (const r of db.listRules())
    add(
      'rule',
      r.id,
      r.title,
      () => ({ status: r.status, rule: r.ruleContent }),
      undefined,
      basename(r.targetRepo)
    );
  for (const i of db.listOpenInbox())
    add('inbox', i.id, i.title, () => ({ summary: i.summary, status: i.status }), i.projectId);
  const agents = db.versions.agents();
  add('agent', 'defaults', 'Agent defaults', () => agents);
  if (db.versions.mrReview) {
    add('mr_review', 'defaults', 'Merge request review', () => db.versions.mrReview(), undefined, 'GitHub PRs and GitLab merge requests');
  }
  for (const key of Object.keys(agentNames) as ProviderId[])
    add('provider', key, agentNames[key], () => agents[key], undefined, 'Agent settings');
  // A pipeline can be renamed or revised after the original run was recorded.
  for (const p of db.listPipelineLabels())
    addReference(
      'pipeline',
      p.id,
      p.title,
      () => pipelineReference(db, p.id),
      p.projectId,
      [p.status, p.createdAt.slice(0, 16), p.id].join(' · ')
    );
  // Include historical runs beyond the dashboard window. Keep internal agent calls hidden.
  const runRows: (RunRecord | ReturnType<RodeoDb['listRunLabels']>[number])[] =
    typeof db.listRunLabels === 'function' ? db.listRunLabels() : db.listRuns(-1);
  for (const r of runRows) {
    if (r.sessionKind === 'pipeline') continue;
    addReference(
      'run',
      r.id,
      r.title,
      () => {
        const full = 'instruction' in r ? r : db.getRun(r.id);
        return full ? runReference(db, full) : { details: {} };
      },
      r.projectId,
      [r.provider, r.createdAt.slice(0, 16), r.sessionKind, r.sessionId].filter(Boolean).join(' · ')
    );
  }

  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.token, (counts.get(e.token) ?? 0) + 1);
  for (const e of entries)
    if (counts.get(e.token)! > 1) {
      const key = createHash('sha256').update(e.id).digest('hex').slice(0, 8);
      e.token = e.token.slice(0, -1) + ' · ' + key + ']';
      e.context += ' · ' + key;
    }
  return entries;
}

// Preserve whole fields when possible. Escaped quotes and newlines also count toward the prompt limit.
function previewFields(details: unknown, budget: number) {
  const fields = details && typeof details === 'object' && !Array.isArray(details)
    ? Object.entries(details)
    : [['value', details] as const];
  const preview: Record<string, unknown> = {};
  for (const [key, value] of fields) {
    if (value === undefined) continue;
    const fits = (item: unknown) => JSON.stringify({ ...preview, [key]: item }).length <= budget;
    if (fits(value)) preview[key] = value;
    else if (typeof value === 'string' && fits('…')) {
      let limit = Math.min(value.length, budget);
      while (!fits(shorten(value, limit))) limit = Math.floor(limit / 2);
      preview[key] = shorten(value, limit);
    }
  }
  return preview;
}

const refs = z.array(z.object({ kind: z.string(), id: z.string(), token: z.string() })).max(20);
export function resolveLaunchContext(
  text: string,
  mentions: unknown,
  entries: Entry[],
  attach: (json: string) => string
) {
  const parsed = refs.safeParse(mentions ?? []);
  if (!parsed.success)
    throw Object.assign(new Error('Select up to 20 workspace references.'), { statusCode: 400 });
  let rest = text;
  const records = [];
  for (const ref of parsed.data) {
    const row = entries.find((e) => e.kind === ref.kind && e.id === ref.id && e.token === ref.token);
    if (!row || !rest.includes(row.token))
      throw Object.assign(
        new Error('A reference changed or is unavailable. Remove it and select it again.'),
        { statusCode: 409 }
      );
    rest = rest.replaceAll(row.token, ' ');
    records.push(row);
  }
  if (rest.includes('@[') || !rest.trim())
    throw Object.assign(new Error('Add a task and select each reference from the @ menu.'), {
      statusCode: 400,
    });
  if (!records.length) return text;
  const size = Math.min(6000, Math.floor(24000 / records.length));
  let hasFiles = false;
  const lines = records.map(({ token: reference, kind, id, context, projectId, resolve }) => {
    const { details, snapshot, contents, truncated } = resolve();
    const source = { reference, kind, id, projectId, context };
    if (!snapshot) {
      const inline = JSON.stringify({ ...source, details });
      if (inline.length <= size) return inline;
    }

    hasFiles = true;
    const full = { ...source, capturedAt: new Date().toISOString(), details: snapshot ?? details };
    const inspect: ReferenceInspection = {
      path: attach(JSON.stringify(full, null, 2)),
      contents: contents ?? 'Full reference details',
    };
    const record = JSON.stringify({ ...source, inspect, truncated: !!truncated, details });
    if (record.length <= size) return record;

    // Never cut a JSON line or a file path. Oversized IDs and context remain in the snapshot.
    const header = { ...source, inspect, truncated: true };
    const available = () => size - JSON.stringify({ ...header, details: {} }).length;
    if (available() < 0) header.context = '';
    const budget = available() + 2; // Replace the empty object.
    if (budget < 2) return JSON.stringify({ reference, kind, inspect, truncated: true });
    return JSON.stringify({ ...header, details: previewFields(details, budget) });
  });
  return text + '\n\n' + launchPromptBlocks.references +
    (hasFiles ? launchPromptBlocks.inspection : '') + lines.join('\n');
}
