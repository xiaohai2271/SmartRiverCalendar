/**
 * 定时调度任务（由 Appwrite Function schedule 触发，cron 每 30 分钟一次）
 * - 每 30 分钟：以有限并发 worker 池同步启用的外部日历账号（caldav / exchange / microsoft_graph）
 * - 每天 03:00-03:29 UTC（即 03:00 与 03:30 两次触发中的前一次窗口）执行一次 30 天前软删数据物理清理
 */
import { Q } from './lib/idgen.mjs'
import { syncExternalAccount, parseIcsEvents } from './routes/external.mjs'
export { parseIcsEvents }

const TOTAL_BUDGET_MS = 80 * 1000
const ACCOUNT_BUDGET_MS = 50 * 1000
const WORKER_CONCURRENCY = 3

function withTimeout(promise, timeoutMs, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时 (${timeoutMs}ms)`)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

export async function runScheduledTasks(ctx, triggerType, options = {}) {
  const startedAt = Date.now()
  const nowMs = startedAt
  const nowDate = new Date(nowMs)
  const hourUtc = nowDate.getUTCHours()
  const minuteUtc = nowDate.getUTCMinutes()
  const timeBudgetMs = options.timeBudgetMs || TOTAL_BUDGET_MS
  const concurrency = options.concurrency || WORKER_CONCURRENCY
  const summary = {
    trigger: triggerType,
    success: true,
    synced_accounts: 0,
    failed_accounts: 0,
    skipped_accounts: 0,
    cleaned_events: 0,
    cleaned_todos: 0,
    cleaned_calendars: 0,
    errors: [],
  }

  if (triggerType !== 'schedule' && triggerType !== 'cleanup') {
    return summary
  }

  const elapsed = () => Date.now() - startedAt
  const remainingBudget = () => timeBudgetMs - elapsed()

  // 1. 外部日历同步（cleanup 触发类型同样先执行到期同步逻辑，与 schedule 保持一致）
  let accounts = []
  try {
    accounts = await withTimeout(
      ctx.db.listAllRows('accounts', [Q.notEqual('type', 'online')], 100, 500),
      Math.max(5000, Math.min(20000, remainingBudget())),
      '查询外部账号',
    )
  } catch (e) {
    summary.errors.push(`查询外部账号失败: ${e?.message || e}`)
    summary.success = false
  }

  const pending = accounts.filter((a) => a.enabled !== false)
  let nextIndex = 0
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      if (remainingBudget() <= 5000) return
      const idx = nextIndex++
      if (idx >= pending.length) return
      const acc = pending[idx]
      try {
        await withTimeout(
          syncExternalAccount(ctx, acc),
          Math.min(ACCOUNT_BUDGET_MS, Math.max(5000, remainingBudget())),
          `同步账号 ${acc.num_id}`,
        )
        summary.synced_accounts++
      } catch (e) {
        summary.failed_accounts++
        const msg = `外部账号同步失败 account=${acc.num_id}: ${e?.message || e}`
        summary.errors.push(msg)
        if (typeof ctx.log === 'function') ctx.log(msg)
        else console.error(msg)
      }
    }
  })
  if (summary.errors.length === 0 || pending.length > 0) {
    await Promise.all(workers)
  }
  summary.skipped_accounts = Math.max(0, pending.length - summary.synced_accounts - summary.failed_accounts)

  // 2. 每天 UTC 03:00-03:29 窗口内执行一次回收站超期清理（30 天），避免整小时重复清理 6 次
  const inCleanupWindow = hourUtc === 3 && minuteUtc < 30
  if (inCleanupWindow && remainingBudget() > 5000) {
    const cutoff = nowMs - 30 * 86400000
    for (const [tableId, kind] of [['events', 'cleaned_events'], ['todos', 'cleaned_todos'], ['calendars', 'cleaned_calendars']]) {
      if (remainingBudget() <= 5000) break
      let oldRows = []
      try {
        oldRows = await withTimeout(
          ctx.db.listAllRows(tableId, [
            Q.isNotNull('deleted_at'),
            Q.lessThan('deleted_at', cutoff),
          ], 100, 2000),
          Math.max(5000, Math.min(15000, remainingBudget())),
          `查询待清理 ${tableId}`,
        )
      } catch (e) {
        summary.errors.push(`查询待清理 ${tableId} 失败: ${e?.message || e}`)
        continue
      }
      for (const r of oldRows) {
        if (remainingBudget() <= 3000) break
        try {
          if (tableId === 'calendars') {
            // 仅清理已无子项的日历
            const subsE = await ctx.db.listAllRows('events', [Q.equal('calendar_num_id', [r.num_id])], 10, 5)
            const subsT = await ctx.db.listAllRows('todos', [Q.equal('calendar_num_id', [r.num_id])], 10, 5)
            if (subsE.length > 0 || subsT.length > 0) continue
          }
          // 仅在真实 deleteRow 成功返回 true 时递增计数
          const deleted = await ctx.db.deleteRow(tableId, r.$id)
          if (deleted) summary[kind]++
        } catch (e) {
          summary.errors.push(`清理 ${tableId} 行 ${r.$id} 失败: ${e?.message || e}`)
        }
      }
    }
  }

  summary.success = summary.errors.length === 0
  return summary
}
