import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { registerGatewaySites } from '@/lib/tvbox-gateway';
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
    const sites = collectSpiderRegistrations(data, finalUrl);
    const loaded = new Map<string, string>();
    const reasons = new Map<string, string>();
    let gatewayUnavailableReason: string | undefined;
    if (!process.env.TVBOX_SPIDER_ORIGIN) {
      gatewayUnavailableReason = '尚未配置 Java Spider 网关（此类站点不能由网页或 CMS 直接执行）';
    } else if (!process.env.TVBOX_SPIDER_TOKEN) {
      gatewayUnavailableReason = 'Java Spider 网关缺少独立访问令牌';
    } else if (sites.length) {
      try {
        const registered = await registerGatewaySites(sites);
        for (const [key, name] of registered.loaded) loaded.set(key, name);
        for (const [key, reason] of registered.reasons) reasons.set(key, reason);
      } catch {
        gatewayUnavailableReason = 'Java Spider 网关未连接、令牌不匹配或注册超时';
      }
    }
    // A subscription is a new scope. Do not match unrelated preloaded sites
    // merely because their short key and display name are identical.
    return NextResponse.json(readTVBoxConfig(
      data, finalUrl, loaded, reasons, true, js.ready, js.reasons,
      gatewayUnavailableReason
    ));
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
