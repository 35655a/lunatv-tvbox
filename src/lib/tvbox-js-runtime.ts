import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { jsRegistration, jsTVBoxKey } from './tvbox-js-config';
import { fetchTVBoxText } from './tvbox-subscription-fetch';

type Obj = Record<string, unknown>;
type Action = 'search' | 'detail' | 'player';
type ApprovedScript = {
  entry: string;
  ext: string;
  engine: 'drpy2' | 'catvod';
  origins: Set<string>;
  modules: Map<string, string>;
  probeQuery: string;
};
const asObject = (value: unknown): Obj | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Obj)
    : null;
const MAX_FILE = 512 * 1024;
const MAX_TOTAL = 2 * 1024 * 1024;
const MAX_RESULT = 1024 * 1024;
const MAX_TIME = 8000;
// The UI searches enabled sources concurrently. Keep a single WASM runtime at
// a time on small NAS devices, but queue a bounded number of requests rather
// than rejecting every request that overlaps the first source.
const MAX_WAITING = 6;
const MAX_QUEUE_TIME = 8_000;
let working = false;
type Waiter = { grant: () => void };
const waiting: Waiter[] = [];

async function acquireRuntime(): Promise<void> {
  if (!working) {
    working = true;
    return;
  }
  if (waiting.length >= MAX_WAITING)
    throw new Error('JS 解析队列已满，请稍后重试');
  await new Promise<void>((resolve, reject) => {
    const waiter: Waiter = {
      grant: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    const timer = setTimeout(() => {
      const index = waiting.indexOf(waiter);
      if (index >= 0) {
        waiting.splice(index, 1);
        reject(new Error('JS 解析排队超时，请稍后重试'));
      }
    }, MAX_QUEUE_TIME);
    waiting.push(waiter);
  });
}

function releaseRuntime() {
  const next = waiting.shift();
  if (next) next.grant();
  else working = false;
}

async function boundedFile(dir: string, name: string, limit: number) {
  const path = join(dir, name);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > limit) throw new Error('JS 审核文件无效');
  const bytes = await readFile(path);
  if (bytes.length > limit) throw new Error('JS 审核文件过大');
  return bytes;
}

// Only administrator-provisioned, read-only artifacts with a matching digest.
// Subscription URLs never turn into paths, nor trigger remote code downloads.
async function approved(key: string): Promise<ApprovedScript> {
  const dir = process.env.TVBOX_JS_APPROVED_DIR;
  if (!dir || !/^js_[a-f0-9]{64}$/.test(key))
    throw new Error('JS 引擎未启用或规则未审核');
  const doc = asObject(
    JSON.parse((await boundedFile(dir, 'manifest.json', MAX_FILE)).toString())
  );
  const raw = asObject(asObject(doc?.sites)?.[key]);
  if (
    !raw ||
    typeof raw.entry !== 'string' ||
    typeof raw.ext !== 'string' ||
    (raw.engine !== 'drpy2' && raw.engine !== 'catvod') ||
    typeof raw.probeQuery !== 'string' ||
    !raw.probeQuery.trim() ||
    raw.probeQuery.length > 100
  )
    throw new Error('JS 规则尚未审核或缺少验证参数');
  const reg = jsRegistration(
    { type: 3, api: raw.entry, ext: raw.ext },
    raw.entry
  );
  if (reg?.key !== key) throw new Error('JS 规则身份不匹配');
  const mapping = asObject(raw.modules);
  if (!mapping || Object.keys(mapping).length > 24)
    throw new Error('JS 模块清单无效');
  const modules = new Map<string, string>();
  let total = 0;
  for (const [url, digest] of Object.entries(mapping)) {
    if (
      typeof digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !/^(?:https:\/\/|assets:\/\/)/.test(url) ||
      url.length > 4096
    )
      throw new Error('JS 模块身份无效');
    const bytes = await boundedFile(dir, digest + '.js', MAX_FILE);
    total += bytes.length;
    if (
      total > MAX_TOTAL ||
      createHash('sha256').update(bytes).digest('hex') !== digest
    )
      throw new Error('JS 模块校验失败');
    modules.set(url, bytes.toString('utf8'));
  }
  if (!modules.has(raw.entry)) throw new Error('缺少 JS 主模块');
  // URL ext is a rule file, not network permission. Require a reviewed copy.
  if (/^https:\/\//.test(raw.ext) && !modules.has(raw.ext))
    throw new Error('缺少已审核的 JS 规则文件');
  if (!Array.isArray(raw.origins) || raw.origins.length > 8)
    throw new Error('JS 请求域名清单无效');
  const origins = new Set<string>();
  for (const origin of raw.origins) {
    if (typeof origin !== 'string') throw new Error('JS 请求域名无效');
    const parsed = new URL(origin);
    if (
      parsed.protocol !== 'https:' ||
      parsed.origin !== origin ||
      parsed.username ||
      parsed.password ||
      parsed.port
    )
      throw new Error('JS 请求域名无效');
    origins.add(origin);
  }
  return {
    entry: raw.entry,
    ext: raw.ext,
    engine: raw.engine,
    origins,
    modules,
    probeQuery: raw.probeQuery,
  };
}

async function run(
  script: ApprovedScript,
  action: Action | 'inspect',
  value: string,
  flag = ''
) {
  if (!value || value.length > 4096 || flag.length > 512)
    throw new Error('JS 参数无效');
  await acquireRuntime();
  try {
    const { newAsyncContext } = await import('quickjs-emscripten');
    const ctx = await newAsyncContext();
    try {
      const end = Date.now() + MAX_TIME;
      ctx.runtime.setMemoryLimit(32 * 1024 * 1024);
      ctx.runtime.setMaxStackSize(512 * 1024);
      ctx.runtime.setInterruptHandler(() => Date.now() >= end);
      ctx.runtime.setModuleLoader(
        (name) => {
          const source = script.modules.get(name);
          if (source === undefined) throw new Error('未批准的 JS 模块');
          return source;
        },
        (base, name) => {
          const normalized = /^(?:https:\/\/|assets:\/\/)/.test(name)
            ? new URL(name).href
            : new URL(name, base).href;
          if (!script.modules.has(normalized))
            throw new Error('未批准的 JS 模块');
          return normalized;
        }
      );
      let requests = 0;
      let received = 0;
      const req = ctx.newAsyncifiedFunction(
        'metadataRequest',
        async (urlHandle, optionsHandle) => {
          if (Date.now() >= end || ++requests > 6)
            throw new Error('JS 请求超过限制');
          if (
            ctx.typeof(urlHandle) !== 'string' ||
            ctx.typeof(optionsHandle) !== 'string'
          )
            throw new Error('JS 请求参数无效');
          const url = ctx.getString(urlHandle);
          const optsText = ctx.getString(optionsHandle);
          if (url.length > 4096 || optsText.length > 4096)
            throw new Error('JS 请求参数过长');
          const opts = asObject(JSON.parse(optsText)) || {};
          if (
            String(opts.method || 'GET').toUpperCase() !== 'GET' ||
            opts.body ||
            opts.data
          )
            throw new Error('JS 仅支持 GET 元数据请求');
          const target = new URL(url, script.entry).href;
          const local = script.modules.get(target);
          if (
            local === undefined &&
            (action === 'inspect' ||
              !script.origins.has(new URL(target).origin))
          )
            throw new Error('JS 请求域名未批准');
          // Return reviewed source for the engine's ext loader without networking.
          const content =
            local !== undefined
              ? local
              : await fetchTVBoxText(
                  target,
                  script.origins,
                  Math.max(1, Math.min(5000, end - Date.now())),
                  (asObject(opts.headers) as Record<string, string>) || {}
                );
          received += Buffer.byteLength(content);
          if (received > MAX_TOTAL) throw new Error('JS 响应超过限制');
          return ctx.newString(
            JSON.stringify({ content, headers: {}, code: 200 })
          );
        }
      );
      req.consume((fn) => ctx.setProp(ctx.global, '__metadataRequest', fn));
      const resolveUrl = ctx.newFunction('resolveUrl', (value, base) => {
        if (ctx.typeof(value) !== 'string' || ctx.typeof(base) !== 'string')
          return ctx.newString('');
        const text = ctx.getString(value);
        const origin = ctx.getString(base);
        if (text.length > 4096 || origin.length > 4096)
          return ctx.newString('');
        try {
          return ctx.newString(new URL(text, origin).href);
        } catch {
          return ctx.newString(text);
        }
      });
      resolveUrl.consume((fn) => ctx.setProp(ctx.global, '__resolveUrl', fn));
      // Host supplies only bounded text metadata; there is deliberately no
      // process, filesystem, generic require, unrestricted network or proxy.
      ctx
        .unwrapResult(
          await ctx.evalCodeAsync(
            `
        globalThis.console = {log(){},warn(){},error(){}};
        globalThis.print = () => {};
        globalThis.self = globalThis;
        globalThis.window = globalThis;
        globalThis.joinUrl = (base, relative) => __resolveUrl(String(relative || ''), String(base || ''));
        globalThis.req = (url, opts = {}) => JSON.parse(__metadataRequest(url, JSON.stringify(opts)));
        globalThis.local = (() => {
          const values = new Map();
          const key = (scope, k) => JSON.stringify([scope, k]);
          return {get:(s,k)=>values.get(key(s,k))||'',set:(s,k,v)=>{if(values.size<128)values.set(key(s,k),String(v).slice(0,16384))},delete:(s,k)=>values.delete(key(s,k))};
        })();
      `,
            'luna-context.js'
          )
        )
        .dispose();
      // Legacy DRPY2 expects the TVBox HTML helper globals during module
      // evaluation. The HTML parser itself is supplied as a reviewed ESM.
      if (script.modules.has('assets://js/lib/cheerio.min.js')) {
        ctx
          .unwrapResult(
            await ctx.evalCodeAsync(
              `
          import $ from 'assets://js/lib/cheerio.min.js';
          globalThis.pdfh = (html, rule) => {
            if (typeof rule !== 'string' || !rule) return '';
            const selectors = rule.split('&&');
            const attr = selectors.pop();
            const selector = selectors.join(' ');
            const root = $.load(String(html));
            const first = (selector ? root(selector) : root.root()).first();
            if (attr === 'Text') return first.text().trim();
            if (attr === 'Html') return first.html() || '';
            if (attr === 'OuterHtml') return root.html(first) || '';
            return first.attr(attr) || '';
          };
          globalThis.pdfa = (html, rule) => {
            if (typeof rule !== 'string' || !rule) return [];
            const root = $.load(String(html));
            return root(rule.split('&&').join(' ')).toArray().map(e => root.html(e));
          };
          globalThis.pd = (html, rule, base = '') => {
            const value = pdfh(html, rule);
            return value && base ? __resolveUrl(value, base) : value;
          };
        `,
              'luna-html.mjs',
              { type: 'module' }
            )
          )
          .dispose();
      }
      const names = { search: 'search', detail: 'detail', player: 'play' };
      const args =
        action === 'search'
          ? [value, false, 1]
          : action === 'detail'
          ? [script.engine === 'drpy2' ? value : [value]]
          : [flag, value, []];
      // Import only the reviewed module. DRPY2 uses a scalar detail ID; the
      // ordinary CatVod module API uses an array. Also accept *Content names.
      const aliases = {
        search: 'searchContent',
        detail: 'detailContent',
        player: 'playerContent',
      };
      const inspect = action === 'inspect';
      const operation = inspect ? 'search' : action;
      const code = `
        import exported from ${JSON.stringify(script.entry)};
        const spider = typeof exported === 'function' ? exported() : exported;
        if (!spider || typeof spider.init !== 'function') throw new Error('missing init');
        const init = spider.init(${JSON.stringify(script.ext)});
        if (init && typeof init.then === 'function') throw new Error('async init unsupported');
        const method = spider[${JSON.stringify(
          names[operation]
        )}] || spider[${JSON.stringify(aliases[operation])}];
        if (typeof method !== 'function') throw new Error('missing method');
        const output = ${
          inspect
            ? `{
          title: typeof spider.getRule === 'function' ? spider.getRule('title') : '',
          search: typeof (spider.search || spider.searchContent) === 'function',
          detail: typeof (spider.detail || spider.detailContent) === 'function',
          play: typeof (spider.play || spider.playerContent) === 'function'
        }`
            : `method.apply(spider,${JSON.stringify(args)})`
        };
        if (output && typeof output.then === 'function') throw new Error('async spider unsupported');
        const json = typeof output === 'string' ? output : JSON.stringify(output);
        if (typeof json !== 'string' || json.length > ${MAX_RESULT}) throw new Error('invalid result');
        globalThis.__lunaResult = json;
      `;
      ctx
        .unwrapResult(
          await ctx.evalCodeAsync(code, 'luna-entry.mjs', { type: 'module' })
        )
        .dispose();
      const result = ctx
        .getProp(ctx.global, '__lunaResult')
        .consume(ctx.getString);
      const data = asObject(JSON.parse(result));
      if (!data || Buffer.byteLength(result) > MAX_RESULT || data.error)
        throw new Error('JS 返回格式无效');
      return data;
    } catch (error) {
      throw new Error('JS 规则初始化、解析失败或超时', { cause: error });
    } finally {
      ctx.dispose();
    }
  } finally {
    releaseRuntime();
  }
}

// Local verification only; even an approved rule gets no network in inspect
// mode. Successful init is not sufficient for the subscription import gate.
export async function inspectJSRegistration(api: string) {
  const key = jsTVBoxKey(api);
  if (!key) throw new Error('JS 站点标识无效');
  return run(await approved(key), 'inspect', 'init');
}

export async function jsTVBoxRequest(
  api: string,
  action: Action,
  value: string,
  flag = ''
) {
  const key = jsTVBoxKey(api);
  if (!key) throw new Error('JS 站点标识无效');
  return run(await approved(key), action, value, flag);
}

// Import only from approved registrations that actually return a valid search
// result for a separately configured lawful test query. Not playback proof.
export async function probeJSRegistrations(data: unknown, base: string) {
  const ready = new Set<string>();
  const reasons = new Map<string, string>();
  if (!process.env.TVBOX_JS_APPROVED_DIR) return { ready, reasons };
  const sites = asObject(data)?.sites;
  if (!Array.isArray(sites)) return { ready, reasons };
  let attempted = 0;
  for (const raw of sites.slice(0, 500)) {
    const item = asObject(raw);
    const reg = item && jsRegistration(item, base);
    if (!reg || ready.has(reg.key) || reasons.has(reg.key)) continue;
    try {
      const plugin = await approved(reg.key);
      if (++attempted > 4) throw new Error('本次 JS 验证超过上限');
      const result = await run(plugin, 'search', plugin.probeQuery);
      if (
        !Array.isArray(result.list) ||
        !result.list.some((item) => {
          const video = asObject(item);
          return (
            video &&
            (typeof video.vod_id === 'string' ||
              typeof video.vod_id === 'number') &&
            typeof video.vod_name === 'string'
          );
        })
      )
        throw new Error('JS 搜索验证未返回有效结果');
      ready.add(reg.key);
    } catch (error) {
      reasons.set(
        reg.key,
        error instanceof Error ? error.message : 'JS 验证失败'
      );
    }
  }
  return { ready, reasons };
}
