import { createHash } from 'node:crypto';

const prefix = 'tvbox-js:';
export type JSRegistration = { key: string; entry: string; ext: string };
export function jsRegistration(
  site: Record<string, unknown>,
  base: string
): JSRegistration | null {
  if (String(site.type) !== '3' || typeof site.api !== 'string') return null;
  try {
    const url = new URL(site.api, base);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      !/\.(?:m?js)$/i.test(url.pathname) ||
      url.href.length > 4096
    )
      return null;
    let ext =
      typeof site.ext === 'string'
        ? site.ext
        : site.ext == null
        ? ''
        : JSON.stringify(site.ext);
    if (/^(?:https?:\/\/|\.\.?\/)/i.test(ext) || /\.m?js(?:\?|$)/i.test(ext)) {
      const extUrl = new URL(ext, base);
      if (
        extUrl.protocol !== 'https:' ||
        extUrl.username ||
        extUrl.password ||
        extUrl.port ||
        extUrl.hash
      )
        return null;
      ext = extUrl.href;
    }
    if (ext.length > 8192) return null;
    const entry = url.href;
    const key =
      'js_' +
      createHash('sha256')
        .update(JSON.stringify([entry, ext]))
        .digest('hex');
    return { key, entry, ext };
  } catch {
    return null;
  }
}

export function jsTVBoxApi(key: string) {
  if (!/^js_[0-9a-f]{64}$/.test(key)) throw new Error('JS 站点标识无效');
  return prefix + key;
}

export function jsTVBoxKey(api: string): string | undefined {
  const key = api.slice(prefix.length);
  return api.startsWith(prefix) && /^js_[0-9a-f]{64}$/.test(key)
    ? key
    : undefined;
}
