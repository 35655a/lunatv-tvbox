/* eslint-disable @typescript-eslint/no-var-requires, no-console */
// No live network or third-party plugin execution. Test actual hashing and registration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  module._compile(outputText, filename);
};

const bytes = Buffer.from('authored plugin identity fixture (not executable)');
const digest = createHash('sha256').update(bytes).digest('hex');
const other = Buffer.from('different bytes');
const counts = new Map();
function request(options, callback) {
  const req = new EventEmitter();
  req.end = () => queueMicrotask(() => {
    assert.equal(options.hostname, '93.184.216.34', 'DNS pin required');
    assert.equal(options.headers['Accept-Encoding'], 'identity');
    const host = options.headers.Host;
    counts.set(host, (counts.get(host) || 0) + 1);
    const payload = host === 'changed.example.com' ? other : bytes;
    const response = Readable.from([payload.subarray(0, 7), payload.subarray(7)]);
    response.statusCode = host === 'downgrade.example.com' ? 302 : 200;
    response.headers = host === 'downgrade.example.com' ? { location: 'http://mirror.example.com/plugin.jar' } : {};
    callback(response);
  });
  return req;
}

const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (parent?.filename?.endsWith('/tvbox-subscription-fetch.ts')) {
    if (id === 'node:dns/promises') return {
      lookup: async hostname => [{ address: hostname === 'private.example.com' ? '192.168.1.2' : '93.184.216.34', family: 4 }],
    };
    if (id === 'node:https' || id === 'node:http') return { request };
  }
  return originalLoad.call(this, id, parent, isMain);
};
process.env.TVBOX_SPIDER_ORIGIN = 'http://gateway.example:9978';
process.env.TVBOX_SPIDER_TOKEN = 'fixture-token-not-real';
const { registerGatewaySites } = require('../src/lib/tvbox-gateway.ts');
const { collectSpiderRegistrations } = require('../src/lib/tvbox-spider-config.ts');

const direct = { key: 'direct', name: 'Direct', api: 'csp_Fixture', jarUrl: 'https://direct.example.com/plugin.jar', ext: '' };
const mirror = { ...direct, key: 'mirror', name: 'Mirror', jarUrl: 'https://mirror.example.com/plugin.jar' };
const second = { ...mirror, key: 'second', name: 'Second mirror site' };
const changed = { ...mirror, key: 'changed', name: 'Changed', jarUrl: 'https://changed.example.com/plugin.jar' };
const privateSite = { ...mirror, key: 'private', jarUrl: 'https://private.example.com/plugin.jar' };
const downgrade = { ...mirror, key: 'downgrade', jarUrl: 'https://downgrade.example.com/plugin.jar' };
const broken = { ...direct, key: 'broken' };
let calls = 0;
const originalFetch = global.fetch;
global.fetch = async (url, opts) => {
  assert.equal(new URL(url).pathname, '/api/lunatv/register');
  assert.equal(opts.headers.Authorization, 'Bearer fixture-token-not-real');
  const { sites } = JSON.parse(opts.body);
  calls++;
  if (calls === 1) {
    assert.ok(sites.every(site => !site.originalSha256));
    return Response.json({ sites: sites.map(site => ({
      key: site.key, name: site.name, ready: site.key === 'direct',
      error: site.key === 'direct' ? '' : site.key === 'broken' ? 'JAR 审批清单无读取权限' : 'JAR 原始地址尚未获批准（需审核后加入 manifest.json）',
    })) });
  }
  assert.equal(sites.length, 3);
  assert.equal(sites.find(site => site.key === 'mirror').originalSha256, digest);
  assert.equal(sites.find(site => site.key === 'second').originalSha256, digest);
  assert.equal(sites.find(site => site.key === 'changed').originalSha256, createHash('sha256').update(other).digest('hex'));
  return Response.json({ sites: sites.map(site => ({
    key: site.key, name: site.name, ready: site.originalSha256 === digest,
    error: site.originalSha256 === digest ? '' : '新 JAR 未审核',
  })) });
};
(async () => {
  try {
    const records = collectSpiderRegistrations({ spider: 'https://mirror.example.com/plugin.jar;md5;forged', sites: [{ key: 'x', name: 'Fixture', api: 'csp_Fixture', originalSha256: digest }] }, 'https://subscription.example.com/config');
    assert.equal(records[0].jarUrl, mirror.jarUrl);
    assert.ok(!Object.hasOwn(records[0], 'originalSha256'), 'subscription-supplied proof must be ignored');
    const result = await registerGatewaySites([direct, mirror, second, changed, privateSite, downgrade, broken]);
    assert.deepEqual([...result.loaded.keys()], ['direct', 'mirror', 'second']);
    assert.match(result.reasons.get('changed'), /未审核/);
    assert.match(result.reasons.get('private'), /指纹读取失败/);
    assert.match(result.reasons.get('downgrade'), /指纹读取失败/);
    assert.match(result.reasons.get('broken'), /无读取权限/);
    assert.equal(counts.get('mirror.example.com'), 1);
    assert.equal(counts.has('private.example.com'), false);
    assert.equal(counts.has('direct.example.com'), false);
    assert.equal(calls, 2);
    console.log('PASS actual SHA-256 streaming, exact URL no fetch, mirror deduplication, changed bytes/private IP/HTTPS downgrade rejected, existing errors preserved');
  } finally {
    global.fetch = originalFetch;
    Module._load = originalLoad;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

const { spiderRegistration } = require('../src/lib/tvbox-spider-config.ts');
const child = 'https://example.org/folder/child.json';
const configForPath = { spider: './plugin.jar' };
const regExt = ext => spiderRegistration({ api: 'csp_Bili', ext }, configForPath, child);
assert.equal(regExt('./cfg.json').ext, 'https://example.org/folder/cfg.json');
assert.equal(regExt('../cfg.json').ext, 'https://example.org/cfg.json');
assert.equal(regExt('/cfg.json').ext, 'https://example.org/cfg.json');
assert.equal(regExt('plain').ext, 'plain');
assert.equal(regExt({ a: './file' }).ext, '{"a":"./file"}');
assert.equal(regExt('/\\other.example/file'), null);
