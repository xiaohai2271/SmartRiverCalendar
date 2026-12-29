// 一次性导航意图 composable
// 用于精简面板 / 提醒窗口向主窗口页面传递「打开弹窗 / 预填日期 / 筛选日期 / 查看详情」等一次性意图
// 通过递增 nonce 保证：1) 组件尚未挂载后挂载（immediate watch）能消费；2) 同路由重复触发（router.push 不重挂载）也能消费

import { readonly, ref, type DeepReadonly, type Ref } from 'vue'

export type PendingNavigationTarget =
  | 'event-create'
  | 'event-detail'
  | 'todo-create'
  | 'todo-detail'
  | 'todo-due-date'

export interface PendingNavigationIntent {
  /** 递增序号，每次发起新意图时 +1 */
  nonce: number
  target: PendingNavigationTarget
  /** 本地日期字符串 YYYY-MM-DD */
  date?: string
  itemId?: string
}

const pendingIntent = ref<PendingNavigationIntent | null>(null)
/** 已被消费过的 nonce 记录（FIFO 有界），避免修改被监听的 intent 值导致同 tick 其它监听者竞争丢失 */
const consumedNonces = new Set<number>()
let nonceSeed = 0

export function usePendingNavigation() {
  function publishIntent(input: Omit<PendingNavigationIntent, 'nonce'>): PendingNavigationIntent {
    nonceSeed += 1
    const next: PendingNavigationIntent = { ...input, nonce: nonceSeed }
    pendingIntent.value = next
    return next
  }

  /**
   * 原子消费指定 nonce 的一次性意图：仅第一次调用返回意图对象，重复调用返回 null
   */
  function tryConsume(
    nonce: number,
    allowedTargets?: PendingNavigationTarget[]
  ): PendingNavigationIntent | null {
    const current = pendingIntent.value
    if (!current || current.nonce !== nonce || consumedNonces.has(nonce)) {
      return null
    }
    if (allowedTargets && !allowedTargets.includes(current.target)) {
      return null
    }
    consumedNonces.add(nonce)
    if (consumedNonces.size > 200) {
      const oldest = consumedNonces.values().next().value
      if (oldest !== undefined) consumedNonces.delete(oldest)
    }
    return current
  }

  function clearIntent(nonce?: number): void {
    if (!pendingIntent.value) return
    if (nonce === undefined || pendingIntent.value.nonce === nonce) {
      consumedNonces.add(pendingIntent.value.nonce)
      pendingIntent.value = null
    }
  }

  function resetIntentForTest(): void {
    pendingIntent.value = null
    consumedNonces.clear()
    nonceSeed = 0
  }

  return {
    intent: readonly(pendingIntent) as DeepReadonly<Ref<PendingNavigationIntent | null>>,
    publishIntent,
    tryConsume,
    clearIntent,
    resetIntentForTest
  }
}

/**
 * 解析本地日期字符串 YYYY-MM-DD（禁止 new Date(str) 的 UTC 解析导致跨天）
 * 非法格式（如 2026-02-30、2026-13-01、abc）返回 null 并 console.warn
 */
export function parseLocalDateStr(dateStr: string | undefined): Date | null {
  if (!dateStr || typeof dateStr !== 'string') {
    console.warn('[PendingNavigation] 日期为空或格式非法:', dateStr)
    return null
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!match) {
    console.warn('[PendingNavigation] 日期格式非法，期望 YYYY-MM-DD:', dateStr)
    return null
  }
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  const date = new Date(y, m - 1, d)
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== y ||
    date.getMonth() !== m - 1 ||
    date.getDate() !== d
  ) {
    console.warn('[PendingNavigation] 无效日历日期:', dateStr)
    return null
  }
  return date
}

/**
 * 格式化本地日期为 YYYY-MM-DD
 */
export function formatLocalDateStr(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * 获取指定本地日期的起止时间戳 [00:00:00.000, 23:59:59.999]
 */
export function getLocalDayRange(dateStr: string): { start: number; end: number } | null {
  const date = parseLocalDateStr(dateStr)
  if (!date) return null
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime()
  const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime()
  return { start, end }
}
