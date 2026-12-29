/**
 * 法定节假日动态下发路由
 * - GET /official-holidays（免登录公开接口，CORS 允许 *）：
 *   从 kv_store 读取官方节假日 JSON（key = official_holidays_cn），首次访问自动用内置官方基线播种；
 *   支持 ?year=2027 按年份过滤返回。以后新增年度或修订调休只需更新数据库 kv_store 中的 JSON，客户端无需升级软件。
 * - POST /official-holidays（需请求头 X-Holiday-Admin-Key 等于环境变量 HOLIDAY_ADMIN_KEY 或 API_ADMIN_KEY）：
 *   供运营/发布脚本写入新的官方节假日数据（自动递增 version、更新 updatedAt）。
 */
import { createHash } from 'node:crypto'
import seedData from '../data/official-holiday-seed.json' with { type: 'json' }

export const OFFICIAL_HOLIDAY_KV_KEY = 'official_holidays_cn'

function sha256(s) {
  return createHash('sha256').update(s).digest('hex')
}

function timingSafeEqualStr(a, b) {
  if (!a || !b) return false
  const ha = Buffer.from(sha256(String(a)), 'hex')
  const hb = Buffer.from(sha256(String(b)), 'hex')
  return ha.length === hb.length && ha.equals(hb)
}

export function validateOfficialHolidayPayload(input) {
  if (!input || typeof input !== 'object') return 'payload 必须为对象'
  if (!input.holidays || typeof input.holidays !== 'object' || Array.isArray(input.holidays)) return 'holidays 必须为对象'
  if (input.makeupDays !== undefined && (typeof input.makeupDays !== 'object' || input.makeupDays === null || Array.isArray(input.makeupDays))) {
    return 'makeupDays 必须为对象'
  }
  const dateRe = /^\d{4}-\d{2}-\d{2}$/
  for (const [d, name] of Object.entries(input.holidays)) {
    if (!dateRe.test(d) || typeof name !== 'string' || !name.trim()) return `非法节假日条目: ${d}`
  }
  for (const [d, name] of Object.entries(input.makeupDays || {})) {
    if (!dateRe.test(d) || typeof name !== 'string' || !name.trim()) return `非法补班条目: ${d}`
  }
  return null
}

function filterByYear(payload, yearParam) {
  const year = String(yearParam || '').trim()
  if (!year) return payload
  if (!/^\d{4}$/.test(year)) return null
  const prefix = `${year}-`
  const pick = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([d]) => d.startsWith(prefix)))
  return {
    ...payload,
    holidays: pick(payload.holidays),
    makeupDays: pick(payload.makeupDays),
    year: Number(year),
  }
}

async function loadFromKv(db) {
  const existing = await db.listAllRows('kv_store', [], 100, 10000)
    .then((rows) => rows.find((r) => r.kv_key === OFFICIAL_HOLIDAY_KV_KEY) || null)
    .catch(() => null)

  if (existing) {
    try {
      const parsed = typeof existing.kv_value === 'string' ? JSON.parse(existing.kv_value) : existing.kv_value
      if (parsed && parsed.holidays && typeof parsed.holidays === 'object') {
        return { ...parsed, updatedAt: existing.updated_at || parsed.updatedAt }
      }
    } catch {
      // 数据损坏时回退到内置基线，不中断服务
    }
  }

  // 首次播种到 kv_store（并发失败可忽略，返回内存基线依然可用）
  try {
    const now = Date.now()
    const rowValue = JSON.stringify({ ...seedData, updatedAt: seedData.updatedAt || now })
    await db.createRow('kv_store', {
      kv_key: OFFICIAL_HOLIDAY_KV_KEY,
      kv_value: rowValue,
      updated_at: now,
    })
  } catch {
    // kv_store 未建或并发写入时静默降级
  }
  return seedData
}

export async function handleOfficialHolidayRoute(ctx, route, method) {
  const isMatch = route === '/official-holidays' || route === '/holidays/official'
  if (!isMatch) return null

  if (method === 'GET') {
    let payload = await loadFromKv(ctx.db)
    payload = filterByYear(payload, ctx.query?.year)
    if (!payload) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' },
        body: JSON.stringify({ code: 40001, message: '非法的 year 参数', data: null }),
      }
    }
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=300',
      },
      body: JSON.stringify({
        code: 0,
        message: 'success',
        data: {
          version: payload.version || 1,
          updatedAt: payload.updatedAt || 0,
          source: payload.source || '国务院节假日安排通知',
          ...(payload.year ? { year: payload.year } : {}),
          holidays: payload.holidays,
          makeupDays: payload.makeupDays || {},
        },
      }),
    }
  }

  if (method === 'POST') {
    const adminKey = process.env.HOLIDAY_ADMIN_KEY || process.env.API_ADMIN_KEY || process.env.APPWRITE_API_KEY || ''
    const given = ctx.headers?.['x-holiday-admin-key'] || ''
    if (!adminKey || !timingSafeEqualStr(given, adminKey)) {
      return {
        statusCode: 403,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ code: 40104, message: '无权限更新节假日数据', data: null }),
      }
    }
    const body = ctx.body || {}
    const err = validateOfficialHolidayPayload(body)
    if (err) {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify({ code: 40001, message: err, data: null }),
      }
    }
    const current = await loadFromKv(ctx.db)
    const nextPayload = {
      version: Number(body.version || (Number(current.version || 1) + 1)),
      updatedAt: Date.now(),
      source: String(body.source || '国务院节假日安排通知'),
      holidays: body.holidays,
      makeupDays: body.makeupDays || {},
    }
    await ctx.db.createRow('kv_store', {
      kv_key: OFFICIAL_HOLIDAY_KV_KEY,
      kv_value: JSON.stringify(nextPayload),
      updated_at: nextPayload.updatedAt,
    }).catch(async () => {
      const rows = await ctx.db.listAllRows('kv_store', [], 100, 10000)
      const found = rows.find((r) => r.kv_key === OFFICIAL_HOLIDAY_KV_KEY)
      if (found) await ctx.db.updateRow('kv_store', found.$id, { kv_value: JSON.stringify(nextPayload), updated_at: nextPayload.updatedAt })
    })
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify({ code: 0, message: 'success', data: nextPayload }),
    }
  }

  return null
}
