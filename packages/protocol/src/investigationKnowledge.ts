import { citedEvidence, findingFor, type Finding } from './goalGraph.js';
import {
  canAnswer,
  nativeReadings,
  sessionPartial,
  currentAnswer,
  type WorkRecord,
  type SupervisorPass,
  type EvidenceSource,
} from './investigation.js';

// The pass log is append-only. Derive the current view from it so older installations
// need no migration and inspecting an earlier pass still shows its original inputs.
export function problemContract(item: WorkRecord) {
  const active = item.findings.filter((f) => !f.retiredAt);
  const criteria = active.findLast((f) => f.kind === 'constraint' && f.source === 'Success criteria');
  const guidance = active.filter(
    (f) =>
      f !== criteria &&
      (f.kind === 'constraint' ||
        (f.kind === 'direction' && f.target === 'investigation') ||
        (f.kind === 'observation' && f.source === 'Owner note'))
  );
  return {
    question: item.title,
    criteria: criteria?.text,
    guidance: guidance.map(({ id, text }) => ({ id, text })),
  };
}

export type Reading = {
  id: string;
  at: string;
  pass: SupervisorPass;
  source: EvidenceSource;
  previous: boolean;
};
export function evidenceLedger(item: WorkRecord) {
  const ledger: Reading[] = [];
  const active = new Set(item.findings.filter((f) => !f.retiredAt).map((f) => f.id));
  const latest = new Set<string>();
  const passes = item.passes ?? [];
  for (let i = passes.length - 1; i >= 0; i--) {
    const pass = passes[i];
    if (pass.recorded && !active.has(pass.recorded.findingId)) continue;
    for (const source of [pass.observation, ...nativeReadings(pass, i)]) {
      if (!source || source.kind === 'context') continue;
      const id = source.nativeReference ? source.id : 'T' + (i + 1);
      const key = source.seriesId ?? source.kind + '/' + source.label;
      ledger.push({ id, at: pass.at, pass, source, previous: latest.has(key) });
      if (pass.activity.at(-1)?.kind !== 'warning') latest.add(key);
    }
  }
  return ledger;
}

type Hypothesis = {
  statement: string;
  test: string;
  status: 'Open' | 'Narrowed' | 'Supported' | 'Ruled out' | 'Conflicting';
  checks: SupervisorPass[];
};
export function investigationKnowledge(item: WorkRecord) {
  const ledger = evidenceLedger(item);
  const active = new Set(ledger.map((l) => l.pass));
  // A design round based on an accepted answer does not change its evidence.
  const head = item.passes?.at(-1);
  const plan = item.actionPlans?.at(-1);
  const accepted =
    currentAnswer(item) ??
    (head?.recorded?.resolved &&
    head.basis + 1 === item.basis &&
    plan?.head === head.id &&
    plan.basis === item.basis &&
    plan.round === item.rounds.length
      ? head
      : undefined);
  const steps = (item.passes ?? []).filter(
    (p) =>
      p.basis === (accepted?.basis ?? item.basis) &&
      (!p.observation || active.has(p) || p.observation.kind === 'context') &&
      (!p.recorded || p === accepted)
  );
  const latest = steps.at(-1);
  const hypotheses = new Map<string, Hypothesis>();
  // Old records have no stable hypothesis identity. Group their checks by
  // the source being tested instead of treating every rewording as a branch.
  const paths = new Map<string, Hypothesis>();
  let best = accepted;
  let score = best ? Infinity : 0;
  let checked: SupervisorPass | undefined;
  let strategy: NonNullable<SupervisorPass['route']>['strategy'];
  for (const p of steps) {
    const r = p.route,
      v = p.verification;
    if (!r) continue;
    if (r.strategy) strategy = r.strategy;
    if (!r.strategy && r.action !== 'ask' && r.action !== 'blocked') {
      const source = p.sources.find(
        (s) => s.kind === 'report' && s.id.startsWith('T') && v?.citations.includes(s.id)
      );
      const key =
        r.action === 'answer' && source
          ? source.id
          : r.action === 'analytics' && p.observation
            ? 'T' + ((item.passes?.indexOf(p) ?? 0) + 1)
            : r.action + '/' + r.argument.toLowerCase();
      const path: Hypothesis = paths.get(key) ?? {
        statement: r.question,
        test: r.stopIf,
        status: 'Open',
        checks: [],
      };
      path.checks.push(p);
      if (v?.verdict === 'supported') path.status = 'Supported';
      else if (path.status === 'Open' && v?.advances) path.status = 'Narrowed';
      paths.set(key, path);
    }
    const alternatives = r.strategy?.alternatives ?? [];
    for (const [i, a] of alternatives.entries()) {
      const key = a.statement.trim().toLowerCase();
      const h: Hypothesis = hypotheses.get(key) ?? { ...a, status: 'Open', checks: [] };
      if (i === 0 && r.action !== 'blocked' && r.action !== 'ask') {
        h.test = a.test;
        h.checks.push(p);
        const impact = v?.assessment?.impact;
        if (v?.reconciliation?.status === 'conflict') h.status = 'Conflicting';
        else if (v?.citations.length && impact === 'supports') {
          h.status = h.status === 'Ruled out' || h.status === 'Conflicting' ? 'Conflicting' : 'Supported';
        } else if (v?.citations.length && impact === 'eliminates') {
          h.status = h.status === 'Supported' || h.status === 'Conflicting' ? 'Conflicting' : 'Ruled out';
        } else if (v?.advances && h.status === 'Open') h.status = 'Narrowed';
      }
      hypotheses.set(key, h);
    }
    if (!v) continue;
    checked = p;
    const cited = citedEvidence(p);
    if (!cited.length) continue;
    // A later failed lookup must not replace the strongest supported partial answer.
    const strength = canAnswer(item, p)
      ? 6
      : v.assessment && v.advances && v.assessment.needs !== 'live-site' && v.assessment.needs !== 'database'
        ? 5
        : v.verdict === 'supported' && p.observation?.kind === 'report'
          ? 4
          : v.verdict === 'supported'
            ? 3
            : v.advances
              ? 2
              : 1;
    // A newly disputed measurement must supersede a historical success.
    if (
      !accepted &&
      (sessionPartial(p) ||
        v.reconciliation?.status === 'conflict' ||
        p.observation?.caution ||
        v.verdict === 'contradicted')
    ) {
      best = p;
      score = 5;
    } else if (strength >= score) {
      best = p;
      score = strength;
    }
  }
  const verified = !!best && canAnswer(item, best);
  const v = best?.verification;
  const last = checked?.verification;
  const blocked = latest?.route?.action === 'blocked';
  const open = latest?.loop?.outcome === 'input';
  const result = {
    answer: v?.assessment?.answer ?? v?.conclusion,
    gap: verified ? undefined : blocked ? latest.route?.reason : (last?.assessment?.gap ?? last?.limit),
    needs: last?.assessment?.needs,
    next: verified
      ? undefined
      : open || blocked
        ? latest.route?.argument
        : (last?.assessment?.next ?? last?.next),
    verified,
  };
  return {
    contract: problemContract(item),
    ledger,
    strategy,
    hypotheses: [...hypotheses.values()],
    paths: [...paths.values()],
    best,
    checked,
    latest,
    result,
  };
}

export function actionBasis(item: WorkRecord) {
  const { latest, best, checked, result } = investigationKnowledge(item);
  if (!latest || latest !== item.passes?.at(-1) || !result.answer || !best) return;
  const inputs: Finding[] = [];
  const sources = [];
  for (const pass of new Set([best, checked])) {
    if (!pass) continue;
    const finding = findingFor(item, pass);
    if (!finding) continue;
    inputs.push(finding);
    for (const s of finding.evidence) {
      sources.push({
        id: 'C' + (item.passes!.indexOf(pass) + 1) + '/' + s.id,
        passId: pass.id,
        label: s.label,
      });
    }
  }
  const primary = inputs.find((f) => f.passId === best.id);
  if (!primary) return;
  return {
    inputs,
    passId: latest.id,
    head: latest.id,
    answer: primary.answer,
    verified: primary.status === 'verified',
    gap: result.gap,
    sources,
  };
}
