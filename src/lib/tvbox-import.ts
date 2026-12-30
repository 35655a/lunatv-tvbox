import { createHash } from 'node:crypto';

type JsonObject = Record<string, unknown>;

export type TVBoxLine = { name: string; url: string };
export type TVBoxSource = { key: string; name: string; api: string };

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

export function readTVBoxConfig(value: unknown, base: string) {
  const config = object(value);
  if (!config || (!Array.isArray(config.urls) && !Array.isArray(config.sites))) {
    throw new Error('订阅缺少 urls 或 sites');
  }

  const lines: TVBoxLine[] = [];
  for (const raw of (Array.isArray(config.urls) ? config.urls : []).slice(0, 100)) {
    const line = object(raw);
    if (typeof line?.url !== 'string') continue;
    try {
      const url = new URL(line.url, base);
      if (url.protocol !== 'https:' || url.username || url.password) continue;
      lines.push({
        url: url.href,
        name: typeof line.name === 'string' ? line.name : url.hostname,
      });
    } catch {
      continue;
    }
  }

  const sources = new Map<string, TVBoxSource>();
  const unsupported: { name: string; reason: string }[] = [];
  for (const raw of (Array.isArray(config.sites) ? config.sites : []).slice(0, 500)) {
    const site = object(raw);
    if (!site) continue;
    const name = typeof site.name === 'string' ? site.name : '未命名站点';
    if (String(site.type) === '3' || String(site.api).startsWith('csp_')) {
      unsupported.push({ name, reason: '需要 TVBox Spider 或脚本运行环境' });
      continue;
    }

    try {
      if (String(site.type) !== '1' || typeof site.api !== 'string') {
        throw new Error();
      }
      const url = new URL(site.api);
      if (url.protocol !== 'https:' || url.username || url.password ||
          url.search || url.hash || !/\/api\.php\/provide\/vod(?:\/|$)/i.test(url.pathname)) {
        throw new Error();
      }
      const key = 'tvbox' + createHash('sha256').update(url.href).digest('hex').slice(0, 16);
      sources.set(key, { key, name, api: url.href });
    } catch {
      unsupported.push({ name, reason: '现有播放器仅接入 HTTPS CMS VOD JSON 接口' });
    }
  }

  return { lines, sources: Array.from(sources.values()), unsupported };
}
