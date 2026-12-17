import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('approach card summaries are clipped on a word boundary with an ellipsis', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rodeo-approach-card-'));
  process.env.HOME = dataDir;
  process.env.RODEO_DATA_DIR = dataDir;

  const { parseApproachCard } = await import('../src/orchestrator/pipelineOrchestrator.js');

  const longSummary = Array.from({ length: 80 }, (_, i) => `Finding${i}`).join(' ');
  const raw = `Report body.\n\nRODEO_APPROACH_JSON: ${JSON.stringify({
    summary: longSummary,
    mechanism: longSummary,
    tradeoffs: longSummary,
  })}`;
  const card = parseApproachCard(raw, []);

  for (const field of [card.summary, card.mechanism, card.tradeoffs]) {
    assert.ok(field.endsWith('…'), `expected ellipsis, got: ${field.slice(-24)}`);
    const words = field.slice(0, -1).trim().split(' ');
    assert.match(words.at(-1)!, /^Finding\d+$/, 'last word must be whole');
    assert.ok(longSummary.includes(field.slice(0, -1).trim()));
  }
  assert.ok(card.summary.length <= 420);

  const short = parseApproachCard(
    `RODEO_APPROACH_JSON: ${JSON.stringify({ summary: 'Short finding.', mechanism: 'M', tradeoffs: 'T' })}`,
    []
  );
  assert.equal(short.summary, 'Short finding.');
});
