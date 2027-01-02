import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites } from '@/lib/config';
import { isTVBoxApi, resolveTVBoxPlayback } from '@/lib/tvbox-gateway';
import { issueTVBoxMedia } from '@/lib/tvbox-media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username) {
    return NextResponse.json({ error: '请先登录' }, { status: 401 });
  }
  const origin = process.env.TVBOX_SPIDER_ORIGIN;

  const params = request.nextUrl.searchParams;
  const action = params.get('action');
  const source = params.get('source');
  const site = params.get('site');
  const argument = params.get('value')?.trim();
  const flag = params.get('flag')?.trim();
  if (source) {
    if (action !== 'player' || !argument)
      return NextResponse.json({ error: '无效播放请求' }, { status: 400 });
    const configured = (await getAvailableApiSites(auth.username)).find(
      (item) => item.key === source
    );
    if (!configured || !isTVBoxApi(configured.api))
      return NextResponse.json(
        { error: '无效或未启用的 TVBox 来源' },
        { status: 403 }
      );
    try {
      const playback = await resolveTVBoxPlayback(configured.api, argument, flag || '');
      return NextResponse.json({
        url: issueTVBoxMedia(auth.username, configured.key, playback),
      }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
      return NextResponse.json(
        {
          error: error instanceof Error ? error.message : 'TVBox 播放解析失败',
        },
        { status: 422 }
      );
    }
  }
  if (!origin) {
    return NextResponse.json(
      { error: '未配置 TVBox Spider 服务地址' },
      { status: 503 }
    );
  }
  if (
    action !== 'sites' &&
    (!site ||
      site.length > 200 ||
      !/^[a-zA-Z0-9_\u0080-\uffff-]+$/.test(site) ||
      !argument ||
      argument.length > 4096 ||
      !['search', 'detail', 'player'].includes(action || ''))
  ) {
    return NextResponse.json({ error: '站点或请求参数无效' }, { status: 400 });
  }

  try {
    const base = new URL(origin);
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.username ||
      base.password
    ) {
      throw new Error('Invalid Spider origin');
    }
    const target = new URL(
      action === 'sites'
        ? '/api/sites'
        : `/api/spider/${encodeURIComponent(site || '')}`,
      base
    );
    if (action !== 'sites') target.searchParams.set('do', action || '');
    if (action === 'search') target.searchParams.set('key', argument || '');
    if (action === 'detail') target.searchParams.set('ids', argument || '');
    if (action === 'player') {
      target.searchParams.set('id', argument || '');
      target.searchParams.set('flag', flag || '');
    }

    const upstream = await fetch(target, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const data = await upstream.json();
    if (!upstream.ok || upstream.headers.has('X-spider-error') || data?.error) {
      return NextResponse.json(
        { error: 'Spider 站点未加载或解析失败' },
        { status: 502 }
      );
    }
    if (action === 'player') {
      const headers = data?.header;
      const hasHeaders =
        typeof headers === 'string'
          ? !['', '{}'].includes(headers.trim())
          : headers && Object.keys(headers).length > 0;
      if (
        Number(data?.parse || 0) !== 0 ||
        Number(data?.jx || 0) !== 0 ||
        hasHeaders ||
        data?.playUrl ||
        typeof data?.url !== 'string'
      ) {
        return NextResponse.json(
          { error: '该线路需要专用播放器解析或请求头' },
          { status: 422 }
        );
      }
      const playback = new URL(data.url);
      if (
        playback.protocol !== 'https:' ||
        playback.username ||
        playback.password
      ) {
        return NextResponse.json(
          { error: '该线路未提供浏览器可用的 HTTPS 播放地址' },
          { status: 422 }
        );
      }
      return NextResponse.json({ url: playback.href });
    }
    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      { error: '无法读取 TVBox Spider 服务' },
      { status: 502 }
    );
  }
}
