export const spiderReasons = new Map([
  ['plugin_empty', '插件返回空内容'], ['plugin_oversize', '插件响应过大'],
  ['plugin_dns', '插件域名解析失败'], ['plugin_timeout', '插件联网超时'],
  ['plugin_tls', '插件 TLS 连接失败'], ['plugin_io', '插件读写失败'],
  ['plugin_dependency', '插件依赖不兼容'], ['plugin_exception', '插件执行异常'],
  ['plugin_json', '插件响应不是有效 JSON'], ['unknown_site', '网关未注册此站点（HTTP 404）'],
  ['site_not_ready', '站点未就绪（HTTP 503）'], ['invalid_spider_response', '插件返回空内容或响应过大'],
]);

export function isSpiderDiagnostic(message: string): boolean {
  return Array.from(spiderReasons.values()).includes(message);
}
