/** @jest-environment node */
/* global test, expect, jest */
import {
  getTVBoxDetail,
  isTVBoxApi,
  resolveTVBoxPlayer,
  searchTVBox,
} from '../tvbox-gateway';
import { buildHttpTVBoxRequest, httpTVBoxApi } from '../tvbox-http';
import { readTVBoxConfig } from '../tvbox-import';
import { fetchTVBoxSubscription } from '../tvbox-subscription-fetch';

jest.mock('../tvbox-subscription-fetch', () => ({
  fetchTVBoxSubscription: jest.fn(),
}));

const base = 'https://config.example/sub';
const apiUrl = 'https://provider.example/catalog?profile=public';
const site = {
  key: 'http-fixture',
  name: '授权样例',
  api: httpTVBoxApi(apiUrl, base, 'catalog'),
};

test('only type 4 is imported as the hosted HTTP interface; type 3 scripts stay unsupported', () => {
  const result = readTVBoxConfig(
    {
      sites: [
        { type: 4, name: site.name, api: apiUrl, ext: 'catalog' },
        { type: 3, name: 'script', api: 'https://provider.example/engine.js' },
        { type: 4, name: 'bad', api: 'file:///etc/passwd' },
        {
          type: 1,
          name: 'cms',
          api: 'https://provider.example/api.php/provide/vod',
        },
      ],
    },
    base
  );
  expect(result.sources.map((s) => s.name)).toEqual([site.name, 'cms']);
  expect(result.sources[0].api).toBe(site.api);
  expect(result.unsupported).toHaveLength(2);
  expect(isTVBoxApi(site.api)).toBe(true);
});

test('protocol preserves source query parameters and uses encoded request parameters', () => {
  const url = buildHttpTVBoxRequest(site.api, 'search', '中文 & flag=evil');
  expect(url.searchParams.get('profile')).toBe('public');
  expect(url.searchParams.get('wd')).toBe('中文 & flag=evil');
  expect(url.searchParams.get('flag')).toBeNull();
  expect(url.searchParams.get('extend')).toBe('catalog');
  expect(url.searchParams.get('pg')).toBe('1');
  expect(() =>
    httpTVBoxApi('https://provider.example/api?play=foo', base)
  ).toThrow();
  expect(() =>
    httpTVBoxApi('https://user:password@provider.example/api', base)
  ).toThrow();
  expect(() =>
    httpTVBoxApi('https://provider.example/rules.mjs', base)
  ).toThrow();
});

test('hosted HTTP search, detail, player work without any Spider origin', async () => {
  fetchTVBoxSubscription.mockImplementation(async (input, timeout) => {
    expect(timeout).toBe(8000);
    const url = new URL(input);
    if (url.searchParams.has('wd'))
      return {
        data: { list: [{ vod_id: 'sample/id', vod_name: '授权样例' }] },
      };
    if (url.searchParams.has('ids')) {
      expect(url.searchParams.get('ids')).toBe('sample/id');
      expect(url.searchParams.get('ac')).toBe('detail');
      return {
        data: {
          list: [
            {
              vod_id: 'sample/id',
              vod_name: '授权样例',
              vod_play_from: 'public',
              vod_play_url: '第一集$sample-episode',
            },
          ],
        },
      };
    }
    expect(url.searchParams.get('play')).toBe('sample-episode');
    expect(url.searchParams.get('flag')).toBe('public');
    return {
      data: { url: 'https://media.example/original-test.mp4', parse: 0 },
    };
  });
  const result = await searchTVBox(site, '授权样例');
  expect(result).toHaveLength(1);
  expect(result[0].episodes_titles).toEqual(['第一集']);
  expect(result[0].episodes[0]).toContain(
    '/api/tvbox?action=player&source=http-fixture'
  );
  expect((await getTVBoxDetail(site, result[0].id)).title).toBe('授权样例');
  expect(await resolveTVBoxPlayer(site.api, 'sample-episode', 'public')).toBe(
    'https://media.example/original-test.mp4'
  );
});

test('player refuses parse flags, special headers, or non-HTTPS media', async () => {
  for (const data of [
    { url: 'https://media.example/test.mp4', parse: 1 },
    { url: 'https://media.example/test.mp4', header: { Cookie: 'sample' } },
    { url: 'http://media.example/test.mp4' },
    { url: 'https://media.example/test.mp4', error: 'failed' },
  ]) {
    fetchTVBoxSubscription.mockResolvedValueOnce({ data });
    await expect(resolveTVBoxPlayer(site.api, 'id', '')).rejects.toThrow();
  }
});

test('hosted Type 4 ac=list search defaults do not leak into detail or player actions', () => {
  const endpoint = httpTVBoxApi(
    'https://provider.example/catalog?profile=public&ac=list', base
  );
  const found = readTVBoxConfig({ sites: [
    { type: 4, name: 'list default', api: 'https://provider.example/catalog?profile=public&ac=list' },
  ] }, base);
  expect(found.sources[0].api).toBe(endpoint);
  const search = buildHttpTVBoxRequest(endpoint, 'search', 'sample');
  expect(search.searchParams.get('ac')).toBe('list');
  expect(search.searchParams.get('wd')).toBe('sample');
  const detail = buildHttpTVBoxRequest(endpoint, 'detail', 'sample/id');
  expect(detail.searchParams.getAll('ac')).toEqual(['detail']);
  expect(detail.searchParams.get('ids')).toBe('sample/id');
  const player = buildHttpTVBoxRequest(endpoint, 'player', 'episode', 'public');
  expect(player.searchParams.get('ac')).toBeNull();
  expect(player.searchParams.get('play')).toBe('episode');
  expect(player.searchParams.get('profile')).toBe('public');
  for (const query of ['ac=detail', 'ac=list&ac=list', 'ac=list&ids=1', 'ac=list&wd=foo']) {
    expect(() => httpTVBoxApi('https://provider.example/catalog?' + query, base)).toThrow();
  }
});
