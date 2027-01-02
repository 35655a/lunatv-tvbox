import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getConfig } from '@/lib/config';
import { searchSources } from '@/lib/search-scheduler';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const query = new URL(request.url).searchParams.get('q')?.trim();
  if (!query) return NextResponse.json({ error: '搜索关键词不能为空' }, { status: 400 });
  const config = await getConfig();
  const apiSites = await getAvailableApiSites(auth.username);
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (data: Record<string, unknown>) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n')); }
        catch { closed = true; }
      };
      send({ type: 'start', query, totalSources: apiSites.length, timestamp: Date.now() });
      let completedSources = 0, totalResults = 0, failedSources = 0;
      heartbeat = setInterval(() => {
        if (!closed) {
          try { controller.enqueue(encoder.encode(': keepalive\n\n')); }
          catch { closed = true; }
        }
      }, 5000);
      try {
        await searchSources(apiSites, query, ({ site, results, error }) => {
          completedSources++;
          if (error) {
            failedSources++;
            send({ type: 'source_error', source: site.key, sourceName: site.name, error, timestamp: Date.now() });
          } else {
            const filtered = config.SiteConfig.DisableYellowFilter ? results : results.filter(result =>
              !yellowWords.some(word => (result.type_name || '').includes(word)));
            totalResults += filtered.length;
            send({ type: 'source_result', source: site.key, sourceName: site.name, results: filtered, timestamp: Date.now() });
          }
        }, () => closed || request.signal.aborted);
        send({ type: 'complete', completedSources, failedSources, totalResults, timestamp: Date.now() });
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        if (!closed) { closed = true; controller.close(); }
      }
    },
    cancel() { closed = true; if (heartbeat) clearInterval(heartbeat); },
  });
  return new Response(stream, { headers: {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'private, no-store',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  } });
}
