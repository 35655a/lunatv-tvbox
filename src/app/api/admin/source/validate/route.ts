/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { API_CONFIG, getConfig } from '@/lib/config';
import { isSpiderDiagnostic } from '@/lib/spider-diagnostic';
import { isTVBoxApi, searchTVBox } from '@/lib/tvbox-gateway';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return '连接失败';
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return '搜索请求超时';
  if (isSpiderDiagnostic(error.message)) return error.message;
  // Only fixed diagnostic messages; don't expose URLs, tokens or plugin errors.
  const status = /^(?:Spider 网关请求失败（HTTP (\d{3})）|HTTP (\d{3}))$/.exec(error.message);
  if (status) return `搜索接口 HTTP ${status[1] || status[2]}`;
  if (error.message === '未配置 TVBox Spider 服务') return '未配置 Java Spider 网关';
  if (error.message === 'Spider 站点未加载或解析失败') return 'Spider 站点未加载或解析失败';
  if (['Spider 网关缺少访问令牌', 'Spider 网关返回无效 JSON', 'Spider 网关返回格式无效', 'TVBox 搜索接口未返回列表'].includes(error.message)) return error.message;
  return '搜索接口连接或解析失败';
}

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const keyword = (new URL(request.url).searchParams.get('q') || '').trim();
  if (!keyword) return NextResponse.json({ error: '搜索关键词不能为空' }, { status: 400 });
  const apiSites = (await getConfig()).SourceConfig;
  const needle = keyword.toLowerCase();
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (data: Record<string, unknown>) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`)); }
        catch { closed = true; }
      };
      send({ type: 'start', totalSources: apiSites.length });

      let next = 0, completed = 0;
      async function worker() {
        while (!closed) {
          const site = apiSites[next++];
          if (!site) return;
          try {
            let titles: string[];
            if (isTVBoxApi(site.api)) {
              // tvbox:s_... is an internal identifier, never a fetchable CMS URL.
              // Use the same adapter as the actual search page, including auth.
              titles = (await searchTVBox(site, keyword)).map(item => item.title);
            } else {
              const response = await fetch(
                `${site.api}?ac=videolist&wd=${encodeURIComponent(keyword)}`,
                { headers: API_CONFIG.search.headers, signal: AbortSignal.timeout(10000) }
              );
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              const data = await response.json();
              titles = Array.isArray(data?.list) ? data.list.map((item: { vod_name?: unknown }) =>
                typeof item?.vod_name === 'string' ? item.vod_name : '') : [];
            }
            const resultCount = titles.filter(title => title.toLowerCase().includes(needle)).length;
            send({ type: 'source_result', source: site.key,
              status: resultCount ? 'valid' : 'no_results', resultCount,
              message: resultCount ? `匹配 ${resultCount} 条` : `检查了 ${titles.length} 条结果，未匹配关键词` });
          } catch (error) {
            send({ type: 'source_error', source: site.key, status: 'invalid',
              resultCount: 0, message: errorMessage(error) });
          }
          completed++;
        }
      }
      // Limit simultaneous requests to avoid saturating the eight-worker gateway.
      await Promise.all(Array.from({ length: Math.min(6, apiSites.length) }, worker));
      if (!closed) {
        send({ type: 'complete', completedSources: completed });
        if (!closed) { closed = true; controller.close(); }
      }
    },
    cancel() { closed = true; },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store',
      'Connection': 'keep-alive',
    },
  });
}
