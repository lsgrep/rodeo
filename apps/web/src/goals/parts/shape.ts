import type { GoalPartsView, GoalPartView, Investigator } from '@rodeo/protocol';
import { uiText } from '../../workspaceText';
import type { Block, DagEdge } from './Stones';
import { fill, stoneText } from './words';

// What the workflow DAG shows, its dependency wires, and what it dims around a picked part.

export interface Shape {
  rows: string[][];
  blocks: Block[];
  edges: DagEdge[];
}

const empty = [['1', '2', '3', '4'], ['5', '6', '7'], ['8', '9'], ['whole']];
export const ghosts: Shape = {
  rows: empty,
  blocks: empty.flat().map((id) => ({ id, title: '', state: 'ghost' })),
  edges: [],
};

function wholeNote({ status, whole }: GoalPartsView) {
  if (status === 'accepted') return uiText('accepted');
  if (status === 'refuted') return uiText('not real · proved');
  if (status === 'ready') return uiText('all checks pass');
  if (status === 'observing') return uiText('observing');
  if (whole.turn?.kind === 'join' || whole.turn?.kind === 'integrate') return uiText('joining');
  if (whole.turn?.kind === 'probe') return uiText('probing premise');
  return whole.state === 'waiting' ? '' : stoneText(whole);
}

function compactScope(paths: string[], files?: string[]): { scopePath?: string; extraPaths?: number } {
  const source = paths.length ? paths : files ?? [];
  if (!source.length) return {};
  const first = source[0]!;
  const parts = first.split('/').filter(Boolean);
  const short = parts.length > 2 ? `${parts[0]}/…/${parts.at(-1)}` : first;
  return {
    scopePath: short,
    ...(source.length > 1 ? { extraPaths: source.length - 1 } : {}),
  };
}

function independentVerifier(part: GoalPartView): Investigator | undefined {
  const builder = part.builtBy;
  const hit = part.verdicts.find(
    (v) => v.status === 'pass' && v.by !== 'rodeo' && v.by !== 'owner' && v.by !== builder
  );
  return hit ? (hit.by as Investigator) : undefined;
}

function blockFromPart(part: GoalPartView): Block {
  const { id, title, state, misfit, kind } = part;
  const subCount = part.children?.length;
  const baseNote = stoneText(part);
  const note = subCount ? [baseNote, fill(uiText('%@ sub-parts'), subCount)].filter(Boolean).join(' · ') : baseNote;
  const agent = part.turn?.agent ?? part.builtBy;
  const verifier = !part.turn ? independentVerifier(part) : undefined;
  const fileCount = part.files?.length || undefined;
  const { scopePath, extraPaths } = compactScope(part.paths, part.files);
  const checksTotal = part.checks.length || undefined;
  const checksPassed = part.verdicts.length
    ? part.checks.filter((c) => part.verdicts.find((v) => v.check === c.id)?.status === 'pass').length
    : undefined;
  const checksFailed = part.verdicts.length
    ? part.checks.filter((c) => part.verdicts.find((v) => v.check === c.id)?.status === 'fail').length
    : undefined;
  const candidates = (part.candidateCount && part.candidateCount > 1 ? part.candidateCount : part.candidates && part.candidates > 1 ? part.candidates : undefined);

  return {
    id,
    title,
    state,
    misfit,
    note,
    ...(kind ? { kind } : {}),
    ...(agent ? { agent } : {}),
    ...(verifier ? { verifier } : {}),
    ...(fileCount ? { fileCount } : {}),
    ...(scopePath ? { scopePath } : {}),
    ...(extraPaths ? { extraPaths } : {}),
    ...(checksTotal ? { checksTotal, checksPassed, checksFailed } : {}),
    ...(candidates ? { candidates } : {}),
  };
}

function buildDagEdges(parts: { id: string; needs: string[] }[], capId: string): DagEdge[] {
  const idSet = new Set(parts.map((p) => p.id));
  const dependedOn = new Set<string>();
  const edges: DagEdge[] = [];
  for (const part of parts) {
    for (const dep of part.needs) {
      if (!idSet.has(dep)) continue;
      dependedOn.add(dep);
      edges.push({ from: dep, to: part.id });
    }
  }
  for (const part of parts) {
    if (!dependedOn.has(part.id)) {
      edges.push({ from: part.id, to: capId, toCap: true });
    }
  }
  return edges;
}

export function shapeOf(view: GoalPartsView, focused?: GoalPartView): Shape {
  if (focused?.children?.length) {
    const subBlocks = focused.children.map(blockFromPart);
    const rows = focused.childRows?.length ? focused.childRows : [focused.children.map((c) => c.id)];
    return {
      rows: [...rows, [focused.id]],
      blocks: [
        ...subBlocks,
        {
          id: focused.id,
          title: focused.title,
          cap: true,
          state: focused.state,
          note: stoneText(focused),
          ...(focused.turn?.agent ?? focused.builtBy ? { agent: focused.turn?.agent ?? focused.builtBy } : {}),
          ...(independentVerifier(focused) ? { verifier: independentVerifier(focused) } : {}),
        },
      ],
      edges: buildDagEdges(focused.children, focused.id),
    };
  }
  const { whole, plan } = view;
  const cap: Block = {
    id: whole.id,
    title: uiText('Final integration'),
    cap: true,
    state: 'plan',
    ...(plan?.fits.length ? { checksTotal: plan.fits.length } : {}),
  };
  if (plan)
    return {
      rows: [...plan.rows, [whole.id]],
      blocks: [
        ...plan.parts.map(({ id, title, kind, paths, checks, candidates }): Block => {
          const { scopePath, extraPaths } = compactScope(paths);
          return {
            id,
            title,
            state: 'plan',
            ...(kind ? { kind } : {}),
            ...(scopePath ? { scopePath } : {}),
            ...(extraPaths ? { extraPaths } : {}),
            ...(checks.length ? { checksTotal: checks.length } : {}),
            ...(candidates && candidates > 1 ? { candidates } : {}),
          };
        }),
        cap,
      ],
      edges: buildDagEdges(plan.parts, whole.id),
    };
  if (!view.parts.length) {
    if (
      view.status === 'ready' ||
      view.status === 'accepted' ||
      view.status === 'refuted' ||
      view.status === 'observing' ||
      whole.turn?.kind === 'work' ||
      whole.turn?.kind === 'probe' ||
      whole.turn?.kind === 'check'
    ) {
      return {
        rows: [[whole.id]],
        blocks: [
          {
            id: whole.id,
            title: whole.title,
            cap: true,
            state: whole.state,
            note: wholeNote(view),
            ...(whole.turn?.agent ?? whole.builtBy ? { agent: whole.turn?.agent ?? whole.builtBy } : {}),
            ...(independentVerifier(whole) ? { verifier: independentVerifier(whole) } : {}),
          },
        ],
        edges: [],
      };
    }
    return ghosts;
  }
  const parts = view.parts.map(blockFromPart);
  const wholeChecksPassed = whole.verdicts.length
    ? whole.checks.filter((c) => whole.verdicts.find((v) => v.check === c.id)?.status === 'pass').length
    : undefined;
  return {
    rows: [...view.rows, [whole.id]],
    blocks: [
      ...parts,
      {
        ...cap,
        state: whole.state,
        note: wholeNote(view),
        ...(whole.turn?.agent ?? whole.builtBy ? { agent: whole.turn?.agent ?? whole.builtBy } : {}),
        ...(independentVerifier(whole) ? { verifier: independentVerifier(whole) } : {}),
        ...(whole.checks.length ? { checksTotal: whole.checks.length, checksPassed: wholeChecksPassed } : {}),
      },
    ],
    edges: buildDagEdges(view.parts, whole.id),
  };
}

function flattenParts(parts: GoalPartView[]): GoalPartView[] {
  return parts.flatMap((p) => [p, ...(p.children ? flattenParts(p.children) : [])]);
}

// The proposed parts until the owner agrees, then the real ones (including nested sub-claims).
export const partsIn = (view?: GoalPartsView): { id: string; title: string; needs: string[] }[] =>
  view?.plan?.parts ?? (view ? flattenParts(view.parts) : []);

// What a part has nothing to do with: neither below it nor resting on it.
export function unrelated(parts: { id: string; needs: string[] }[], picked?: string): Set<string> | undefined {
  if (!picked || !parts.some((part) => part.id === picked)) return;
  const byId = new Map(parts.map((part) => [part.id, part]));
  const down = new Set<string>();
  const visit = (id: string) => {
    if (down.has(id)) return;
    down.add(id);
    byId.get(id)?.needs.forEach(visit);
  };
  visit(picked);
  const up = new Set([picked]);
  for (let size = 0; size !== up.size; ) {
    size = up.size;
    for (const part of parts) if (part.needs.some((id) => up.has(id))) up.add(part.id);
  }
  return new Set(parts.map((part) => part.id).filter((id) => !down.has(id) && !up.has(id)));
}
