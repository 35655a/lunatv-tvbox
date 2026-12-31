import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getGatewaySites, registerGatewaySites } from '@/lib/tvbox-gateway';
import { readTVBoxConfig } from '@/lib/tvbox-import';
import { probeJSRegistrations } from '@/lib/tvbox-js-runtime';
import { collectSpiderRegistrations } from '@/lib/tvbox-spider-config';
import { fetchTVBoxSubscription } from '@/lib/tvbox-subscription-fetch';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username || auth.username !== process.env.USERNAME) {
    return NextResponse.json(
      { error: '只有站长可以读取 TVBox 订阅' },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();
    if (typeof body?.url !== 'string')
      throw new Error('请输入 HTTP/HTTPS 订阅地址');
    const { data, finalUrl } = await fetchTVBoxSubscription(body.url.trim());
    const js = await probeJSRegistrations(data, finalUrl);
    if (process.env.TVBOX_SPIDER_ORIGIN && process.env.TVBOX_SPIDER_TOKEN) {
      const sites = collectSpiderRegistrations(data, finalUrl);
      if (sites.length) {
        const { loaded, reasons } = await registerGatewaySites(sites).catch(() => ({
          loaded: new Map<string, string>(),
          reasons: new Map(sites.map(site => [site.key, 'Spider 网关未连接或注册超时'])),
        }));
        return NextResponse.json(readTVBoxConfig(data, finalUrl, loaded, reasons, true, js.ready, js.reasons));
      }
    }
    const loaded = process.env.TVBOX_SPIDER_ORIGIN
      ? await getGatewaySites().catch(() => new Map<string, string>())
      : new Map<string, string>();
    const result = readTVBoxConfig(data, finalUrl, loaded, undefined, false, js.ready, js.reasons);
    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error &&
      !/fetch failed|Invalid URL|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|CERT_|certificate|aborted/i.test(
        error.message
      )
        ? error.message
        : '订阅读取失败，请检查地址和服务端网络';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
