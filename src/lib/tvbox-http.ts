import { fetchTVBoxSubscription } from './tvbox-subscription-fetch';

// Type 4 is an already hosted HTTP Spider interface. It does NOT run the
// subscription's JAR/JS code on the NAS or assume that a JS URL is an API.
const prefix = 'tvbox-http:';
const reserved = ['ac', 'wd', 'pg', 'ids', 'play', 'flag', 'extend'];

function parseEndpoint(input: string): URL {
  const url = new URL(input);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    /\.(js|jar|py|mjs)$/i.test(url.pathname) ||
    reserved.some((key) => url.searchParams.has(key)) ||
    url.href.length > 4096
  ) {
    throw new Error('TVBox HTTP 接口地址无效');
  }
  return url;
}

export function httpTVBoxApi(api: string, base: string, ext?: unknown): string {
  const url = parseEndpoint(new URL(api, base).href);
  if (ext != null && typeof ext !== 'string')
    throw new Error('HTTP 接口扩展配置暂不支持');
  if (typeof ext === 'string') {
    if (ext.length > 2048) throw new Error('HTTP 接口扩展配置过长');
  }
  return (
    prefix +
    Buffer.from(JSON.stringify({ url: url.href, ext: ext || '' })).toString(
      'base64url'
    )
  );
}

export function isHttpTVBoxApi(api: string): boolean {
  return api.startsWith(prefix);
}

function decodeApi(api: string): { url: URL; ext: string } {
  const encoded = api.slice(prefix.length);
  if (!isHttpTVBoxApi(api) || !/^[a-zA-Z0-9_-]{1,10000}$/.test(encoded))
    throw new Error('TVBox HTTP 接口配置无效');
  const obj = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  if (
    typeof obj?.url !== 'string' ||
    typeof obj.ext !== 'string' ||
    obj.ext.length > 2048
  )
    throw new Error('TVBox HTTP 接口配置无效');
  return { url: parseEndpoint(obj.url), ext: obj.ext };
}

export function buildHttpTVBoxRequest(
  api: string,
  action: 'search' | 'detail' | 'player',
  value: string,
  flag = ''
): URL {
  if (!value || value.length > 4096 || flag.length > 512)
    throw new Error('TVBox HTTP 接口请求参数无效');
  const { url, ext } = decodeApi(api);
  if (ext) url.searchParams.set('extend', ext);
  if (action === 'search') {
    url.searchParams.set('wd', value);
    url.searchParams.set('pg', '1');
  } else if (action === 'detail') {
    url.searchParams.set('ac', 'detail');
    url.searchParams.set('ids', value);
  } else {
    url.searchParams.set('play', value);
    url.searchParams.set('flag', flag);
  }
  return url;
}

export async function httpTVBoxRequest(
  api: string,
  action: 'search' | 'detail' | 'player',
  value: string,
  flag = ''
) {
  // Reuse pinned public-IP DNS/redirect checks, response size limit, and
  // finite timeouts. Never send local credentials or execute remote scripts.
  const url = buildHttpTVBoxRequest(api, action, value, flag);
  const { data } = await fetchTVBoxSubscription(url.href, 8000);
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('TVBox HTTP 接口返回格式无效');
  return data;
}
