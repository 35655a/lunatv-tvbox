import { TextDecoder } from 'node:util';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

export const MAX_SUBSCRIPTION_BYTES = 4 * 1024 * 1024;

export function boundedBody(body: Buffer, encoding: string): Buffer {
  const options = { maxOutputLength: MAX_SUBSCRIPTION_BYTES };
  if (body.length > MAX_SUBSCRIPTION_BYTES) throw new Error('订阅超过 4 MiB');
  try {
    switch (encoding.toLowerCase().trim()) {
      case '':
      case 'identity':
        return body[0] === 0x1f && body[1] === 0x8b
          ? gunzipSync(body, options)
          : body;
      case 'gzip':
      case 'x-gzip':
        return gunzipSync(body, options);
      case 'deflate':
        return inflateSync(body, options);
      case 'br':
        return brotliDecompressSync(body, options);
      default:
        throw new Error('unsupported');
    }
  } catch {
    throw new Error('订阅压缩格式不支持、内容损坏或解压后超过 4 MiB');
  }
}

export function decodeText(body: Buffer): string {
  if (body[0] === 0xff && body[1] === 0xfe)
    return new TextDecoder('utf-16le', { fatal: true }).decode(body);
  if (body[0] === 0xfe && body[1] === 0xff)
    return new TextDecoder('utf-16be', { fatal: true }).decode(body);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(body);
  }
}

// Remove only comments outside double-quoted strings; preserve URLs and escapes.
function withoutComments(text: string): string {
  let out = '';
  let string = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (string) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') string = false;
      continue;
    }
    if (ch === '"') {
      string = true;
      out += ch;
    } else if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error('订阅包含未闭合的注释');
      i = end + 1;
      out += ' ';
    } else {
      out += ch;
    }
  }
  return out;
}

function withoutTrailingCommas(text: string): string {
  let out = '';
  let string = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (string) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') string = false;
      continue;
    }
    if (ch === '"') string = true;
    if (ch === ',') {
      let next = i + 1;
      while (next < text.length && /\s/.test(text[next])) next++;
      if (text[next] === '}' || text[next] === ']') continue;
    }
    out += ch;
  }
  return out;
}

function parseText(text: string): unknown {
  text = text.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(text);
  } catch {
    // JSONC is a common subscription format; never use eval or run its code.
    return JSON.parse(withoutTrailingCommas(withoutComments(text)));
  }
}

function embeddedBase64(body: Buffer): Buffer | null {
  const image =
    (body[0] === 0xff && body[1] === 0xd8) ||
    (body[0] === 0x89 && body.subarray(1, 4).toString('ascii') === 'PNG') ||
    body.subarray(0, 2).toString('ascii') === 'BM' ||
    body.subarray(0, 3).toString('ascii') === 'GIF';
  // Latin-1 preserves bytes when inspecting the ASCII TVBox envelope marker.
  const raw = body.toString('latin1');
  const marker = /[A-Za-z0-9]{8}\*\*/g;
  let match: RegExpExecArray | null;
  // Non-image envelopes must begin with the explicit marker. On images,
  // a valid Base64 tail must consume the entire remainder of the payload.
  for (
    let attempts = 0;
    attempts < 16 && (match = marker.exec(raw));
    attempts++
  ) {
    if (!image && raw.slice(0, match.index).trim() !== '') return null;
    const encoded = raw.slice(match.index + match[0].length).replace(/\s/g, '');
    if (
      !encoded ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ||
      encoded.length % 4 === 1
    )
      continue;
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.length > MAX_SUBSCRIPTION_BYTES)
      throw new Error('订阅解码后超过 4 MiB');
    // Reject malformed or ambiguous Base64 rather than silently dropping bytes.
    if (
      decoded.toString('base64').replace(/=+$/, '') !==
      encoded.replace(/=+$/, '')
    )
      continue;
    return decoded;
  }
  return null;
}

export function decodeTVBoxSubscription(body: Buffer, encoding = ''): unknown {
  const uncompressed = boundedBody(body, encoding);
  // Prefer normal text JSON/JSONC. A real binary image cannot be interpreted as text.
  try {
    return parseText(decodeText(uncompressed));
  } catch {
    const embedded = embeddedBase64(uncompressed);
    if (embedded) {
      try {
        return parseText(decodeText(boundedBody(embedded, '')));
      } catch {
        throw new Error('已识别 TVBox 图片封装，但其中的配置 JSON 无效');
      }
    }
    const ascii = uncompressed.subarray(0, 128).toString('utf8').trim();
    if (/^(<!doctype|<html|<head|<body)/i.test(ascii))
      throw new Error('订阅返回网页而非配置（可能是登录页或服务端拦截）');
    if (ascii.startsWith('2423'))
      throw new Error('此订阅为加密配置，需要可读取的订阅地址或合法解密方式');
    throw new Error('订阅地址没有返回可识别的 TVBox JSON 或图片内嵌配置');
  }
}
