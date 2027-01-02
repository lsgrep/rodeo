import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { SoloSession } from '@rodeo/protocol';
import { SoloQueue } from '../src/db/soloQueue.js';

test('cold recovery rolls back unlaunched rows and preserves uncertain attempts until explicitly resolved', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE solo_sessions (id TEXT PRIMARY KEY);
    INSERT INTO solo_sessions VALUES ('s');
    CREATE TABLE messages (id TEXT PRIMARY KEY, text TEXT);
  `);
  let queue = new SoloQueue(db);
  const id = queue.add('s', 'check', { prompt: 'check', imagePaths: [], attachmentDir: 'launch-abc123' });
  const transcript = () => db.prepare('SELECT text FROM messages ORDER BY rowid').all().map(r => r.text);
  const stage = (retry: boolean) => {
    const { userId, replyId } = queue.claim('s', id, retry);
    db.prepare("INSERT INTO messages VALUES (?, 'check'), (?, '…')").run(userId, replyId);
    assert.deepEqual(queue.list('s'), []);
    assert.equal(queue.remove('s', id), undefined);
    return replyId;
  };
  stage(false);
  queue = new SoloQueue(db);
  assert.deepEqual(transcript(), []);
  assert.deepEqual(queue.list('s'), [{ id, text: 'check' }]);

  const reply = stage(false);
  queue.dispatch(id, reply);
  assert.throws(() => queue.finish(id, reply, () => {
    db.prepare("UPDATE messages SET text = 'done' WHERE id = ?").run(reply);
    throw Error('failed to save');
  }), /failed to save/);
  assert.deepEqual(transcript(), ['check', '…']);
  queue = new SoloQueue(db);
  assert.equal(queue.first('s')?.interrupted, true);
  assert.match(String(transcript()[1]), /host stopped/);
  assert.throws(() => queue.claim('s', id, false), { statusCode: 409 });

  // Another crash during retry handoff must preserve the original attempt.
  stage(true);
  queue = new SoloQueue(db);
  assert.equal(transcript().length, 2);
  assert.equal(queue.first('s')?.interrupted, true);
  const skipped = queue.remove('s', id);
  assert.ok(skipped);
  assert.equal(skipped.attachmentDir, undefined);
  assert.equal(queue.has('s'), false);
});

test('Solo follow-ups queue during handoff, survive failure and resume from the head', { timeout: 15000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'rodeo-solo-messages-'));
  const data = join(home, 'data');
  Object.assign(process.env, {
    HOME: home, PATH: '/usr/bin:/bin', RODEO_DATA_DIR: data,
    RODEO_SEEDS_PATH: join(home, 'seeds.json'), RODEO_WORKSPACE_ROOTS: '',
  });
  const { createSessionHost } = await import('../src/index.js');
  const { RodeoDb } = await import('../src/db/database.js');
  const { PtyManager } = await import('../src/pty/ptyManager.js');
  const { RunAlerts } = await import('../src/cloud/runAlerts.js');
  const alerts = t.mock.method(RunAlerts.prototype, 'notify', () => {});
  const db = new RodeoDb(home);
  for (const id of ['s', 'other']) db.upsertSolo({
    id, nativeId: 'native-' + id, provider: 'codex', title: 'Task', origin: 'rodeo', cwd: home, summary: '',
    leaseMode: 'idle', diffStat: '', status: 'idle', updatedAt: id === 's' ? '2020-01-01T00:00:00Z' : '2021-01-01T00:00:00Z',
  });
  db.db.close();

  // Hold the first turn after recording the message, before launching a CLI.
  const handoff = Promise.withResolvers<void>();
  const starts: string[] = [];
  t.mock.method(PtyManager.prototype, 'releaseAgentPtysForTarget', async (id: string) => {
    starts.push(id);
    await handoff.promise;
    throw new Error('Test terminal disconnected');
  });
  let host = await createSessionHost(home, join(home, 'web'));
  t.after(async () => {
    handoff.resolve();
    await setImmediate();
    await host.close();
    await rm(home, { recursive: true, force: true });
  });
  const headers = { host: 'localhost:4310', authorization: 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim() };
  const post = (path: string, payload = {}) => host.app.inject({ method: 'POST', url: '/api/solos/' + path, headers, payload });
  const detail = async (): Promise<SoloSession> => (await host.app.inject({ url: '/api/sessions/s', headers })).json().solo;
  await host.app.ready();
  let sounds = 0;
  const hiddenPage = await host.app.injectWS('/ws?progress=summary', { headers });
  hiddenPage.on('message', (data: Buffer) => { if (JSON.parse(data.toString()).type === 'work.ready') sounds++; });
  assert.deepEqual((await post('s/messages', { text: 'First message' })).json(), { ok: true });
  const snapshot = (await host.app.inject({ url: '/api/snapshot', headers })).json();
  assert.equal(snapshot.runs[0].sessionId, 's');
  assert.equal(snapshot.runs[0].status, 'running');
  assert.equal(snapshot.runs[0].updatedAt, (await detail()).updatedAt);
  // A busy host advertises queue support before the first follow-up is sent.
  assert.deepEqual((await detail()).queuedMessages, []);
  assert.equal((await post('s/messages', { text: ' ' })).statusCode, 400);
  const second = (await post('native-s/messages', { text: 'Second', texts: ['exact notes'] })).json();
  assert.ok(second.ok && second.queued && second.queuedId);
  const third = (await post('s/messages', {
    images: ['data:image/png;base64,iVBORw0KGgo=', { name: 'notes.txt', base64: 'bm90ZXM=' }],
  })).json();
  assert.equal((await readdir(join(data, 'attachments'))).length, 1);
  assert.deepEqual((await post('other/messages', { text: 'Independent' })).json(), { ok: true });
  assert.deepEqual(starts, ['s', 'other']);
  const running = await detail();
  assert.deepEqual(running.messages?.map(m => m.text), ['First message', '…']);
  assert.deepEqual(running.queuedMessages, [
    { id: second.queuedId, text: 'Second · Pasted text' },
    { id: third.queuedId, text: '1 file · 1 image' },
  ]);
  assert.equal((await post('other/queue/' + third.queuedId + '/remove')).statusCode, 409);
  assert.equal((await post('s/queue/' + second.queuedId + '/resume')).statusCode, 409);
  handoff.resolve();
  await setImmediate();
  assert.equal((await detail()).status, 'error');
  assert.deepEqual(alerts.mock.calls.map(({ arguments: [event, id, details] }) => {
    assert.equal(details?.provider, 'codex');
    assert.ok(Number.isInteger(details.elapsedSeconds) && details.elapsedSeconds >= 0);
    return [event, id, details.queuePaused];
  }).sort(), [['failed', 'other', false], ['failed', 's', true]]);
  const approval = await host.app.inject({
    method: 'POST', url: '/api/approvals', headers,
    payload: { targetType: 'solo', targetId: 's', provider: 'codex', agentLabel: 'Test', title: 'Private', command: 'private', cwd: home },
  });
  assert.equal(approval.statusCode, 200);
  assert.deepEqual(alerts.mock.calls.at(-1)?.arguments, ['approval', 's', { provider: 'codex', review: 'command' }]);
  assert.equal(sounds, 3, 'a hidden page hears about every phone alert');
  hiddenPage.terminate();
  assert.deepEqual(starts, ['s', 'other']);

  await host.close();
  host = await createSessionHost(home, join(home, 'web'));
  headers.authorization = 'Bearer ' + (await readFile(join(data, 'auth.token'), 'utf8')).trim();
  assert.deepEqual((await detail()).queuedMessages, running.queuedMessages);
  assert.equal((await post('s/queue/' + third.queuedId + '/resume')).statusCode, 409);
  assert.equal((await post('s/queue/' + third.queuedId + '/remove')).statusCode, 200);
  assert.deepEqual(await readdir(join(data, 'attachments')), []);
  assert.equal((await post('s/queue/' + second.queuedId + '/resume')).statusCode, 200);
  assert.equal((await post('s/queue/' + second.queuedId + '/resume')).statusCode, 409);
  const resumed = await detail();
  assert.deepEqual(resumed.queuedMessages, []);
  assert.deepEqual(starts, ['s', 'other', 's']);
  assert.equal(resumed.messages?.[2].id, second.queuedId);
  assert.match(resumed.messages![2].text, /Second.*exact notes/s);

  // Mobile launches must preserve the selected permissions and pass native image paths.
  const { SessionOrchestrator } = await import('../src/orchestrator/sessionOrchestrator.js');
  const dispatch = t.mock.method(SessionOrchestrator.prototype, 'dispatchSolo', async () => resumed);
  const payload = {
    prompt: 'Inspect', autonomyMode: 'supervised', texts: ['exact notes'],
    images: ['data:image/png;base64,iVBORw0KGgo='],
  };
  assert.equal((await post('attachments', { ...payload, images: ['invalid'] })).statusCode, 400);
  assert.equal(dispatch.mock.calls.length, 0);
  assert.equal((await post('attachments', payload)).statusCode, 200);
  const [launch] = dispatch.mock.calls[0].arguments;
  assert.equal(launch.autonomyMode, 'supervised');
  assert.match(launch.prompt, /^Inspect.*exact notes.*image-1.png/s);
  assert.equal((await readFile(launch.imagePaths[0])).toString('base64'), 'iVBORw0KGgo=');
  dispatch.mock.mockImplementationOnce(async () => { throw Error('Unavailable'); });
  assert.equal((await post('attachments', payload)).statusCode, 500);
  assert.equal((await readdir(join(data, 'attachments'))).length, 1);

  // Inbox files reach the agent as local inputs, never as native images.
  const inbox = await host.app.inject({
    method: 'POST', url: '/api/runs/launch', headers,
    payload: { instruction: 'Check the notes', mode: 'solo', images: [{ name: 'notes.txt', base64: 'bm90ZXM=' }] },
  });
  assert.equal(inbox.statusCode, 200, inbox.body);
  assert.deepEqual(inbox.json().solo, resumed);
  const [task] = dispatch.mock.calls.at(-1)!.arguments;
  assert.deepEqual(task.imagePaths, []);
  assert.equal(await readFile(task.filePaths[0], 'utf8'), 'notes');
  assert.ok(task.prompt.includes(task.filePaths[0]));
});
