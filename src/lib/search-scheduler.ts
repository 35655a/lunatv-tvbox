import { isSpiderDiagnostic } from '@/lib/spider-diagnostic';

import type { ApiSite } from './config';
import { searchFromApi } from './downstream';
import type { SearchResult } from './types';

export type SearchOutcome = { site: ApiSite; results: SearchResult[]; error?: string };

// Do not launch 27+ searches at once against the eight-thread Spider gateway.
// The timeout is per running source, not while a source is waiting in the queue.
export async function searchSources(
  sites: ApiSite[], query: string,
  onResult?: (outcome: SearchOutcome) => void,
  cancelled: () => boolean = () => false
): Promise<SearchOutcome[]> {
  let next = 0;
  const outcomes: SearchOutcome[] = [];
  async function worker() {
    while (!cancelled()) {
      const site = sites[next++];
      if (!site) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let outcome: SearchOutcome;
      try {
        const results = await Promise.race([
          searchFromApi(site, query),
          new Promise<SearchResult[]>((_, reject) => {
            timer = setTimeout(() => reject(new Error('搜索接口请求超时')), 20_000);
          }),
        ]);
        outcome = { site, results };
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        const status = /^Spider 网关请求失败（HTTP (\d{3})）$/.exec(message);
        outcome = { site, results: [], error: status ? 'Spider 网关 HTTP ' + status[1]
          : isSpiderDiagnostic(message) || /^(搜索接口请求超时|未配置 TVBox Spider 服务|Spider 网关缺少访问令牌|Spider 网关返回无效 JSON|Spider 网关返回格式无效|Spider 站点未加载或解析失败|TVBox 搜索接口未返回列表)$/.test(message)
            ? message : error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
              ? '搜索接口请求超时' : '搜索接口连接或解析失败' };
      } finally {
        if (timer) clearTimeout(timer);
      }
      outcomes.push(outcome);
      if (!cancelled()) onResult?.(outcome);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, sites.length) }, worker));
  return outcomes;
}
