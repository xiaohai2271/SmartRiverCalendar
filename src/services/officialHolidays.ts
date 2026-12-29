/**
 * 官方法定节假日在线同步服务
 *
 * 数据来源：服务端公开免登录接口 GET {apiBaseUrl}/official-holidays
 * - 支持按版本号增量更新：本地持久化在 localStorage（多窗口共享秒级生效），启动时先秒读缓存，再后台拉取最新版。
 * - 只要服务端 kv_store（official_holidays_cn）里发布了新年度或修订数据，客户端下次拉取即生效，无需升级软件。
 */

import {
  HOLIDAYS,
  MAKEUP_DAYS,
  replaceOfficialHolidayData,
  holidayDataRevision,
} from '@/utils/holidayData'

const LS_DATA_KEY = 'official-holiday-remote-v1'
const LS_META_KEY = 'official-holiday-remote-meta-v1'

/** 拉取间隔：默认 6 小时（同一次启动内最多每 6h 强制拉一次，手动刷新除外） */
const DEFAULT_FETCH_INTERVAL_MS = 6 * 60 * 60 * 1000

export interface OfficialHolidayPayload {
  version: number
  updatedAt: number
  source?: string
  holidays: Record<string, string>
  makeupDays: Record<string, string>
}

let lastFetchTime = 0
let inflightPromise: Promise<boolean> | null = null
let refreshListeners: Array<() => void> = []

/** 读取默认 API 地址（不直接依赖 api-client 的鉴权封装，保持纯公开请求、不携带 Bearer） */
export function getOfficialHolidayApiBase(): string {
  try {
    const stored = localStorage.getItem('sr_api_url')
    if (stored) return stored.replace(/\/+$/, '')
  } catch { /* ignore */ }
  const envUrl = (import.meta.env?.VITE_API_BASE_URL as string | undefined) || ''
  return (envUrl || 'https://calendar-api.functions.app.menghuan.life/v1').replace(/\/+$/, '')
}

function isValidDateMap(obj: unknown): obj is Record<string, string> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false
  return Object.entries(obj).every(([d, name]) => /^\d{4}-\d{2}-\d{2}$/.test(d) && typeof name === 'string' && name.trim().length > 0)
}

export function isValidOfficialPayload(obj: unknown): obj is OfficialHolidayPayload {
  if (!obj || typeof obj !== 'object') return false
  const p = obj as Record<string, unknown>
  return (
    typeof p.version === 'number' &&
    isValidDateMap(p.holidays) &&
    (p.makeupDays === undefined || isValidDateMap(p.makeupDays)) &&
    Object.keys(p.holidays as Record<string, string>).length > 0
  )
}

function notifyRefreshListeners(): void {
  for (const fn of refreshListeners) {
    try { fn() } catch { /* ignore */ }
  }
}

/** 订阅节假日数据变化（跨窗口 storage 事件 + 同窗口刷新），返回取消订阅函数 */
export function onOfficialHolidaysUpdated(callback: () => void): () => void {
  refreshListeners.push(callback)
  return () => {
    refreshListeners = refreshListeners.filter(fn => fn !== callback)
  }
}

/** 应用服务端返回的新数据到内存与本地持久化缓存，返回是否发生了数据更新 */
export function applyRemoteHolidayData(payload: OfficialHolidayPayload): boolean {
  if (!isValidOfficialPayload(payload)) return false

  let currentLocalVersion = 0
  try {
    const meta = localStorage.getItem(LS_META_KEY)
    if (meta) currentLocalVersion = Number(JSON.parse(meta).version || 0)
  } catch { /* ignore */ }

  // 仅当远端版本比当前已缓存版本更新（或当前内存为空）时才覆盖；允许同版本强制重载
  const sameContent = JSON.stringify(HOLIDAYS) === JSON.stringify(payload.holidays) &&
    JSON.stringify(MAKEUP_DAYS) === JSON.stringify(payload.makeupDays || {})

  if (payload.version < currentLocalVersion) return false

  if (!sameContent) {
    replaceOfficialHolidayData(payload.holidays, payload.makeupDays || {})
  } else {
    holidayDataRevision.value += 1
  }

  try {
    localStorage.setItem(LS_DATA_KEY, JSON.stringify({
      version: payload.version,
      updatedAt: payload.updatedAt || Date.now(),
      source: payload.source || '',
      holidays: payload.holidays,
      makeupDays: payload.makeupDays || {},
    }))
    localStorage.setItem(LS_META_KEY, JSON.stringify({ version: payload.version, fetchedAt: Date.now() }))
  } catch { /* localStorage 满或被禁用时仅内存生效 */ }

  notifyRefreshListeners()
  return !sameContent
}

/** 从 localStorage 恢复上次服务端同步的官方数据（启动同步阶段调用，零网络延迟） */
export function restoreCachedOfficialHolidays(): boolean {
  try {
    const raw = localStorage.getItem(LS_DATA_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as OfficialHolidayPayload
    if (!isValidOfficialPayload(parsed)) return false
    replaceOfficialHolidayData(parsed.holidays, parsed.makeupDays || {})
    return true
  } catch {
    return false
  }
}

/**
 * 从服务端拉取最新官方节假日（失败时静默回退已缓存/内置官方基线，绝不抛错阻塞启动）
 * @param force 是否忽略 6 小时间隔立即拉取
 * @returns 是否成功拿到合法数据
 */
export async function fetchRemoteOfficialHolidays(options?: { force?: boolean; timeoutMs?: number }): Promise<boolean> {
  const now = Date.now()
  if (!options?.force && now - lastFetchTime < DEFAULT_FETCH_INTERVAL_MS) return true
  if (inflightPromise) return inflightPromise

  inflightPromise = (async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 6000)
    try {
      const resp = await fetch(`${getOfficialHolidayApiBase()}/official-holidays`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      })
      if (!resp.ok) return false
      const json = await resp.json()
      // 兼容标准 ApiResponse { code, data } 或直接返回 payload
      const payload = json && typeof json === 'object' && 'data' in json && json.data ? json.data : json
      if (!isValidOfficialPayload(payload)) return false
      lastFetchTime = Date.now()
      applyRemoteHolidayData(payload)
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timer)
      inflightPromise = null
    }
  })()

  return inflightPromise
}

/** 初始化跨窗口同步监听（storage 事件在多窗口间自动同步服务端节假日） */
let storageListenerBound = false
export function bindOfficialHolidayStorageSync(): void {
  if (storageListenerBound || typeof window === 'undefined') return
  storageListenerBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === LS_DATA_KEY && event.newValue) {
      restoreCachedOfficialHolidays()
      holidayDataRevision.value += 1
      notifyRefreshListeners()
    }
  })
}

/** 测试辅助：重置拉取时间戳 */
export function __resetOfficialHolidayFetchForTest(): void {
  lastFetchTime = 0
  inflightPromise = null
}
