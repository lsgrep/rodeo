import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agyLogFailure } from '../src/services/agyFailure.js';
import { agyDesigner, agySession } from '../src/services/agyDesigner.js';

test('Antigravity uses a restricted structured print turn, private stdin and only the final answer', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-agy-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'agy');
  await writeFile(
    bin,
    `#!/usr/bin/env node
const assert=require('node:assert/strict'),argv=process.argv;
const opt=name=>argv[argv.indexOf(name)+1];
assert.equal(opt('--mode'),'plan');
assert.equal(opt('--effort'),'high');
assert.equal(opt('--model'),'example');
assert(argv.includes('--sandbox')&&!argv.includes('--dangerously-skip-permissions'));
assert(JSON.parse(opt('--settings')).permissions.deny.includes('mcp(*)'));
assert.equal(opt('--input-format'),'stream-json');
assert.equal(opt('--output-format'),'stream-json');
assert.equal(JSON.parse(opt('--json-schema')).type,'object');
assert(!argv.join(' ').includes('private text'));
const input=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
assert.equal(input.event,'user');
assert(input.message.content.startsWith('[Rodeo internal planning session]\\n'));
input.message.content=input.message.content.split('\\n').slice(1).join('\\n');
console.log(JSON.stringify({event:'step_update',step_update:{text_delta:'private text'}}));
if(input.message.content==='limit'){
  console.error('private token');
  console.log(JSON.stringify({event:'result',result:{status:'ERROR',error:{message:'Your AI credits balance is too low to continue.',code:429}}}));
  process.exitCode=1;
  return;
}
if(input.message.content==='unknown'){
  console.error('private credentials');
  process.exitCode=17;
  return;
}
const ok=input.message.content==='private text';
console.log(JSON.stringify({event:'result',result:{status:ok?'SUCCESS':'ERROR',structured_output:{name:'Idea'},response:'private text'}}));
`,
    { mode: 0o755 }
  );
  const invoke = agyDesigner({ model: 'example', effort: 'high' }, bin);
  const events: unknown[] = [];
  assert.deepEqual(await invoke('private text', (e) => events.push(e), { type: 'object' }), {
    name: 'Idea',
  });
  assert.match(JSON.stringify(events), /Idea/);
  assert.doesNotMatch(JSON.stringify(events), /private text/);
  await assert.rejects(
    invoke('bad', () => {}, { type: 'object' }),
    /failed turn/
  );
  for (const [prompt, pattern] of [
    ['limit', /insufficient AI credits .*HTTP 429/],
    ['unknown', /exit 17/],
  ] as const) {
    await assert.rejects(
      invoke(prompt, (e) => events.push(e), { type: 'object' }),
      (e: Error) => {
        assert.match(e.message, pattern);
        assert.doesNotMatch(e.message, /private/);
        return true;
      }
    );
  }
  assert.doesNotMatch(JSON.stringify(events), /private/);
  await assert.rejects(
    agyDesigner({ model: '', effort: '' }, null)('text', () => {}, {}),
    /unavailable/
  );
});

test('Historical diagnostics require a matching isolated CLI failure, never unrelated startup warnings', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-agy-log-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const logs = join(dir, '.gemini/antigravity-cli/log');
  await mkdir(logs, { recursive: true });
  const path = join(logs, 'cli-20261213_034444.log');
  const at = new Date(2026, 11, 13, 3, 44, 44).getTime();
  const start =
    'rodeo-agy-AbC123 not logged in\nSuccessfully registered JSON schema on the backend: "hypothesis" "stopIf"\n';
  await writeFile(path, start);
  await utimes(path, new Date(at + 500), new Date(at + 500));
  assert.equal(await agyLogFailure(at, at + 4000, undefined, dir), undefined);
  await writeFile(
    path,
    start +
      'HTTP 429\nPrint mode: run ended with error and no response: Your AI credits balance is too low to continue. private text'
  );
  await utimes(path, new Date(at + 500), new Date(at + 500));
  const reason = await agyLogFailure(at, at + 4000, undefined, dir);
  assert.match(reason!, /insufficient AI credits .*HTTP 429/);
  assert.doesNotMatch(reason!, /private|authenticate/);
  assert.equal(await agyLogFailure(at - 100, at + 4000, 'rodeo-agy-AbC123', dir), reason);
  assert.equal(await agyLogFailure(at, at + 4000, 'rodeo-agy-xyz456', dir), undefined);
  assert.equal(await agyLogFailure(at + 900, at + 4000, undefined, dir), undefined);
});

test('Antigravity reads and concludes in the same restricted process', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'rodeo-agy-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'agy');
  await writeFile(
    bin,
    `#!/usr/bin/env node
const assert=require('node:assert/strict');
assert(process.argv.includes('--sandbox'));
assert(JSON.parse(process.argv[process.argv.indexOf('--settings')+1]).permissions.deny.includes('command(*)'));
let turn=0;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const input=JSON.parse(line).message.content;
  if(!turn) assert(input.includes('[Rodeo internal planning session]'));
  else assert(input.endsWith('Reading '+turn));
  const value=turn++<2?{action:'inspect',argument:'term'+turn,question:'What changed?'}:{outcome:'partial'};
  console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:JSON.stringify(value)}}));
});
`,
    { mode: 0o755 }
  );
  const terms: string[] = [];
  const result = await agySession(
    { model: '', effort: '' },
    'Test session',
    { type: 'object' },
    async (request) => {
      terms.push(request.argument);
      return 'Reading ' + terms.length;
    },
    AbortSignal.timeout(5000),
    bin
  );
  assert.deepEqual(terms, ['term1', 'term2']);
  assert.deepEqual(result, { outcome: 'partial' });
});
