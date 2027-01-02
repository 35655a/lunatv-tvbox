import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

import {
  boundedBody,
  decodeText,
  decodeTVBoxSubscription,
  MAX_SUBSCRIPTION_BYTES,
} from './tvbox-subscription-decode';

// Public destinations only. Resolve before connecting, and connect to the
// approved IP itself so a second DNS lookup cannot redirect us to an intranet.
export function isPublicSubscriptionIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 &&
      (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function verifyUrl(url: URL) {
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password ||
    isIP(url.hostname.replace(/^\[|\]$/g, '')) === 6
  ) {
    throw new Error('仅支持标准端口的公网 HTTP/HTTPS 订阅地址');
  }
  if (
    url.hostname === 'localhost' ||
    /\.(localhost|local|internal|lan|home|test|invalid|onion)$/i.test(
      url.hostname
    )
  ) {
    throw new Error('不允许读取内网或本机订阅地址');
  }
}

const maxBytes = MAX_SUBSCRIPTION_BYTES;
const maxRedirects = 4;

export async function publicAddress(
  hostname: string,
  signal: AbortSignal
): Promise<string> {
  const records = await new Promise<
    Awaited<ReturnType<typeof lookup>> | { address: string; family: number }[]
  >((resolve, reject) => {
    const onAbort = () => reject(new Error('订阅读取超时'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    lookup(hostname, { family: 4, all: true })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
  if (
    !Array.isArray(records) ||
    !records.length ||
    records.some((record) => !isPublicSubscriptionIPv4(record.address))
  ) {
    throw new Error('订阅域名没有安全的公网 IPv4 地址');
  }
  return records[0].address;
}

async function requestSubscription(
  url: URL,
  address: string,
  signal: AbortSignal,
  metadataOnly = false,
  extraHeaders: Record<string, string> = {}
): Promise<{ location?: string; body?: Buffer; encoding?: string }> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        hostname: address,
        port: url.protocol === 'https:' ? 443 : 80,
        ...(url.protocol === 'https:' && !isIP(url.hostname)
          ? { servername: url.hostname }
          : {}),
        path: url.pathname + url.search,
        method: 'GET',
        signal,
        agent: false,
        headers: {
          Host: url.host,
          'User-Agent': 'okhttp/4.9.3',
          Accept: 'application/json, text/plain, */*',
          'Accept-Encoding': 'gzip, deflate, br',
          ...extraHeaders,
        },
      },
      (response) => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          response.destroy();
          if (!response.headers.location)
            return reject(new Error('订阅跳转缺少地址'));
          resolve({ location: response.headers.location });
          return;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(new Error(`订阅读取失败（HTTP ${status}）`));
          return;
        }
        if (metadataOnly && !/^(?:text\/(?:html|plain|xml)|application\/(?:json|xml|javascript|x-javascript|[^;]+\+json))(?:;|$)/i.test(String(response.headers['content-type'] || ''))) {
          response.destroy();
          reject(new Error('JS 解析仅可请求文本元数据，不能获取媒体内容'));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            reject(new Error('订阅超过 4 MiB'));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('aborted', () => reject(new Error('订阅传输中断')));
        response.once('end', () =>
          resolve({
            body: Buffer.concat(chunks),
            encoding: response.headers['content-encoding'] || '',
          })
        );
      }
    );
    req.once('error', reject);
    req.end();
  });
}

export async function fetchTVBoxSubscription(
  input: string,
  timeoutMs = 20_000
): Promise<{ data: unknown; finalUrl: string }> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('请输入有效的 HTTP/HTTPS 订阅地址');
  }
  const signal = AbortSignal.timeout(timeoutMs);
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    verifyUrl(url);
    const address = await publicAddress(url.hostname, signal);
    const result = await requestSubscription(url, address, signal);
    if (result.location) {
      if (redirects >= maxRedirects) throw new Error('订阅跳转次数过多');
      const next = new URL(result.location, url);
      if (url.protocol === 'https:' && next.protocol !== 'https:')
        throw new Error('不允许 HTTPS 订阅降级跳转');
      url = next;
      continue;
    }
    return {
      data: decodeTVBoxSubscription(
        result.body || Buffer.alloc(0),
        result.encoding
      ),
      finalUrl: url.href,
    };
  }
  throw new Error('订阅跳转次数过多');
}

// Restricted scripting transport. Only the approved origin list is reachable,
// including every redirect. No local paths, private IPs, cookies or POST bodies.
export async function fetchTVBoxText(
  input: string, origins: Set<string>, timeoutMs = 5000,
  headers: Record<string, string> = {}
): Promise<string> {
  let url = new URL(input);
  const signal = AbortSignal.timeout(timeoutMs);
  const safeHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (['user-agent', 'accept', 'accept-language', 'referer'].includes(key.toLowerCase()) &&
      typeof value === 'string' && value.length <= 512 && !/[\r\n]/.test(value)) {
      safeHeaders[key.toLowerCase()] = value;
    }
  }
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    verifyUrl(url);
    if (url.protocol !== 'https:' || !origins.has(url.origin))
      throw new Error('JS 请求域名未批准');
    const address = await publicAddress(url.hostname, signal);
    const result = await requestSubscription(url, address, signal, true, safeHeaders);
    if (result.location) {
      url = new URL(result.location, url);
      continue;
    }
    const body = boundedBody(result.body || Buffer.alloc(0), result.encoding || '');
    if (body.length > 1024 * 1024) throw new Error('JS 元数据超过 1 MiB');
    return decodeText(body);
  }
  throw new Error('JS 请求重定向次数过多');
}
