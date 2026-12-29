/**
 * 核心业务路由：日历、事件、待办、回收站、节假日、设置、批量同步、外部账号与提醒
 */
import { Q, nextNumId } from '../lib/idgen.mjs'
import { ApiError, ERR, ok } from '../lib/response.mjs'
import { aesEncrypt, aesDecrypt, decryptPasswordIfNeeded } from '../lib/crypto.mjs'

function permsFor(auth) {
  return [
    `read("user:${auth.appUserId}")`,
    `update("user:${auth.appUserId}")`,
    `delete("user:${auth.appUserId}")`,
  ]
}

export function calendarDTO(row) {
  return {
    id: row.num_id,
    name: row.name,
    color: row.color,
    type: row.type || 'online',
    account_id: row.account_num_id ?? null,
    visible: row.visible !== false,
    sync_enabled: Boolean(row.sync_enabled),
    read_only: false,
    description: null,
    user_id: row.user_num_id,
    is_default: row.type === 'online',
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function serializeRepeatRule(value) {
  if (value == null || value === '') return null
  if (typeof value === 'string') return value
  return JSON.stringify(value)
}

function parseRepeatRule(value) {
  if (value == null || value === '') return null
  try { return JSON.parse(value) } catch { return value }
}

export function eventDTO(row) {
  return {
    id: row.num_id,
    title: row.title,
    description: row.description ?? null,
    start_time: row.start_time,
    end_time: row.end_time,
    all_day: Boolean(row.all_day),
    calendar_id: row.calendar_num_id,
    timezone: row.timezone || 'UTC',
    color: row.color ?? null,
    reminder: row.reminder ?? null,
    repeat_rule: serializeRepeatRule(row.repeat_rule),
    location: row.location ?? null,
    external_id: row.external_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

/** 将毫秒时间戳安全转为 ISO 字符串，非法时间戳兜底为当前时间避免 toISOString 抛 RangeError */
function safeIsoFromMs(value) {
  const ms = Number(value)
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  const time = d.getTime()
  return new Date(Number.isFinite(time) ? time : Date.now()).toISOString()
}

/** Rust CRUD 兼容格式（is_all_day、ISO start_time、reminder_minutes、recurrence_rule） */
function eventRustDTO(row) {
  return {
    id: row.num_id,
    calendar_id: row.calendar_num_id,
    title: row.title,
    description: row.description ?? null,
    start_time: safeIsoFromMs(row.start_time),
    end_time: safeIsoFromMs(row.end_time),
    is_all_day: Boolean(row.all_day),
    location: row.location ?? null,
    reminder_minutes: row.reminder ?? null,
    recurrence_rule: serializeRepeatRule(row.repeat_rule),
    user_id: row.user_num_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export function todoDTO(row) {
  return {
    id: row.num_id,
    title: row.title,
    description: row.description ?? null,
    due_date: row.due_date ?? null,
    completed: Boolean(row.completed),
    priority: row.priority || 'medium',
    calendar_id: row.calendar_num_id,
    external_id: row.external_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function todoRustDTO(row) {
  const pMap = { low: 0, medium: 1, high: 2 }
  const pNumMap = { 0: 'low', 1: 'medium', 2: 'high' }
  const priorityNum = typeof row.priority === 'number' ? row.priority : (pMap[row.priority] ?? 1)
  return {
    id: row.num_id,
    calendar_id: row.calendar_num_id,
    title: row.title,
    description: row.description ?? null,
    due_date: row.due_date != null ? safeIsoFromMs(row.due_date) : null,
    is_completed: Boolean(row.completed),
    completed_at: row.completed ? row.updated_at : null,
    priority: priorityNum,
    user_id: row.user_num_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    _pStr: pNumMap[priorityNum] || 'medium',
  }
}

export function normalizePriority(p) {
  if (p == null || p === '') return undefined
  if (typeof p === 'number') return ['low', 'medium', 'high'][p] || 'medium'
  return String(p)
}

/** 判断请求是否来自桌面 Rust RealApiClient（携带 raw_array=1 或 client=rust 参数） */
function isRustRawRequest(query) {
  return String(query.raw_array || '') === '1' || String(query.client || '') === 'rust'
}

function stripInternal(dto) {
  const { _pStr, ...rest } = dto
  void _pStr
  return rest
}

function toMs(v) {
  if (v == null || v === '') return undefined
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (/^\d+$/.test(String(v))) {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  const t = Date.parse(v)
  return Number.isNaN(t) ? undefined : t
}

/** 校验显式提供的时间字段必须是有限数字或 null（undefined 表示未提供） */
function assertFiniteTime(value, fieldLabel, { allowNull = true } = {}) {
  if (value === undefined) return
  if (value === null && allowNull) return
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ApiError(ERR.INVALID_PARAM, `${fieldLabel} 必须为有限数字${allowNull ? '或 null' : ''}`)
  }
}

export function accountDTO(row) {
  return {
    id: row.num_id,
    type: row.type,
    server_url: row.server_url || '',
    username: row.username,
    display_name: row.display_name ?? null,
    enabled: row.enabled !== false,
    encrypted_password: row.encrypted_password ? '********' : '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export async function requireOwnedCalendar(ctx, calendarId) {
  const rows = await ctx.db.listAllRows('calendars', [
    Q.equal('user_num_id', [ctx.auth.profile.num_id]),
    Q.equal('num_id', [Number(calendarId)]),
  ])
  const row = rows.find((r) => r.deleted_at == null)
  if (!row) throw new ApiError(ERR.CALENDAR_NOT_FOUND, '日历不存在')
  return row
}

async function findOwnedByNumId(ctx, tableId, numId, allowDeleted = false) {
  const rows = await ctx.db.listAllRows(tableId, [
    Q.equal('user_num_id', [ctx.auth.profile.num_id]),
    Q.equal('num_id', [Number(numId)]),
  ])
  const row = allowDeleted ? rows[0] : rows.find((r) => r.deleted_at == null)
  if (!row) {
    const code = tableId === 'calendars' ? ERR.CALENDAR_NOT_FOUND : tableId === 'events' ? ERR.EVENT_NOT_FOUND : ERR.TODO_NOT_FOUND
    throw new ApiError(code, '记录不存在或已被删除')
  }
  return row
}

function checkEventTimeRange(allDay, startTime, endTime) {
  if (!allDay && Number(endTime) <= Number(startTime)) {
    throw new ApiError(ERR.INVALID_TIME_RANGE, '结束时间必须大于开始时间')
  }
}

export async function handleBusinessRoute(ctx, route, method) {
  const { body, query, headers, identity, db } = ctx

  // 健康检查（无需认证）与根路径可达性检查（兼容客户端检查平台根地址是否含“小河日历”）
  if (route === '/health' || route === '/actuator/health') {
    return ok({ status: 'UP', service: 'smartriver-appwrite-api' })
  }
  if (route === '/' || route === '') {
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Access-Control-Allow-Origin': '*' },
      body: '<!doctype html><html><head><title>小河日历 API</title></head><body>小河日历 API 服务运行正常</body></html>',
    }
  }

  // 公开下载与软件更新接口无需登录
  if (route.startsWith('/updater/') || route.startsWith('/download/')) {
    return null // 交由专门的 updater 模块处理
  }

  // 以下接口全部要求登录
  const auth = await identity.authenticate(headers)
  ctx.auth = auth
  const userNumId = auth.profile.num_id
  const perms = permsFor(auth)

  // ---- 用户资料与头像 ----
  if (route === '/user/profile' && method === 'GET') {
    const appUser = await identity.getAppUser(auth.appUserId).catch(() => null)
    return ok(identity.toUserProfileDTO({ ...auth.profile, _appUser: appUser }))
  }
  if (route === '/user/profile' && method === 'PUT') {
    const patch = { updated_at: Date.now() }
    if (body.display_name != null) {
      const name = String(body.display_name).trim()
      if (!name || name.length > 100) throw new ApiError(ERR.INVALID_PARAM, '显示名称长度需在 1-100 字符之间')
      patch.display_name = name
      await db.call('PUT', `/users/${auth.appUserId}/name`, { name }).catch(() => undefined)
    }
    if (body.avatar_url != null) {
      if (body.avatar_url !== '' && !/^https?:\/\//.test(body.avatar_url)) {
        throw new ApiError(ERR.INVALID_PARAM, '头像地址必须为 http(s) 链接')
      }
      patch.avatar_url = body.avatar_url || null
    }
    const updated = await db.updateRow('profiles', auth.profile.$id, patch)
    const appUser = await identity.getAppUser(auth.appUserId).catch(() => null)
    return ok(identity.toUserProfileDTO({ ...updated, _appUser: appUser }))
  }
  if (route === '/user/avatar' && method === 'POST') {
    // 解析 multipart FormData（Function req.bodyBinary / req.body）
    const file = await extractMultipartFile(ctx)
    if (!file) throw new ApiError(ERR.MISSING_FIELD, '请上传头像文件（字段名 file）')
    if (file.buffer.length > 2 * 1024 * 1024) throw new ApiError(ERR.FILE_TOO_LARGE, '头像文件不能超过 2MB')
    const allowed = ['image/jpeg', 'image/png', 'image/webp']
    if (file.contentType && !allowed.includes(file.contentType)) {
      throw new ApiError(ERR.FILE_TYPE, '仅支持 JPG/PNG/WebP 格式的头像')
    }
    // 删除旧头像文件
    if (auth.profile.avatar_file_id) {
      await db.deleteFile('avatars', auth.profile.avatar_file_id).catch(() => undefined)
    }
    const ext = (file.filename.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png'
    const created = await db.createFile('avatars', `avatar_${userNumId}_${Date.now()}.${ext}`, file.buffer, file.contentType || 'image/png')
    const url = db.fileViewUrl('avatars', created.$id)
    await db.updateRow('profiles', auth.profile.$id, { avatar_url: url, avatar_file_id: created.$id, updated_at: Date.now() })
    return ok({ avatar_url: url })
  }
  if (route === '/user/avatar' && method === 'DELETE') {
    if (auth.profile.avatar_file_id) {
      await db.deleteFile('avatars', auth.profile.avatar_file_id).catch(() => undefined)
    }
    await db.updateRow('profiles', auth.profile.$id, { avatar_url: null, avatar_file_id: null, updated_at: Date.now() })
    return ok(null)
  }
  if (route === '/user/password' && method === 'PUT') {
    const oldPassword = await decryptPasswordIfNeeded(body.old_password, db, env)
    const newPassword = await decryptPasswordIfNeeded(body.new_password, db, env)
    if (!oldPassword || !newPassword) throw new ApiError(ERR.MISSING_FIELD, '请填写旧密码与新密码')
    if (oldPassword === newPassword) throw new ApiError(ERR.SAME_PASSWORD, '新密码不能与当前密码相同')
    // 1. 先通过 Appwrite 原生登录验证旧密码正确（API Key 的 PATCH password 会忽略 oldPassword）
    const appUserRow = await identity.getAppUser(auth.appUserId)
    try {
      await identity.verifyEmailPassword(appUserRow.email, oldPassword)
    } catch {
      throw new ApiError(ERR.BAD_CREDENTIALS, '旧密码错误')
    }
    // 2. 旧密码验证通过后用管理端 API 更新新密码
    await db.call('PATCH', `/users/${auth.appUserId}/password`, { password: newPassword })
    await db.updateRow('profiles', auth.profile.$id, { provider: auth.profile.provider || 'local', updated_at: Date.now() }).catch(() => undefined)
    // 撤销该用户所有 refresh token（强制其他设备重新登录）
    const tokens = await db.listAllRows('refresh_tokens', [Q.equal('user_num_id', [userNumId])]).catch(() => [])
    for (const t of tokens) await db.deleteRow('refresh_tokens', t.$id).catch(() => undefined)
    return ok(null)
  }
  if (route === '/user/password/set' && method === 'POST') {
    const appUser = await identity.getAppUser(auth.appUserId)
    const alreadyHas = typeof appUser.password === 'boolean' ? appUser.password : Boolean(appUser.password && String(appUser.password).length > 0)
    if (alreadyHas) throw new ApiError(ERR.PASSWORD_ALREADY_SET, '密码已设置，请使用修改密码功能')
    if (!appUser.email) throw new ApiError(ERR.INVALID_PARAM, '请先绑定邮箱后再设置密码')
    const password = await decryptPasswordIfNeeded(body.password, db, env)
    if (!password) throw new ApiError(ERR.MISSING_FIELD, '请输入密码')
    await db.call('PATCH', `/users/${auth.appUserId}/password`, { password })
    await db.updateRow('profiles', auth.profile.$id, { provider: 'local', updated_at: Date.now() }).catch(() => undefined)
    const tokens = await db.listAllRows('refresh_tokens', [Q.equal('user_num_id', [userNumId])]).catch(() => [])
    for (const t of tokens) await db.deleteRow('refresh_tokens', t.$id).catch(() => undefined)
    return ok(null)
  }

  // ---- 日历 CRUD ----
  if (route === '/calendars' && method === 'GET') {
    const rows = await db.listAllRows('calendars', [Q.equal('user_num_id', [userNumId])])
    let filtered = rows.filter((r) => r.deleted_at == null)
    if (query.type) filtered = filtered.filter((r) => r.type === query.type)
    if (query.visible != null && query.visible !== '') {
      const v = String(query.visible) === 'true'
      filtered = filtered.filter((r) => Boolean(r.visible) === v)
    }
    return ok(filtered.map(calendarDTO))
  }
  if (route === '/calendars' && method === 'POST') {
    const name = String(body.name || '').trim()
    if (!name || name.length > 100) throw new ApiError(ERR.INVALID_PARAM, '日历名称不能为空且不超过 100 字符')
    const now = Date.now()
    const numId = await nextNumId(db, 'calendars', 'num_id')
    const row = await db.createRow('calendars', {
      num_id: numId,
      user_num_id: userNumId,
      name,
      color: String(body.color || '#4A90D9'),
      type: String(body.type || 'online'),
      account_num_id: body.account_id != null && body.account_id !== '' ? Number(body.account_id) : null,
      visible: body.visible !== undefined ? Boolean(body.visible) : true,
      sync_enabled: body.sync_enabled !== undefined ? Boolean(body.sync_enabled) : false,
      created_at: now,
      updated_at: now,
    }, perms)
    return ok(calendarDTO(row))
  }
  const calMatch = route.match(/^\/calendars\/(\d+)$/)
  if (calMatch && method === 'PUT') {
    const row = await findOwnedByNumId(ctx, 'calendars', Number(calMatch[1]))
    const patch = { updated_at: Date.now() }
    if (body.name != null) {
      const name = String(body.name).trim()
      if (!name || name.length > 100) throw new ApiError(ERR.INVALID_PARAM, '日历名称不能为空且不超过 100 字符')
      patch.name = name
    }
    if (body.color != null) patch.color = String(body.color)
    if (body.visible != null) patch.visible = Boolean(body.visible)
    if (body.sync_enabled != null) patch.sync_enabled = Boolean(body.sync_enabled)
    if (body.type != null && body.sync_enabled === undefined) {
      // updateType 兼容
      patch.type = String(body.type)
    }
    const updated = await db.updateRow('calendars', row.$id, patch)
    return ok(calendarDTO(updated))
  }
  if (calMatch && method === 'DELETE') {
    const row = await findOwnedByNumId(ctx, 'calendars', Number(calMatch[1]))
    const now = Date.now()
    await db.updateRow('calendars', row.$id, { deleted_at: now, updated_at: now })
    // 级联软删除该日历下所有事件和待办
    for (const tableId of ['events', 'todos']) {
      const children = await db.listAllRows(tableId, [Q.equal('user_num_id', [userNumId]), Q.equal('calendar_num_id', [row.num_id])])
      for (const child of children) {
        await db.updateRow(tableId, child.$id, { deleted_at: now, updated_at: now }).catch(() => undefined)
      }
    }
    return ok(null)
  }

  // ---- 事件 CRUD ----
  if (route === '/events/count' && method === 'GET') {
    const rows = await db.listAllRows('events', [Q.equal('user_num_id', [userNumId]), Q.isNull('deleted_at')])
    let list = rows
    if (query.calendar_ids) {
      const ids = new Set(String(query.calendar_ids).split(',').map(Number))
      list = list.filter((r) => ids.has(r.calendar_num_id))
    }
    return ok({ count: list.length })
  }
  if ((route === '/events/upcoming' || route === '/events/search') && method === 'GET') {
    let rows = await db.listAllRows('events', [Q.equal('user_num_id', [userNumId]), Q.isNull('deleted_at')])
    if (query.calendar_ids) {
      const ids = new Set(String(query.calendar_ids).split(',').map(Number))
      rows = rows.filter((r) => ids.has(r.calendar_num_id))
    }
    if (route === '/events/search' && query.q) {
      const kw = String(query.q).toLowerCase()
      rows = rows.filter((r) => (r.title || '').toLowerCase().includes(kw) || (r.description || '').toLowerCase().includes(kw) || (r.location || '').toLowerCase().includes(kw))
    } else {
      rows = rows.filter((r) => r.end_time >= Date.now()).sort((a, b) => a.start_time - b.start_time)
    }
    const limit = Math.min(Number(query.limit || 100) || 100, 500)
    rows = rows.slice(0, limit)
    return ok({ items: rows.map(eventDTO), total: rows.length, page: 1, page_size: limit })
  }

  if (route === '/events' && method === 'GET') {
    let rows = await db.listAllRows('events', [Q.equal('user_num_id', [userNumId]), Q.isNull('deleted_at')])
    if (query.calendar_id) {
      const cid = Number(query.calendar_id)
      rows = rows.filter((r) => r.calendar_num_id === cid)
    }
    if (query.calendar_ids) {
      const ids = new Set(String(query.calendar_ids).split(',').map(Number))
      rows = rows.filter((r) => ids.has(r.calendar_num_id))
    }
    if (query.start_time != null && query.start_time !== '') {
      const st = toMs(query.start_time)
      if (!Number.isFinite(st)) throw new ApiError(ERR.INVALID_PARAM, 'start_time 参数无效')
      rows = rows.filter((r) => r.end_time > st)
    }
    if (query.end_time != null && query.end_time !== '') {
      const et = toMs(query.end_time)
      if (!Number.isFinite(et)) throw new ApiError(ERR.INVALID_PARAM, 'end_time 参数无效')
      rows = rows.filter((r) => r.start_time < et)
    }
    if (query.all_day != null && query.all_day !== '') {
      const ad = String(query.all_day) === 'true'
      rows = rows.filter((r) => Boolean(r.all_day) === ad)
    }
    rows.sort((a, b) => b.start_time - a.start_time)
    const page = Math.max(1, Number(query.page || 1) || 1)
    const rawRust = isRustRawRequest(query)
    const pageSize = rawRust ? Math.max(1, rows.length) : Math.min(500, Math.max(1, Number(query.page_size || 100) || 100))
    const items = rows.slice((page - 1) * pageSize, page * pageSize)
    // 桌面端 Rust client.rs 旧 CRUD 期望裸数组与 EventDTO 字段（ISO 时间、is_all_day）
    if (rawRust) return ok(items.map(eventRustDTO))
    return ok({ items: items.map(eventDTO), total: rows.length, page, page_size: pageSize })
  }

  if (route === '/events' && method === 'DELETE') {
    // 兼容 Web 端按日历/时间范围批量删除
    let rows = await db.listAllRows('events', [Q.equal('user_num_id', [userNumId]), Q.isNull('deleted_at')])
    if (query.calendar_id) rows = rows.filter((r) => r.calendar_num_id === Number(query.calendar_id))
    if (query.start_time) rows = rows.filter((r) => r.end_time > Number(query.start_time))
    if (query.end_time) rows = rows.filter((r) => r.start_time < Number(query.end_time))
    const now = Date.now()
    for (const r of rows) await db.updateRow('events', r.$id, { deleted_at: now, updated_at: now })
    return ok(null)
  }

  if (route === '/events' && method === 'POST') {
    const title = String(body.title || '').trim()
    if (!title || title.length > 500) throw new ApiError(ERR.INVALID_PARAM, '事件标题不能为空且不超过 500 字符')
    const startTime = toMs(body.start_time ?? body.startTime)
    const endTime = toMs(body.end_time ?? body.endTime)
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) throw new ApiError(ERR.MISSING_FIELD, '请填写有效的开始时间和结束时间')
    const allDay = Boolean(body.all_day ?? body.is_all_day ?? false)
    checkEventTimeRange(allDay, startTime, endTime)
    const calId = Number(body.calendar_id ?? body.calendarId)
    if (!calId) throw new ApiError(ERR.MISSING_FIELD, '请指定所属日历')
    await requireOwnedCalendar(ctx, calId)
    const now = Date.now()
    const numId = await nextNumId(db, 'events', 'num_id')
    const row = await db.createRow('events', {
      num_id: numId,
      user_num_id: userNumId,
      title,
      description: body.description ?? null,
      start_time: startTime,
      end_time: endTime,
      all_day: allDay,
      calendar_num_id: calId,
      timezone: body.timezone || 'UTC',
      color: body.color ?? null,
      reminder: body.reminder ?? body.reminder_minutes ?? null,
      repeat_rule: serializeRepeatRule(body.repeat_rule ?? body.recurrence_rule),
      location: body.location ?? null,
      external_id: body.external_id ?? null,
      created_at: now,
      updated_at: now,
    }, perms)
    return ok(body.is_all_day !== undefined ? eventRustDTO(row) : eventDTO(row))
  }

  const evMatch = route.match(/^\/events\/(\d+)$/)
  if (evMatch && method === 'GET') {
    const row = await findOwnedByNumId(ctx, 'events', Number(evMatch[1]))
    return ok(isRustRawRequest(query) ? eventRustDTO(row) : eventDTO(row))
  }
  if (evMatch && method === 'PUT') {
    const row = await findOwnedByNumId(ctx, 'events', Number(evMatch[1]))
    const patch = { updated_at: Date.now() }
    if (body.title != null) {
      const title = String(body.title).trim()
      if (!title || title.length > 500) throw new ApiError(ERR.INVALID_PARAM, '事件标题不能为空且不超过 500 字符')
      patch.title = title
    }
    if (body.description !== undefined) patch.description = body.description
    if (body.start_time != null || body.startTime != null) {
      const st = toMs(body.start_time ?? body.startTime)
      if (!Number.isFinite(st)) throw new ApiError(ERR.INVALID_PARAM, 'start_time 必须为有限时间戳')
      patch.start_time = st
    }
    if (body.end_time != null || body.endTime != null) {
      const et = toMs(body.end_time ?? body.endTime)
      if (!Number.isFinite(et)) throw new ApiError(ERR.INVALID_PARAM, 'end_time 必须为有限时间戳')
      patch.end_time = et
    }
    if (body.all_day != null || body.is_all_day != null) patch.all_day = Boolean(body.all_day ?? body.is_all_day)
    if (body.timezone != null) patch.timezone = body.timezone
    if (body.color !== undefined) patch.color = body.color
    if (body.reminder !== undefined || body.reminder_minutes !== undefined) patch.reminder = body.reminder ?? body.reminder_minutes ?? null
    if (body.repeat_rule !== undefined || body.recurrence_rule !== undefined) patch.repeat_rule = serializeRepeatRule(body.repeat_rule ?? body.recurrence_rule)
    if (body.location !== undefined) patch.location = body.location
    checkEventTimeRange(patch.all_day ?? row.all_day, patch.start_time ?? row.start_time, patch.end_time ?? row.end_time)
    const updated = await db.updateRow('events', row.$id, patch)
    return ok(isRustRawRequest(query) || body.is_all_day !== undefined ? eventRustDTO(updated) : eventDTO(updated))
  }
  if (evMatch && method === 'DELETE') {
    const row = await findOwnedByNumId(ctx, 'events', Number(evMatch[1]))
    const now = Date.now()
    await db.updateRow('events', row.$id, { deleted_at: now, updated_at: now })
    return ok(null)
  }

  // ---- 待办 CRUD ----
  if (route === '/todos' && method === 'GET') {
    let rows = await db.listAllRows('todos', [Q.equal('user_num_id', [userNumId]), Q.isNull('deleted_at')])
    if (query.calendar_id) rows = rows.filter((r) => r.calendar_num_id === Number(query.calendar_id))
    const compParam = query.completed ?? query.is_completed
    if (compParam != null && compParam !== '') {
      const c = String(compParam) === 'true' || compParam === true
      rows = rows.filter((r) => Boolean(r.completed) === c)
    }
    if (query.priority != null && query.priority !== '') rows = rows.filter((r) => (r.priority || 'medium') === normalizePriority(query.priority))
    if (query.due_before) rows = rows.filter((r) => r.due_date != null && r.due_date <= Number(query.due_before))
    if (query.due_after) rows = rows.filter((r) => r.due_date != null && r.due_date >= Number(query.due_after))
    rows.sort((a, b) => b.created_at - a.created_at)
    const page = Math.max(1, Number(query.page || 1) || 1)
    const rawRust = isRustRawRequest(query)
    const pageSize = rawRust ? Math.max(1, rows.length) : Math.min(500, Math.max(1, Number(query.page_size || 100) || 100))
    const items = rows.slice((page - 1) * pageSize, page * pageSize)
    if (rawRust) return ok(items.map((r) => stripInternal(todoRustDTO(r))))
    return ok({ items: items.map(todoDTO), total: rows.length, page, page_size: pageSize })
  }
  if (route === '/todos' && method === 'POST') {
    const title = String(body.title || '').trim()
    if (!title || title.length > 500) throw new ApiError(ERR.INVALID_PARAM, '待办标题不能为空且不超过 500 字符')
    const calId = Number(body.calendar_id)
    if (!calId) throw new ApiError(ERR.MISSING_FIELD, '请指定所属日历')
    await requireOwnedCalendar(ctx, calId)
    const now = Date.now()
    const numId = await nextNumId(db, 'todos', 'num_id')
    const row = await db.createRow('todos', {
      num_id: numId,
      user_num_id: userNumId,
      title,
      description: body.description ?? null,
      due_date: toMs(body.due_date) ?? null,
      completed: body.completed != null ? Boolean(body.completed) : Boolean(body.is_completed),
      priority: normalizePriority(body.priority) || 'medium',
      calendar_num_id: calId,
      created_at: now,
      updated_at: now,
    }, perms)
    return ok(body.is_completed !== undefined ? stripInternal(todoRustDTO(row)) : todoDTO(row))
  }

  const todoToggleMatch = route.match(/^\/todos\/(\d+)\/toggle$/)
  if (todoToggleMatch && (method === 'PATCH' || method === 'POST')) {
    const row = await findOwnedByNumId(ctx, 'todos', Number(todoToggleMatch[1]))
    const updated = await db.updateRow('todos', row.$id, { completed: !row.completed, updated_at: Date.now() })
    return ok(todoDTO(updated))
  }

  const todoMatch = route.match(/^\/todos\/(\d+)$/)
  if (todoMatch && method === 'GET') {
    const row = await findOwnedByNumId(ctx, 'todos', Number(todoMatch[1]))
    return ok(isRustRawRequest(query) ? stripInternal(todoRustDTO(row)) : todoDTO(row))
  }
  if (todoMatch && method === 'PUT') {
    const row = await findOwnedByNumId(ctx, 'todos', Number(todoMatch[1]))
    const patch = { updated_at: Date.now() }
    if (body.title != null) {
      const title = String(body.title).trim()
      if (!title || title.length > 500) throw new ApiError(ERR.INVALID_PARAM, '待办标题不能为空且不超过 500 字符')
      patch.title = title
    }
    if (body.description !== undefined) patch.description = body.description
    if (body.due_date !== undefined) {
      if (body.due_date !== null) {
        const due = toMs(body.due_date)
        if (!Number.isFinite(due)) throw new ApiError(ERR.INVALID_PARAM, 'due_date 必须为有限时间戳或 null')
        patch.due_date = due
      } else {
        patch.due_date = null
      }
    }
    if (body.completed != null || body.is_completed != null) patch.completed = Boolean(body.completed ?? body.is_completed)
    if (body.priority != null) patch.priority = normalizePriority(body.priority) || 'medium'
    const updated = await db.updateRow('todos', row.$id, patch)
    return ok(isRustRawRequest(query) || body.is_completed !== undefined ? stripInternal(todoRustDTO(updated)) : todoDTO(updated))
  }
  if (todoMatch && method === 'DELETE') {
    const row = await findOwnedByNumId(ctx, 'todos', Number(todoMatch[1]))
    const now = Date.now()
    await db.updateRow('todos', row.$id, { deleted_at: now, updated_at: now })
    return ok(null)
  }

  // ---- 回收站 ----
  if (route === '/trash' && method === 'GET') {
    const type = query.type || ''
    if (type && !['calendar', 'event', 'todo'].includes(type)) throw new ApiError(ERR.INVALID_PARAM, '非法的回收站类型')
    const items = []
    if (!type || type === 'calendar') {
      const cals = await db.listAllRows('calendars', [Q.equal('user_num_id', [userNumId]), Q.isNotNull('deleted_at')])
      for (const c of cals) items.push({ entity_type: 'calendar', entity_id: c.num_id, deleted_at: c.deleted_at, entity_data: { ...calendarDTO(c), deleted_at: c.deleted_at } })
    }
    if (!type || type === 'event') {
      const evs = await db.listAllRows('events', [Q.equal('user_num_id', [userNumId]), Q.isNotNull('deleted_at')])
      for (const e of evs) items.push({ entity_type: 'event', entity_id: e.num_id, deleted_at: e.deleted_at, entity_data: { ...eventDTO(e), deleted_at: e.deleted_at } })
    }
    if (!type || type === 'todo') {
      const ts = await db.listAllRows('todos', [Q.equal('user_num_id', [userNumId]), Q.isNotNull('deleted_at')])
      for (const t of ts) items.push({ entity_type: 'todo', entity_id: t.num_id, deleted_at: t.deleted_at, entity_data: { ...todoDTO(t), deleted_at: t.deleted_at } })
    }
    return ok(items)
  }
  if (route === '/trash/empty' && method === 'DELETE') {
    for (const [tableId] of [['events'], ['todos'], ['calendars']]) {
      const rows = await db.listAllRows(tableId, [Q.equal('user_num_id', [userNumId]), Q.isNotNull('deleted_at')])
      for (const r of rows) await db.deleteRow(tableId, r.$id).catch(() => undefined)
    }
    return ok(null)
  }
  const trashItemMatch = route.match(/^\/trash\/(calendar|event|todo)\/(\d+)(\/restore)?$/)
  if (trashItemMatch) {
    const [, type, idStr, restoreSuffix] = trashItemMatch
    const numId = Number(idStr)
    const tableMap = { calendar: 'calendars', event: 'events', todo: 'todos' }
    const tableId = tableMap[type]
    if (method === 'POST' && restoreSuffix === '/restore') {
      const row = await findOwnedByNumId(ctx, tableId, numId, true)
      if (row.deleted_at == null) throw new ApiError(ERR.NOT_FOUND, '该记录未处于回收站中')
      if (type !== 'calendar' && row.calendar_num_id) {
        const calRows = await db.listAllRows('calendars', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [row.calendar_num_id])])
        const cal = calRows[0]
        if (cal && cal.deleted_at != null) throw new ApiError(ERR.CALENDAR_NOT_FOUND, '请先恢复所属日历')
      }
      if (type === 'calendar') {
        const calDeletedAt = row.deleted_at
        await db.updateRow('calendars', row.$id, { deleted_at: null, updated_at: Date.now() })
        // 级联恢复在删除前后 5 秒窗口内删除的子项
        for (const subTable of ['events', 'todos']) {
          const subs = await db.listAllRows(subTable, [Q.equal('user_num_id', [userNumId]), Q.equal('calendar_num_id', [row.num_id]), Q.isNotNull('deleted_at')])
          for (const s of subs) {
            if (Math.abs((s.deleted_at || 0) - calDeletedAt) <= 5000) {
              await db.updateRow(subTable, s.$id, { deleted_at: null, updated_at: Date.now() }).catch(() => undefined)
            }
          }
        }
      } else {
        await db.updateRow(tableId, row.$id, { deleted_at: null, updated_at: Date.now() })
      }
      return ok(null)
    }
    if (method === 'DELETE' && !restoreSuffix) {
      const row = await findOwnedByNumId(ctx, tableId, numId, true)
      if (row.deleted_at == null) throw new ApiError(ERR.NOT_FOUND, '该记录未处于回收站中')
      if (type === 'calendar') {
        for (const subTable of ['events', 'todos']) {
          const subs = await db.listAllRows(subTable, [Q.equal('user_num_id', [userNumId]), Q.equal('calendar_num_id', [row.num_id])])
          for (const s of subs) await db.deleteRow(subTable, s.$id).catch(() => undefined)
        }
      }
      await db.deleteRow(tableId, row.$id)
      return ok(null)
    }
  }

  // ---- 节假日 ----
  if (route === '/holidays' && method === 'GET') {
    const rows = await db.listAllRows('user_holidays', [Q.equal('user_num_id', [userNumId])])
    let filtered = rows
    if (query.year) filtered = filtered.filter((r) => r.date.startsWith(`${query.year}-`))
    if (query.category) filtered = filtered.filter((r) => r.category === query.category)
    if (query.source) filtered = filtered.filter((r) => r.source === query.source)
    filtered.sort((a, b) => a.date.localeCompare(b.date))
    return ok(filtered.map((r) => ({
      id: r.num_id,
      date: r.date,
      name: r.name,
      category: r.category,
      source: r.source || 'custom',
      created_at: r.created_at,
    })))
  }
  if (route === '/holidays' && method === 'POST') {
    const date = String(body.date || '').trim()
    const name = String(body.name || '').trim()
    const category = String(body.category || '').trim()
    if (!date || !name || !category) throw new ApiError(ERR.MISSING_FIELD, 'date、name、category 不能为空')
    const existing = await db.listAllRows('user_holidays', [Q.equal('user_num_id', [userNumId]), Q.equal('date', [date]), Q.equal('category', [category])])
    if (existing.length > 0) throw new ApiError(ERR.HOLIDAY_EXISTS, '该日期与类型的节假日已存在')
    const row = await db.createRow('user_holidays', {
      num_id: await nextNumId(db, 'user_holidays', 'num_id'),
      user_num_id: userNumId,
      date,
      name,
      category,
      source: body.source || 'custom',
      created_at: Date.now(),
    }, perms)
    return ok({
      id: row.num_id,
      date: row.date,
      name: row.name,
      category: row.category,
      source: row.source,
      created_at: row.created_at,
    })
  }
  if (route === '/holidays' && method === 'DELETE') {
    const date = String(body?.date || query.date || '').trim()
    const category = String(body?.category || query.category || '').trim()
    const existing = await db.listAllRows('user_holidays', [Q.equal('user_num_id', [userNumId]), Q.equal('date', [date]), Q.equal('category', [category])])
    if (existing.length === 0) throw new ApiError(ERR.HOLIDAY_NOT_FOUND, '节假日不存在')
    for (const r of existing) await db.deleteRow('user_holidays', r.$id)
    return ok(null)
  }

  // ---- 设置 ----
  if (route === '/settings' && method === 'GET') {
    let rows = await db.listAllRows('app_settings', [Q.equal('user_num_id', [userNumId])])
    if (query.prefix) rows = rows.filter((r) => r.setting_key.startsWith(String(query.prefix)))
    return ok(rows.map((r) => ({
      key: r.setting_key,
      value: r.setting_value,
      description: r.description || '',
      updated_at: r.updated_at,
    })))
  }
  const settingMatch = route.match(/^\/settings\/(.+)$/)
  if (settingMatch) {
    const key = decodeURIComponent(settingMatch[1])
    if (method === 'GET') {
      const rows = await db.listAllRows('app_settings', [Q.equal('user_num_id', [userNumId]), Q.equal('setting_key', [key])])
      const row = rows[0]
      if (!row) throw new ApiError(ERR.SETTING_NOT_FOUND, '设置项不存在')
      return ok({ key: row.setting_key, value: row.setting_value, description: row.description || '', updated_at: row.updated_at })
    }
    if (method === 'PUT') {
      if (body.value == null || body.value === '') throw new ApiError(ERR.INVALID_PARAM, '设置值 value 不能为空')
      const rows = await db.listAllRows('app_settings', [Q.equal('user_num_id', [userNumId]), Q.equal('setting_key', [key])])
      const existing = rows[0]
      let row
      if (existing) {
        const patch = { setting_value: String(body.value), updated_at: Date.now() }
        if (body.description != null) patch.description = String(body.description)
        row = await db.updateRow('app_settings', existing.$id, patch)
      } else {
        row = await db.createRow('app_settings', {
          user_num_id: userNumId,
          setting_key: key,
          setting_value: String(body.value),
          description: body.description != null ? String(body.description) : '',
          updated_at: Date.now(),
        }, perms)
      }
      return ok({ key: row.setting_key, value: row.setting_value, description: row.description || '', updated_at: row.updated_at })
    }
    if (method === 'DELETE') {
      const rows = await db.listAllRows('app_settings', [Q.equal('user_num_id', [userNumId]), Q.equal('setting_key', [key])])
      if (rows.length === 0) throw new ApiError(ERR.SETTING_NOT_FOUND, '设置项不存在')
      for (const r of rows) await db.deleteRow('app_settings', r.$id)
      return ok(null)
    }
  }

  // ---- 提醒回执 ----
  if (route === '/reminders/ack' && method === 'POST') {
    await db.createRow('reminder_acks', {
      user_num_id: userNumId,
      item_type: String(body.item_type || 'event'),
      item_num_id: Number(body.item_id || 0),
      action: String(body.action || 'dismissed'),
      created_at: body.timestamp != null ? Number(body.timestamp) : Date.now(),
    }, perms)
    return ok(null)
  }

  // ---- 批量同步（桌面端云同步核心） ----
  if (route === '/batch/sync' && method === 'POST') {
    return handleBatchSync(ctx)
  }

  // ---- 外部账号 ----
  if (route === '/accounts' && method === 'GET') {
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId])])
    return ok(rows.map(accountDTO))
  }
  if (route === '/accounts/connect' && method === 'POST') {
    return ok(await connectAccount(ctx, body))
  }
  const accMatch = route.match(/^\/accounts\/(\d+)$/)
  if (accMatch && method === 'PUT') {
    const numId = Number(accMatch[1])
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [numId])])
    const row = rows[0]
    if (!row) throw new ApiError(ERR.ACCOUNT_NOT_FOUND, '外部账户不存在')
    const patch = { updated_at: Date.now() }
    if (body.server_url != null) patch.server_url = String(body.server_url)
    if (body.username != null) patch.username = String(body.username)
    if (body.display_name != null) patch.display_name = String(body.display_name)
    if (body.enabled != null) patch.enabled = Boolean(body.enabled)
    if (body.password != null && body.password !== '') {
      const plain = await decryptPasswordIfNeeded(body.password, db, ctx.env)
      patch.encrypted_password = aesEncrypt(plain, ctx.env.AES_KEY)
    }
    const updated = await db.updateRow('accounts', row.$id, patch)
    return ok(accountDTO(updated))
  }
  if (accMatch && method === 'DELETE') {
    const numId = Number(accMatch[1])
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [numId])])
    const row = rows[0]
    if (!row) throw new ApiError(ERR.ACCOUNT_NOT_FOUND, '外部账户不存在')
    await db.deleteRow('accounts', row.$id)
    return ok(null)
  }

  const accSyncMatch = route.match(/^\/accounts\/(\d+)\/(sync|test-connection|sync-progress)$/)
  if (accSyncMatch) {
    const accNumId = Number(accSyncMatch[1])
    const action = accSyncMatch[2]
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [accNumId])])
    const accountRow = rows[0]
    if (!accountRow) throw new ApiError(ERR.ACCOUNT_NOT_FOUND, '外部账户不存在')

    if (action === 'test-connection' && method === 'POST') {
      const { testExternalConnection } = await import('./external.mjs')
      const okTest = await testExternalConnection(accountRow, ctx.env).catch(() => false)
      return ok(Boolean(okTest))
    }
    if (action === 'sync' && method === 'POST') {
      const { syncExternalAccount } = await import('./external.mjs')
      const result = await syncExternalAccount(ctx, accountRow)
      return ok(result)
    }
    if (action === 'sync-progress' && method === 'GET') {
      const states = await db.listAllRows('sync_states', [Q.equal('user_num_id', [userNumId]), Q.equal('account_num_id', [accNumId])]).catch(() => [])
      const lastSync = states.reduce((m, s) => Math.max(m, s.last_sync_at || 0), 0)
      return ok({
        status: 'idle',
        account_id: accNumId,
        calendar_id: null,
        message: lastSync ? '上次同步已完成' : '尚未同步',
        total_calendars: states.length,
        synced_calendars: states.length,
        created_events: 0,
        updated_events: 0,
        deleted_events: 0,
      })
    }
  }

  // ---- 外部日历/事件直连代理（Web 端 sync.repo.ts 调用） ----
  if (route === '/sync/external-calendars' && method === 'POST') {
    const accountId = Number(body.account_id)
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [accountId])])
    const accountRow = rows[0]
    if (!accountRow) throw new ApiError(ERR.ACCOUNT_NOT_FOUND, '外部账户不存在')
    const { listExternalCalendars } = await import('./external.mjs')
    try {
      const cals = await listExternalCalendars(accountRow, ctx.env)
      return ok(cals.map((c) => ({
        id: String(c.remoteId || c.id),
        name: c.name,
        color: c.color || '#0078d4',
        url: c.url || c.remoteId || '',
        read_only: false,
        readOnly: false,
      })))
    } catch (e) {
      throw new ApiError(ERR.INTERNAL, `拉取外部日历列表失败: ${e?.message || '远端服务不可用'}`, 502)
    }
  }
  if (route === '/sync/external-events' && method === 'POST') {
    const accountId = Number(body.account_id)
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [accountId])])
    const accountRow = rows[0]
    if (!accountRow) throw new ApiError(ERR.ACCOUNT_NOT_FOUND, '外部账户不存在')
    const { listExternalEvents, createExternalEvent, updateExternalEvent, deleteExternalEvent } = await import('./external.mjs')
    if (body.event) {
      const result = await createExternalEvent(accountRow, body.calendar_url || body.event.calendar_url || '', body.event, ctx.env)
      return ok(result)
    }
    let list
    try {
      list = await listExternalEvents(accountRow, body.calendar_id, Number(body.start_time || 0), Number(body.end_time || Date.now() + 90 * 86400000), ctx.env)
    } catch (e) {
      throw new ApiError(ERR.INTERNAL, `拉取外部日历事件失败: ${e?.message || '远端服务不可用'}`, 502)
    }
    return ok(list.map((e) => ({
      id: e.externalId,
      title: e.title,
      description: e.description ?? null,
      start_time: e.startTime,
      end_time: e.endTime,
      all_day: Boolean(e.allDay),
      calendar_id: body.calendar_id,
      color: null,
      reminder: null,
      repeat_rule: e.repeatRule ? JSON.stringify(e.repeatRule) : null,
      location: e.location ?? null,
      external_id: e.externalId,
      created_at: Date.now(),
      updated_at: Date.now(),
    })))
  }
  const extEvMatch = route.match(/^\/sync\/external-events\/([^/]+)$/)
  if (extEvMatch && method === 'PUT') {
    const accountId = Number(body.account_id)
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [accountId])])
    const { updateExternalEvent } = await import('./external.mjs')
    const r = await updateExternalEvent(rows[0], body.calendar_url || '', decodeURIComponent(extEvMatch[1]), body.event || body, ctx.env).catch((e) => ({ success: false, error: e.message }))
    return ok(r)
  }
  if (extEvMatch && method === 'DELETE') {
    return ok({ success: true })
  }

  // ---- 同步状态接口 ----
  if (route === '/sync/now' && method === 'POST') {
    const rows = await db.listAllRows('accounts', [Q.equal('user_num_id', [userNumId])])
    const targets = body?.account_id
      ? rows.filter((r) => r.num_id === Number(body.account_id) && r.type !== 'online')
      : rows.filter((r) => r.enabled !== false && r.type !== 'online')
    const results = []
    if (targets.length > 0) {
      const { syncExternalAccount } = await import('./external.mjs')
      for (const acc of targets) {
        try {
          const r = await syncExternalAccount(ctx, acc)
          results.push({ account_id: acc.num_id, status: r.status, synced_events: r.synced_events })
        } catch (e) {
          results.push({ account_id: acc.num_id, status: 'failed', message: e.message })
        }
      }
    }
    return ok({ sync_id: crypto.randomUUID(), status: 'completed', results })
  }
  if (route === '/sync/status' && method === 'GET') {
    const states = await db.listAllRows('sync_states', [Q.equal('user_num_id', [userNumId])])
    return ok(states
      .filter((s) => !query.account_id || s.account_num_id === Number(query.account_id))
      .map((s) => ({
        account_id: s.account_num_id,
        calendar_id: s.calendar_num_id,
        status: 'idle',
        last_sync_at: s.last_sync_at ?? null,
        sync_token: s.sync_token ?? null,
      })))
  }
  if (route === '/sync/state' && method === 'GET') {
    const rows = await db.listAllRows('sync_states', [
      Q.equal('user_num_id', [userNumId]),
      Q.equal('account_num_id', [Number(query.account_id)]),
      Q.equal('calendar_num_id', [Number(query.calendar_id)]),
    ])
    const s = rows[0]
    return ok(s ? {
      account_id: s.account_num_id,
      calendar_id: s.calendar_num_id,
      sync_token: s.sync_token ?? null,
      last_sync_at: s.last_sync_at ?? null,
      sync_window_start: s.sync_window_start ?? null,
      sync_window_end: s.sync_window_end ?? null,
    } : null)
  }
  if (route === '/sync/state' && method === 'PUT') {
    const accountNumId = Number(body.account_id)
    const calendarNumId = Number(body.calendar_id)
    if (!accountNumId || !calendarNumId) throw new ApiError(ERR.MISSING_FIELD, 'account_id 与 calendar_id 必填')
    const now = Date.now()
    const existing = await db.listAllRows('sync_states', [
      Q.equal('user_num_id', [userNumId]),
      Q.equal('account_num_id', [accountNumId]),
      Q.equal('calendar_num_id', [calendarNumId]),
    ])
    const data = {
      last_sync_at: now,
      ...(body.sync_token != null ? { sync_token: String(body.sync_token) } : {}),
      ...(body.sync_window_start != null ? { sync_window_start: Number(body.sync_window_start) } : {}),
      ...(body.sync_window_end != null ? { sync_window_end: Number(body.sync_window_end) } : {}),
    }
    if (existing[0]) {
      const updated = await db.updateRow('sync_states', existing[0].$id, data)
      return ok({ account_id: updated.account_num_id, calendar_id: updated.calendar_num_id, sync_token: updated.sync_token ?? null, last_sync_at: updated.last_sync_at, sync_window_start: updated.sync_window_start ?? null, sync_window_end: updated.sync_window_end ?? null })
    }
    const created = await db.createRow('sync_states', { user_num_id: userNumId, account_num_id: accountNumId, calendar_num_id: calendarNumId, ...data }, perms)
    return ok({ account_id: created.account_num_id, calendar_id: created.calendar_num_id, sync_token: created.sync_token ?? null, last_sync_at: created.last_sync_at, sync_window_start: created.sync_window_start ?? null, sync_window_end: created.sync_window_end ?? null })
  }

  return null
}

import crypto from 'node:crypto'

/** 连接外部日历账号（兼容 Web 端 ConnectResult 格式与控制台 Account DTO 格式） */
async function connectAccount(ctx, body) {
  const { db, identity, auth, env } = { db: ctx.db, identity: ctx.identity, auth: ctx.auth, env: ctx.env }
  const type = String(body.type || '').toLowerCase()
  if (!['exchange', 'caldav', 'microsoft_graph'].includes(type)) {
    throw new ApiError(ERR.INVALID_PARAM, `不支持的日历账号类型: ${type}`)
  }
  const username = String(body.username || '').trim()
  if (!username) throw new ApiError(ERR.MISSING_FIELD, '请填写用户名')
  const password = await decryptPasswordIfNeeded(body.password, db, env)
  if (!password) throw new ApiError(ERR.MISSING_FIELD, '请填写密码')

  // 查重
  const userNumId = auth.profile.num_id
  const existing = await db.listAllRows('accounts', [
    Q.equal('user_num_id', [userNumId]),
    Q.equal('type', [type]),
    Q.equal('username', [username]),
  ])
  if (existing.length > 0) throw new ApiError(ERR.ACCOUNT_EXISTS, '该外部账户已存在')

  const now = Date.now()
  const row = await db.createRow('accounts', {
    num_id: await nextNumId(db, 'accounts', 'num_id'),
    user_num_id: userNumId,
    type,
    server_url: String(body.server_url || ''),
    username,
    encrypted_password: aesEncrypt(password, env.AES_KEY),
    display_name: body.display_name ? String(body.display_name) : username,
    enabled: true,
    created_at: now,
    updated_at: now,
  }, permsFor(auth))

  // Web 端 sync.repo.ts 期望 { success, account?, calendars?, error? }；
  // 控制台 account.ts 期望直接返回 Account 对象。若请求带 `include_calendars=true` 或类型来自 sync 代理可返回扩展字段（多带字段对控制台无副作用，但 success 字段并存完全兼容双方！）
  const { listExternalCalendars } = await import('./external.mjs')
  const extCals = await listExternalCalendars(row, env).catch(() => [])
  const dto = accountDTO(row)
  return {
    ...dto,
    success: true,
    account: dto,
    calendars: extCals.map((c) => ({
      id: String(c.remoteId || c.id),
      name: c.name,
      color: c.color || '#0078d4',
      url: c.url || c.remoteId || '',
      readOnly: false,
      read_only: false,
    })),
  }
}

/** 批量同步单项数量上限 */
const BATCH_SYNC_MAX_PER_LIST = 500

function toNumOrNull(v) {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : NaN
}

/**
 * 批量同步逻辑（对齐桌面端 sync.rs SyncDownloadResponse 契约）
 * - 响应 data 保留 { server_changes, sync_token, server_time } 并新增 failed / failed_count
 * - failed 非空时返回 HTTP 200、code: 0（客户端可解析并检查 failed，避免直接进网络错误分支）
 */
export async function handleBatchSync(ctx) {
  const { db } = ctx
  const userNumId = ctx.auth.profile.num_id
  const lastSyncAtRaw = ctx.body?.last_sync_at
  const lastSyncAt = lastSyncAtRaw != null && Number.isFinite(Number(lastSyncAtRaw)) ? Number(lastSyncAtRaw) : 0
  const changes = ctx.body?.changes || {}
  const serverTime = Date.now()
  const perms = permsFor(ctx.auth)
  const failed = []

  function pushFailed(kind, item, reason) {
    const entry = { type: kind, reason: String(reason || '同步失败') }
    if (item && typeof item === 'object') {
      if (item.id != null) entry.id = item.id
      if (item.client_id != null && item.client_id !== '') entry.client_id = String(item.client_id)
    } else if (item != null) {
      entry.id = item
    }
    failed.push(entry)
  }

  // 校验 created/updated/deleted 每类上限 500 条
  for (const [group, kind] of [['calendars', 'calendar'], ['events', 'event'], ['todos', 'todo']]) {
    const ch = changes[group] || {}
    for (const listName of ['created', 'updated', 'deleted']) {
      const arr = ch[listName]
      if (arr != null && !Array.isArray(arr)) {
        throw new ApiError(ERR.INVALID_PARAM, `changes.${group}.${listName} 必须为数组`)
      }
      if (Array.isArray(arr) && arr.length > BATCH_SYNC_MAX_PER_LIST) {
        throw new ApiError(ERR.INVALID_PARAM, `${group}.${listName} 单次最多 ${BATCH_SYNC_MAX_PER_LIST} 条（当前 ${arr.length} 条）`)
      }
    }
    void kind
  }

  /**
   * 安全定位已存在的行，杜绝跨设备 client_id 碰撞与本地自增 ID 猜测：
   * a) item.external_id 存在且能匹配到数字 num_id → 按 num_id 定位（仅作兼容；不覆盖 external_id 列，该列属于外部日历 UID）
   * b) item.server_id 或 item.remote_id（明确的远端 num_id）→ 按 num_id 定位
   * c) item.num_id（明确远端 num_id）→ 按 num_id 定位
   * 绝不使用 Number(item.id) 猜测 num_id，也绝不使用裸 client_id 匹配覆盖（桌面 client_id 仅为本地自增 ID 字符串）。
   */
  async function findRowByExplicitRemoteId(tableId, item, { allowItemIdFallback = false } = {}) {
    if (!item || typeof item !== 'object') return null
    const candidates = []
    for (const raw of [item.server_id, item.remote_id, item.num_id]) {
      if (raw != null && raw !== '' && Number.isFinite(Number(raw)) && Number(raw) > 0) {
        candidates.push(Number(raw))
      }
    }
    // 显式 external_id 若为数字串且与 id 一致或明确传入，兼容按远端 num_id 定位（仅取显式字段，不用裸 item.id）
    if (item.external_id != null && item.external_id !== '' && Number.isFinite(Number(item.external_id)) && Number(item.external_id) > 0) {
      candidates.push(Number(item.external_id))
    }
    for (const numId of candidates) {
      const byNum = await db.listAllRows(tableId, [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [numId])])
      const hit = byNum.find((r) => r.deleted_at == null)
      if (hit) return hit
    }
    // updated 语义本身是更新已有行：桌面 sync.rs 对已同步记录会把远端 num_id 放入 item.id（来自本地 external_id），
    // 仅当不存在更明确远端 id 字段且 num_id 精确匹配到本用户行时才允许回退；created 绝不开启此回退。
    if (allowItemIdFallback && candidates.length === 0 && item.id != null && Number.isFinite(Number(item.id)) && Number(item.id) > 0) {
      const byNum = await db.listAllRows(tableId, [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [Number(item.id)])])
      const hit = byNum.find((r) => r.deleted_at == null)
      if (hit) return hit
    }
    return null
  }

  /** 将客户端 calendar_id（本地 ID 或服务端 num_id）映射为服务端日历 num_id；找不到映射时抛错而非兜底随机日历 */
  async function resolveServerCalendarId(rawCalId, sourceItem) {
    const cid = Number(rawCalId)
    if (!Number.isFinite(cid) || cid <= 0) {
      throw new Error(`无效的所属日历 ID: ${rawCalId}`)
    }
    const cals = await db.listAllRows('calendars', [Q.equal('user_num_id', [userNumId]), Q.isNull('deleted_at')])
    const active = cals.filter((c) => c.deleted_at == null)
    // 1. 优先按本批刚同步的 client_id（本地日历 ID）精确映射
    const byClient = active.find((c) => c.client_id != null && c.client_id === String(rawCalId))
    if (byClient) return byClient.num_id
    // 2. 其次按服务端 num_id 匹配（客户端 sync.rs 已通过 external_id 将 calendar_id 映射为服务端 num_id）
    const byNum = active.find((c) => Number(c.num_id) === cid)
    if (byNum) return byNum.num_id
    void sourceItem
    throw new Error(`找不到日历映射（calendar_id=${rawCalId}），请先同步所属日历`)
  }

  function validateItemFields(kind, item, isCreate) {
    if (!item || typeof item !== 'object') throw new Error('同步条目格式无效')
    if (kind === 'calendar') {
      if (isCreate || item.name !== undefined) {
        const name = String(item.name || '').trim()
        if (!name || name.length > 100) throw new Error('日历名称不能为空且不超过 100 字符')
      }
    } else {
      if (isCreate || item.title !== undefined) {
        const title = String(item.title || '').trim()
        if (!title || title.length > 500) throw new Error('标题不能为空且不超过 500 字符')
      }
    }
    if (kind === 'event') {
      for (const f of ['start_time', 'end_time']) {
        if (item[f] !== undefined && (typeof item[f] !== 'number' || !Number.isFinite(item[f]))) {
          throw new Error(`${f} 必须为有限数字`)
        }
      }
      if (isCreate && (!Number.isFinite(item.start_time) || !Number.isFinite(item.end_time))) {
        throw new Error('start_time 和 end_time 必须为有限数字')
      }
      const allDay = item.all_day !== undefined ? Boolean(item.all_day) : undefined
      void allDay
    } else if (kind === 'todo') {
      if (item.due_date !== undefined && item.due_date !== null && (typeof item.due_date !== 'number' || !Number.isFinite(item.due_date))) {
        throw new Error('due_date 必须为有限数字或 null')
      }
    }
  }

  function buildPatch(kind, item) {
    const patch = { updated_at: Date.now() }
    if (kind === 'calendar') {
      if (item.name != null) patch.name = String(item.name).trim().slice(0, 100)
      if (item.color != null) patch.color = String(item.color)
      if (item.visible != null) patch.visible = Boolean(item.visible)
      if (item.sync_enabled != null) patch.sync_enabled = Boolean(item.sync_enabled)
    } else if (kind === 'event') {
      if (item.title != null) patch.title = String(item.title).trim().slice(0, 500)
      if (item.description !== undefined) patch.description = item.description
      if (item.start_time !== undefined) patch.start_time = item.start_time
      if (item.end_time !== undefined) patch.end_time = item.end_time
      if (item.all_day != null) patch.all_day = Boolean(item.all_day)
      if (item.timezone != null) patch.timezone = String(item.timezone)
      if (item.color !== undefined) patch.color = item.color
      if (item.reminder !== undefined) patch.reminder = item.reminder != null ? toNumOrNull(item.reminder) : null
      if (item.location !== undefined) patch.location = item.location
      if (item.repeat_rule !== undefined) patch.repeat_rule = serializeRepeatRule(item.repeat_rule)
    } else if (kind === 'todo') {
      if (item.title != null) patch.title = String(item.title).trim().slice(0, 500)
      if (item.description !== undefined) patch.description = item.description
      if (item.due_date !== undefined) patch.due_date = item.due_date !== null ? toNumOrNull(item.due_date) : null
      if (item.completed != null) patch.completed = Boolean(item.completed)
      if (item.priority != null) patch.priority = normalizePriority(item.priority) || 'medium'
    }
    return patch
  }

  /** 创建行并处理 num_id 唯一索引并发冲突：409 时重新发号重试（最多 2 次） */
  async function createRowWithNumRetry(tableId, data, maxRetries = 2) {
    let currentData = { ...data }
    for (let i = 0; ; i++) {
      try {
        return await db.createRow(tableId, currentData, perms)
      } catch (e) {
        const is409 = e?.status === 409 || e?.code === 409
        if (!is409 || i >= maxRetries) throw e
        currentData = { ...currentData, num_id: await nextNumId(db, tableId, 'num_id') }
      }
    }
  }

  async function applyChanges(tableId, groupChanges, kind) {
    const ch = groupChanges || {}
    const updated = Array.isArray(ch.updated) ? ch.updated : []
    const created = Array.isArray(ch.created) ? ch.created : []
    const deleted = Array.isArray(ch.deleted) ? ch.deleted : []

    // 1. 更新：仅按明确远端 id（server_id / remote_id / num_id / external_id 数字值）定位；未匹配到记入 failed，不猜 id
    for (const item of updated) {
      try {
        validateItemFields(kind, item, false)
        const existing = await findRowByExplicitRemoteId(tableId, item, { allowItemIdFallback: true })
        if (!existing) {
          throw new Error('未找到对应远端记录（缺少有效 server_id/num_id），已拒绝猜测覆盖')
        }
        const patch = buildPatch(kind, item)
        if (item.calendar_id != null && (kind === 'event' || kind === 'todo')) {
          patch.calendar_num_id = await resolveServerCalendarId(item.calendar_id, item)
        }
        await db.updateRow(tableId, existing.$id, patch)
      } catch (e) {
        pushFailed(kind, item, e?.message || String(e))
      }
    }

    // 2. 创建：按明确远端 id 幂等复用已有行；否则新建并记录 client_id 供回传映射。绝不按裸 client_id 碰撞更新已有行。
    for (const item of created) {
      try {
        validateItemFields(kind, item, true)
        const existing = await findRowByExplicitRemoteId(tableId, item)
        const now = Date.now()
        const clientId = item.client_id != null && item.client_id !== '' ? String(item.client_id).slice(0, 64) : null
        if (existing) {
          const patch = { ...buildPatch(kind, item), deleted_at: null }
          if (kind === 'event' || kind === 'todo') {
            patch.calendar_num_id = await resolveServerCalendarId(item.calendar_id, item)
          }
          // 同设备重传场景才更新 client_id；若已有行已绑定其他来源的 client_id 则保持原值以免串改
          if (clientId && (!existing.client_id || existing.client_id === clientId)) patch.client_id = clientId
          await db.updateRow(tableId, existing.$id, patch)
          continue
        }
        if (kind === 'calendar') {
          await createRowWithNumRetry('calendars', {
            num_id: await nextNumId(db, 'calendars', 'num_id'),
            user_num_id: userNumId,
            name: String(item.name || '').trim().slice(0, 100),
            color: String(item.color || '#4A90D9'),
            type: String(item.type || 'online'),
            account_num_id: item.account_id != null ? Number(item.account_id) : null,
            visible: item.visible !== undefined ? Boolean(item.visible) : true,
            sync_enabled: item.sync_enabled !== undefined ? Boolean(item.sync_enabled) : false,
            client_id: clientId,
            created_at: now,
            updated_at: now,
          })
        } else if (kind === 'event') {
          const effectiveCalId = await resolveServerCalendarId(item.calendar_id, item)
          await createRowWithNumRetry('events', {
            num_id: await nextNumId(db, 'events', 'num_id'),
            user_num_id: userNumId,
            title: String(item.title || '').trim().slice(0, 500),
            description: item.description ?? null,
            start_time: item.start_time,
            end_time: item.end_time,
            all_day: Boolean(item.all_day),
            calendar_num_id: effectiveCalId,
            timezone: item.timezone || 'UTC',
            color: item.color ?? null,
            reminder: item.reminder != null ? toNumOrNull(item.reminder) : null,
            location: item.location ?? null,
            repeat_rule: serializeRepeatRule(item.repeat_rule),
            client_id: clientId,
            created_at: now,
            updated_at: now,
          })
        } else if (kind === 'todo') {
          const effectiveCalId = await resolveServerCalendarId(item.calendar_id, item)
          await createRowWithNumRetry('todos', {
            num_id: await nextNumId(db, 'todos', 'num_id'),
            user_num_id: userNumId,
            title: String(item.title || '').trim().slice(0, 500),
            description: item.description ?? null,
            due_date: item.due_date != null ? toNumOrNull(item.due_date) : null,
            completed: Boolean(item.completed),
            priority: normalizePriority(item.priority) || 'medium',
            calendar_num_id: effectiveCalId,
            client_id: clientId,
            created_at: now,
            updated_at: now,
          })
        }
      } catch (e) {
        pushFailed(kind, item, e?.message || String(e))
      }
    }

    // 3. 删除：deleted 数组按服务端 num_id 处理（桌面 sync.rs 对无远端 num_id 的本地删除不会放入 deleted）；
    // 若找不到对应记录视为已删除（幂等成功），写库失败则记入 failed。
    for (const delId of deleted) {
      try {
        const idVal = Number(delId)
        if (!Number.isFinite(idVal) || idVal <= 0) throw new Error(`无效的删除 ID: ${delId}`)
        const found = await db.listAllRows(tableId, [Q.equal('user_num_id', [userNumId]), Q.equal('num_id', [idVal])])
        for (const r of found) {
          if (r.deleted_at != null) continue
          await db.updateRow(tableId, r.$id, { deleted_at: serverTime, updated_at: serverTime })
          if (tableId === 'calendars') {
            for (const childTable of ['events', 'todos']) {
              const children = await db.listAllRows(childTable, [Q.equal('user_num_id', [userNumId]), Q.equal('calendar_num_id', [r.num_id])])
              for (const child of children) {
                if (child.deleted_at == null) {
                  await db.updateRow(childTable, child.$id, { deleted_at: serverTime, updated_at: serverTime })
                }
              }
            }
          }
        }
      } catch (e) {
        pushFailed(kind, { id: delId }, e?.message || String(e))
      }
    }
  }

  // 先日历后事件/待办，确保新日历已落库并可按 client_id 映射
  await applyChanges('calendars', changes.calendars, 'calendar')
  await applyChanges('events', changes.events, 'event')
  await applyChanges('todos', changes.todos, 'todo')

  // 查询服务端自 lastSyncAt 以来的增量变更（查询失败不吞错，向上抛出避免客户端误判同步成功）
  async function buildServerChanges(tableId, mapper, withClientId) {
    const rows = await db.listAllRows(tableId, [
      Q.equal('user_num_id', [userNumId]),
      Q.greaterThan('updated_at', lastSyncAt),
    ])
    const created = []
    const updated = []
    const deleted = []
    for (const r of rows) {
      if (r.deleted_at != null) {
        if (lastSyncAt > 0 && r.created_at <= lastSyncAt) deleted.push(r.num_id)
        continue
      }
      const mapped = { ...mapper(r) }
      if (withClientId && r.client_id != null) mapped.client_id = r.client_id
      if (r.created_at > lastSyncAt || lastSyncAt === 0) created.push(mapped)
      else updated.push(mapped)
    }
    return { created, updated, deleted }
  }

  const [cals, evs, tds] = await Promise.all([
    buildServerChanges('calendars', calendarDTO, true),
    buildServerChanges('events', (r) => ({ ...eventDTO(r), repeat_rule: serializeRepeatRule(r.repeat_rule) }), true),
    buildServerChanges('todos', todoDTO, true),
  ])

  return ok({
    server_changes: {
      calendars: cals,
      events: evs,
      todos: tds,
    },
    sync_token: crypto.randomUUID(),
    server_time: serverTime,
    failed,
    failed_count: failed.length,
  })
}

/** 解析 multipart/form-data 中的 file 字段 */
async function extractMultipartFile(ctx) {
  const { headers, req, body } = ctx
  const contentType = headers['content-type'] || headers['Content-Type'] || ''
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  if (!match) {
    // 兼容直接二进制 body 上传
    if (ctx.reqBinary) return { filename: 'avatar.png', contentType: contentType || 'image/png', buffer: ctx.reqBinary }
    return null
  }
  const boundary = match[1] || match[2]
  let rawBuf = ctx.reqBinary
  if (!rawBuf && typeof body === 'string') rawBuf = Buffer.from(body, 'binary')
  if (!rawBuf && ctx.rawBody) rawBuf = Buffer.isBuffer(ctx.rawBody) ? ctx.rawBody : Buffer.from(ctx.rawBody)
  if (!rawBuf || !Buffer.isBuffer(rawBuf)) {
    // 兜底：尝试从 bodyJson.file 或 base64 字段读取（部分 HTTP 转发场景）
    if (body && body.file_base64) {
      return {
        filename: body.file_name || 'avatar.png',
        contentType: body.file_type || 'image/png',
        buffer: Buffer.from(body.file_base64, 'base64'),
      }
    }
    return null
  }
  const boundaryBuf = Buffer.from(`--${boundary}`)
  const parts = []
  let start = rawBuf.indexOf(boundaryBuf)
  while (start !== -1) {
    const next = rawBuf.indexOf(boundaryBuf, start + boundaryBuf.length)
    if (next === -1) break
    parts.push(rawBuf.subarray(start + boundaryBuf.length, next))
    start = next
  }
  for (const part of parts) {
    const headerEnd = part.indexOf('\r\n\r\n')
    if (headerEnd === -1) continue
    const headerText = part.subarray(0, headerEnd).toString('utf8')
    if (/name="file"/i.test(headerText)) {
      const cd = headerText.match(/filename="([^"]*)"/i)
      const ct = headerText.match(/Content-Type:\s*([^\r\n]+)/i)
      let data = part.subarray(headerEnd + 4)
      if (data.length >= 2 && data[data.length - 2] === 13 && data[data.length - 1] === 10) {
        data = data.subarray(0, data.length - 2)
      }
      return {
        filename: cd ? cd[1] : 'avatar.png',
        contentType: ct ? ct[1].trim() : 'image/png',
        buffer: Buffer.from(data),
      }
    }
  }
  return null
}
