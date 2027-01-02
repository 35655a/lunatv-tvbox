// Normalize only already-resolved media. Never call a subscription-supplied
// parser URL or execute a web page. Sensitive headers are not relayed.
export type Playback = {
  url: string;
  headers: Record<string, string>;
  relay: boolean;
  kind?: 'm3u8' | 'mp4' | 'webm';
};

export function mediaKind(url: URL): Playback['kind'] {
  if (/\.m3u8$/i.test(url.pathname)) return 'm3u8';
  if (/\.(mp4|m4v|mov)$/i.test(url.pathname)) return 'mp4';
  if (/\.webm$/i.test(url.pathname)) return 'webm';
}

export function mediaUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      url.hash || url.href.length > 4096)
    throw new Error('该线路未提供安全的 HTTPS 媒体地址');
  return url;
}

export function normalizePlayback(data: {
  url?: unknown; header?: unknown; headers?: unknown;
  parse?: unknown; jx?: unknown; playUrl?: unknown; error?: unknown;
}): Playback {
  if (data?.error || typeof data?.url !== 'string')
    throw new Error('TVBox 未返回有效播放地址');
  if (data.playUrl || Number(data.jx || 0) !== 0)
    throw new Error('该线路需要独立解析服务，当前不支持网页或外部解析器');
  const url = mediaUrl(data.url);
  const kind = mediaKind(url);
  const parse = Number(data.parse || 0);
  if (![0, 1].includes(parse) || (parse === 1 && !kind))
    throw new Error('该线路需要网页嗅探，未返回可识别的直接媒体地址');

  let input = data.header ?? data.headers;
  if (typeof input === 'string') {
    try { input = input.trim() ? JSON.parse(input) : {}; }
    catch { throw new Error('TVBox 播放请求头格式无效'); }
  }
  const headers: Record<string, string> = {};
  if (input !== undefined && input !== null) {
    if (typeof input !== 'object' || Array.isArray(input))
      throw new Error('TVBox 播放请求头格式无效');
    for (const [name, value] of Object.entries(input)) {
      const key = name.toLowerCase();
      if (!['user-agent', 'referer', 'accept', 'accept-language'].includes(key) ||
          typeof value !== 'string' || value.length > 1024 ||
          /[^\x20-\x7e]/.test(value))
        throw new Error('该线路请求敏感或不支持的播放请求头');
      if (key === 'referer') {
        const referer = new URL(value);
        if (!['http:', 'https:'].includes(referer.protocol) || referer.username ||
            referer.password || referer.hash)
          throw new Error('播放 Referer 地址不安全');
      }
      headers[key] = value;
    }
  }
  const relay = Object.keys(headers).length > 0 || parse === 1;
  if (relay && !kind) throw new Error('需要请求头的线路未返回可识别的 HLS/MP4/WebM 媒体地址');
  return { url: url.href, headers, relay, kind };
}
