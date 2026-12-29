// Web API 客户端
// 为 Web 平台 Repository 提供统一的 API 调用能力与并发安全的令牌刷新机制

import {
  getStoredAccessToken,
  getStoredRefreshToken,
  storeTokens as secureStoreTokens,
  clearStoredTokens as secureClearTokens,
} from './secure-storage'

const LS_KEY_API_URL = 'sr_api_url'
const LS_KEY_PLATFORM_URL = 'sr_platform_url'
const DEFAULT_API_URL = 'https://calendar-api.functions.app.menghuan.life/v1'
const DEFAULT_PLATFORM_URL = 'https://calendar-console.sites.app.menghuan.life'
const REQUEST_TIMEOUT_MS = 30000

/** 不触发 401 自动刷新、也不携带旧 Bearer 干扰的路径前缀 */
const NO_REFRESH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout']

/** API HTTP / 响应解析错误（携带 HTTP 状态码，便于上层感知 401 等未授权错误） */
export class ApiHttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiHttpError'
    this.status = status
  }
}

/** 清理旧版域名缓存（旧生产域名与无 calendar 前缀的通用域名缓存统一迁移到新域名） */
function migrateLegacyUrl(value: string | null, fallback: string, kind: 'api' | 'platform'): string {
  if (!value) return fallback
  const lower = value.toLowerCase()
  const isLegacy = kind === 'api'
    ? /https?:\/\/(calendar\.menghuan\.life|api\.functions\.app\.menghuan\.life)(\/|:|$)/i.test(lower)
    : /https?:\/\/(console\.menghuan\.life|web\.calendar\.menghuan\.life|console\.sites\.app\.menghuan\.life)(\/|:|$)/i.test(lower)
  if (isLegacy) {
    localStorage.removeItem(kind === 'api' ? LS_KEY_API_URL : LS_KEY_PLATFORM_URL)
    return fallback
  }
  return value.replace(/\/+$/, '')
}

/** 获取当前 API 接口地址 */
function getApiUrl(): string {
  const raw = localStorage.getItem(LS_KEY_API_URL) || import.meta.env.VITE_API_BASE_URL || null
  return migrateLegacyUrl(raw, DEFAULT_API_URL, 'api')
}

/** 获取当前平台地址 */
function getPlatformUrl(): string {
  return migrateLegacyUrl(localStorage.getItem(LS_KEY_PLATFORM_URL), DEFAULT_PLATFORM_URL, 'platform')
}

let accessToken: string | null = null
let refreshTokenValue: string | null = null
/** 单一共享刷新 Promise，并发 401 复用同一次刷新，结束（无论成败）后清空 */
let refreshPromise: Promise<string> | null = null
/** 认证代数：clearTokens / setTokens 时递增，用于废弃登出前已发起的在途刷新结果 */
let authEpoch = 0

/** 从 sessionStorage 恢复令牌到内存 */
function getStoredTokens(): void {
  accessToken = getStoredAccessToken()
  refreshTokenValue = getStoredRefreshToken()
}

/** 存储令牌到内存和 sessionStorage（内部方法，不递增 epoch） */
function storeTokens(access: string, refresh: string): void {
  accessToken = access
  refreshTokenValue = refresh
  secureStoreTokens(access, refresh)
}

/** 清除令牌并使在途刷新失效 */
function clearTokens(): void {
  authEpoch += 1
  accessToken = null
  refreshTokenValue = null
  secureClearTokens()
}

/** 带超时的 fetch（调用方显式传入 signal 时尊重调用方） */
function fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
  return fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

/** 安全解析 JSON 响应：非 JSON 响应（如网关 502 HTML）抛出带状态信息的错误而非裸 SyntaxError */
async function parseResponseBody(resp: Response): Promise<Record<string, any> | null> {
  let data: unknown
  try {
    data = await resp.json()
  } catch (error) {
    throw new ApiHttpError(resp.status, `服务响应解析失败（HTTP ${resp.status}）：返回内容不是有效 JSON`)
  }

  if (!resp.ok) {
    // 非 2xx：若带标准业务 code 壳则交由上层按 code 判断（如登录密码错误 401），否则抛出带状态的错误
    if (data && typeof data === 'object' && typeof (data as Record<string, any>).code === 'number') {
      return data as Record<string, any>
    }
    const msg = (data && typeof data === 'object' && (data as Record<string, any>).message) || `请求失败（HTTP ${resp.status}）`
    throw new ApiHttpError(resp.status, String(msg))
  }

  return data as Record<string, any> | null
}

function isNoRefreshPath(path: string): boolean {
  const cleanPath = path.startsWith('http') ? new URL(path).pathname : path.split('?')[0]
  return NO_REFRESH_PATHS.some(prefix => cleanPath.startsWith(prefix))
}

/** 执行令牌刷新（记录发起时 epoch，防止登出后复活 token） */
async function doRefreshToken(): Promise<string> {
  const tokenSnapshot = refreshTokenValue
  if (!tokenSnapshot) throw new Error('无可用的刷新令牌')
  const epoch = authEpoch

  const resp = await fetchWithTimeout(`${getApiUrl()}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: tokenSnapshot }),
  })

  let data: { code?: number; message?: string; data?: { access_token?: string; refresh_token?: string } } | null = null
  try {
    data = await resp.json()
  } catch {
    throw new ApiHttpError(resp.status || 401, `刷新令牌响应解析失败（HTTP ${resp.status}）`)
  }

  if (!resp.ok || data?.code !== 0 || !data?.data?.access_token) {
    throw new ApiHttpError(resp.status || 401, data?.message || '刷新令牌失败')
  }

  if (epoch !== authEpoch) {
    throw new ApiHttpError(401, '认证状态已变更，已丢弃过期的刷新结果')
  }

  // 同时保存新的 access_token 和 refresh_token
  storeTokens(data.data.access_token, data.data.refresh_token ?? tokenSnapshot)
  return data.data.access_token
}

/** 获取或创建共享刷新 Promise（成功或失败后均在 finally 中清空，绝不永久挂起） */
function getSharedRefreshPromise(): Promise<string> {
  if (!refreshPromise) {
    const p = doRefreshToken().finally(() => {
      if (refreshPromise === p) {
        refreshPromise = null
      }
    })
    refreshPromise = p
  }
  return refreshPromise
}

/** 通用 API 请求函数（含自动刷新令牌） */
async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  getStoredTokens()
  const skipRefresh = isNoRefreshPath(path)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  }
  if (accessToken && !skipRefresh) {
    headers['Authorization'] = `Bearer ${accessToken}`
  } else if (skipRefresh) {
    delete headers['Authorization']
  }

  const requestAuth = headers['Authorization'] || ''
  const requestToken = requestAuth.startsWith('Bearer ') ? requestAuth.slice(7) : null

  const resp = await fetchWithTimeout(`${getApiUrl()}${path}`, { ...options, headers })

  // 401 时尝试刷新令牌后重试（NO_REFRESH_PATHS 路径不触发刷新，也不因刷新失败挂起）
  if (resp.status === 401 && !skipRefresh) {
    let nextAccessToken: string
    if (accessToken && requestToken && requestToken !== accessToken) {
      // 当前请求携带的 token 已被其他并发请求刷新更新，直接复用最新 token 重试
      nextAccessToken = accessToken
    } else if (refreshTokenValue) {
      nextAccessToken = await getSharedRefreshPromise()
    } else {
      throw new ApiHttpError(401, '未授权：登录状态已失效，请重新登录')
    }

    headers['Authorization'] = `Bearer ${nextAccessToken}`
    const retryResp = await fetchWithTimeout(`${getApiUrl()}${path}`, { ...options, headers })
    if (retryResp.status === 401) {
      // 重试后仍 401：优先解析响应壳交由上层感知，非 JSON 则抛出带 401 状态的明确错误
      const retryBody = await parseResponseBody(retryResp)
      if (retryBody && typeof retryBody.code === 'number') {
        return retryBody as T
      }
      throw new ApiHttpError(401, '未授权：令牌刷新后请求仍被拒绝')
    }
    return (await parseResponseBody(retryResp)) as T
  }

  return (await parseResponseBody(resp)) as T
}

/** Web API 客户端类 */
export class WebApiClient {
  /** 获取当前访问令牌 */
  getAccessToken(): string | null {
    return accessToken
  }

  /** 获取当前刷新令牌 */
  getRefreshToken(): string | null {
    return refreshTokenValue
  }

  /** 存储令牌（递增 epoch，使旧账号在途刷新失效） */
  setTokens(access: string, refresh: string): void {
    authEpoch += 1
    storeTokens(access, refresh)
  }

  /** 清除令牌（递增 epoch，防止登出后在途刷新写回 token） */
  clearTokens(): void {
    clearTokens()
  }

  /** 通过共享锁刷新令牌，成功返回 true，失败返回 false（不抛错） */
  async refreshTokens(): Promise<boolean> {
    getStoredTokens()
    if (!refreshTokenValue) return false
    try {
      await getSharedRefreshPromise()
      return true
    } catch {
      return false
    }
  }

  /** 通用 GET 请求 */
  async get<T>(path: string, options?: RequestInit): Promise<T> {
    return apiFetch<T>(path, options)
  }

  /** 通用 POST 请求 */
  async post<T>(path: string, body?: unknown): Promise<T> {
    return apiFetch<T>(path, {
      method: 'POST',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  /** 通用 PUT 请求 */
  async put<T>(path: string, body?: unknown): Promise<T> {
    return apiFetch<T>(path, {
      method: 'PUT',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  /** 通用 DELETE 请求 */
  async delete<T>(path: string, body?: unknown): Promise<T> {
    return apiFetch<T>(path, {
      method: 'DELETE',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  /** 设置 API 接口地址（存入 localStorage） */
  setApiUrl(url: string): void {
    localStorage.setItem(LS_KEY_API_URL, url)
  }

  /** 设置平台地址（存入 localStorage） */
  setPlatformUrl(url: string): void {
    localStorage.setItem(LS_KEY_PLATFORM_URL, url)
  }

  /** 获取 API 接口地址 */
  getApiUrl(): string {
    return getApiUrl()
  }

  /** 获取平台地址 */
  getPlatformUrl(): string {
    return getPlatformUrl()
  }
}
