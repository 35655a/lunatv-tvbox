// No network: exercise the actual admin SSE route and actual TVBox adapter.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(outputText, filename);
};
const sites = Array.from({ length: 27 }, (_, i) => ({
  key: 'spider' + i, name: 'Fixture ' + i, api: 'tvbox:fixture' + i, disabled: false,
}));
sites.push({ key: 'cms', name: 'Fixture CMS', api: 'https://cms.example/api', disabled: true });
const originalLoad = Module._load;
let signedIn = true;
Module._load = function (id, parent, isMain) {
  if (id === '@/lib/config') return { getConfig: async () => ({ SourceConfig: sites }), API_CONFIG: { search: { headers: {} } } };
  if (id === '@/lib/auth') return { getAuthInfoFromCookie: () => signedIn ? { username: 'fixture' } : null };
  if (id.startsWith('@/')) return originalLoad.call(this, path.join(__dirname, '../src', id.slice(2)), parent, isMain);
  return originalLoad.call(this, id, parent, isMain);
};
process.env.TVBOX_SPIDER_ORIGIN = 'http://gateway.example:9978';
process.env.TVBOX_SPIDER_TOKEN = 'fixture-token-only';
const { GET } = require('../src/app/api/admin/source/validate/route.ts');
const originalFetch = global.fetch;
let active = 0, maxActive = 0, spiderCount = 0, cmsCount = 0;
global.fetch = async (input, opts) => {
  active++;
  maxActive = Math.max(maxActive, active);
  try {
    await new Promise(resolve => setTimeout(resolve, 5));
    const url = new URL(input);
    if (url.hostname === 'gateway.example') {
      spiderCount++;
      assert.equal(url.searchParams.get('do'), 'search');
      assert.equal(url.searchParams.get('key'), 'Fixture');
      assert.equal(opts.headers.Authorization, 'Bearer fixture-token-only');
      if (url.pathname.endsWith('fixture0')) return new Response('{}', { status: 502 });
      if (url.pathname.endsWith('fixture1')) return Response.json({ list: [] });
      return Response.json({ list: [{ vod_id: 'sample', vod_name: 'Fixture title' }] });
    }
    assert.equal(url.hostname, 'cms.example');
    cmsCount++;
    assert.equal(url.searchParams.get('ac'), 'videolist');
    assert.equal(url.searchParams.get('wd'), 'Fixture');
    return Response.json({ list: [{ vod_name: 'Fixture CMS title' }, { vod_name: 'Other' }] });
  } finally { active--; }
};
(async () => {
  try {
    const req = new Request('http://localhost/api/admin/source/validate?q=Fixture');
    const result = await GET(req);
    const events = (await result.text()).trim().split('\n\n').map(s => JSON.parse(s.slice(6)));
    assert.equal(events[0].totalSources, 28);
    assert.equal(events.at(-1).completedSources, 28);
    assert.equal(events.filter(e => e.status === 'valid').length, 26);
    const error = events.find(e => e.source === 'spider0');
    assert.equal(error.status, 'invalid');
    assert.equal(error.message, '搜索接口 HTTP 502');
    assert.equal(events.find(e => e.source === 'spider1').status, 'no_results');
    assert.equal(events.find(e => e.source === 'cms').resultCount, 1);
    assert.equal(spiderCount, 27);
    assert.equal(cmsCount, 1);
    assert.ok(maxActive <= 6, 'concurrency exceeded');
    sites.length = 0;
    const empty = await GET(req);
    assert.match(await empty.text(), /"completedSources":0/);
    signedIn = false;
    assert.equal((await GET(req)).status, 401);
    console.log('PASS admin SSE: 27 actual adapter requests, CMS preserved, 502 vs empty result, bounded concurrency, zero sources, authentication');
  } finally { global.fetch = originalFetch; Module._load = originalLoad; }
})().catch(error => { console.error(error); process.exitCode = 1; });
