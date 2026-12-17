import { investigationTools } from '../src/services/investigationReports.js';
import { dailyAudience, inspectTracked } from '../src/services/investigationEvidence.js';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gaProperty, searchReport } from '../src/services/localReports.js';
import {
  productReport,
  reportConnections,
  reportSettings,
  setupNeeded,
} from '../src/services/productReport.js';

test('reports refuse ambiguous or unrelated MCP properties and honor explicit project overrides', async () => {
  const inventory = async () => [
    {
      property_summaries: [
        { display_name: 'a.example', property: 'properties/111' },
        { display_name: 'a.example', property: 'properties/222' },
        { display_name: 'Beta', property: 'properties/333' },
      ],
    },
  ];
  await assert.rejects(gaProperty({ host: 'a.example' }, inventory));
  await assert.rejects(gaProperty({ name: 'bet' }, inventory));
  assert.equal(await gaProperty({ name: 'beta' }, inventory), '333');
  assert.equal(await gaProperty({ host: 'a.example', ga4Property: '222' }, inventory), '222');
  await assert.rejects(
    searchReport({ host: 'a.example' }, { startDate: '2026-12-05', endDate: '2026-12-11' }, async () => [
      { siteUrl: 'sc-domain:other.example' },
    ])
  );
});

test('local stdio reports resolve by project, isolate secrets and count sessions with a chat event', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rodeo-mcp-test-'));
  const original = { ...process.env };
  const updates = {
    HOME: dir,
    RODEO_DATA_DIR: dir,
    NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'secret-test-value',
  };
  Object.assign(process.env, updates);
  t.after(() => {
    for (const key of Object.keys(updates)) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const root = join(dir, 'alpha');
  mkdirSync(join(root, 'lib'), { recursive: true });
  mkdirSync(join(root, 'supabase', '.temp'), { recursive: true });
  writeFileSync(join(root, 'AGENTS.md'), '**Live URL**: https://alpha.example');
  writeFileSync(join(root, 'lib', 'analytics.ts'), "type Event = 'chat_message_sent';");
  writeFileSync(join(root, 'supabase', '.temp', 'project-ref'), 'abcdefghijklmnopqrst');
  // A minimal stdio server exercises the same protocol and result shapes as both Google servers.
  const program = join(dir, 'fixture.cjs');
  writeFileSync(
    program,
    `
    const methods = {
      get_account_summaries: () => [[{property_summaries:[
        {display_name:'other.example',property:'properties/111'},
        {display_name:'Alpha.example',property:'properties/222'}
      ]}]],
      list_sites: () => [{siteUrl:'sc-domain:other.example'},{siteUrl:'sc-domain:alpha.example'}],
      run_report: args => {
        const chat=args.dimension_filter?.filter;
        if(args.date_ranges[0].start_date==='14daysAgo'){
          if(args.date_ranges[0].end_date!=='yesterday'||args.property_id!=='222'||args.metrics.join()!=='totalUsers,activeUsers'||args.dimensions.join()!=='date')throw Error();
          const pair=args.dimension_filter?.and_group?.expressions;
          const base=pair?.[0]?.filter??chat;
          const path=base.field_name==='pagePath';
          if(pair&&(!path||pair.length!==2||pair[1].filter.field_name!=='eventName'||pair[1].filter.string_filter.value!=='page_view'||pair[1].filter.string_filter.match_type!=='EXACT'))throw Error();
          if(path?(base.string_filter.value!=='/traveler/play'||base.string_filter.match_type!=='BEGINS_WITH'):
            (chat.field_name!=='eventName'||chat.string_filter.value!=='traveler_game_loaded'||chat.string_filter.match_type!=='EXACT'))throw Error();
          return [{row_count:1,rows:[{dimension_values:[{value:'20261206'}],metric_values:[{value:pair?'3':path?'4':'2'},{value:'1'}]}]}];
        }
        if(args.property_id!=='222'||args.date_ranges[0].start_date!=='2026-12-05')throw Error();
        if(chat && (chat.field_name!=='eventName'||chat.string_filter.value!=='chat_message_sent'||args.metrics.join()!=='sessions'))throw Error();
        if(args.dimensions[0]==='date'){
          const values=chat?['1']:['3','4'];
          return [{row_count:1,rows:[{dimension_values:[{value:'20261206'}],metric_values:values.map(value=>({value}))}]}];
        }
        const values=chat?['2']:['25','31'];
        return [{row_count:1,rows:[{metric_values:values.map(value=>({value}))}]}];
      },
      search_analytics: args => {
        if(args.site_url!=='sc-domain:alpha.example'||args.end_date!=='2026-12-11')throw Error();
        if(args.dimensions[0]==='date')return [{date:'2026-12-06',clicks:0,impressions:12}];
        return [{clicks:3,impressions:50}];
      }
    };
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)return;
      let result;
      if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};
      else if(method==='tools/list'){
        const names=params?.cursor ? ['list_sites','search_analytics'] : ['run_report','get_account_summaries','unrelated'];
        result={tools:names.map(name=>({name,inputSchema:{type:'object'},description:'private description'})),...(!params?.cursor && {nextCursor:'page2'})};
      }
      else {
        const data=methods[params.name](params.arguments);
        result={content:data.map(item=>({type:'text',text:JSON.stringify(item)}))};
      }
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `
  );
  const local = {
    command: process.execPath,
    args: [program],
    env: { GOOGLE_SA_KEY: 'private-file-path' },
  };
  writeFileSync(
    join(dir, '.claude.json'),
    JSON.stringify({ mcpServers: { 'google-analytics': local, 'search-console': local } })
  );
  const project = { name: 'Alpha', primaryRepo: root };
  const visits = await dailyAudience('alpha', project, '/traveler/play');
  assert.match(visits.text, /2026-12-06 · 4 total, 1 active/);
  assert.match(visits.text, /page_view events only:[\s\S]*2026-12-06 · 3 total, 1 active/);
  assert.match((await dailyAudience('alpha', project, 'traveler_game_loaded')).text, /2026-12-06 · 2/);
  await assert.rejects(dailyAudience('beta', { name: 'Beta', primaryRepo: dir }, 'game_loaded'));
  const config = reportSettings('alpha', { name: 'Alpha', primaryRepo: root });
  assert.deepEqual(await investigationTools(config), {
    analytics: true,
    attribution: true,
    search: true,
    index: false,
    accounts: true,
  });
  assert.deepEqual(await investigationTools({ searchMcp: true }), {
    analytics: false,
    attribution: false,
    search: false,
    index: false,
    accounts: false,
  });
  const other = reportSettings('beta', { name: 'Beta', primaryRepo: dir });
  assert.equal(other.supabaseRef, undefined);
  assert.equal(other.chatEvent, undefined);
  assert.equal(other.host, undefined);
  const destination = reportSettings('beta', {
    name: 'Beta',
    primaryRepo: dir,
    dataSources: ['Search Console (beta.example)', 'GA4 Funnel'],
  });
  assert.equal(destination.host, 'beta.example');
  assert.deepEqual(setupNeeded(destination, ['searchConsole', 'ga4']), []);
  assert.equal(destination.supabaseRef, undefined);
  assert.equal(destination.chatEvent, undefined);
  assert.equal(
    reportSettings('beta', {
      name: 'Beta',
      primaryRepo: dir,
      dataSources: ['Search Console (beta.example)', 'Search Console (other.example)'],
    }).host,
    undefined
  );
  const connections = JSON.stringify(reportConnections(config));
  for (const value of ['abcdefghijklmnopqrst', 'secret-test-value', 'private-file-path', program])
    assert(!connections.includes(value));
  assert.deepEqual(setupNeeded(config, ['ga4', 'chatSessions', 'searchConsole', 'supabase']), []);
  const report = await productReport(
    ['ga4', 'chatSessions', 'searchConsole'],
    { ...config, period: 'last7Days' },
    new Date(2026, 11, 12, 9)
  );
  assert.deepEqual(report, {
    snapshot: {
      startDate: '2026-12-05',
      endDate: '2026-12-11',
      totals: { visitors: 25, sessions: 31, chatSessions: 2, clicks: 3, impressions: 50 },
      daily: {
        '2026-12-06': { visitors: 3, sessions: 4, chatSessions: 1, clicks: 0, impressions: 12 },
      },
      notices: [],
    },
    status: 'ok',
    summary:
      '2026-12-05 – 2026-12-11 · 25 GA4 users · 31 GA4 sessions · 2 sessions with chat · 3 search clicks · 50 impressions',
  });
});

test('Supervisor searches only readable tracked project sources and filters sensitive lines', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rodeo-inspect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(
    join(root, 'tracked.ts'),
    "log('traveler_game_loaded')\nconst password = 'traveler_game_loaded'"
  );
  writeFileSync(join(root, 'other.ts'), 'traveler_game_loaded');
  writeFileSync(join(root, '.env'), 'traveler_game_loaded');
  execFileSync('git', ['add', '-f', 'tracked.ts', '.env'], { cwd: root });
  const source = await inspectTracked(root, 'traveler_game_loaded');
  const excerpt = await inspectTracked(root, 'tracked.ts#L1');
  assert.match(excerpt.text, /tracked.ts#L1/);
  assert.doesNotMatch(excerpt.text, /password/);
  for (const invalid of ['other.ts#L1', '../tracked.ts#L1', '.env#L1', 'tracked.ts#L99'])
    await assert.rejects(inspectTracked(root, invalid));
  assert.match(source.text, /tracked.ts#L1/);
  assert.doesNotMatch(source.text, /other.ts|password|\.env/);
  assert.equal((await inspectTracked(root, 'no_such_event')).kind, 'context');
  await assert.rejects(inspectTracked(root, 'arg; command'));
  mkdirSync(join(root, 'nested', 'migrations'), { recursive: true });
  const path = 'nested/migrations/012_create_product_data.sql';
  writeFileSync(
    join(root, path),
    'CREATE TABLE IF NOT EXISTS public.notes (id int);\nCREATE TABLE events (user_id text);'
  );
  execFileSync('git', ['add', '-f', path], { cwd: root });
  const route = 'nested/(routes)/[slug]/page.tsx';
  mkdirSync(join(root, 'nested/(routes)/[slug]'), { recursive: true });
  writeFileSync(join(root, route), 'export const page = "product";');
  execFileSync('git', ['--literal-pathspecs', 'add', '-f', route], { cwd: root });
  assert.match((await inspectTracked(root, route + '#L1')).text, /product/);
  const tables = await inspectTracked(root, '012_');
  assert.equal(tables.kind, 'repository');
  assert.match(tables.text, /012_create_product_data.sql#L1 CREATE TABLE IF NOT EXISTS public.notes/);
  assert.match(tables.text, /012_create_product_data.sql#L2 CREATE TABLE events/);
  assert.doesNotMatch(tables.text, /user_id/);
  assert.equal((await inspectTracked(root, 'tracked.ts')).kind, 'context');
});
