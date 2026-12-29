/**
 * 小河日历 Appwrite 主 API Function 入口
 *
 * 同时支持两种调用方式：
 * 1. HTTP 直接访问函数域名（绑定 api.functions.app.menghuan.life 后路径原样透传）
 * 2. Appwrite SDK createExecution（req.path 可能退化为 '/'，从 bodyJson 中路由字段恢复）
 */
import { AppwriteHttpClient } from './lib/appwrite.mjs'
import { IdentityService } from './lib/identity.mjs'
import { ApiError, ERR, fail, corsPreflight, buildCorsHeaders, isAllowedOrigin } from './lib/response.mjs'
import { handleAuthRoute } from './routes/auth.mjs'
import { handleBusinessRoute } from './routes/business.mjs'
import { handleUpdaterRoute } from './routes/updater.mjs'
import { handleOfficialHolidayRoute } from './routes/holidays.mjs'
import { runScheduledTasks } from './scheduler.mjs'

export default async function main({ req, res, log, error }) {
  // 定时触发器调用（Appwrite Schedule）
  if (req.headers && req.headers['x-appwrite-trigger'] === 'schedule') {
    const admin = new AppwriteHttpClient({
      endpoint: (process.env.API_ADMIN_ENDPOINT || process.env.APPWRITE_ENDPOINT || 'https://app.menghuan.life/v1').replace(/\/$/, ''),
      projectId: process.env.API_ADMIN_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || '',
      apiKey: process.env.API_ADMIN_KEY || process.env.APPWRITE_API_KEY || process.env.APPWRITE_KEY || '',
    })
    try {
      const summary = await runScheduledTasks({ db: admin, log }, 'schedule')
      log(`定时任务完成: ${JSON.stringify(summary)}`)
      const okFlag = summary.errors.length === 0 && summary.failed_accounts === 0
      return res.json({ success: okFlag, summary }, okFlag ? 200 : 500)
    } catch (e) {
      error(`定时任务失败: ${e?.message || String(e)}`)
      return res.json({ success: false, error: e?.message || String(e) }, 500)
    }
  }
  const headers = Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [k.toLowerCase(), v]))
  const origin = headers.origin || ''
  const extraOrigins = process.env.EXTRA_ALLOWED_ORIGINS

  if (req.method === 'OPTIONS') {
    const preflight = corsPreflight(origin)
    return res.send('', preflight.statusCode, preflight.headers)
  }

  const adminClient = new AppwriteHttpClient({
    endpoint: (process.env.API_ADMIN_ENDPOINT || process.env.APPWRITE_ENDPOINT || 'https://app.menghuan.life/v1').replace(/\/$/, ''),
    projectId: process.env.API_ADMIN_PROJECT_ID || process.env.APPWRITE_PROJECT_ID || '',
    apiKey: process.env.API_ADMIN_KEY || process.env.APPWRITE_API_KEY || process.env.APPWRITE_KEY || '',
  })
  const env = {
    ...process.env,
    APPWRITE_ENDPOINT: adminClient.endpoint,
    APPWRITE_PROJECT_ID: adminClient.projectId,
  }
  const identity = new IdentityService(adminClient, env)

  // 解析请求路径：去掉常见前缀（/v1、/api/v1、/api、函数名自身前缀），保证三种 base_url 拼法都能命中路由
  let rawPath = String(req.path || '/')
  try {
    // 兼容经过网关或 SDK 调用时 req.path 与 req.url 不一致的情况
    if (rawPath === '/' && req.uri) {
      const u = new URL(req.uri)
      rawPath = u.pathname
    }
  } catch { /* ignore */ }

  // 注意：Appwrite 2.8 的 req.bodyJson 在空 body / 非 JSON body 时会抛 SyntaxError，必须 try/catch 包裹
  let bodyJson = null
  try {
    bodyJson = req.bodyJson
  } catch {
    bodyJson = null
  }
  if (!bodyJson && typeof req.body === 'string' && req.body && (headers['content-type'] || '').includes('application/json')) {
    try { bodyJson = JSON.parse(req.body) } catch { bodyJson = {} }
  }
  bodyJson = bodyJson || {}

  // SDK 调用时路径在 bodyJson.path / query.path 中透传
  if (rawPath === '/' && bodyJson.__path) {
    rawPath = bodyJson.__path
    delete bodyJson.__path
  }
  rawPath = rawPath.split('?')[0]
  if (rawPath.length > 1 && rawPath.endsWith('/')) rawPath = rawPath.slice(0, -1)

  // 规范化前缀 → 内部路由（以业务首段 /auth、/user、/calendars 等为基准截取）
  const prefixes = ['/v1/auth', '/api/v1/auth', '/api/auth']
  void prefixes
  const KNOWN_ROOTS = ['/auth/', '/user/', '/calendars', '/events', '/todos', '/trash', '/official-holidays', '/holidays', '/settings', '/reminders/', '/batch/', '/accounts', '/sync/', '/updater/', '/download/', '/health', '/actuator/health']
  let route = rawPath
  for (const root of KNOWN_ROOTS) {
    const idx = rawPath.indexOf(root)
    if (idx >= 0) {
      route = rawPath.slice(idx)
      if (route === '/health' || route === '/actuator/health' || root.endsWith('/')) break
      break
    }
  }
  if (route === '/' || route === '/v1' || route === '/api' || route === '/api/v1') route = '/'

  // query 参数：合并 req.query 与 URL searchParams
  const query = { ...(req.query || {}) }
  try {
    if (req.url) {
      const u = new URL(req.url)
      for (const [k, v] of u.searchParams.entries()) {
        if (query[k] === undefined) query[k] = v
      }
    }
  } catch { /* ignore */ }

  const ctx = {
    req,
    db: adminClient,
    identity,
    env,
    body: bodyJson,
    query,
    headers,
    reqBinary: req.bodyBinary ? Buffer.from(req.bodyBinary) : (Buffer.isBuffer(req.body) ? req.body : null),
    rawBody: req.body,
    log: (msg) => log(`[api] ${msg}`),
  }

  try {
    let result = await handleOfficialHolidayRoute(ctx, route, req.method)
    if (!result) result = await handleUpdaterRoute(ctx, route, req.method)
    if (!result) result = await handleAuthRoute(ctx, route, req.method)
    if (!result) result = await handleBusinessRoute(ctx, route, req.method)

    if (!result) {
      return sendApiResult(res, fail(ERR.NOT_FOUND, `接口不存在: ${req.method} ${route}`, 404, {}, origin), origin, extraOrigins)
    }
    return sendApiResult(res, result, origin, extraOrigins)
  } catch (e) {
    if (e instanceof ApiError) {
      return sendApiResult(res, fail(e.code, e.message, e.httpStatus || 200, {}, origin), origin, extraOrigins)
    }
    error(`[api] 未捕获异常 (${route}): ${e?.stack || e?.message || String(e)}`)
    // 内部异常详情仅写入 Function 日志，对外固定文案，保持 HTTP 200 + 非 0 业务码兼容旧客户端
    return sendApiResult(res, fail(ERR.INTERNAL, '服务器内部错误', 200, {}, origin), origin, extraOrigins)
  }
}

function sendApiResult(res, out, origin, extraOrigins) {
  const status = out.statusCode || 200
  const headers = { ...(out.headers || {}) }
  const corsHeaders = buildCorsHeaders(origin, extraOrigins)
  for (const k of Object.keys(corsHeaders)) headers[k] = corsHeaders[k]
  if (origin && !isAllowedOrigin(origin, extraOrigins)) {
    delete headers['Access-Control-Allow-Origin']
    delete headers['Access-Control-Allow-Credentials']
  }
  const body = typeof out.body === 'string' ? out.body : JSON.stringify(out.body)
  // Appwrite res.send headers 不支持同名多数组，仅保留单个一致的 Set-Cookie
  if (Array.isArray(headers['Set-Cookie'])) {
    headers['Set-Cookie'] = headers['Set-Cookie'][headers['Set-Cookie'].length - 1]
  }
  return res.send(body, status, headers)
}
