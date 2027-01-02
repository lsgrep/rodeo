import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project, RunRecord } from '@rodeo/protocol';
import { RunListItem, runOriginTag, sidebarRunRows } from '../src/components/RunListItem.tsx';

const run: RunRecord = {
  id: 'run-1', projectId: 'project-1', sessionKind: 'solo', provider: 'codex',
  origin: 'quick_launch', originLabel: 'Rodeo · Solo', title: 'Add Google Sign-In',
  status: 'completed', instruction: '', repoPath: '', diffStat: '', outcomeSummary: '',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

const rodeo: Pick<Project, 'name' | 'emblem' | 'icon'> = { name: 'Rodeo', emblem: 'rodeo' };

test('the sidebar follows live session activity without changing the snapshot or promoting heartbeats', () => {
  const base = Date.parse(run.updatedAt);
  const at = (seconds: number) => new Date(base + seconds * 1000).toISOString();
  const runs: RunRecord[] = [
    { ...run, id: 'finished', updatedAt: at(60) },
    { ...run, id: 'new', status: 'running', updatedAt: at(30) },
    { ...run, id: 'old', sessionId: 'solo', updatedAt: at(10) },
  ];
  const tool = { phase: 'tool_running', startedAtMs: base + 20000, lastEventAtMs: base + 40000 } as const;
  const rows = sidebarRunRows(runs, { solo: tool });
  assert.deepEqual(rows.map(row => row.run.id), ['old', 'new', 'finished']);
  assert.equal(rows[0].phase, 'Using tool');
  assert.equal(rows[0].run.updatedAt, at(40));
  assert.equal(runs[2].updatedAt, at(10));

  const reply = { ...tool, phase: 'responding', lastEventAtMs: base + 50000 } as const;
  const next = sidebarRunRows(runs, { new: reply, solo: { ...tool } });
  assert.deepEqual(next.map(row => row.run.id), ['new', 'old', 'finished']);
  assert.equal(next[0].run.updatedAt, at(50));
  assert.deepEqual(sidebarRunRows(runs, {}).map(row => row.run.id), ['new', 'finished', 'old']);
});

test('active runs keep their saved order on ties and stale progress cannot roll back a newer update', () => {
  const runs: RunRecord[] = [
    { ...run, id: 'idle', status: 'idle' },
    { ...run, id: 'pair', status: 'collaborating' },
    { ...run, id: 'work', status: 'running' },
  ];
  const rows = sidebarRunRows(runs, { work: { phase: 'waiting_api', startedAtMs: 1, lastEventAtMs: 2 } });
  assert.deepEqual(rows.map(row => row.run.id), ['pair', 'work', 'idle']);
  assert.equal(rows[1].run.updatedAt, run.updatedAt);
});

function render(changes: Partial<RunRecord>, phase = '', project = rodeo) {
  return renderToStaticMarkup(createElement(RunListItem, {
    run: { ...run, ...changes }, project, selected: true, phase, onSelect() {},
  }));
}

function visibleText(html: string) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

test('the agent and Solo sit above the title, with the project once beside the status below', () => {
  const html = render({});
  const visible = visibleText(html);
  assert.match(visible, /^Codex Solo .* Add Google Sign-In Rodeo completed$/);
  assert.equal(visible.match(/Rodeo/g)?.length, 1);
  assert.doesNotMatch(html, /<a /);
});

test('the project shows its own icon next to its name', () => {
  assert.match(render({}), /class="run-project" title="Rodeo"[^>]*><span [^>]*rodeo-mark[^>]*><\/span><span>Rodeo</);
  const dataUrl = 'data:image/png;base64,AAAA';
  const html = render({}, '', { name: 'Storefront', emblem: 'generic', icon: { kind: 'image', source: 'repo', dataUrl } });
  assert.match(html, /class="run-project" title="Storefront"[^>]*><img src="data:image\/png;base64,AAAA"[^>]*\/><span>Storefront</);
});

test('a run whose project was deleted keeps its status without an empty project label', () => {
  const html = renderToStaticMarkup(createElement(RunListItem, { run, selected: false, phase: '', onSelect() {} }));
  assert.match(visibleText(html), /Add Google Sign-In completed$/);
  assert.doesNotMatch(html, /run-project/);
});

test('auto-linked runs keep the ticket outside the run button alongside live activity', () => {
  const html = render({
    origin: 'discovered_cli', originLabel: 'CLI Discovered · Auto-linked',
    ticket: {
      id: 'issue-42', source: 'github', reference: 'org/repo#42',
      url: 'https://github.com/org/repo/issues/42',
    },
  }, 'Thinking');
  assert.match(html, />Auto-linked<.*<time /);
  const [button, caption] = html.split('</button>');
  assert.doesNotMatch(button, /<a /);
  assert.match(caption, /<a .*href="https:\/\/github.com\/org\/repo\/issues\/42" target="_blank"/);
  assert.match(caption, />Rodeo<.*org\/repo#42.*<\/a>.*Thinking/);
  assert.doesNotMatch(caption, /completed|Auto-linked/);
});

test('pipeline tags omit the brand while routine labels retain their meaning', () => {
  assert.equal(runOriginTag({ ...run, sessionKind: 'pipeline', originLabel: 'Rodeo Pipeline' }), 'Pipeline');
  assert.equal(runOriginTag({ ...run, origin: 'routine_fix', originLabel: 'Failed routine' }), 'Failed routine');
});
