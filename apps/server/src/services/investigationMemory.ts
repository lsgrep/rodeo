import {
  evidenceReads,
  investigationKnowledge,
  type WorkRecord,
  type SupervisorPass,
  type EvidenceSource,
} from '@rodeo/protocol';

// Keep readings referenced by the best answer plus diverse, recent primary data.
// The complete ledger remains available by stable pass number even outside this prompt.
export function carryReadings(item: WorkRecord, sources: EvidenceSource[]) {
  const { ledger, best } = investigationKnowledge(item);
  const citations = new Set(best?.verification?.citations);
  const current = ledger.filter((l) => !l.previous);
  const pinned = ledger.filter(
    (l) =>
      (l.pass === best && citations.has('R1')) ||
      citations.has(l.id) ||
      (!!l.source.entryId && best?.sources.some((s) => s.entryId === l.source.entryId && citations.has(s.id)))
  );
  const kept = new Set<string>();
  for (const row of [
    ...pinned,
    ...current.filter((l) => l.source.kind === 'report').slice(0, 8),
    ...current,
  ]) {
    if (kept.size >= 16) break;
    const s = row.source;
    if (
      kept.has(row.id) ||
      row.pass.recorded ||
      row.pass.activity.at(-1)?.kind === 'warning' ||
      (s.entryId && sources.some((o) => o.entryId === s.entryId))
    )
      continue;
    kept.add(row.id);
    sources.push({ ...s, id: row.id, seriesId: undefined });
  }
}

// A manual step can always retry. Automatic continuations should not spend quota
// on the same failed lookup within an hour on unchanged inputs.
export function recentMisses(item: WorkRecord, job: SupervisorPass) {
  const misses = new Map<string, string>();
  for (const p of item.passes ?? []) {
    const r = p.route;
    if (!r || p === job || p.basis !== job.basis || !evidenceReads.some((a) => a === r.action)) continue;
    if (job.loop?.recheck && job.loop.id !== p.loop?.id) continue;
    const age = Date.parse(job.at) - Date.parse(p.at);
    if (age < 0 || age >= 3600000) continue;
    const key = r.action + '/' + r.argument.toLowerCase();
    if (p.observation && p.observation.kind !== 'context') misses.delete(key);
    else if (p.observation?.kind === 'context' || (p.stage === 'collect' && p.status === 'failed'))
      misses.set(key, p.at);
  }
  return misses;
}

export function planningMemory(item: WorkRecord, job: SupervisorPass) {
  const { result, hypotheses, ledger, strategy } = investigationKnowledge(item);
  return {
    workingCriteria: strategy?.criteria,
    provisionalResult: result,
    hypotheses: [...hypotheses]
      .reverse()
      .sort((a, b) => Number(b.status === 'Conflicting') - Number(a.status === 'Conflicting'))
      .slice(0, 16)
      .map((h) => ({ statement: h.statement, test: h.test, status: h.status })),
    readings: ledger
      .filter((l) => !l.previous)
      .slice(0, 40)
      .map((l) => ({
        id: l.id,
        source: l.source.label,
        at: l.at,
        provided: job.sources.some((s) => s.id === l.id),
      })),
    unavailableReads: [...recentMisses(item, job)].slice(-30),
  };
}
