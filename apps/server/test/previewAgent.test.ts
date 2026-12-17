import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { agentNames, initialAgents, type UpgradeStreamEvent } from '@rodeo/protocol';

test('definition and upgrade previews use the selected restricted CLI through scope, planning and review', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rodeo-previews-'));
  process.env.HOME = process.env.RODEO_DATA_DIR = home;
  process.env.RODEO_SEEDS_PATH = join(home, 'seeds.json');
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const provider = require('node:path').basename(process.argv[1]);
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const prompt = provider === 'agy' ? JSON.parse(input).message.content.replace('[Rodeo internal planning session]\\n', '') : input;
const scope = prompt.startsWith('Identify the smallest scope');
const audit = prompt.startsWith('Review a proposed Rodeo upgrade');
const routine = prompt.startsWith('Draft one new Rodeo routine');
const goal = prompt.startsWith('Draft one new Rodeo goal');
const blueprint = prompt.startsWith('You are the Rodeo Goal');
const stage = blueprint ? 'blueprint' : scope ? 'scope' : audit ? 'audit' : routine ? 'routine' : goal ? 'goal' : 'plan';
fs.appendFileSync(process.env.HOME + '/calls', JSON.stringify({provider,args,stage})+'\\n');
if (prompt.includes('simulate-failure')) process.exit(1);
const answer = blueprint ? {tag:'Sample',description:'Test',blueprint:{objective:'Test',groundTruthHarvest:'Check',traceForensics:'Trace',mutationRules:'Edit',fitnessGates:'Verify',promotionGate:'Review'}} : scope ? {matches:[]} : audit ? {issues:[]} :
 routine ? {title:'Verify',triggerKind:'manual',promptTemplate:'Verify the result'} :
 goal ? {title:'Growth',brief:'Grow the product',metrics:[]} :
 {edits:[{kind:'agent',id:'defaults',patch:{provider:provider==='claude'?'codex':'claude'}}]};
const text = JSON.stringify(answer);
if(provider==='codex') fs.writeFileSync(args[args.indexOf('--output-last-message')+1], text);
else if(provider==='agy') console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:text}}));
else if(args.includes('stream-json')) console.log(JSON.stringify({type:'result',subtype:'success',result:text}));
else console.log(text);
`;
  for (const name of ['claude', 'codex', 'agy']) writeFileSync(join(bin, name), script, { mode: 0o755 });
  const { RodeoDb, RODEO_HOME } = await import('../src/db/database.js');
  assert.equal(RODEO_HOME, home);
  const { registerDefinitionRoutes } = await import('../src/definitionRoutes.js');
  const { draftStructuredRsiBlueprint } = await import('../src/orchestrator/rsiDrafter.js');
  const { registerUpgradeRoutes } = await import('../src/upgradeRoutes.js');
  const { resolveCliBinary } = await import('../src/adapters/cliRunner.js');
  const db = new RodeoDb(home);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.db.close();
    rmSync(home, { recursive: true, force: true });
  });
  registerDefinitionRoutes(app, db, () => assert.fail('unexpected save'));
  registerUpgradeRoutes(app, db, () => assert.fail('unexpected save'));
  const draft = (kind: string, prompt: string) =>
    app.inject({ method: 'POST', url: '/api/definitions/draft', payload: { kind, prompt } });
  for (const provider of ['claude', 'codex', 'agy'] as const)
    assert.equal(resolveCliBinary(provider), join(bin, provider));
  for (const provider of ['codex', 'agy', 'claude'] as const) {
    writeFileSync(join(home, 'calls'), '');
    const settings = { ...initialAgents, provider, [provider]: { model: 'sample-model', effort: 'high' } };
    db.versions.commit('Set default', () => db.versions.writeAgents(settings));
    const baseVersion = db.versions.current();
    assert.equal((await draft('goal', 'Reach 1500 users and 50 DAU')).statusCode, 200);
    assert.equal((await draft('goal', 'Grow the product')).json().title, 'Growth');
    assert.equal((await draft('routine', 'Verify the result')).json().provider, provider);
    const blueprint = { title: 'Test', targetRepo: home, goalHint: 'Test', settings };
    assert.equal((await draftStructuredRsiBlueprint(blueprint)).tag, 'Sample');
    const fallback = await draftStructuredRsiBlueprint({ ...blueprint, title: 'simulate-failure' });
    assert.match(fallback.warning!, /built-in template/);
    const response = await app.inject({
      method: 'POST',
      url: '/api/upgrades/preview',
      headers: { accept: 'application/x-ndjson' },
      payload: {
        baseVersion,
        mentions: [{ kind: 'agent', id: 'defaults' }],
        prompt: 'Change the default agent. ' + 'Keep existing assignments. '.repeat(12),
      },
    });
    const frames: UpgradeStreamEvent[] = response.body
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.equal(frames.at(-1)?.type, 'preview', JSON.stringify(frames.at(-1)));
    const steps = frames.flatMap((f) => (f.type === 'activity' ? [f.event] : []));
    assert.ok(
      steps.some(
        (e) => e.provider === provider && e.title === agentNames[provider] + ' · sample-model · high effort'
      )
    );
    assert.ok(steps.some((e) => e.title.startsWith(agentNames[provider] + ' is planning changes')));
    assert.equal(db.versions.current(), baseVersion);
    assert.deepEqual(db.versions.agents(), settings);
    assert.equal((await draft('routine', 'simulate-failure')).statusCode, 502);
    const calls = readFileSync(join(home, 'calls'), 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    assert.deepEqual(
      calls.map((c) => c.stage),
      ['goal', 'routine', 'blueprint', 'blueprint', 'scope', 'plan', 'audit', 'routine']
    );
    for (const call of calls) {
      assert.equal(call.provider, provider);
      const args = call.args;
      assert.equal(args[args.indexOf('--model') + 1], 'sample-model');
      if (provider === 'codex') {
        for (const flag of [
          'read-only',
          '--ignore-user-config',
          '--ephemeral',
          'shell_tool',
          'model_reasoning_effort="high"',
        ])
          assert.ok(args.includes(flag));
        assert.ok(!args.includes('--output-schema'));
      } else {
        assert.equal(args[args.indexOf('--effort') + 1], 'high');
        if (provider === 'claude')
          assert.ok(args.includes('--restricted') && args.includes('--strict-mcp-config'));
        else assert.ok(args.includes('--sandbox') && args.some((s: string) => s.includes('mcp(*)')));
      }
    }
  }
});
