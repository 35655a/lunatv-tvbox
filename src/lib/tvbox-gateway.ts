import type { ApiSite } from './config';
import { spiderReasons } from './spider-diagnostic';
import { httpTVBoxRequest, isHttpTVBoxApi } from './tvbox-http';
import { jsTVBoxKey } from './tvbox-js-config';
import { jsTVBoxRequest } from './tvbox-js-runtime';
import { type Playback,normalizePlayback } from './tvbox-playback';
import type { SpiderRegistration } from './tvbox-spider-config';
import { fetchTVBoxJarDigest } from './tvbox-subscription-fetch';
import type { SearchResult } from './types';
import { cleanHtmlTags } from './utils';

const prefix = 'tvbox:';
const validSite = /^[a-zA-Z0-9_\u0080-\uffff-]{1,200}$/;
export function tvboxSiteKey(api: string): string | undefined {
  if (!api.startsWith(prefix)) return;
  const key = api.slice(prefix.length);
  if (validSite.test(key)) return key;
}
export function tvboxSiteApi(key: string): string | undefined {
  return validSite.test(key) ? prefix + key : undefined;
}

export function isTVBoxApi(api: string): boolean {
  return Boolean(tvboxSiteKey(api)) || isHttpTVBoxApi(api) || Boolean(jsTVBoxKey(api));
}

async function requestSite(api: string, action: 'search' | 'detail' | 'player', value: string, flag = ''): Promise<SpiderResponse> {
  if (jsTVBoxKey(api)) return await jsTVBoxRequest(api, action, value, flag) as SpiderResponse;
  if (isHttpTVBoxApi(api)) return await httpTVBoxRequest(api, action, value, flag) as SpiderResponse;
  const key = tvboxSiteKey(api);
  if (!key) throw new Error('TVBox 站点配置无效');
  return gatewayRequest(action, key, value, flag);
}

type SpiderResponse = {
  list?: SpiderVideo[];
  error?: unknown;
  header?: string | Record<string, unknown>;
  headers?: string | Record<string, unknown>;
  parse?: number | string;
  jx?: number | string;
  playUrl?: unknown;
  url?: string;
};

type SpiderVideo = {
  vod_id?: string | number;
  vod_name?: string;
  vod_pic?: string;
  vod_year?: string | number;
  vod_class?: string;
  vod_content?: string;
  type_name?: string;
  vod_play_from?: string;
  vod_play_url?: string;
};

function gatewayUrl(path: string) {
  if (!process.env.TVBOX_SPIDER_ORIGIN) throw new Error('未配置 TVBox Spider 服务');
  const base = new URL(process.env.TVBOX_SPIDER_ORIGIN);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password)
    throw new Error('Spider 服务配置无效');
  return new URL(path, base);
}
function gatewayHeaders() {
  return process.env.TVBOX_SPIDER_TOKEN
    ? { Authorization: 'Bearer ' + process.env.TVBOX_SPIDER_TOKEN } : {};
}

export async function gatewayRequest(
  action: 'sites' | 'search' | 'detail' | 'player',
  site = '',
  value = '',
  flag = ''
) {
  if (
    action !== 'sites' &&
    (!validSite.test(site) ||
      !value ||
      value.length > 4096 ||
      flag.length > 512)
  )
    throw new Error('Spider 请求参数无效');
  const url = gatewayUrl(
    action === 'sites'
      ? '/api/sites'
      : `/api/spider/${encodeURIComponent(site)}`
  );
  if (action !== 'sites') url.searchParams.set('do', action);
  if (action === 'search') url.searchParams.set('key', value);
  if (action === 'detail') url.searchParams.set('ids', value);
  if (action === 'player') {
    url.searchParams.set('id', value);
    url.searchParams.set('flag', flag);
  }
  if (!process.env.TVBOX_SPIDER_TOKEN) throw new Error('Spider 网关缺少访问令牌');
  const response = await fetch(url, {
    cache: 'no-store',
    headers: gatewayHeaders() as HeadersInit,
    redirect: 'error',
    signal: AbortSignal.timeout(action === 'search' ? 18_000 : 12_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const reason = spiderReasons.get(body?.error);
    if (reason) throw new Error(reason);
    throw new Error(`Spider 网关请求失败（HTTP ${response.status}）`);
  }
  if (response.headers.has('X-spider-error'))
    throw new Error('Spider 站点未加载或解析失败');
  let data;
  try { data = await response.json(); } catch { throw new Error('Spider 网关返回无效 JSON'); }
  if (!data || typeof data !== 'object') throw new Error('Spider 网关返回格式无效');
  if (data?.error) throw new Error('Spider 站点未加载或解析失败');
  return data;
}

export async function getGatewaySites(): Promise<Map<string, string>> {
  const data = await gatewayRequest('sites');
  const sites = Array.isArray(data) ? data : data?.sites;
  const result = new Map<string, string>();
  if (Array.isArray(sites))
    for (const item of sites) {
      if (
        typeof item?.key === 'string' &&
        typeof item?.name === 'string' &&
        validSite.test(item.key) &&
        !item.error && item.ready !== false && item.hasJar !== false
      )
        result.set(item.key, item.name);
    }
  return result;
}

export type RegistrationResult = { loaded: Map<string, string>; reasons: Map<string, string> };

type VerifiedRegistration = SpiderRegistration & { originalSha256?: string };

async function registerSites(sites: VerifiedRegistration[]): Promise<RegistrationResult> {
  if (!process.env.TVBOX_SPIDER_TOKEN)
    throw new Error('Spider 网关尚未配置访问令牌');
  const response = await fetch(gatewayUrl('/api/lunatv/register'), {
    method: 'POST',
    headers: { ...gatewayHeaders(), 'Content-Type': 'application/json' } as HeadersInit,
    body: JSON.stringify({ sites }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error('Spider 网关注册失败');
  const data = await response.json();
  if (!Array.isArray(data?.sites)) throw new Error('Spider 网关返回格式无效');
  const expected = new Map(sites.map(site => [site.key, site.name]));
  const loaded = new Map<string, string>();
  const reasons = new Map<string, string>();
  for (const item of data.sites) {
    if (expected.get(item?.key) !== item?.name || !expected.has(item?.key)) continue;
    if (item.ready === true && !item.error) loaded.set(item.key, item.name);
    else reasons.set(item.key, typeof item.error === 'string' ? item.error.slice(0, 200) : 'Spider 初始化失败');
  }
  return { loaded, reasons };
}

// Exact URL approvals continue to work offline. Only URLs specifically rejected
// as unapproved are fingerprinted, once per distinct URL, by the authenticated
// server-side importer. The gateway still checks the read-only review manifest.
export async function registerGatewaySites(sites: SpiderRegistration[]): Promise<RegistrationResult> {
  const result = await registerSites(sites);
  const pending = sites.filter(site => result.reasons.get(site.key)?.startsWith('JAR 原始地址尚未获批准'));
  if (!pending.length) return result;
  const urls = Array.from(new Set(pending.map(site => site.jarUrl)));
  const hashes = new Map<string, string>();
  const signal = AbortSignal.timeout(30_000);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(2, urls.length) }, async () => {
    // Bound total external data, time and concurrency across each import.
    while (cursor < Math.min(urls.length, 8) && !signal.aborted) {
      const url = urls[cursor++];
      try {
        hashes.set(url, await fetchTVBoxJarDigest(url, signal));
      } catch { /* Report a fingerprint failure only for the affected URL. */ }
    }
  }));
  const verified: VerifiedRegistration[] = [];
  for (const site of pending) {
    const originalSha256 = hashes.get(site.jarUrl);
    if (originalSha256) verified.push({ ...site, originalSha256 });
    else result.reasons.set(site.key, 'JAR 指纹读取失败或超过本次自动核验上限');
  }
  if (verified.length) {
    try {
      const retry = await registerSites(verified);
      retry.loaded.forEach((name, key) => {
        result.loaded.set(key, name);
        result.reasons.delete(key);
      });
      retry.reasons.forEach((reason, key) => result.reasons.set(key, reason));
    } catch {
      verified.forEach(site => result.reasons.set(site.key, 'JAR 自动核验后网关注册失败'));
    }
  }
  return result;
}

export async function resolveGatewayPlayer(
  site: string,
  value: string,
  flag: string
): Promise<string> {
  return resolveTVBoxPlayer(prefix + site, value, flag);
}

export async function resolveTVBoxPlayback(api: string, value: string, flag: string): Promise<Playback> {
  return normalizePlayback(await requestSite(api, 'player', value, flag));
}

// Legacy server callers expect a direct URL. Header-sensitive sources must
// use the authenticated media relay, never expose the headers in the browser.
export async function resolveTVBoxPlayer(api: string, value: string, flag: string): Promise<string> {
  const playback = await resolveTVBoxPlayback(api, value, flag);
  if (playback.relay) throw new Error('该线路需要安全媒体转发');
  return playback.url;
}

function encodedId(id: string | number) {
  return Buffer.from(String(id), 'utf8').toString('base64url');
}
function decodedId(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,4096}$/.test(id))
    throw new Error('无效的 TVBox 视频 ID');
  const value = Buffer.from(id, 'base64url').toString('utf8');
  if (!value || encodedId(value) !== id)
    throw new Error('无效的 TVBox 视频 ID');
  return value;
}

function toSearchResult(
  site: ApiSite,
  video: SpiderVideo
): SearchResult | null {
  if (video.vod_id == null || typeof video.vod_name !== 'string') return null;
  const flags = String(video.vod_play_from || '').split('$$$');
  const groups = String(video.vod_play_url || '')
    .split('$$$')
    .map((group, index) => {
      const episodes: string[] = [];
      const titles: string[] = [];
      for (const entry of group.split('#')) {
        const sep = entry.indexOf('$');
        if (sep < 1 || sep === entry.length - 1) continue;
        const value = entry.slice(sep + 1);
        if (value.length > 4096) continue;
        const params = new URLSearchParams({
          action: 'player',
          source: site.key,
          value,
          flag: flags[index] || '',
        });
        episodes.push('/api/tvbox?' + params.toString());
        titles.push(entry.slice(0, sep));
      }
      return { episodes, titles };
    })
    .sort((a, b) => b.episodes.length - a.episodes.length);
  const best = groups[0];
  return {
    id: encodedId(video.vod_id),
    title: video.vod_name.trim(),
    poster: video.vod_pic || '',
    episodes: best.episodes,
    episodes_titles: best.titles,
    source: site.key,
    source_name: site.name,
    year: String(video.vod_year || '').match(/\d{4}/)?.[0] || 'unknown',
    class: video.vod_class,
    desc: cleanHtmlTags(String(video.vod_content || '')),
    type_name: video.type_name,
  };
}

export async function getTVBoxDetail(
  site: ApiSite,
  id: string
): Promise<SearchResult> {
  const data = await requestSite(site.api, 'detail', decodedId(id));
  const result = toSearchResult(site, data?.list?.[0] || {});
  if (!result || !result.episodes.length)
    throw new Error('TVBox 未返回可识别的集数');
  return { ...result, id };
}

export async function searchTVBox(
  site: ApiSite,
  query: string
): Promise<SearchResult[]> {
  if (!isTVBoxApi(site.api)) return [];
  const data = await requestSite(site.api, 'search', query);
  if (!Array.isArray(data?.list)) throw new Error('TVBox 搜索接口未返回列表');
  const found = (data.list as SpiderVideo[])
    .slice(0, 12)
    .map((item) => toSearchResult(site, item))
    .filter((item): item is SearchResult => item !== null);
  // The Java gateway has 8 worker threads. Eager detail fan-out per source
  // starves searches across a 27+ site subscription. Keep real metadata
  // hits and load the selected site's detail in the play UI.
  if (tvboxSiteKey(site.api)) return found;
  const ready = found.filter((item) => item.episodes.length > 0);
  // Search-only Spider responses need a detail call to get real episode counts.
  // Cap missing-detail requests: do not slow every CMS search with unlimited fanout.
  const missing = found.filter((item) => !item.episodes.length).slice(0, 6);
  if (jsTVBoxKey(site.api)) {
    // Limit on-demand details to two, one at a time, to avoid a VM fanout.
    for (const item of missing.slice(0, 2)) {
      try { ready.push(await getTVBoxDetail(site, item.id)); } catch { /* unavailable */ }
    }
    return ready;
  }
  const details = await Promise.allSettled(
    missing.map((item) => getTVBoxDetail(site, item.id))
  );
  return ready.concat(
    details.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : []
    )
  );
}
