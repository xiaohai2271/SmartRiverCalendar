/**
 * 全局数字 ID 发号器（兼容主仓库桌面端/Web 端数字 ID 契约）
 * 使用 kv_store 持久化每个表的自增计数器：
 * - 单实例内按计数器键维护 Promise 互斥队列，保证并发 nextNumId 绝不返回相同值
 * - 跨实例优先通过 TablesDB 事务（乐观锁冲突回滚重试）推进计数器；不支持事务的环境降级为读改写 + 唯一性查重
 */
import crypto from 'node:crypto'

const queues = new Map()
const localHighWater = new Map()

function runExclusive(key, fn) {
  const prev = queues.get(key) || Promise.resolve()
  const next = prev.catch(() => undefined).then(fn)
  queues.set(key, next.catch(() => undefined))
  return next
}

function counterRowId(key) {
  return `kv_${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}`
}

/** 查询计数器行 */
async function readCounterRow(db, key) {
  const res = await db.listRows('kv_store', [
    { method: 'equal', attribute: 'kv_key', values: [key] },
    { method: 'limit', values: [1] },
  ])
  return (res.rows || []).find((r) => r.kv_key === key) || null
}

/** 校验候选 num_id 在目标表中未被占用 */
async function isNumIdAvailable(db, tableId, field, candidate) {
  const check = await db.listRows(tableId, [
    { method: 'equal', attribute: field, values: [candidate] },
    { method: 'limit', values: [1] },
  ])
  return (check.rows || []).length === 0
}

/** 通过 TablesDB 事务原子递增计数器（跨实例乐观锁，冲突提交失败自动重试） */
async function incrementCounterViaTransaction(db, rowId, nextVal) {
  if (typeof db.call !== 'function') throw Object.assign(new Error('当前客户端不支持事务'), { status: 501 })
  const tx = await db.call('POST', '/tablesdb/transactions', { ttl: 30 }, {}, 10000)
  const txId = tx?.$id
  if (!txId) throw Object.assign(new Error('创建计数事务失败'), { status: 501 })
  try {
    await db.call('PATCH', `/tablesdb/main/tables/kv_store/rows/${encodeURIComponent(rowId)}`, {
      data: { kv_value: String(nextVal), updated_at: Date.now() },
      transactionId: txId,
    }, {}, 10000)
    await db.call('PATCH', `/tablesdb/transactions/${encodeURIComponent(txId)}`, { commit: true }, {}, 10000)
    return true
  } catch (e) {
    await db.call('PATCH', `/tablesdb/transactions/${encodeURIComponent(txId)}`, { rollback: true }, {}, 5000).catch(() => undefined)
    throw e
  }
}

export async function nextNumId(db, tableId, field = 'num_id') {
  const key = `counter_${tableId}`
  const queueKey = `${db.endpoint || ''}:${db.projectId || ''}:${key}`
  return runExclusive(queueKey, async () => {
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        let row = await readCounterRow(db, key)
        if (!row) {
          const start = 10000 + Math.floor(Math.random() * 90000)
          try {
            await db.createRow('kv_store', { kv_key: key, kv_value: String(start), updated_at: Date.now() }, [], counterRowId(key))
          } catch (e) {
            if (e.status !== 409 && e.code !== 409) throw e
          }
          row = await readCounterRow(db, key)
        }
        const current = Math.max(parseInt(row?.kv_value || '0', 10) || 10000, localHighWater.get(key) || 0)
        const candidate = current + 1

        if (row) {
          try {
            await incrementCounterViaTransaction(db, row.$id, candidate)
          } catch (txErr) {
            const msg = String(txErr?.message || '')
            const status = txErr?.status || txErr?.code || 0
            // 事务冲突（并发实例已推进计数器）→ 重试读取最新值
            if (status === 409 || status === 400 || /conflict|transaction|locked/i.test(msg)) {
              // 若环境不支持事务接口（404/501），降级为非事务更新；否则重试
              if (status === 400 || status === 409 || /conflict/i.test(msg)) {
                await new Promise((r) => setTimeout(r, 20 * (attempt + 1)))
                continue
              }
            }
            // 不支持事务接口时的降级：非事务写入（仍有进程内互斥与高水位保护）
            if (status === 404 || status === 501 || /not found|unsupported|unknown/i.test(msg)) {
              await db.updateRow('kv_store', row.$id, { kv_value: String(candidate), updated_at: Date.now() })
            } else {
              await new Promise((r) => setTimeout(r, 20 * (attempt + 1)))
              continue
            }
          }
        }

        localHighWater.set(key, Math.max(localHighWater.get(key) || 0, candidate))
        if (await isNumIdAvailable(db, tableId, field, candidate)) {
          return candidate
        }
      } catch (e) {
        await new Promise((r) => setTimeout(r, 30 * (attempt + 1)))
      }
    }
    throw new Error('生成数字 ID 失败，请重试')
  })
}

/** Appwrite Query 构造辅助 */
export const Q = {
  equal: (attr, val) => ({ method: 'equal', attribute: attr, values: Array.isArray(val) ? val : [val] }),
  notEqual: (attr, val) => ({ method: 'notEqual', attribute: attr, values: [val] }),
  isNull: (attr) => ({ method: 'isNull', attribute: attr, values: [] }),
  isNotNull: (attr) => ({ method: 'isNotNull', attribute: attr, values: [] }),
  greaterThan: (attr, val) => ({ method: 'greaterThan', attribute: attr, values: [val] }),
  lessThan: (attr, val) => ({ method: 'lessThan', attribute: attr, values: [val] }),
  greaterThanEqual: (attr, val) => ({ method: 'greaterThanEqual', attribute: attr, values: [val] }),
  lessThanEqual: (attr, val) => ({ method: 'lessThanEqual', attribute: attr, values: [val] }),
  startsWith: (attr, val) => ({ method: 'startsWith', attribute: attr, values: [val] }),
  orderDesc: (attr) => ({ method: 'orderDesc', attribute: attr, values: [] }),
  orderAsc: (attr) => ({ method: 'orderAsc', attribute: attr, values: [] }),
  limit: (n) => ({ method: 'limit', values: [n] }),
  offset: (n) => ({ method: 'offset', values: [n] }),
}
