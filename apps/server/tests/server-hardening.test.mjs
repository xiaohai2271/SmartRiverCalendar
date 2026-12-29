/**
 * 服务端缺陷修复回归测试（纯内存 mock db，不依赖网络）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import http from 'node:http'
import { EventEmitter } from 'node:events'

import main from '../functions/api/src/main.js'
import { nextNumId } from '../functions/api/src/lib/idgen.mjs'
import { ERR, isAllowedOrigin, buildCorsHeaders } from '../functions/api/src/lib/response.mjs'
import { runScheduledTasks } from '../functions/api/src/scheduler.mjs'
import { syncExternalAccount } from '../functions/api/src/routes/external.mjs'

/** 构造内存 TablesDB mock，支持等值/范围过滤、唯一约束、分页与故障注入 */
function createMockDb(initial = {}) {
  const tables = {}
  let seq = 1
  for (const [name, rows] of Object.entries(initial)) {
    tables[name] = rows.map((r) => ({ ...r }))
  }
  const failures = []
  const callLog = []
  const db = {
    tables,
    failures,
    callLog,
    endpoint: 'https://app.menghuan.life/v1',
    projectId: 'proj_test',
    apiKey: 'key_test',
    failNext(table, method, times = 1, status = 500) {
      failures.push({ table, method, times, status })
    },
    consumeFail(table, method) {
      const idx = failures.findIndex((f) => f.table === table && f.method === method && f.times > 0)
      if (idx === -1) return false
      failures[idx].times--
      return failures[idx]
    },
    async listRows(tableId, queries = []) {
      const failure = this.consumeFail(tableId, 'listRows')
      if (failure) {
        const e = new Error('模拟查询失败')
        e.status = failure.status
        throw e
      }
      let rows = [...(tables[tableId] || [])]
      let limit = 100
      let offset = 0
      let cursorAfter = null
      for (const q of queries) {
        if (q.method === 'equal') {
          const vals = q.values || []
          rows = rows.filter((r) => vals.some((v) => r[q.attribute] === v || String(r[q.attribute]) === String(v)))
        } else if (q.method === 'notEqual') {
          rows = rows.filter((r) => r[q.attribute] !== q.values[0])
        } else if (q.method === 'isNull') {
          rows = rows.filter((r) => r[q.attribute] == null)
        } else if (q.method === 'isNotNull') {
          rows = rows.filter((r) => r[q.attribute] != null)
        } else if (q.method === 'greaterThan') {
          rows = rows.filter((r) => Number(r[q.attribute]) > Number(q.values[0]))
        } else if (q.method === 'lessThan') {
          rows = rows.filter((r) => Number(r[q.attribute]) < Number(q.values[0]))
        } else if (q.method === 'limit') {
          limit = q.values[0]
        } else if (q.method === 'offset') {
          offset = q.values[0]
        } else if (q.method === 'cursorAfter') {
          cursorAfter = q.values[0]
        }
      }
      if (cursorAfter) {
        const idx = rows.findIndex((r) => r.$id === cursorAfter)
        rows = idx >= 0 ? rows.slice(idx + 1) : []
      }
      return { rows: rows.slice(offset, offset + limit) }
    },
    async listAllRows(tableId, filters = [], limit = 100, maxTotal = 5000) {
      const res = await this.listRows(tableId, [...filters.filter((f) => f.method !== 'limit'), { method: 'limit', values: [limit] }])
      return res.rows.slice(0, maxTotal)
    },
    async getRow(tableId, rowId) {
      const row = (tables[tableId] || []).find((r) => r.$id === rowId)
      if (!row) {
        const e = new Error('Row not found')
        e.status = 404
        throw e
      }
      return { ...row }
    },
    async createRow(tableId, data, permissions = [], rowId) {
      const failure = this.consumeFail(tableId, 'createRow')
      if (failure) {
        const e = new Error('模拟创建失败')
        e.status = failure.status
        throw e
      }
      if (!tables[tableId]) tables[tableId] = []
      const $id = rowId || `row_${seq++}`
      if (tables[tableId].some((r) => r.$id === $id || (data.kv_key && r.kv_key === data.kv_key))) {
        const e = new Error('Duplicate row')
        e.status = 409
        throw e
      }
      const row = { $id, ...structuredClone(data), $permissions: permissions }
      tables[tableId].push(row)
      return { ...row }
    },
    async updateRow(tableId, rowId, data) {
      const failure = this.consumeFail(tableId, 'updateRow')
      if (failure) {
        const e = new Error('模拟更新失败')
        e.status = failure.status
        throw e
      }
      const row = (tables[tableId] || []).find((r) => r.$id === rowId)
      if (!row) throw Object.assign(new Error('not found'), { status: 404 })
      Object.assign(row, structuredClone(data))
      return { ...row }
    },
    async deleteRow(tableId, rowId) {
      const failure = this.consumeFail(tableId, 'deleteRow')
      if (failure) {
        const e = new Error('模拟删除失败')
        e.status = failure.status
        throw e
      }
      const list = tables[tableId] || []
      const idx = list.findIndex((r) => r.$id === rowId)
      if (idx === -1) return false
      list.splice(idx, 1)
      return true
    },
    async call(method, path, body = null) {
      callLog.push({ method, path, body })
      // 模拟事务接口不支持（触发 idgen 降级路径）或事务提交冲突
      if (path === '/tablesdb/transactions') {
        const err = new Error('transactions disabled in mock')
        err.status = 501
        throw err
      }
      throw Object.assign(new Error('unsupported call'), { status: 404 })
    },
    asSession() { return this },
  }
  return db
}

/** 构造 main 入口调用的 mock req/res */
function mockReqRes({ method = 'POST', path = '/', headers = {}, body = {}, query = {} } = {}) {
  const req = { method, path, headers, bodyJson: body, query }
  let sent = null
  const res = {
    send(b, status, h) {
      sent = { body: b, status, headers: h || {} }
      return sent
    },
    json(obj, status = 200) {
      sent = { body: JSON.stringify(obj), status, headers: { 'Content-Type': 'application/json' } }
      return sent
    },
  }
  return { req, res, getSent: () => sent }
}

function seedUserDb(db) {
  const profile = { $id: 'prof1', user_id: 'appuser_1', num_id: 1001, display_name: '测试用户', created_at: 1, updated_at: 1 }
  db.tables.profiles = [profile]
  db.tables.kv_store = [{ $id: 'jwt_row', kv_key: 'jwt_secret', kv_value: 'test-secret-key-at-least-32-characters-long', updated_at: 1 }]
  return profile
}

test('CORS 白名单：非白名单 Origin 不返回 ACAO 与 Allow-Credentials，白名单正常放行', async () => {
  const allowed = buildCorsHeaders('https://calendar-console.sites.app.menghuan.life', '')
  assert.equal(allowed['Access-Control-Allow-Origin'], 'https://calendar-console.sites.app.menghuan.life')
  assert.equal(allowed['Access-Control-Allow-Credentials'], 'true')

  const evil = buildCorsHeaders('https://evil.example.com', '')
  assert.equal(evil['Access-Control-Allow-Origin'], undefined)
  assert.equal(evil['Access-Control-Allow-Credentials'], undefined)
  assert.equal(isAllowedOrigin('https://evil.example.com', 'https://extra.example.com'), false)
  assert.equal(isAllowedOrigin('https://extra.example.com', 'https://extra.example.com'), true)

  // 预检：非白名单返回 403 且不含放行头
  const evilPre = mockReqRes({ method: 'OPTIONS', headers: { origin: 'https://evil.example.com' } })
  await main({ req: evilPre.req, res: evilPre.res, log() {}, error() {} })
  assert.equal(evilPre.getSent().status, 403)
  assert.equal(evilPre.getSent().headers['Access-Control-Allow-Origin'], undefined)

  // 正常请求：非白名单 Origin 不反射 ACAO
  const evilGet = mockReqRes({ method: 'GET', path: '/v1/health', headers: { origin: 'https://evil.example.com' } })
  await main({ req: evilGet.req, res: evilGet.res, log() {}, error() {} })
  assert.equal(evilGet.getSent().status, 200)
  assert.equal(evilGet.getSent().headers['Access-Control-Allow-Origin'], undefined)
})

test('非 ApiError 异常对外只返回固定文案且不泄露内部错误详情', async () => {
  const origHttps = https.request
  https.request = (opts, cb) => {
    const req = new EventEmitter()
    req.write = () => {}
    req.end = () => {
      const res = new EventEmitter()
      res.statusCode = 500
      res.headers = {}
      cb(res)
      queueMicrotask(() => {
        res.emit('data', Buffer.from(JSON.stringify({ message: 'sensitive internal db credential leak' })))
        res.emit('end')
      })
    }
    req.destroy = () => {}
    return req
  }
  const errors = []
  try {
    const { req, res, getSent } = mockReqRes({
      method: 'GET',
      path: '/v1/events',
      headers: { authorization: `Bearer ${signTestJwt(1001)}`, origin: 'https://evil.example.com' },
    })
    await main({ req, res, log() {}, error(msg) { errors.push(String(msg)) } })
    const sent = getSent()
    const body = JSON.parse(sent.body)
    assert.equal(sent.status, 200)
    assert.equal(body.code, ERR.INTERNAL)
    assert.equal(body.message, '服务器内部错误')
    assert.ok(!sent.body.includes('sensitive'))
    assert.equal(sent.headers['Access-Control-Allow-Origin'], undefined)
    assert.ok(errors.length > 0)
  } finally {
    https.request = origHttps
  }
})

test('批量同步：单项写库失败收集到 failed 且 HTTP 200 code:0；绝不因 client_id 碰撞覆盖他人同步行', async () => {
  const now = Date.now()
  const db = createMockDb({
    calendars: [
      { $id: 'cal_a', num_id: 5001, user_num_id: 1001, name: '设备A的日历', color: '#111111', client_id: '5', created_at: now - 100000, updated_at: now - 100000, deleted_at: null },
    ],
    events: [],
    todos: [],
    kv_store: [{ $id: 'kv_c', kv_key: 'counter_calendars', kv_value: '5001', updated_at: now }, { $id: 'kv_ce', kv_key: 'counter_events', kv_value: '9001', updated_at: now }],
  })
  seedUserDb(db)
  const token = signTestJwt(1001)

  // 1. 设备 B 上传本地 ID=5 创建日历，client_id='5' 与设备 A 已同步的日历 client_id 相同
  //    但 create 找不到明确远端 server_id/num_id → 应新建而不是覆盖设备 A 的日历
  const createResp = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: {
      calendars: { created: [{ id: 5, client_id: '5', name: '设备B的日历', color: '#222222', type: 'local' }], updated: [], deleted: [] },
      events: { created: [], updated: [], deleted: [] },
      todos: { created: [], updated: [], deleted: [] },
    },
  })
  assert.equal(createResp.status, 200)
  assert.equal(createResp.json.code, 0)
  assert.deepEqual(createResp.json.data.failed, [])
  const calA = db.tables.calendars.find((r) => r.$id === 'cal_a')
  assert.equal(calA.name, '设备A的日历')
  assert.equal(calA.color, '#111111')
  assert.equal(db.tables.calendars.length, 2)

  // 2. 更新携带不存在的 server_id：应记入 failed 而不是静默 continue
  const updateResp = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: {
      calendars: { created: [], updated: [{ id: 5, client_id: '5', server_id: 999999, name: '恶意覆盖' }], deleted: [] },
    },
  })
  assert.equal(updateResp.json.code, 0)
  assert.equal(updateResp.json.data.failed.length, 1)
  assert.equal(updateResp.json.data.failed_count, 1)
  assert.equal(updateResp.json.data.failed[0].type, 'calendar')
  assert.equal(calA.name, '设备A的日历')

  // 3. 更新携带明确 server_id（远端 num_id）应成功更新
  const validUpdate = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: {
      calendars: { created: [], updated: [{ id: 5001, server_id: 5001, name: '设备A改名' }], deleted: [] },
    },
  })
  assert.deepEqual(validUpdate.json.data.failed, [])
  assert.equal(calA.name, '设备A改名')

  // 4. 写库 updateRow 失败记入 failed
  db.failNext('calendars', 'updateRow', 1)
  const failUpdate = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: { calendars: { created: [], updated: [{ server_id: 5001, name: '会失败' }], deleted: [] } },
  })
  assert.equal(failUpdate.json.code, 0)
  assert.equal(failUpdate.json.data.failed_count, 1)
  assert.equal(calA.name, '设备A改名')

  // 5. 缺少所属日历映射的事件：禁止兜底 cals[0]，应记入 failed
  const orphanEvent = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: { events: { created: [{ id: 8881, client_id: '8881', title: '无日历事件', start_time: now, end_time: now + 1000, calendar_id: 777777 }], updated: [], deleted: [] } },
  })
  assert.equal(orphanEvent.json.data.failed_count, 1)
  assert.equal(db.tables.events.length, 0)
})

test('批量同步：输入校验（NaN/Infinity/超 500 条）与 eventRustDTO 非法日期兜底', async () => {
  const now = Date.now()
  const db = createMockDb({
    calendars: [{ $id: 'c1', num_id: 6001, user_num_id: 1001, name: '日历', color: '#fff', created_at: now, updated_at: now, deleted_at: null }],
    events: [{ $id: 'e_bad', num_id: 6002, user_num_id: 1001, title: '旧数据', start_time: NaN, end_time: 'bad', calendar_num_id: 6001, created_at: now, updated_at: now, deleted_at: null }],
    todos: [],
  })
  seedUserDb(db)
  const token = signTestJwt(1001)

  // start_time 为字符串/非有限数字（JSON 不支持 NaN 字面量，传字符串或 null 测试）
  const badTime = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: { events: { created: [{ id: 1, title: 'NaN时间', start_time: 'not-a-number', end_time: now + 1000, calendar_id: 6001 }], updated: [], deleted: [] } },
  })
  assert.equal(badTime.json.data.failed_count, 1)

  // 超过 500 条返回非 0 业务码 INVALID_PARAM
  const tooMany = Array.from({ length: 501 }, (_, i) => ({ id: i + 1, name: 'x' }))
  const overLimit = await callBusiness(db, token, '/batch/sync', {
    last_sync_at: 0,
    changes: { calendars: { created: tooMany, updated: [], deleted: [] } },
  })
  assert.equal(overLimit.json.code, ERR.INVALID_PARAM)

  // GET /events?raw_array=1 含 NaN start_time 行时不抛 RangeError
  const rawEv = await callBusiness(db, token, '/events?raw_array=1&client=rust', null, 'GET')
  assert.equal(rawEv.json.code, 0)
  assert.equal(typeof rawEv.json.data[0].start_time, 'string')
})

test('CRUD 输入校验：PUT 日历/事件标题规则与 GET /events 非法时间参数', async () => {
  const now = Date.now()
  const db = createMockDb({
    calendars: [{ $id: 'c1', num_id: 7001, user_num_id: 1001, name: '日历', color: '#fff', created_at: now, updated_at: now, deleted_at: null }],
    events: [{ $id: 'e1', num_id: 7002, user_num_id: 1001, title: '事件', start_time: now, end_time: now + 3600000, calendar_num_id: 7001, created_at: now, updated_at: now, deleted_at: null }],
  })
  seedUserDb(db)
  const token = signTestJwt(1001)

  assert.equal((await callBusiness(db, token, '/calendars/7001', { name: '   ' }, 'PUT')).json.code, ERR.INVALID_PARAM)
  assert.equal((await callBusiness(db, token, '/calendars/7001', { name: 'x'.repeat(101) }, 'PUT')).json.code, ERR.INVALID_PARAM)
  assert.equal((await callBusiness(db, token, '/events/7002', { title: '' }, 'PUT')).json.code, ERR.INVALID_PARAM)
  assert.equal((await callBusiness(db, token, '/events/7002', { title: 'y'.repeat(501) }, 'PUT')).json.code, ERR.INVALID_PARAM)
  assert.equal((await callBusiness(db, token, '/events/7002', { start_time: 'invalid' }, 'PUT')).json.code, ERR.INVALID_PARAM)
  assert.equal((await callBusiness(db, token, '/events?start_time=abc', null, 'GET')).json.code, ERR.INVALID_PARAM)
  assert.equal((await callBusiness(db, token, '/events?end_time=xyz', null, 'GET')).json.code, ERR.INVALID_PARAM)
})

test('Refresh Token 并发轮换与幂等回放：并发请求拿到同一新 token，登出后不可重放', async () => {
  const db = createMockDb({
    refresh_tokens: [{ $id: 'rt_row_1', token_hash: sha256('secret123'), user_id: 'appuser_1', user_num_id: 1001, expires_at: Date.now() + 3600000, created_at: Date.now() }],
    kv_store: [{ $id: 'jwt_row', kv_key: 'jwt_secret', kv_value: 'test-secret-key-at-least-32-characters-long', updated_at: 1 }],
  })
  seedUserDb(db)
  const refreshToken = 'rt_row_1.secret123'

  // 并发 3 个请求同时刷新同一 token
  const results = await Promise.all([
    callAuth(db, '/auth/refresh', { refresh_token: refreshToken }),
    callAuth(db, '/auth/refresh', { refresh_token: refreshToken }),
    callAuth(db, '/auth/refresh', { refresh_token: refreshToken }),
  ])
  for (const r of results) {
    assert.equal(r.json.code, 0)
    assert.ok(r.json.data.access_token)
    assert.ok(r.json.data.refresh_token)
  }
  const newRt = results[0].json.data.refresh_token
  assert.equal(results[1].json.data.refresh_token, newRt)
  assert.equal(results[2].json.data.refresh_token, newRt)
  assert.equal(db.tables.refresh_tokens.filter((r) => r.$id === 'rt_row_1').length, 0)

  // 登出使用 body.refresh_token 撤销新 token，并清除旧 token 幂等缓存
  const logoutResp = await callAuth(db, '/auth/logout', { refresh_token: newRt })
  assert.equal(logoutResp.json.code, 0)
  assert.equal(db.tables.refresh_tokens.length, 0)
  assert.ok(logoutResp.setCookie)
  assert.ok(logoutResp.setCookie.includes('Path=/'))
  assert.ok(logoutResp.setCookie.includes('SameSite=None'))
  assert.ok(logoutResp.setCookie.includes('Secure'))

  // 旧 token 的幂等缓存已被登出清除，重放返回 401 非 0 业务码
  const afterLogoutReplay = await callAuth(db, '/auth/refresh', { refresh_token: refreshToken })
  assert.notEqual(afterLogoutReplay.json.code, 0)

  // 登录/刷新响应不写半截误导 Cookie；登出仅写一个完整的清除 Cookie
  assert.equal(results[0].extraHeaders?.['Set-Cookie'], undefined)
  assert.equal(logoutResp.setCookie, 'refresh_token=; Path=/; Max-Age=0; HttpOnly; SameSite=None; Secure')
})

test('发号器 nextNumId：单实例 50 个并发调用返回全部唯一值', async () => {
  const db = createMockDb({ kv_store: [{ $id: 'c_row', kv_key: 'counter_events', kv_value: '10000', updated_at: Date.now() }], events: [] })
  const ids = await Promise.all(Array.from({ length: 50 }, () => nextNumId(db, 'events', 'num_id')))
  assert.equal(new Set(ids).size, 50)
  for (const id of ids) {
    assert.equal(Number.isInteger(id), true)
  }
})

test('调度器：查询失败如实计入 errors 且 success=false，清理删除失败不虚报计数，清理窗口限制', async () => {
  // 1. 外部账号列表查询失败
  const db1 = createMockDb({ accounts: [{ $id: 'a1', num_id: 1, type: 'caldav', enabled: true }] })
  db1.failNext('accounts', 'listRows', 1)
  const s1 = await runScheduledTasks({ db: db1, log() {} }, 'schedule')
  assert.equal(s1.success, false)
  assert.ok(s1.errors.length > 0)

  // 2. 非清理窗口 UTC 03:35 不执行清理；清理窗口 UTC 03:10 删除失败不虚报计数
  const realNow = Date.now
  try {
    Date.now = () => Date.UTC(2027, 0, 1, 3, 35, 0)
    const s2 = await runScheduledTasks({ db: createMockDb({ events: [{ $id: 'old1', deleted_at: Date.UTC(2026, 0, 1) }] }), log() {} }, 'schedule')
    assert.equal(s2.cleaned_events, 0)

    Date.now = () => Date.UTC(2027, 0, 1, 3, 10, 0)
    const cutoffBase = Date.UTC(2026, 10, 1)
    const db3 = createMockDb({ events: [{ $id: 'ok_del', deleted_at: cutoffBase }, { $id: 'fail_del', deleted_at: cutoffBase }], todos: [], calendars: [] })
    // fail_del 的 deleteRow 抛错：仅 ok_del 成功计数 1 次
    const origDelete = db3.deleteRow.bind(db3)
    db3.deleteRow = async (table, id) => { if (id === 'fail_del') throw new Error('boom'); return origDelete(table, id) }
    const s3 = await runScheduledTasks({ db: db3, log() {} }, 'schedule')
    assert.equal(s3.cleaned_events, 1)
    assert.equal(s3.success, false)
    assert.ok(s3.errors.some((m) => m.includes('fail_del')))
  } finally {
    Date.now = realNow
  }
})

test('批量同步：createRow 遭遇 409 唯一冲突自动重新发号重试成功', async () => {
  const now = Date.now()
  const db = createMockDb({
    calendars: [],
    kv_store: [{ $id: 'kc', kv_key: 'counter_calendars', kv_value: '20000', updated_at: now }],
  })
  seedUserDb(db)
  db.failNext('calendars', 'createRow', 1, 409)
  const resp = await callBusiness(db, signTestJwt(1001), '/batch/sync', {
    last_sync_at: 0,
    changes: { calendars: { created: [{ id: 1, client_id: '1', name: '并发新日历' }], updated: [], deleted: [] } },
  })
  assert.equal(resp.json.data.failed_count, 0)
  assert.equal(db.tables.calendars.length, 1)
})

test('外部同步：行权限归属用户 user_id、calendars 不写未定义 external_id、拉取失败不伪装为空列表', async () => {
  const db = createMockDb({
    profiles: [{ $id: 'p1', user_id: 'appwrite_uid_99', num_id: 1001 }],
    accounts: [{ $id: 'a1', num_id: 8001, user_num_id: 1001, type: 'caldav', server_url: 'https://caldav.example.com/dav/', username: 'u', enabled: true }],
    calendars: [],
    events: [],
    sync_states: [],
  })
  const origFetch = globalThis.fetch
  try {
    let reportCalls = 0
    globalThis.fetch = async (url, opts) => {
      if (opts?.method === 'PROPFIND') {
        return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:displayname>外部日历</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop></d:propstat></d:response></d:multistatus>`, { status: 207 })
      }
      if (opts?.method === 'REPORT') {
        reportCalls++
        return new Response('server error', { status: 500 })
      }
      throw new Error('unexpected fetch')
    }
    // REPORT 失败应向上抛出，不能按空事件列表吞掉
    await assert.rejects(() => syncExternalAccount({ db, env: { AES_KEY: '' } }, db.tables.accounts[0]))
    assert.equal(reportCalls, 1)
    // 失败后不应产生无权限或空权限事件
    assert.equal(db.tables.events.length, 0)

    // 模拟 REPORT 成功：验证权限与字段
    globalThis.fetch = async (url, opts) => {
      if (opts?.method === 'PROPFIND') {
        return new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:displayname>外部日历</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop></d:propstat></d:response></d:multistatus>`, { status: 207 })
      }
      return new Response('<c:calendar-data xmlns:c="urn:ietf:params:xml:ns:caldav">BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nSUMMARY:外部事件\r\nDTSTART:20270101T000000Z\r\nDTEND:20270101T010000Z\r\nEND:VEVENT\r\nEND:VCALENDAR</c:calendar-data>', { status: 200 })
    }
    const res = await syncExternalAccount({ db, env: { AES_KEY: '' } }, db.tables.accounts[0])
    assert.equal(res.status, 'completed')
    assert.equal(res.created_events, 1)
    assert.ok(db.tables.calendars[0].$permissions.includes('read("user:appwrite_uid_99")'))
    assert.equal(db.tables.calendars[0].external_id, undefined)
    assert.equal('external_id' in db.tables.calendars[0], false)
    assert.ok(db.tables.events[0].$permissions.includes('read("user:appwrite_uid_99")'))
  } finally {
    globalThis.fetch = origFetch
  }
})

test('TLS：默认校验证书（rejectUnauthorized=true），ALLOW_INSECURE_TLS=true 才关闭', async () => {
  const { AppwriteHttpClient } = await import('../functions/api/src/lib/appwrite.mjs')
  const origHttps = https.request
  const captured = []
  https.request = (opts, cb) => {
    captured.push(opts)
    const req = new EventEmitter()
    req.write = () => {}
    req.end = () => {
      const res = new EventEmitter()
      res.statusCode = 200
      res.headers = {}
      cb(res)
      queueMicrotask(() => { res.emit('data', Buffer.from('{}')); res.emit('end') })
    }
    req.destroy = () => {}
    return req
  }
  const prevEnv = process.env.ALLOW_INSECURE_TLS
  try {
    delete process.env.ALLOW_INSECURE_TLS
    await new AppwriteHttpClient({ endpoint: 'https://app.menghuan.life/v1', projectId: 'p', apiKey: 'k' }).listRows('calendars')
    assert.equal(captured[0].rejectUnauthorized, true)
    process.env.ALLOW_INSECURE_TLS = 'true'
    await new AppwriteHttpClient({ endpoint: 'https://app.menghuan.life/v1', projectId: 'p', apiKey: 'k' }).listRows('calendars')
    assert.equal(captured[1].rejectUnauthorized, false)
  } finally {
    https.request = origHttps
    if (prevEnv === undefined) delete process.env.ALLOW_INSECURE_TLS
    else process.env.ALLOW_INSECURE_TLS = prevEnv
  }
  void http
})

// ---- 辅助函数 ----
import crypto from 'node:crypto'
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex') }

function b64url(buf) { return Buffer.from(buf).toString('base64url') }
function signTestJwt(sub) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = b64url(JSON.stringify({ sub: String(sub), uid: 'appuser_1', type: 'access', exp: Math.floor(Date.now() / 1000) + 3600 }))
  const sig = crypto.createHmac('sha256', 'test-secret-key-at-least-32-characters-long').update(`${header}.${payload}`).digest('base64url')
  return `${header}.${payload}.${sig}`
}

async function callBusiness(db, token, pathWithQuery, body, method = 'POST') {
  const [path, qs] = pathWithQuery.split('?')
  const query = {}
  if (qs) for (const pair of qs.split('&')) { const [k, v] = pair.split('='); query[k] = v }
  const ctx = { db, env: { JWT_SECRET: 'test-secret-key-at-least-32-characters-long' }, body: body || {}, query, headers: { authorization: `Bearer ${token}` }, auth: null }
  const { IdentityService } = await import('../functions/api/src/lib/identity.mjs')
  ctx.identity = new IdentityService(db, ctx.env)
  const { handleBusinessRoute } = await import('../functions/api/src/routes/business.mjs')
  const route = path.replace(/^\/v1/, '')
  try {
    const out = await handleBusinessRoute(ctx, route, method)
    return { status: out.statusCode, json: JSON.parse(out.body), setCookie: out.headers?.['Set-Cookie'] }
  } catch (e) {
    return { status: e.httpStatus || 200, json: { code: e.code || ERR.INTERNAL, message: e.message, data: null } }
  }
}

async function callAuth(db, path, body) {
  const { IdentityService } = await import('../functions/api/src/lib/identity.mjs')
  const env = { JWT_SECRET: 'test-secret-key-at-least-32-characters-long' }
  const ctx = { db, env, body, query: {}, headers: {}, identity: new IdentityService(db, env) }
  const { handleAuthRoute } = await import('../functions/api/src/routes/auth.mjs')
  try {
    const out = await handleAuthRoute(ctx, path, 'POST')
    return { status: out.statusCode, json: JSON.parse(out.body), setCookie: out.headers?.['Set-Cookie'], extraHeaders: out.headers || {} }
  } catch (e) {
    return { status: e.httpStatus || 200, json: { code: e.code || ERR.INTERNAL, message: e.message, data: null }, extraHeaders: {} }
  }
}
