import { createHash } from 'node:crypto';

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Obj)
    : null;

export type SpiderRegistration = {
  key: string;
  name: string;
  api: string;
  jarUrl: string;
  ext: string;
};

// A subscription is data, not authorization to execute its arbitrary code.
// Only the separate gateway can resolve a Jar URL against its approved manifest.
export function spiderRegistration(
  site: Obj,
  config: Obj,
  base: string,
  legacyPath = false
): SpiderRegistration | null {
  if (typeof site.api !== 'string' || !/^csp_[A-Za-z0-9_$]{1,160}$/.test(site.api))
    return null;
  const jar = site.jar || config.spider;
  if (typeof jar !== 'string' || jar.length > 4096) return null;
  try {
    const source = new URL(jar.split(';md5;')[0], base);
    if (!['http:', 'https:'].includes(source.protocol) ||
        source.username || source.password || source.port || source.hash)
      return null;
    const name = typeof site.name === 'string' ? site.name : '未命名站点';
    let ext = typeof site.ext === 'string' ? site.ext :
      site.ext == null ? '' : JSON.stringify(site.ext);
    // Explicit relative config files use the final child subscription URL.
    // Keep arbitrary plugin parameters, inline JSON and absolute URLs intact.
    if (!legacyPath && /^(?:\.{1,2}\/|\/(?!\/))/.test(ext.trim())) {
      const target = new URL(ext.trim(), base);
      if (target.origin !== new URL(base).origin || target.username || target.password ||
          !['https:', 'http:'].includes(target.protocol)) return null;
      ext = target.href;
    }
    if (name.length > 250 || ext.length > 32768) return null;
    // Include repository identity and actual configuration, so new links or
    // same-name sites cannot accidentally route into another provider's plugin.
    const key = 's_' + createHash('sha256').update(JSON.stringify([
      base, site.key ?? '', name, site.api, source.href, ext
    ])).digest('hex');
    return { key, name, api: site.api, jarUrl: source.href, ext };
  } catch { return null; }
}
export function collectSpiderRegistrations(value: unknown, base: string) {
  const config = obj(value);
  const out = new Map<string, SpiderRegistration>();
  if (!config || !Array.isArray(config.sites)) return [];
  for (const raw of config.sites.slice(0, 500)) {
    const site = obj(raw);
    if (!site) continue;
    const reg = spiderRegistration(site, config, base);
    if (reg) out.set(reg.key, reg);
  }
  return Array.from(out.values());
}
