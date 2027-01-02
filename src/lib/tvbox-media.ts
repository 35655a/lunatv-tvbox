// A short-lived, user-bound media capability, issued only after a configured
// TVBox source resolves a direct media URL. No arbitrary URL API or cookies.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';

import { type Playback,mediaKind, mediaUrl } from './tvbox-playback';
import { publicAddress, verifyUrl } from './tvbox-subscription-fetch';

type Ticket = { user: string; source: string; url: string; origin: string;
  headers: Record<string, string>; expiry: number; playlist: boolean };
const ttl = 2 * 60 * 60 * 1000;
const maxTickets = 16384;
const globalStore = globalThis as typeof globalThis & {
  lunaMediaTickets?: Map<string, Ticket>;
  lunaMediaActive?: number;
};
const tickets = globalStore.lunaMediaTickets ??= new Map();
const safeMedia = /^(?:video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/(?:octet-stream|mp4|vnd\.apple\.mpegurl|x-mpegurl)|binary\/octet-stream)(?:;|$)/i;
const hlsType = /^(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl)|audio\/mpegurl)(?:;|$)/i;

function issue(ticket: Ticket, kind: string) {
  // Remove expired capabilities; bounded oldest-first eviction, no NAS data.
  while (tickets.size >= maxTickets) {
    const first = tickets.keys().next();
    if (first.done) break;
    tickets.delete(first.value);
  }
  const token = randomBytes(24).toString('base64url');
  tickets.set(token, ticket);
  return '/api/tvbox/media/' + token + '/stream.' + kind;
}

export function issueTVBoxMedia(user: string, source: string, playback: Playback): string {
  if (!playback.relay) return playback.url;
  const url = mediaUrl(playback.url);
  verifyUrl(url);
  if (!playback.kind) throw new Error('不支持的媒体格式');
  return issue({ user, source, url: url.href, origin: url.origin,
    headers: playback.headers, expiry: Date.now() + ttl, playlist: playback.kind === 'm3u8' }, playback.kind);
}

export function lookupMediaTicket(token: string, user: string): Ticket | undefined {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return;
  const ticket = tickets.get(token);
  if (!ticket || ticket.expiry <= Date.now() || ticket.user !== user) return;
  return ticket;
}

function permitted(raw: string, origin: string): URL {
  const url = mediaUrl(raw);
  verifyUrl(url);
  if (url.origin !== origin) throw new Error('媒体跨域跳转未获许可');
  return url;
}

export function rewriteMediaPlaylist(body: string, base: URL, mint: (url: URL, playlist: boolean) => string): string {
  if (!/^\uFEFF?#EXTM3U(?:\r?\n|$)/.test(body))
    throw new Error('上游未返回有效 HLS 播放列表');
  let count = 0;
  let nextPlaylist = false;
  const rewrite = (raw: string, playlist = false) => {
    if (++count > 4096 || !raw || raw.includes('{$') || raw.includes('\\'))
      throw new Error('不支持的 HLS 播放列表资源');
    const url = permitted(new URL(raw, base).href, base.origin);
    return mint(url, playlist || mediaKind(url) === 'm3u8');
  };
  return body.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      if (trimmed.startsWith('#EXT-X-STREAM-INF:')) nextPlaylist = true;
      // Variant/rendition URI attributes are playlists even without extensions.
      const plist = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT):/.test(trimmed);
      // Reject unsupported URI attribute forms, rather than leaving external requests.
      const rewritten = line.replace(/\bURI="([^"]*)"/g, (_match, uri: string) => 'URI="' + rewrite(uri, plist) + '"');
      if (/\bURI\s*=\s*(?!")/.test(rewritten)) throw new Error('不支持的 HLS URI 格式');
      return rewritten;
    }
    const result = rewrite(trimmed, nextPlaylist);
    nextPlaylist = false;
    return result;
  }).join('\n');
}

async function openMedia(ticket: Ticket, range: string | null, signal: AbortSignal): Promise<{response: IncomingMessage; url: URL}> {
  let url = permitted(ticket.url, ticket.origin);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const address = await publicAddress(url.hostname, signal);
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = https.request({ hostname: address, port: 443,
        ...(isIP(url.hostname) ? {} : { servername: url.hostname }),
        path: url.pathname + url.search, method: 'GET', agent: false, signal,
        headers: { ...ticket.headers, Host: url.host, 'Accept-Encoding': 'identity',
          ...(range ? { Range: range } : {}) },
      }, resolve);
      req.setTimeout(15_000, () => req.destroy(new Error('媒体请求超时')));
      req.once('error', reject);
      req.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
      response.destroy();
      if (!response.headers.location || redirects === 3) throw new Error('媒体跳转失败');
      url = permitted(new URL(response.headers.location, url).href, ticket.origin);
      continue;
    }
    return { response, url };
  }
  throw new Error('媒体跳转次数过多');
}

export async function relayTVBoxMedia(ticket: Ticket, range: string | null, requestSignal: AbortSignal): Promise<Response> {
  if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range))
    return new Response(null, { status: 416 });
  if ((globalStore.lunaMediaActive || 0) >= 16)
    return new Response(null, { status: 503 });
  globalStore.lunaMediaActive = (globalStore.lunaMediaActive || 0) + 1;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const deadline = setTimeout(abort, 10 * 60 * 1000);
  deadline.unref();
  if (requestSignal.aborted) abort();
  else requestSignal.addEventListener('abort', abort, { once: true });
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      clearTimeout(deadline);
      requestSignal.removeEventListener('abort', abort);
      globalStore.lunaMediaActive = Math.max(0, (globalStore.lunaMediaActive || 1) - 1);
    }
  };
  let upstream: IncomingMessage | undefined;
  let streaming = false;
  try {
    const result = await openMedia(ticket, range, controller.signal);
    upstream = result.response;
    const status = upstream.statusCode || 502;
    if (![200, 206].includes(status)) {
      upstream.destroy();
      return new Response(null, { status: status === 416 ? 416 : 502 });
    }
    const type = String(upstream.headers['content-type'] || '');
    const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer' });
    if (upstream.headers['content-encoding'] && upstream.headers['content-encoding'] !== 'identity')
      throw new Error('不支持压缩媒体响应');
    if (ticket.playlist || hlsType.test(type)) {
      if (status !== 200) throw new Error('HLS 播放列表不能是部分响应');
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of upstream) {
        const data = Buffer.from(chunk);
        bytes += data.length;
        if (bytes > 1024 * 1024) throw new Error('HLS 播放列表过大');
        chunks.push(data);
      }
      const playlist = rewriteMediaPlaylist(Buffer.concat(chunks).toString('utf8'), result.url,
        (child, playlist) => issue({ ...ticket, url: child.href, playlist }, playlist ? 'm3u8' : mediaKind(child) || 'bin'));
      headers.set('Content-Type', 'application/vnd.apple.mpegurl');
      return new Response(playlist, { headers });
    }
    if (!safeMedia.test(type)) throw new Error('上游未返回可用媒体内容');
    headers.set('Content-Type', type);
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      const value = upstream.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    upstream.once('end', release);
    upstream.once('close', release);
    upstream.once('error', release);
    const body = Readable.toWeb(upstream) as ReadableStream<Uint8Array>;
    const response = new Response(body, { status, headers });
    streaming = true;
    return response;
  } catch {
    upstream?.destroy();
    return new Response(null, { status: 502 });
  } finally {
    if (!streaming) release();
  }
}
