/**
 * 统一 API 响应封装与业务错误码
 * 约定：成功 { code: 0, message: 'success', data }
 * 业务错误默认 HTTP 200（兼容旧后端与前端 handleResponse），但 Token 失效/未登录返回 HTTP 401（兼容桌面/Web 自动刷新）
 */

export const ERR = {
  INVALID_PARAM: 40001,
  INVALID_EMAIL: 40002,
  INVALID_PASSWORD_FORMAT: 40003,
  MISSING_FIELD: 40004,
  INVALID_TIME_RANGE: 40005,
  FILE_TOO_LARGE: 40010,
  FILE_TYPE: 40011,
  SAME_PASSWORD: 40009,
  EMAIL_CODE_INVALID: 40020,
  EMAIL_CODE_MISMATCH: 40021,
  EMAIL_CODE_FREQUENT: 40022,
  EMAIL_CODE_DAILY_LIMIT: 40023,
  UNAUTHORIZED: 40101,
  TOKEN_EXPIRED: 40102,
  TOKEN_INVALID: 40103,
  FORBIDDEN: 40104,
  BAD_CREDENTIALS: 40105,
  ACCOUNT_DISABLED: 40106,
  ACCOUNT_LOCKED: 40107,
  OAUTH_FAILED: 40108,
  RATE_LIMITED: 40109,
  CLIENT_VERIFIER_MISMATCH: 40110,
  EMAIL_UNVERIFIED: 40111,
  PASSWORD_ALREADY_SET: 40112,
  NOT_FOUND: 40401,
  USER_NOT_FOUND: 40402,
  CALENDAR_NOT_FOUND: 40403,
  EVENT_NOT_FOUND: 40404,
  TODO_NOT_FOUND: 40405,
  ACCOUNT_NOT_FOUND: 40406,
  SETTING_NOT_FOUND: 40407,
  HOLIDAY_NOT_FOUND: 40408,
  CONFLICT: 40901,
  EMAIL_EXISTS: 40902,
  HOLIDAY_EXISTS: 40904,
  ACCOUNT_EXISTS: 40905,
  INTERNAL: 50001,
  ENCRYPT: 50005,
}

export class ApiError extends Error {
  constructor(code, message, httpStatus = 200) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

/** 默认允许的跨域来源白名单（控制台、官网、本地开发与桌面 Tauri 源） */
export const DEFAULT_ALLOWED_ORIGINS = [
  'https://calendar-console.sites.app.menghuan.life',
  'https://calendar-web.sites.app.menghuan.life',
  'http://localhost:3001',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'tauri://localhost',
  'http://tauri.localhost',
]

/** 解析额外白名单环境变量（逗号分隔） */
export function getAllowedOrigins(extraOrigins = process.env.EXTRA_ALLOWED_ORIGINS) {
  const extra = String(extraOrigins || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra])]
}

/** 校验 Origin 是否在白名单内；空 Origin（如桌面 reqwest 不带 Origin）视为非同源浏览器请求 */
export function isAllowedOrigin(origin, extraOrigins = process.env.EXTRA_ALLOWED_ORIGINS) {
  if (!origin || origin === '*') return false
  return getAllowedOrigins(extraOrigins).includes(String(origin))
}

/** 按白名单生成 CORS 响应头：非白名单 Origin 绝不返回 Access-Control-Allow-Origin */
export function buildCorsHeaders(origin, extraOrigins = process.env.EXTRA_ALLOWED_ORIGINS) {
  if (isAllowedOrigin(origin, extraOrigins)) {
    return {
      'Access-Control-Allow-Origin': String(origin),
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'Authorization, Location, Content-Disposition',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Verifier, X-Appwrite-Project, X-Appwrite-Session',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      Vary: 'Origin',
    }
  }
  // 无 Origin 或 Origin 为 '*'：不携带凭证，兼容非浏览器客户端与普通公开访问
  if (!origin || origin === '*') {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Verifier, X-Appwrite-Project, X-Appwrite-Session',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    }
  }
  // 非白名单 Origin：不返回 ACAO 与 Allow-Credentials
  return { Vary: 'Origin' }
}

/** 生成统一 JSON 响应（附带白名单 CORS 头） */
export function jsonResponse(data, status = 200, extraHeaders = {}, origin = '*') {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...buildCorsHeaders(origin),
    ...extraHeaders,
  }
  if (!isAllowedOrigin(origin) && origin && origin !== '*') {
    delete headers['Access-Control-Allow-Origin']
    delete headers['Access-Control-Allow-Credentials']
  }
  return {
    statusCode: status,
    body: JSON.stringify(data),
    headers,
  }
}

export function ok(data = null, extraHeaders = {}, origin = '*') {
  return jsonResponse({ code: 0, message: 'success', data }, 200, extraHeaders, origin)
}

export function fail(code, message, httpStatus = 200, extraHeaders = {}, origin = '*') {
  return jsonResponse({ code, message, data: null }, httpStatus, extraHeaders, origin)
}

export function corsPreflight(origin = '*') {
  const corsHeaders = buildCorsHeaders(origin)
  if (origin && origin !== '*' && !isAllowedOrigin(origin)) {
    // 非白名单预检直接拒绝，不返回任何跨域放行头
    return { statusCode: 403, body: '', headers: { Vary: 'Origin' } }
  }
  return {
    statusCode: 204,
    body: '',
    headers: {
      ...corsHeaders,
      'Access-Control-Max-Age': '86400',
    },
  }
}
