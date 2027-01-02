/* eslint-disable @typescript-eslint/no-var-requires, no-console */
// Real HTTP to the isolated, authored Java fixture gateway. No remote media.
// This test executes the actual app route, scheduler and downstream adapter.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { NextRequest } = require('next/server');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(outputText, filename);
};
const gateway = process.env.TVBOX_SPIDER_ORIGIN || 'http://127.0.0.1:9978';
const token = process.env.TVBOX_SPIDER_TOKEN || 'temporary-test-token-only-000000000';
process.env.TVBOX_SPIDER_ORIGIN = gateway;
process.env.TVBOX_SPIDER_TOKEN = token;
const registrations = Array.from({ length: 27 }, (_, i) => ({
  key: 's_' + (i + 1).toString(16).padStart(64, '0'), name: 'Local fixture ' + i,
  api: 'csp_LocalFixture', jarUrl: 'https://example.com/fixture.jar', ext: '',
}));
const sites = registrations.map((site, i) => ({ key: 'fixture' + i, name: site.name, api: 'tvbox:' + site.key }));
sites.push({ key: 'stale', name: 'Stale test source', api: 'tvbox:s_' + 'f'.repeat(64) });
const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === '@/lib/config') return {
    getAvailableApiSites: async () => sites, getConfig: async () => ({ SiteConfig: { DisableYellowFilter: true }, SourceConfig: sites }),
    getCacheTime: async () => 0,
  };
  if (id.startsWith('@/')) return originalLoad.call(this, path.join(__dirname, '../src', id.slice(2)), parent, isMain);
  return originalLoad.call(this, id, parent, isMain);
};
const { GET: direct } = require('../src/app/api/tvbox/route.ts');
const { GET: search } = require('../src/app/api/search/route.ts');
const { GET: stream } = require('../src/app/api/search/ws/route.ts');
const { GET: detail } = require('../src/app/api/detail/route.ts');
const auth = { Cookie: 'auth=' + encodeURIComponent(JSON.stringify({ username: 'fixture' })) };
const req = (suffix, signed = true) => new NextRequest('http://localhost' + suffix, { headers: signed ? auth : {} });
async function run() {
  const r = await fetch(gateway + '/api/lunatv/register', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sites: registrations }),
  });
  assert.equal(r.status, 200);
  const registered = await r.json();
  assert.ok(registered.sites.every(site => site.ready), JSON.stringify(registered.sites));
  const api = '/api/tvbox?source=fixture0';
  const results = await direct(req(api + '&action=search&value=fixture'));
  assert.equal(results.status, 200);
  const item = (await results.json()).results[0];
  assert.equal(item.title, 'Local fixture');
  const raw = await direct(req('/api/tvbox?site=' + registrations[0].key + '&action=search&value=fixture'));
  assert.equal(raw.status, 200);
  assert.equal((await raw.json()).list[0].vod_id, 'local');
  const d = await direct(req(api + '&action=detail&value=' + item.id));
  assert.equal(d.status, 200);
  const episode = (await d.json()).episodes[0];
  const oldDetail = await detail(req('/api/detail?source=fixture0&id=' + item.id));
  assert.equal((await oldDetail.json()).episodes[0], episode);
  const player = await direct(req(episode));
  assert.equal(player.status, 200);
  assert.equal((await player.json()).url, 'https://example.com/authorized-test.mp4');
  assert.equal((await direct(req(api + '&action=search&value=fixture', false))).status, 401);
  assert.equal((await direct(req('/api/tvbox?source=not-configured&action=search&value=fixture'))).status, 403);
  console.log('PASS authenticated HTTP API: source search -> encoded ID -> detail -> episode -> player URL; legacy site search and permission checks');
  // Wrap real fetch only to measure simultaneous requests, without substituting results.
  const realFetch = global.fetch;
  let active = 0, maxActive = 0;
  global.fetch = async (...args) => {
    active++; maxActive = Math.max(active, maxActive);
    try { return await realFetch(...args); } finally { active--; }
  };
  const normal = await search(req('/api/search?q=fixture'));
  const output = await normal.json();
  assert.equal(output.results.length, 27);
  assert.equal(output.errors.length, 1);
  assert.match(output.errors[0].error, /404/);
  assert.ok(maxActive <= 6, 'normal search concurrency ' + maxActive);
  maxActive = 0;
  const sse = await stream(req('/api/search/ws?q=fixture'));
  const events = (await sse.text()).trim().split('\n\n').filter(x => x.startsWith('data: ')).map(x => JSON.parse(x.slice(6)));
  assert.equal(events.filter(e => e.type === 'source_result').length, 27);
  assert.equal(events.filter(e => e.type === 'source_error').length, 1);
  assert.equal(events.at(-1).totalResults, 27);
  assert.equal(events.at(-1).failedSources, 1);
  assert.ok(maxActive <= 6, 'stream search concurrency ' + maxActive);
  sites.length = 0;
  const empty = await stream(req('/api/search/ws?q=fixture'));
  assert.match(await empty.text(), /"completedSources":0/);
  console.log('PASS actual 27 Java Spider HTTP search requests via both app search APIs, bounded concurrency; real stale-source 404 not counted as empty result; zero-source stream completes');
  global.fetch = realFetch;
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { Module._load = originalLoad; });
