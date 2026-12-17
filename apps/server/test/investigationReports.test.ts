import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reportRequest, searchEvidence, attributionEvidence } from '../src/services/investigationReports.js';
const dates = '2026-11-30 2026-12-06 ';
const attribution = reportRequest('attribution', dates + 'sent_message /login')!;
const search = reportRequest('search', dates + '/game')!;

test('Scoped reads accept only short date windows and literal targets', () => {
  assert.ok(search && attribution);
  for (const arg of [
    '2026-01-01 2026-02-28 /game',
    '2026-02-29 2026-03-04 /game',
    '2026-03-03 2026-03-01 /game',
    dates + '/x?t=token',
    dates + '/.*',
    dates + 'https://other.example/path',
    dates + '/game /other',
  ])
    assert.equal(reportRequest('search', arg), undefined);
  assert.equal(reportRequest('attribution', dates + 'chat.* /login'), undefined);
});

test('Search separates property totals, path totals and withheld query data', async () => {
  const out = await searchEvidence({ host: 'example.org' }, search, async (name, args) => {
    if (name === 'list_sites')
      return [{ siteUrl: 'sc-domain:example.org' }, { siteUrl: 'sc-domain:other.example' }];
    assert.equal(args?.site_url, 'sc-domain:example.org');
    if (!args?.filters) return [{ clicks: 14, impressions: 15444, position: 32.1 }];
    assert.deepEqual(args.filters, [
      { dimension: 'page', operator: 'includingRegex', expression: '^https?://[^/]+/game(/|[?#]|$)' },
    ]);
    if ((args.dimensions as string[]).length) return [];
    return [{ clicks: 0, impressions: 0, position: 0 }];
  });
  assert.match(out.text, /15444 impressions/);
  assert.match(out.text, /0 impressions, CTR and position undefined/);
  assert.match(out.text, /No displayable query/);
  await assert.rejects(searchEvidence({ searchSite: 'sc-domain:example.org' }, search, async () => []));
});

test('Search returns bounded query labels without URLs, email addresses or extra fields', async () => {
  const out = await searchEvidence({ searchSite: 'sc-domain:example.org' }, search, async (_name, args) => {
    const totals = { clicks: 1, impressions: 10, position: 4 };
    return (args?.dimensions as string[]).length
      ? ['puzzle game', 'person@example.org', 'https://private.example', '123456789'].map((query) => ({
          ...totals,
          query,
          private: 'secret',
        }))
      : [totals];
  });
  assert.match(out.text, /puzzle game/);
  assert.doesNotMatch(out.text, /secret|private|person@|123456789/);
});

test('Attribution compares aggregate segments without silently dropping unattributed events', async () => {
  const row = (id: string, ...values: number[]) => ({
    dimensionValues: [{ value: id }],
    metricValues: values.map((value) => ({ value: String(value) })),
  });
  const reports = [
    [row('yes', 16, 28, 503), row('(not set)', 117, 111, 478), row('', 51, 51, 204)],
    [row('yes', 7, 1, 10), row('(not set)', 13, 13, 29)],
    [row('yes', 5, 18, 225), row('(not set)', 0, 1, 16)],
    [row('yes', 0, 17, 209), row('(not set)', 0, 1, 16)],
  ];
  const calls: unknown[] = [];
  const out = await attributionEvidence({ ga4Property: '123' }, attribution, async (name, args) => {
    assert.equal(name, 'run_report');
    assert.equal(args?.property_id, '123');
    assert.deepEqual(args?.dimensions, ['signedInWithUserId']);
    calls.push(args?.dimension_filter);
    return { rows: reports.shift() };
  });
  assert.match(JSON.stringify(calls[1]), /login/);
  assert.match(JSON.stringify(calls[3]), /hostName/);
  assert.match(out.caution!, /225 of 241/);
  assert.match(out.text, /User-ID \(not set\): 117 sessions/);
  assert.match(out.text, /User-ID \(blank\): 51 sessions/);
  assert.match(out.text, /No session join/);
  await assert.rejects(
    attributionEvidence({ ga4Property: '123' }, attribution, async () => ({
      rows: [row('yes', 5, 1, 2)],
      row_count: 2,
    }))
  );
});

import { indexEvidence, eventChannels } from '../src/services/investigationReports.js';

test('URL inspection is constrained to a project path and returns only current indexing facts', async () => {
  const config = { searchSite: 'sc-domain:example.org', host: 'example.org' };
  const out = await indexEvidence(config, '/game', async (tool, args) => {
    assert.equal(tool, 'inspect_url');
    assert.equal(args?.url, 'https://example.org/game');
    return [
      {
        inspectionResult: {
          indexStatusResult: {
            verdict: 'PASS',
            coverageState: 'Submitted and indexed',
            googleCanonical: 'https://example.org/game',
            referringUrls: ['private'],
          },
        },
      },
    ];
  });
  assert.match(out.text, /Canonical matches/);
  assert.doesNotMatch(out.text, /private/);
  let called = false;
  for (const path of ['//other.org/', '/game?secret', '/../etc', 'https://other.org'])
    await assert.rejects(
      indexEvidence(config, path, async () => {
        called = true;
      })
    );
  assert.equal(called, false);
});

test('GA4 channels keep scoped, bounded aggregate rows and preserve missing data', async () => {
  const row = (path: string) => ({
    dimension_values: [path, 'page_view', 'Organic Search'].map((value) => ({ value })),
    metric_values: [{ value: '10' }, { value: '11' }],
  });
  const out = await eventChannels({ ga4Property: '123' }, search, async (tool, args) => {
    assert.equal(tool, 'run_report');
    assert.deepEqual(args?.dimensions, ['pagePath', 'eventName', 'sessionDefaultChannelGroup']);
    assert.equal(args?.limit, 50);
    return [{ rows: [row('/game/play/'), row('/gameover'), row('/game?private=99'), row('/game/123456')] }];
  });
  assert.match(out.text, /game\/play\/ · page_view · Organic Search · 10 users · 11 events/);
  assert.doesNotMatch(out.text, /private|123456|gameover/);
  assert.match(out.text, /omitted/);
  const empty = await eventChannels({ ga4Property: '123' }, search, async () => ({ rows: [] }));
  assert.equal(empty.kind, 'context');
  assert.match(empty.text, /unknown/);
});

test('Scoped search preserves reported dates around an indexing change without inferring missing days', async () => {
  const report = await searchEvidence({ searchSite: 'sc-domain:example.org' }, search, async (_, args) => {
    const counts = { clicks: 0, impressions: 1, position: 6 };
    switch ((args?.dimensions as string[])[0]) {
      case 'date':
        return [
          { ...counts, keys: ['2026-12-04'] },
          { ...counts, date: '2026-12-01' },
          { ...counts, date: '2026-12-10' },
        ];
      case 'query':
        return [];
      default:
        return [{ ...counts, impressions: 2 }];
    }
  });
  assert.match(
    report.text,
    /2026-12-01 · 0 clicks, 1 impression,[\s\S]*2026-12-04 · 0 clicks, 1 impression,/
  );
  assert.doesNotMatch(report.text, /2026-12-02 ·|2026-12-10 ·/);
});
