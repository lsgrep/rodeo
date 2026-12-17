import { browserInstructions, browserRequest } from './browserEvidence.js';
import { postgresInstructions, postgresRequest } from './postgresEvidence.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  evidenceReads,
  planIsCurrent,
  type InvestigationTools,
  type ActionPlan,
  type FindingAction,
  type WorkRecord,
  type EvidenceRead,
  type ReviewRead,
  type EvidenceSource,
} from '@rodeo/protocol';
import { gaFilter, inspectionRequest } from './investigationEvidence.js';
import { reportRequest, reportPath } from './investigationReports.js';
import type { reportSettings } from './productReport.js';

export const readFields = { action: z.enum(evidenceReads), argument: z.string().trim().max(160) };
export function allowedRead(tools: InvestigationTools, read: EvidenceRead) {
  const { action, argument } = read;
  switch (action) {
    case 'inspect':
      return !!inspectionRequest(argument);
    case 'browser':
      return !!tools.browser && !!browserRequest(argument);
    case 'index':
      return !!tools.index && reportPath.safeParse(argument).success;
    case 'analytics':
    case 'discover':
      return (
        tools.analytics &&
        gaFilter.safeParse(argument).success &&
        (action !== 'discover' || argument.startsWith('/'))
      );
    case 'events':
    case 'search':
    case 'attribution':
      return (action === 'events' ? tools.analytics : tools[action]) && !!reportRequest(action, argument);
    case 'postgres':
      return !!tools.postgres && !!postgresRequest(argument);
    case 'accounts':
      return tools.accounts && argument === '';
  }
}
export function readInstructions(tools: InvestigationTools) {
  return [
    'Optional Rodeo reporting adapters and argument formats. Use other native tools directly, outside this list. Today (UTC) ' +
      new Date().toISOString().slice(0, 10) +
      '. Date ranges are inclusive, 1–28 days, no future dates. Only literal paths, no hosts, wildcards or query strings.',
    'inspect: one literal term in tracked files, 3–80 letters, digits, spaces, underscores, slashes, dots or hyphens.',
    tools.analytics &&
      'analytics: event name or /path prefix for daily GA4 users over last 14 completed days. discover: /path prefix for event names over same period. events: YYYY-MM-DD YYYY-MM-DD /path for GA4 events by page and session channel including descendants.',
    tools.search &&
      'search: YYYY-MM-DD YYYY-MM-DD /path for Search Console impressions, clicks, position and queries under this path.',
    tools.index && 'index: /path for current Google index and canonical status, not historical visibility.',
    tools.attribution &&
      'attribution: YYYY-MM-DD YYYY-MM-DD event_name /path for GA4 identity segments, no session join.',
    tools.browser && browserInstructions,
    tools.postgres && postgresInstructions,
    tools.accounts && 'accounts: empty string for current account total only.',
    'Omitted rows are unknown. Keep secrets and personal data out of saved evidence.',
  ]
    .filter(Boolean)
    .join('\n');
}
export const reviewRead = z
  .object({
    ...readFields,
    question: z.string().trim().min(1).max(90),
    criterion: z.string().trim().min(1).max(400),
  })
  .strict();
function key(read: EvidenceRead) {
  return read.action + ' ' + read.argument;
}

// Deliverables now depend on a new design round, never on a provisional recommendation.
export function expandReview(plan: ActionPlan, node: FindingAction, requests: ReviewRead[]) {
  if (plan.actions.filter((a) => a.kind === 'comparison').length >= 3) return false;
  const seen = new Set(plan.actions.flatMap((a) => (a.read ? [key(a.read)] : [])));
  const checks: FindingAction[] = [];
  for (const r of requests) {
    if (seen.has(key(r))) continue;
    seen.add(key(r));
    checks.push({
      id: randomUUID(),
      kind: 'check',
      read: { action: r.action, argument: r.argument },
      title: r.question,
      instruction: 'Check the reviewer’s assumption against a primary source.',
      criterion: r.criterion,
      evidence: node.evidence,
      agent: plan.provider,
      dependsOn: [node.id],
      attempts: [],
    });
  }
  if (!checks.length) return false;
  const next: FindingAction = {
    ...node,
    id: randomUUID(),
    title: 'Reconsider the recommendation',
    instruction:
      'Compare the prior proposals against the new checks. Apply the stated decision rules, retire unsupported options and identify what remains unknown.',
    criterion: 'Explain which recommendation survived or changed, citing the readings and limitations.',
    dependsOn: checks.map((a) => a.id),
    attempts: [],
  };
  for (const a of plan.actions) a.dependsOn = a.dependsOn.map((id) => (id === node.id ? next.id : id));
  node.kind = 'comparison';
  plan.actions.splice(plan.actions.indexOf(node) + 1, 0, ...checks, next);
  return true;
}

export function evidenceScope(config: ReturnType<typeof reportSettings>) {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

// Match the exact query in the same project and repository. Do not forward
// owner notes, model conclusions, working tree snippets or cached copies of copies.
export function recentReading(
  item: WorkRecord,
  others: WorkRecord[],
  request: EvidenceRead,
  scope: string,
  now = Date.now()
) {
  if (
    request.action === 'postgres' ||
    request.action === 'inspect' ||
    request.action === 'accounts' ||
    request.action === 'browser' ||
    request.action === 'index'
  )
    return;
  for (const other of others) {
    if (
      other.projectId !== item.projectId ||
      other.repo !== item.repo ||
      other.dropReason ||
      other.id === item.id
    )
      continue;
    const plan = other.actionPlans?.at(-1);
    if (!plan || !planIsCurrent(other, plan)) continue;
    for (const a of plan.actions) {
      const t = a.attempts.at(-1);
      if (
        !a.read ||
        key(a.read) !== key(request) ||
        t?.scope !== scope ||
        t.status !== 'done' ||
        t.reused ||
        t.reading?.kind !== 'report'
      )
        continue;
      const age = now - Date.parse(t.at);
      if (age >= 0 && age < 3600000)
        return { reading: t.reading, reused: { problem: other.title, at: t.at } };
    }
  }
}

export function actionReadings(plan: ActionPlan): EvidenceSource[] {
  return plan.actions.flatMap((a, i) => {
    const t = a.attempts.at(-1);
    if (!a.read || !t) return [];
    const reading: EvidenceSource = t.reading ?? {
      id: '',
      kind: 'context' as const,
      label: key(a.read),
      text: t.result,
    };
    return [
      {
        ...reading,
        id: 'Q' + (i + 1),
        text: [
          t.reused && 'Reused from ' + t.reused.problem + ' at ' + t.reused.at,
          reading.text,
          reading.caution,
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];
  });
}
