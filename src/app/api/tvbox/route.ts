import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites } from '@/lib/config';
import { isSpiderDiagnostic } from '@/lib/spider-diagnostic';
import { gatewayRequest, getGatewaySites, getTVBoxDetail, isTVBoxApi, resolveTVBoxPlayback, searchTVBox, tvboxSiteKey } from '@/lib/tvbox-gateway';
import { issueTVBoxMedia } from '@/lib/tvbox-media';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers });

export async function GET(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username) return json({ error: '请先登录' }, 401);
  const params = request.nextUrl.searchParams;
  const action = params.get('action');
  const source = params.get('source');
  const legacySite = params.get('site');
  const value = params.get('value')?.trim() || '';
  const flag = params.get('flag')?.trim() || '';
  try {
    const sites = (await getAvailableApiSites(auth.username)).filter(item => isTVBoxApi(item.api));
    if (action === 'sites') {
      const ready = process.env.TVBOX_SPIDER_ORIGIN ? await getGatewaySites() : new Map<string, string>();
      return json(sites.map(item => ({
        key: tvboxSiteKey(item.api) || item.key,
        source: item.key, name: item.name,
        ready: tvboxSiteKey(item.api) ? ready.has(tvboxSiteKey(item.api) || '') : undefined,
        api: '/api/tvbox?source=' + encodeURIComponent(item.key),
      })));
    }
    if (!['search', 'detail', 'player'].includes(action || '') || !value || value.length > 4096 || flag.length > 512)
      return json({ error: '站点或请求参数无效' }, 400);
    // Resolve only a saved/enabled source for the current user. Never accept a
    // caller-supplied upstream URL or expose the gateway token to the browser.
    const configured = source
      ? sites.find(item => item.key === source)
      : sites.find(item => legacySite && tvboxSiteKey(item.api) === legacySite);
    if (!configured) return json({ error: '无效或未启用的 TVBox 来源' }, 403);
    // Legacy raw-site clients keep their raw search/detail response, but now
    // use the exact same authenticated gateway transport and permission check.
    if (!source && legacySite && (action === 'search' || action === 'detail'))
      return json(await gatewayRequest(action, legacySite, value, flag));
    if (action === 'search') return json({ results: await searchTVBox(configured, value) });
    if (action === 'detail') return json(await getTVBoxDetail(configured, value));
    const playback = await resolveTVBoxPlayback(configured.api, value, flag);
    return json({ url: issueTVBoxMedia(auth.username, configured.key, playback) });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'TVBox 接口调用失败';
    // Gateway and normalization helpers have fixed messages. Never send
    // arbitrary upstream response contents, URLs or headers to the browser.
    const safe = isSpiderDiagnostic(message) || /^(Spider 网关请求失败（HTTP \d{3}）|Spider 网关返回无效 JSON|Spider 网关返回格式无效|未配置 TVBox Spider 服务|Spider 服务配置无效|Spider 网关缺少访问令牌|Spider 站点未加载或解析失败|TVBox 搜索接口未返回列表|TVBox 未返回有效播放地址|TVBox 未返回可识别的集数|无效的 TVBox 视频 ID|该线路[^\r\n]{1,100}|TVBox 播放请求头格式无效)$/.test(message);
    const timeout = error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name);
    return json({ error: timeout ? 'TVBox 接口请求超时' : safe ? message : 'TVBox 接口连接或解析失败' }, timeout ? 504 : action === 'player' ? 422 : 502);
  }
}
