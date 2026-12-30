import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { readTVBoxConfig } from '@/lib/tvbox-import';

export const runtime = 'nodejs';

const maxBytes = 1024 * 1024;

export async function POST(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username || auth.username !== process.env.USERNAME) {
    return NextResponse.json({ error: '只有站长可以读取 TVBox 订阅' }, { status: 403 });
  }

  try {
    const body = await request.json();
    if (typeof body?.url !== 'string') throw new Error('请输入 HTTPS 订阅地址');
    const url = new URL(body.url);
    const hosts = (process.env.TVBOX_SUBSCRIPTION_HOSTS || 'www.iyouhun.com')
      .split(',')
      .map((host) => host.trim().toLowerCase());
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !hosts.includes(url.hostname)) {
      throw new Error('此订阅域名未在 TVBOX_SUBSCRIPTION_HOSTS 中启用');
    }
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { 'User-Agent': 'okhttp/4.9.3', Accept: 'application/json' },
    });
    if (!response.ok || !response.body) {
      throw new Error(`订阅读取失败（HTTP ${response.status}）`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let data = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) throw new Error('订阅超过 1 MiB');
        data += decoder.decode(value, { stream: true });
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    data += decoder.decode();
    let config: unknown;
    try {
      config = JSON.parse(data);
    } catch {
      throw new Error('订阅地址没有返回有效的 TVBox JSON');
    }
    const result = readTVBoxConfig(config, url.href);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error && !/fetch failed|Invalid URL/i.test(error.message)
      ? error.message
      : '订阅读取失败，请检查地址和服务端网络';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
