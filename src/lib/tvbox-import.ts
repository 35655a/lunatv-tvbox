import { createHash } from 'node:crypto';

import { tvboxSiteApi } from './tvbox-gateway';
import { httpTVBoxApi } from './tvbox-http';
import { jsRegistration, jsTVBoxApi } from './tvbox-js-config';
import { spiderRegistration } from './tvbox-spider-config';

type JsonObject = Record<string, unknown>;

export type TVBoxLine = { name: string; url: string };
export type TVBoxSource = { key: string; name: string; api: string };

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

export function readTVBoxConfig(
  value: unknown,
  base: string,
  gatewaySites = new Map<string, string>(),
  gatewayReasons = new Map<string, string>(),
  requireScopedIdentity = false,
  jsReady = new Set<string>(),
  jsReasons = new Map<string, string>()
) {
  const config = object(value);
  if (
    !config ||
    (!Array.isArray(config.urls) && !Array.isArray(config.sites))
  ) {
    throw new Error('订阅缺少 urls 或 sites');
  }

  const lines: TVBoxLine[] = [];
  for (const raw of (Array.isArray(config.urls) ? config.urls : []).slice(
    0,
    100
  )) {
    const line = object(raw);
    if (typeof line?.url !== 'string') continue;
    try {
      const url = new URL(line.url, base);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.port ||
        url.username ||
        url.password
      )
        continue;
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
  for (const raw of (Array.isArray(config.sites) ? config.sites : []).slice(
    0,
    500
  )) {
    const site = object(raw);
    if (!site) continue;
    const name = typeof site.name === 'string' ? site.name : '未命名站点';
    if (String(site.type) === '4' && typeof site.api === 'string') {
      try {
        const api = httpTVBoxApi(site.api, base, site.ext);
        const key = 'tvbox' + createHash('sha256').update(api).digest('hex').slice(0, 16);
        sources.set(key, { key, name, api });
      } catch {
        unsupported.push({ name, reason: 'HTTP Spider 接口配置无效或需不支持的扩展' });
      }
      continue;
    }
    if (String(site.type) === '3' && typeof site.api === 'string' && !site.api.startsWith('csp_')) {
      const registration = jsRegistration(site, base);
      if (registration && jsReady.has(registration.key)) {
        const api = jsTVBoxApi(registration.key);
        const key = 'tvbox' + createHash('sha256').update(api).digest('hex').slice(0,16);
        sources.set(key, {key, name, api});
      } else {
        unsupported.push({ name, reason: registration
          ? jsReasons.get(registration.key) || 'JS 规则尚未审核或搜索验证未通过'
          : '此脚本格式尚不兼容（仅支持已审核的 HTTPS JS 模块）' });
      }
      continue;
    }
    if (String(site.type) === '3' || String(site.api).startsWith('csp_')) {
      const registration = spiderRegistration(site, config, base);
      const gatewayKey = requireScopedIdentity
        ? registration?.key || ''
        : typeof site.key === 'string' ? site.key : '';
      const api = tvboxSiteApi(gatewayKey);
      if (api && gatewaySites.get(gatewayKey) === name) {
        const key =
          'tvbox' + createHash('sha256').update(api).digest('hex').slice(0, 16);
        sources.set(key, { key, name, api });
      } else {
        unsupported.push({
          name,
          reason: gatewayReasons.get(gatewayKey) || (requireScopedIdentity && !registration
            ? '此站点不是可识别的 JAR 型 Spider'
            : '此站点尚未在 Spider 服务中加载或无法确认身份'),
        });
      }
      continue;
    }

    try {
      if (String(site.type) !== '1' || typeof site.api !== 'string') {
        throw new Error();
      }
      const url = new URL(site.api);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/\/api\.php\/provide\/vod(?:\/|$)/i.test(url.pathname)
      ) {
        throw new Error();
      }
      const key =
        'tvbox' +
        createHash('sha256').update(url.href).digest('hex').slice(0, 16);
      sources.set(key, { key, name, api: url.href });
    } catch {
      unsupported.push({
        name,
        reason: '现有播放器仅接入 HTTPS CMS VOD JSON 接口',
      });
    }
  }

  return { lines, sources: Array.from(sources.values()), unsupported };
}
