// Standalone Node test: Jest 27 cannot resolve the package's conditional ESM
// WASM-loader exports. This child uses the same Node loader as production.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mkdtemp, writeFile } = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  module._compile(outputText, filename);
};
const transport = require('../src/lib/tvbox-subscription-fetch.ts');
let calls = [];
transport.fetchTVBoxText = async (input, origins, timeout, headers) => {
  calls.push({input, origins:Array.from(origins), timeout, headers});
  assert.equal(input, 'https://metadata.example/search');
  assert.deepEqual(Array.from(origins), ['https://metadata.example']);
  return '{"name":"原创样例"}';
};
const { readTVBoxConfig } = require('../src/lib/tvbox-import.ts');
const { httpTVBoxApi, buildHttpTVBoxRequest } = require('../src/lib/tvbox-http.ts');
const { jsRegistration, jsTVBoxApi } = require('../src/lib/tvbox-js-config.ts');
const { jsTVBoxRequest, probeJSRegistrations } = require('../src/lib/tvbox-js-runtime.ts');
const { getTVBoxDetail, resolveTVBoxPlayer, searchTVBox } = require('../src/lib/tvbox-gateway.ts');
const base = 'https://config.example/sub';
const entry = 'https://fixture.example/engine.js';
const ext = 'https://fixture.example/rule.js';
const raw = {type:3, key:'fixture', name:'自制测试节目', api:entry, ext};
const config = { sites:[raw] };
const reg = jsRegistration(raw, base);
const api = jsTVBoxApi(reg.key);
const site = { key:'fixture', name:raw.name, api };

async function setup(script, engine = 'drpy2') {
  const dir = await mkdtemp(join(tmpdir(), 'luna-js-fixture-'));
  const modules = {};
  for (const [url, content] of Object.entries({
    [entry]: script, [ext]:'fixture lawful test data',
    'https://fixture.example/math.js':'export const one = 1;',
  })) {
    const hash = createHash('sha256').update(content).digest('hex');
    await writeFile(join(dir, hash + '.js'), content);
    modules[url] = hash;
  }
  await writeFile(join(dir,'manifest.json'),JSON.stringify({
    sites:{[reg.key]:{entry,ext,engine,modules,origins:['https://metadata.example'],probeQuery:'test'}}
  }));
  process.env.TVBOX_JS_APPROVED_DIR=dir;
  return {dir,modules};
}

const engine = `
import { one } from './math.js';
let config;
export default {
  init(ext) { if (joinUrl('https://metadata.example/base/', '../search') !== 'https://metadata.example/search') throw Error('joinUrl mismatch'); config = req(ext).content; },
  search(wd) {
    if (typeof process !== 'undefined' || typeof require !== 'undefined') throw Error('host leaked');
    if(config !== 'fixture lawful test data') throw Error('wrong ext');
    const data = JSON.parse(req(joinUrl('https://metadata.example/base/', '../search')).content);
    return {list:[{vod_id:'id-'+one, vod_name:data.name + wd}]};
  },
  detail(id) {
    if(id !== 'id-1') throw Error('wrong detail ID');
    return JSON.stringify({list:[{vod_id:id,vod_name:'原创测试片',vod_play_from:'sample',vod_play_url:'第一集$sample'}]});
  },
  play(flag,id) { return {url:'https://media.example/original-test.mp4',parse:0}; }
};
`;

async function main() {
  const hosted = httpTVBoxApi('https://provider.example/api?ac=list&profile=public', base);
  assert.equal(buildHttpTVBoxRequest(hosted, 'search', 'test').searchParams.get('ac'), 'list');
  assert.equal(buildHttpTVBoxRequest(hosted, 'detail', 'id').searchParams.get('ac'), 'detail');
  assert.equal(buildHttpTVBoxRequest(hosted, 'player', 'episode', 'test').searchParams.get('ac'), null);
  assert.throws(() => httpTVBoxApi('https://provider.example/api?ac=list&ac=detail', base));
  console.log('PASS hosted HTTP search/detail/player parameters');
  process.env.TVBOX_JS_APPROVED_DIR = '';
  assert.equal(readTVBoxConfig(config,base).sources.length,0);
  await assert.rejects(jsTVBoxRequest(api,'search','test'),/未启用/);
  const {dir, modules}=await setup(engine);
  const direct = await jsTVBoxRequest(api,'search','test');
  assert.equal(direct.list[0].vod_id,'id-1');
  const result = await probeJSRegistrations(config,base);
  assert.equal(result.ready.has(reg.key),true);
  assert.equal(readTVBoxConfig(config,base,undefined,undefined,false,result.ready,result.reasons).sources[0].api,api);
  const found=await searchTVBox(site,'测试');
  assert.equal(found.length,1);
  assert.deepEqual(found[0].episodes_titles,['第一集']);
  assert.equal((await getTVBoxDetail(site,found[0].id)).title,'原创测试片');
  assert.equal(await resolveTVBoxPlayer(api,'sample','sample'),'https://media.example/original-test.mp4');
  assert.ok(calls.length >= 2);
  console.log('PASS real QuickJS module import, init, request, search, detail, player and import gate');
  // The normal all-source search fans out concurrently. All three requests
  // must complete without the old "busy" rejection while using one VM.
  const concurrent = await Promise.all([
    jsTVBoxRequest(api, 'search', 'test'),
    jsTVBoxRequest(api, 'search', 'test'),
    jsTVBoxRequest(api, 'search', 'test'),
  ]);
  assert.ok(concurrent.every(result => result.list[0].vod_id === 'id-1'));
  console.log('PASS three overlapping JavaScript searches');
  await writeFile(join(dir,modules[entry]+'.js'),'tampered');
  await assert.rejects(jsTVBoxRequest(api,'search','test'),/校验失败/);
  await setup("import './unapproved.js'; export default {init(){},search(){return {list:[]}}}");
  await assert.rejects(jsTVBoxRequest(api,'search','test'),/解析失败/);
  console.log('PASS artifact digest and module allowlist');
  await setup("export default {init(){},search(){return req('https://metadata.example/search',{method:'POST',body:'value'})}}");
  calls=[];
  await assert.rejects(jsTVBoxRequest(api,'search','test'),/解析失败/);
  assert.equal(calls.length,0);
  console.log('PASS prohibited POST request rejected before networking');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
