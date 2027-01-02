import { createHash } from 'node:crypto';
import { z } from 'zod';
import { claimKinds, claimResolutions, type PartCheck, type PartPlan } from '@rodeo/protocol/pro';
import { eligible } from '../../apple/workspace.js';

// What an agent may answer when it divides work, probes a premise, or judges checks.

export const wholeId = 'whole';
const line = z.string().trim().min(1).max(1200);
const slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Use a short lowercase id with dashes.');
const positiveControlSchema = z
  .object({
    faultCommand: z.string().trim().min(1).max(500),
    description: z.string().trim().max(400).nullable().optional(),
  })
  .nullable()
  .optional();

const partObserveSchema = z
  .object({
    source: z.enum(['command', 'routine', 'reading']),
    description: z.string().trim().min(1).max(600),
    untilAt: z.string().trim().min(1).max(80).nullable().optional(),
    command: z.string().trim().min(1).max(500).nullable().optional(),
  })
  .nullable()
  .optional();

const check = z.object({
  text: line,
  command: z.string().trim().min(1).max(500).nullable(),
  positiveControl: positiveControlSchema,
});

const answer = z.object({
  // Set only when a wrong guess would waste most of the work.
  question: z.object({ text: line, options: z.array(z.string().trim().min(1).max(160)).max(4) }).nullable(),
  summary: z.string().trim().max(1200),
  reduceMode: z.enum(['compose', 'integrate']).nullable().optional(),
  // Parts of an earlier split that stay exactly as they are.
  keep: z.array(slug).max(12),
  parts: z
    .array(
      z.object({
        id: slug,
        title: z.string().trim().min(1).max(60),
        kind: z.enum(claimKinds).nullable().optional(),
        promise: z.string().trim().min(1).max(4000),
        needs: z.array(slug).max(11),
        paths: z.array(z.string().trim().min(1).max(200)).max(20),
        checks: z.array(check).min(1).max(6),
        observe: partObserveSchema,
      })
    )
    .max(12),
  fits: z.array(check.extend({ between: z.array(slug).min(2).max(12) })).max(6),
});
export type SplitAnswer = z.output<typeof answer>;

export interface SplitContext {
  // The parts there are now, when something already split is split again.
  current: PartPlan[];
  // Where a part inside another part may work. Empty means anywhere.
  within: string[];
  // Part IDs already used elsewhere in the Goal DAG (ancestors, siblings, cousins).
  taken?: Iterable<string>;
  // Of these paths, the ones Git ignores. Nothing written there would be kept.
  ignored?: (paths: string[]) => string[];
}

// The same check keeps its id when a split is made again.
const checkId = (prefix: string, ...what: unknown[]) =>
  prefix + '-' + createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 8);

// Every part gets this one. An agent that did not build it always takes a look.
const promised: PartCheck = { id: 'promise', text: 'It delivers what it promises.' };

const cleanPath = (path: string) => path.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
export const covers = (path: string, file: string) => {
  const [a, b] = [path.toLowerCase(), file.toLowerCase()];
  return a === b || b.startsWith(a + '/');
};
const overlap = (a: string, b: string) => covers(a, b) || covers(b, a);

export function toSplit(split: SplitAnswer, current: PartPlan[]) {
  const checks = (list: z.output<typeof check>[]): PartCheck[] =>
    list.map(({ text, command, positiveControl }) => ({
      id: checkId('check', text, command),
      text,
      ...(command ? { command } : {}),
      ...(positiveControl
        ? {
            positiveControl: {
              faultCommand: positiveControl.faultCommand,
              ...(positiveControl.description ? { description: positiveControl.description } : {}),
            },
          }
        : {}),
    }));
  const fresh = split.parts.map(({ kind, observe, ...part }): PartPlan => ({
    ...part,
    ...(kind ? { kind } : {}),
    ...(observe
      ? {
          observe: {
            source: observe.source,
            description: observe.description,
            ...(observe.untilAt ? { untilAt: observe.untilAt } : {}),
            ...(observe.command ? { command: observe.command } : {}),
          },
        }
      : {}),
    needs: [...new Set(part.needs)],
    paths: [...new Set(part.paths.map(cleanPath))],
    checks: [promised, ...checks(part.checks)],
  }));
  const parts = [...current.filter((part) => split.keep.includes(part.id)), ...fresh];
  const fits = split.fits.map(({ between, ...fit }): PartCheck => {
    const pair = [...new Set(between)].sort();
    return { ...checks([fit])[0], id: checkId('fit', fit.text, fit.command, pair), between: pair };
  });
  return {
    parts,
    fits,
    summary: split.summary,
    ...(split.reduceMode ? { reduceMode: split.reduceMode } : {}),
  };
}

// Rows from the bottom up. A part sits above everything it needs. Undefined
// when parts wait for each other in a circle.
export function rowsOf(parts: Pick<PartPlan, 'id' | 'needs'>[]): string[][] | undefined {
  const ids = new Set(parts.map((part) => part.id));
  const row = new Map<string, number>();
  let left = parts;
  while (left.length) {
    const next = left.filter((part) => part.needs.every((id) => !ids.has(id) || row.has(id)));
    if (!next.length) return;
    const placed = next.map((part) => [part.id, 1 + Math.max(-1, ...part.needs.map((id) => row.get(id) ?? -1))] as const);
    for (const [id, at] of placed) row.set(id, at);
    left = left.filter((part) => !row.has(part.id));
  }
  const rows: string[][] = [];
  for (const part of parts) (rows[row.get(part.id)!] ??= []).push(part.id);
  return rows;
}

function pathMistakes(
  parts: PartPlan[],
  { within, ignored }: SplitContext,
  allowOverlap = false
): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const kind = part.kind ?? 'artifact';
    if (kind === 'artifact' && part.paths.length === 0) {
      out.push(`Part ${part.id}: list at least one file or folder it may change (or mark kind as "finding" or "effect").`);
    }
    if (kind === 'finding' && part.observe) {
      out.push(`Part ${part.id}: findings are checked in the workspace; put observe on an "effect" or "artifact" part.`);
    }
    if (part.observe?.source === 'command' && !part.observe.command) {
      out.push(`Part ${part.id}: observe with source "command" requires an observe.command to run on wakeup.`);
    }
  }
  const owned = parts.flatMap((part) => part.paths.map((path) => ({ id: part.id, path })));
  const refusal = (path: string) => {
    if (path.startsWith('/') || path.split('/').includes('..') || /[*?]/.test(path) || !path || path === '.')
      return 'has to be a file or folder inside the project, not a pattern or the whole project.';
    if (!eligible(path)) return 'is a secret, a Git folder or installed packages, which agents cannot change.';
    if (within.length && !within.some((parent) => covers(parent, path)))
      return 'is outside ' + within.join(', ') + '.';
  };
  const usable = owned.filter(({ id, path }) => {
    const why = refusal(path);
    if (why) out.push(`Part ${id}: “${path}” ${why}`);
    return !why;
  });
  if (!allowOverlap) {
    usable.forEach((a, index) => {
      const other = usable.slice(index + 1).find((b) => b.id !== a.id && overlap(a.path, b.path));
      if (other)
        out.push(`Parts ${a.id} and ${other.id} would both change “${a.path}”. Every file belongs to one part.`);
    });
  }
  const lost = usable.length ? (ignored?.(usable.map(({ path }) => path)) ?? []) : [];
  for (const path of lost) out.push(`Git ignores “${path}” in this project, so nothing written there is kept.`);
  return out;
}

// Everything wrong with a split that a program can see.
export function splitMistakes(split: SplitAnswer, context: SplitContext): string[] {
  if (split.question) return [];
  const { parts, fits, reduceMode } = toSplit(split, context.current);
  const out: string[] = [];
  const ids = parts.map((part) => part.id);
  const known = new Set(ids);
  const unknown = split.keep.filter((id) => !context.current.some((part) => part.id === id));
  if (unknown.length) out.push('There is no part called ' + unknown.join(', ') + ' to keep.');
  if (parts.length < 2 || parts.length > 12) out.push(`Use 2 to 12 parts. This has ${parts.length}.`);
  const reserved = new Set(context.taken ?? []);
  for (const id of known) {
    if (ids.filter((other) => other === id).length > 1) out.push(`Two parts are called ${id}.`);
    if (id === wholeId) out.push(`“${wholeId}” is taken. Choose another id.`);
    else if (reserved.has(id))
      out.push(`“${id}” is already used by another part in this goal. Choose a distinct id.`);
  }
  for (const part of parts)
    for (const need of part.needs)
      if (!known.has(need) || need === part.id) out.push(`Part ${part.id} needs “${need}”, which is not another part.`);
  if (!out.length && !rowsOf(parts)) out.push('Some parts wait for each other in a circle.');
  if (!fits.length) out.push('Add at least one check on how the parts fit together.');
  for (const { between = [], text } of fits)
    if (between.length < 2 || between.some((id) => !known.has(id)))
      out.push(`The check “${text.slice(0, 80)}” has to name two or more of these parts.`);
  return [...out, ...pathMistakes(parts, context, reduceMode === 'integrate')];
}

export const splitSchema = (context: SplitContext) =>
  answer.superRefine((split, ctx) => {
    for (const message of splitMistakes(split, context)) ctx.addIssue({ code: 'custom', message });
  });

export const reviewSchema = z.object({ ok: z.boolean(), findings: line });

// Schema returned by epistemic `probe` turns (rival framing + discriminating check + optional planted fault).
export const probeSchema = z.object({
  verdict: z.enum(claimResolutions),
  report: z.string().trim().min(1).max(3000),
  rivalHypothesis: z.string().trim().max(1200).nullable().optional(),
  discriminatingCommand: z.string().trim().max(500).nullable().optional(),
  plantedFaultCommand: z.string().trim().max(500).nullable().optional(),
  reopenIf: z.string().trim().max(400).nullable().optional(),
  reframedPromise: z.string().trim().max(4000).nullable().optional(),
});
export type ProbeAnswer = z.output<typeof probeSchema>;

// Checks an agent has to judge, each of them once. Only the parts named here can be at fault.
export const verdictSchema = (asked: string[], parts: string[]) =>
  z
    .object({
      checks: z.array(z.object({ id: line, status: z.enum(['pass', 'fail', 'unknown']), evidence: line })),
      blame: z.array(z.object({ part: line, text: line })).max(6),
    })
    .superRefine(({ checks, blame }, ctx) => {
      const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
      if (checks.length !== asked.length || asked.some((id) => !checks.some((item) => item.id === id)))
        issue('Judge each of these checks once: ' + asked.join(', ') + '.');
      if (blame.some(({ part }) => !parts.includes(part)))
        issue(parts.length ? 'Only these parts can be at fault: ' + parts.join(', ') + '.' : 'Leave blame empty.');
    });
