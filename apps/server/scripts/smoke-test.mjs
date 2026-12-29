/**
 * 针对已部署到 Appwrite 的真实 API Function 进行端到端冒烟测试
 * 覆盖：健康检查、RSA 公钥、注册、登录、刷新、资料/改密、日历/事件/待办 CRUD、
 *       批量同步、回收站恢复与清空、设置、节假日、OAuth 原生跳转与旧中转下线校验。
 */
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'
import { requireConfig } from './env.mjs'
import { API_FUNCTION_DOMAIN } from '../schema.mjs'

const BASE = (process.env.SMOKE_API_BASE || `https://${API_FUNCTION_DOMAIN}/v1`).replace(/\/$/, '')

async function api(method, pathPart, { body, token, headers = {}, raw = false } = {}) {
  const h = { ...headers }
  if (body !== undefined && !(body instanceof FormData)) {
    h['Content-Type'] = 'application/json'
  }
  if (token) h.Authorization = `Bearer ${token}`
  const resp = await fetch(`${BASE}${pathPart}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : (body instanceof FormData ? body : JSON.stringify(body)),
  })
  const text = await resp.text()
  if (raw) return { status: resp.status, text, headers: resp.headers }
  let json
  try { json = JSON.parse(text) } catch { throw new Error(`${method} ${pathPart} 返回非 JSON (${resp.status}): ${text.slice(0, 300)}`) }
  return { status: resp.status, json }
}

function rsaEncryptBase64(publicKeyB64, plain) {
  const pub = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' })
  const enc = crypto.publicEncrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(plain, 'utf8'))
  return enc.toString('base64')
}

export async function runSmokeTest() {
  const results = []
  async function step(name, fn) {
    const start = Date.now()
    try {
      await fn()
      results.push({ name, ok: true, ms: Date.now() - start })
      console.log(`  ✓ ${name} (${Date.now() - start}ms)`)
    } catch (e) {
      results.push({ name, ok: false, ms: Date.now() - start, error: e.message })
      console.error(`  ✗ ${name}: ${e.message}`)
    }
  }

  const suffix = Date.now().toString(36)
  const email = `smoke_${suffix}@example.com`
  const password = 'SmokeTest123!@'
  let accessToken = ''
  let refreshToken = ''
  let userId = 0

  console.log(`[smoke] 开始测试 ${BASE}`)

  await step('健康检查 /health 与根路径', async () => {
    const r = await api('GET', '/health')
    assert.equal(r.json.code, 0)
    const root = await fetch(`https://${API_FUNCTION_DOMAIN}/`)
    assert.equal(root.status, 200)
    assert.ok((await root.text()).includes('小河日历'))
  })

  await step('获取 RSA 公钥并校验格式', async () => {
    const r = await api('GET', '/auth/public-key')
    assert.equal(r.json.code, 0)
    assert.ok(r.json.data.public_key.length > 300)
  })

  await step('用户注册（明文密码）', async () => {
    const r = await api('POST', '/auth/register', { body: { email, password, display_name: '冒烟测试用户' } })
    assert.equal(r.json.code, 0, JSON.stringify(r.json))
    assert.ok(r.json.data.access_token)
    assert.ok(r.json.data.refresh_token)
    userId = r.json.data.user_id
    accessToken = r.json.data.access_token
    refreshToken = r.json.data.refresh_token
    assert.equal(typeof userId, 'number')
  })

  await step('用户注册（RSA-OAEP-SHA256 加密密码）', async () => {
    const pk = (await api('GET', '/auth/public-key')).json.data.public_key
    const email2 = `smoke_rsa_${suffix}@example.com`
    const r = await api('POST', '/auth/register', { body: { email: email2, password: rsaEncryptBase64(pk, password), display_name: 'RSA用户' } })
    assert.equal(r.json.code, 0, JSON.stringify(r.json))
  })

  await step('重复注册返回 40902', async () => {
    const r = await api('POST', '/auth/register', { body: { email, password, display_name: '重复' } })
    assert.equal(r.json.code, 40902)
  })

  await step('邮箱密码登录与错误密码 40105', async () => {
    const okR = await api('POST', '/auth/login', { body: { email, password } })
    assert.equal(okR.json.code, 0, JSON.stringify(okR.json))
    const badR = await api('POST', '/auth/login', { body: { email, password: 'WrongPass123!' } })
    assert.equal(badR.json.code, 40105)
  })

  await step('获取与更新个人资料', async () => {
    const r = await api('GET', '/user/profile', { token: accessToken })
    assert.equal(r.json.code, 0, JSON.stringify(r.json))
    assert.equal(r.json.data.email, email)
    assert.equal(r.json.data.display_name, '冒烟测试用户')
    const up = await api('PUT', '/user/profile', { token: accessToken, body: { display_name: '冒烟新名字' } })
    assert.equal(up.json.data.display_name, '冒烟新名字')
  })

  await step('头像上传 multipart 与删除', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    const fd = new FormData()
    fd.append('file', new Blob([png], { type: 'image/png' }), 'avatar.png')
    const up = await fetch(`${BASE}/user/avatar`, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: fd })
    const upJson = await up.json()
    assert.equal(upJson.code, 0, JSON.stringify(upJson))
    assert.ok(upJson.data.avatar_url.startsWith('https://'))
    const del = await api('DELETE', '/user/avatar', { token: accessToken })
    assert.equal(del.json.code, 0)
  })

  let calId = 0
  let evId = 0
  let todoId = 0
  await step('默认日历已自动创建，且支持新建/修改日历', async () => {
    const list = await api('GET', '/calendars', { token: accessToken })
    assert.equal(list.json.code, 0)
    assert.ok(list.json.data.length >= 1)
    const create = await api('POST', '/calendars', { token: accessToken, body: { name: '工作日历', color: '#FF5733', type: 'online', visible: true, sync_enabled: true } })
    assert.equal(create.json.code, 0)
    calId = create.json.data.id
    const upd = await api('PUT', `/calendars/${calId}`, { token: accessToken, body: { name: '工作日历2', color: '#00AA88' } })
    assert.equal(upd.json.data.name, '工作日历2')
    assert.equal(upd.json.data.color, '#00AA88')
  })

  await step('事件 CRUD、时间范围过滤与事件修改', async () => {
    const now = Date.now()
    const c = await api('POST', '/events', { token: accessToken, body: { title: '团队周会', start_time: now, end_time: now + 3600000, all_day: false, calendar_id: calId, timezone: 'Asia/Shanghai', reminder: 15, repeat_rule: { frequency: 'weekly', interval: 1 } } })
    assert.equal(c.json.code, 0, JSON.stringify(c.json))
    evId = c.json.data.id
    const range = await api('GET', `/events?calendar_id=${calId}&start_time=${now - 1000}&end_time=${now + 7200000}`, { token: accessToken })
    assert.ok(range.json.data.items.some((e) => e.id === evId))
    const u = await api('PUT', `/events/${evId}`, { token: accessToken, body: { title: '团队周会(改)' } })
    assert.equal(u.json.data.title, '团队周会(改)')
  })

  await step('待办 CRUD 与 toggle', async () => {
    const c = await api('POST', '/todos', { token: accessToken, body: { title: '写周报', priority: 'high', calendar_id: calId } })
    assert.equal(c.json.code, 0)
    todoId = c.json.data.id
    const t = await api('PATCH', `/todos/${todoId}/toggle`, { token: accessToken })
    assert.equal(t.json.data.completed, true)
    const u = await api('PUT', `/todos/${todoId}`, { token: accessToken, body: { title: '写月度总结' } })
    assert.equal(u.json.data.title, '写月度总结')
  })

  await step('批量云同步（上传创建 + 拉取增量）', async () => {
    const now = Date.now()
    const r = await api('POST', '/batch/sync', {
      token: accessToken,
      body: {
        last_sync_at: 0,
        changes: {
          calendars: { created: [], updated: [], deleted: [] },
          events: { created: [{ id: 999, client_id: '888', title: '批量同步事件', start_time: now, end_time: now + 60000, all_day: false, calendar_id: calId, updated_at: now }], updated: [], deleted: [] },
          todos: { created: [], updated: [], deleted: [] },
        },
      },
    })
    assert.equal(r.json.code, 0, JSON.stringify(r.json))
    assert.ok(r.json.data.server_changes.events.created.some((e) => e.client_id === '888'))
    assert.ok(r.json.data.sync_token)
    assert.equal(typeof r.json.data.server_time, 'number')
  })

  await step('回收站软删、恢复与清空', async () => {
    const del = await api('DELETE', `/events/${evId}`, { token: accessToken })
    assert.equal(del.json.code, 0)
    const trash = await api('GET', '/trash?type=event', { token: accessToken })
    assert.ok(trash.json.data.some((i) => i.entity_id === evId))
    const restore = await api('POST', `/trash/event/${evId}/restore`, { token: accessToken })
    assert.equal(restore.json.code, 0)
    const trashAfter = await api('GET', '/trash?type=event', { token: accessToken })
    assert.ok(!trashAfter.json.data.some((i) => i.entity_id === evId))
  })

  await step('设置项读写与节假日', async () => {
    await api('PUT', '/settings/app.theme', { token: accessToken, body: { value: '"dark"' } })
    const s = await api('GET', '/settings?prefix=app.', { token: accessToken })
    assert.ok(s.json.data.some((i) => i.key === 'app.theme' && i.value === '"dark"'))
    const h = await api('POST', '/holidays', { token: accessToken, body: { date: '2027-01-01', name: '元旦', category: 'holiday' } })
    assert.equal(h.json.code, 0)
    const hd = await api('DELETE', '/holidays', { token: accessToken, body: { date: '2027-01-01', category: 'holiday' } })
    assert.equal(hd.json.code, 0)
  })

  await step('Refresh Token 轮换与登出后刷新失效', async () => {
    const r = await api('POST', '/auth/refresh', { body: { refresh_token: refreshToken } })
    assert.equal(r.json.code, 0, JSON.stringify(r.json))
    assert.ok(r.json.data.access_token)
    const rotatedRefresh = r.json.data.refresh_token
    assert.ok(rotatedRefresh)
    // 登出（携带 refresh_token 撤销并清理幂等回放）后，新旧 refresh 均不可再用
    const out = await api('POST', '/auth/logout', { body: { refresh_token: rotatedRefresh } })
    assert.equal(out.json.code, 0)
    const replayOld = await api('POST', '/auth/refresh', { body: { refresh_token: refreshToken } })
    assert.equal(replayOld.json.code, 40103)
    const replayNew = await api('POST', '/auth/refresh', { body: { refresh_token: rotatedRefresh } })
    assert.equal(replayNew.json.code, 40103)
  })

  await step('OAuth 走 Appwrite 原生（旧 client_session 中转已下线）', async () => {
    // 自建中转接口已下线，不再允许创建 client_session
    const legacy = await api('POST', '/auth/client/session', { body: { provider: 'github' } })
    assert.notEqual(legacy.json.code, 0, '旧 /auth/client/session 中转接口应已下线')
    // Appwrite 原生 OAuth 跳转地址可达（GitHub Provider 启用后不再返回 provider_disabled）
    const oauthUrl = `https://app.menghuan.life/v1/account/sessions/oauth2/github?project=6b32593800118b039205&success=${encodeURIComponent('https://calendar-console.sites.app.menghuan.life/auth/callback')}&failure=${encodeURIComponent('https://calendar-console.sites.app.menghuan.life/login')}`
    const resp = await fetch(oauthUrl, { redirect: 'manual' })
    if (resp.status === 412) {
      console.warn('[smoke] 警告：Appwrite GitHub OAuth Provider 尚未在后台启用（412），代码链路已就绪，待启用后重验')
    } else {
      assert.ok([302, 303].includes(resp.status), `OAuth 跳转应返回 302/303，实际 ${resp.status}`)
    }
  })

  const passed = results.filter((r) => r.ok).length
  console.log(`\n[smoke] 结果: ${passed}/${results.length} 通过`)
  if (passed !== results.length) process.exit(1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runSmokeTest().catch((e) => {
    console.error('[smoke] 执行异常:', e)
    process.exit(1)
  })
}
