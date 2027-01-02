/** @jest-environment node */
/* global test, expect, jest */
import { resolveGatewayPlayer,searchTVBox } from '../tvbox-gateway';
import { readTVBoxConfig } from '../tvbox-import';
import { fetchTVBoxSubscription,isPublicSubscriptionIPv4 } from '../tvbox-subscription-fetch';

const publicConfig = { sites: [
  { key: 'spider-fixture', name: '授权测试站', type: 3, api: 'csp_Fixture' },
  { name: 'CMS 示例', type: 1, api: 'https://example.com/api.php/provide/vod/' },
] };

test('public addresses allowed; internal and reserved addresses rejected', () => {
  expect(isPublicSubscriptionIPv4('8.8.8.8')).toBe(true);
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.0.1', '100.64.0.1', '172.16.0.1', '192.0.2.1', '224.0.0.1', '::1']) expect(isPublicSubscriptionIPv4(address)).toBe(false);
});

test('local and non-http subscriptions fail before a connection', async () => {
  await expect(fetchTVBoxSubscription('http://localhost/test')).rejects.toThrow('内网');
  await expect(fetchTVBoxSubscription('file:///etc/passwd')).rejects.toThrow('HTTP/HTTPS');
  await expect(fetchTVBoxSubscription('http://127.0.0.1/test')).rejects.toThrow('公网');
});

test('different public hosts and relative subsubscriptions are parsed', () => {
  const result = readTVBoxConfig({ urls: [{ name: 'a', url: '/sub' }, { name: 'b', url: 'http://other.example/config' }] }, 'https://example.com/main');
  expect(result.lines.map(line => line.url)).toEqual(['https://example.com/sub', 'http://other.example/config']);
});

test('only verified gateway sites enter the same source configuration as CMS', () => {
  const noGateway = readTVBoxConfig(publicConfig, 'https://example.com/config');
  expect(noGateway.sources).toHaveLength(1);
  expect(noGateway.unsupported).toHaveLength(1);
  const loaded = readTVBoxConfig(publicConfig, 'https://example.com/config', new Map([['spider-fixture', '授权测试站']]));
  expect(loaded.sources).toHaveLength(2);
  expect(loaded.sources[0].api).toBe('tvbox:spider-fixture');
});

test('gateway search and lazy resolution use normal SearchResult shape', async () => {
  const originalFetch = global.fetch;
  const oldOrigin = process.env.TVBOX_SPIDER_ORIGIN;
  const oldToken = process.env.TVBOX_SPIDER_TOKEN;
  process.env.TVBOX_SPIDER_TOKEN = 'fixture-token-only';
  process.env.TVBOX_SPIDER_ORIGIN = 'http://gateway.example';
  global.fetch = jest.fn(async (url) => {
    const action = url.searchParams.get('do');
    const data = action === 'player' ? { url: 'https://media.example/test.m3u8', parse: 0 } : { list: [{ vod_id: 'fixture/id', vod_name: '测试影片', vod_play_from: 'fixture', vod_play_url: '第一集$test-id#第二集$test-id2' }] };
    return { ok: true, headers: { has: () => false }, json: async () => data };
  });
  try {
    const results = await searchTVBox({ key: 'fixture', name: '授权测试站', api: 'tvbox:spider-fixture' }, '测试影片');
    expect(results[0].source).toBe('fixture');
    expect(results[0].episodes_titles).toEqual(['第一集', '第二集']);
    expect(results[0].episodes[0]).toContain('/api/tvbox?action=player&source=fixture');
    expect(await resolveGatewayPlayer('spider-fixture', 'test-id', 'fixture')).toBe('https://media.example/test.m3u8');
  } finally {
    global.fetch = originalFetch;
    if (oldOrigin === undefined) delete process.env.TVBOX_SPIDER_ORIGIN;
    else process.env.TVBOX_SPIDER_ORIGIN = oldOrigin;
    if (oldToken === undefined) delete process.env.TVBOX_SPIDER_TOKEN;
    else process.env.TVBOX_SPIDER_TOKEN = oldToken;
  }
});

test('explicit relative CMS endpoints use CMS protocol even with a mismatched type', () => {
  const result = readTVBoxConfig({ sites: [
    { name: 'relative CMS', type: 3, api: '/api.php/provide/vod/' },
    { name: 'hosted CMS', type: 4, api: 'https://other.example/api.php/provide/vod' },
    { name: 'remote script', type: 3, api: 'https://provider.example/a.js' },
    { name: 'invalid CMS', type: 1, api: 'https://provider.example:8443/api.php/provide/vod' },
  ] }, 'https://example.com/config');
  expect(result.sources.map(s => s.api)).toEqual([
    'https://example.com/api.php/provide/vod/',
    'https://other.example/api.php/provide/vod',
  ]);
  expect(result.unsupported).toHaveLength(2);
});

test('native import reports missing gateway and refuses unrelated legacy site identities', () => {
  const config = { spider: './fixture.jar', sites: [
    { key: 'shared', name: 'Fixture', type: 3, api: 'csp_Fixture' },
  ] };
  const result = readTVBoxConfig(config, 'https://example.com/config',
    new Map([['shared', 'Fixture']]), new Map(), true, new Set(), new Map(),
    '网关未配置');
  expect(result.sources).toHaveLength(0);
  expect(result.unsupported).toEqual([{ name: 'Fixture', reason: '网关未配置' }]);
});
