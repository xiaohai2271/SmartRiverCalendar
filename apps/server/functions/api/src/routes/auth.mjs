/**
 * 认证、OAuth 会话兑换、邮箱验证码路由
 */
import crypto from 'node:crypto'
import { AppwriteHttpClient } from '../lib/appwrite.mjs'
import {
  decryptPasswordIfNeeded, validatePasswordStrength, normalizeEmail, isValidEmail,
  sha256Hex, getRsaKeyPair, verifyJwt, randomTokenBytes,
} from '../lib/crypto.mjs'
import { ApiError, ERR, ok } from '../lib/response.mjs'
import { Q, nextNumId } from '../lib/idgen.mjs'
import { sendSmtpMail } from '../lib/smtp.mjs'

const SESSION_COOKIE_SECURE = true

export function authCookies(data, env) {
  const secure = env.COOKIE_SECURE !== 'false' && SESSION_COOKIE_SECURE
  const domain = env.COOKIE_DOMAIN ? `; Domain=${env.COOKIE_DOMAIN}` : ''
  const refreshFlags = `Path=/; Max-Age=2592000; HttpOnly; SameSite=None${secure ? '; Secure' : ''}${domain}`
  // Appwrite res.send 的 headers 是普通对象，不支持多个同名 Set-Cookie。
  // 客户端（Web/Console/桌面）统一以响应体 token + Authorization Bearer 为主认证方式，
  // Cookie 仅保留单个 refresh_token（Path=/ 与登出清除属性完全一致），避免误导性的半截 access_token Cookie。
  return [
    `refresh_token=${encodeURIComponent(data.refresh_token)}; ${refreshFlags}`,
  ]
}

/** 返回认证响应附加头（仅一个一致的 refresh_token Cookie） */
export function buildAuthSetCookieHeaders(data, env) {
  void env
  void data
  // 不写入 Cookie：统一走响应体 token + Bearer 认证，避免跨域第三方 Cookie 策略与单 Set-Cookie 截断带来的歧义
  return {}
}

export function clearAuthCookies(env) {
  const secure = env.COOKIE_SECURE !== 'false' && SESSION_COOKIE_SECURE
  const domain = env.COOKIE_DOMAIN ? `; Domain=${env.COOKIE_DOMAIN}` : ''
  return [
    `refresh_token=; Path=/; Max-Age=0; HttpOnly; SameSite=None${secure ? '; Secure' : ''}${domain}`,
  ]
}

// 进程内刷新互斥：同一实例并发提交同一 refresh_token 时共享同一个刷新 Promise
const inflightRefreshes = new Map()
const REFRESH_REPLAY_TTL_MS = 60 * 1000

function refreshReplayKey(refreshToken) {
  return `rt_replay_${sha256Hex(refreshToken)}`
}

async function readRefreshReplay(db, refreshToken) {
  const key = refreshReplayKey(refreshToken)
  const res = await db.listRows('kv_store', [
    Q.equal('kv_key', [key]),
    Q.limit(1),
  ]).catch(() => ({ rows: [] }))
  const row = (res.rows || []).find((r) => r.kv_key === key)
  if (!row) return null
  try {
    const parsed = JSON.parse(row.kv_value)
    if (parsed?.expires_at > Date.now() && parsed.tokens?.access_token && parsed.tokens?.refresh_token) {
      // 安全校验：回放前确认缓存中的新 refresh token 对应行仍存活（未被登出/改密撤销）
      const newRt = String(parsed.tokens.refresh_token)
      const dot = newRt.indexOf('.')
      if (dot > 0) {
        const newRowId = newRt.slice(0, dot)
        const liveRow = await db.getRow('refresh_tokens', newRowId).catch(() => null)
        if (!liveRow || liveRow.expires_at <= Date.now()) return null
      }
      return parsed.tokens
    }
  } catch { /* 损坏缓存忽略 */ }
  // 过期缓存顺手清理，避免明文新 token 残留
  await db.deleteRow('kv_store', row.$id).catch(() => undefined)
  return null
}

async function saveRefreshReplay(db, refreshToken, tokens) {
  const key = refreshReplayKey(refreshToken)
  const now = Date.now()
  const payload = JSON.stringify({ tokens, expires_at: now + REFRESH_REPLAY_TTL_MS })
  const existing = await db.listRows('kv_store', [Q.equal('kv_key', [key]), Q.limit(1)]).catch(() => ({ rows: [] }))
  const row = (existing.rows || []).find((r) => r.kv_key === key)
  if (row) {
    await db.updateRow('kv_store', row.$id, { kv_value: payload, updated_at: now }).catch(() => undefined)
  } else {
    await db.createRow('kv_store', { kv_key: key, kv_value: payload, updated_at: now }, []).catch(async () => {
      const again = await db.listRows('kv_store', [Q.equal('kv_key', [key]), Q.limit(1)]).catch(() => ({ rows: [] }))
      const r2 = (again.rows || []).find((r) => r.kv_key === key)
      if (r2) await db.updateRow('kv_store', r2.$id, { kv_value: payload, updated_at: now }).catch(() => undefined)
    })
  }
}

/** 执行带 60 秒幂等回放窗口的 refresh token 轮换 */
async function rotateRefreshToken(ctx, refresh) {
  const { db, identity } = ctx
  // 1. 若已有 60 秒内的轮换结果缓存（并发请求或客户端重试），直接幂等返回同一份新 token
  const cached = await readRefreshReplay(db, refresh)
  if (cached) return cached

  const dot = refresh.indexOf('.')
  if (dot <= 0) {
    // 非自签 refresh：当作 Appwrite Session Secret 验证
    try {
      const appUser = await db.asSession(refresh).call('GET', '/account')
      const profile = await identity.getOrCreateProfile(appUser)
      return await identity.issueTokens({ ...profile, email: appUser.email }, appUser.$id)
    } catch {
      throw new ApiError(ERR.TOKEN_INVALID, '刷新令牌无效', 401)
    }
  }

  const rowId = refresh.slice(0, dot)
  const rawSecret = refresh.slice(dot + 1)
  const row = await db.getRow('refresh_tokens', rowId).catch((e) => (e?.status === 404 ? null : Promise.reject(e)))
  if (!row) {
    // 原行可能刚被并发请求删除：短暂重试读取幂等回放缓存
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 80 * (i + 1)))
      const replay = await readRefreshReplay(db, refresh)
      if (replay) return replay
    }
    throw new ApiError(ERR.TOKEN_INVALID, '刷新令牌无效或已过期', 401)
  }
  if (row.token_hash !== sha256Hex(rawSecret) || row.expires_at <= Date.now()) {
    throw new ApiError(ERR.TOKEN_INVALID, '刷新令牌无效或已过期', 401)
  }

  // 2. 原子轮换占位：先删除旧行（只有删除成功者拥有签发新 token 的权利；404 说明已被并发实例轮换）
  let deleted = false
  try {
    deleted = await db.deleteRow('refresh_tokens', row.$id)
  } catch (e) {
    if (e?.status !== 404) throw e
  }
  if (!deleted) {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 80 * (i + 1)))
      const replay = await readRefreshReplay(db, refresh)
      if (replay) return replay
    }
    throw new ApiError(ERR.TOKEN_INVALID, '刷新令牌已被轮换', 401)
  }

  const profile = await identity.getProfileByNumId(row.user_num_id)
  if (!profile) throw new ApiError(ERR.USER_NOT_FOUND, '用户不存在', 401)
  const appUser = await identity.getAppUser(row.user_id).catch(() => null)
  const tokens = await identity.issueTokens({ ...profile, email: appUser?.email || '' }, row.user_id)
  await saveRefreshReplay(db, refresh, tokens)
  return tokens
}

export async function handleAuthRoute(ctx, route, method) {
  const { body, query, headers, identity, env, db } = ctx

  // 1. RSA 公钥（兼容仍走 RSA 的桌面客户端）
  if (route === '/auth/public-key' && method === 'GET') {
    const { publicKeyBase64 } = await getRsaKeyPair(db, env)
    return ok({ public_key: publicKeyBase64 })
  }

  // 2. 邮箱密码登录（复用 Appwrite Account 密码验证）
  if (route === '/auth/login' && method === 'POST') {
    const email = normalizeEmail(body.email)
    if (!isValidEmail(email)) throw new ApiError(ERR.INVALID_EMAIL, '邮箱格式无效')
    const password = await decryptPasswordIfNeeded(body.password, db, env)
    if (!password) throw new ApiError(ERR.MISSING_FIELD, '请输入密码')
    try {
      const { appUser } = await identity.verifyEmailPassword(email, password)
      const profile = await identity.getOrCreateProfile(appUser)
      await identity.ensureDefaultCalendar(profile)
      const tokens = await identity.issueTokens({ ...profile, email: appUser.email }, appUser.$id)
      return ok(tokens, buildAuthSetCookieHeaders(tokens, env))
    } catch (e) {
      if (e instanceof ApiError) throw e
      if (e.code === 429 || e.status === 429) throw new ApiError(ERR.RATE_LIMITED, '尝试过于频繁，请稍后再试')
      ctx.log(`登录异常 detail: ${identity.lastAuthError || ''} err=${e.message}`)
      throw new ApiError(ERR.BAD_CREDENTIALS, '邮箱或密码错误')
    }
  }

  // 3. 邮箱验证码（发送）
  if (route === '/auth/email/send-code' && method === 'POST') {
    const email = normalizeEmail(body.email)
    const purpose = body.purpose
    if (!isValidEmail(email)) throw new ApiError(ERR.INVALID_EMAIL, '邮箱格式无效')
    if (!['register', 'reset_password'].includes(purpose)) throw new ApiError(ERR.INVALID_PARAM, '验证码用途无效')
    if (purpose === 'register') {
      const existing = await identity.findAppUserByEmail(email)
      if (existing) throw new ApiError(ERR.EMAIL_EXISTS, '该邮箱已注册')
    }
    // 60 秒发送间隔与每日上限
    const now = Date.now()
    const existingCodes = await db.listAllRows('verification_codes', [Q.equal('email', [email]), Q.equal('purpose', [purpose])])
    const existingRow = existingCodes[0]
    if (existingRow && now - existingRow.created_at < 60000) {
      throw new ApiError(ERR.EMAIL_CODE_FREQUENT, '发送过于频繁，请 60 秒后重试')
    }
    const dayStart = new Date().setUTCHours(0, 0, 0, 0)
    if (existingRow && (existingRow.window_start || 0) === dayStart && (existingRow.send_count || 0) >= 10) {
      throw new ApiError(ERR.EMAIL_CODE_DAILY_LIMIT, '今日验证码发送次数已达上限')
    }
    let code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
    while (/^(\d)\1{5}$/.test(code) || code === '123456' || code === '654321') {
      code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
    }
    const data = {
      email,
      purpose,
      code_hash: sha256Hex(`${purpose}:${email}:${code}`),
      attempts: 0,
      send_count: existingRow && (existingRow.window_start || 0) === dayStart ? (existingRow.send_count || 0) + 1 : 1,
      window_start: dayStart,
      expires_at: now + 300000,
      created_at: now,
    }
    if (existingRow) {
      await db.updateRow('verification_codes', existingRow.$id, data)
    } else {
      await db.createRow('verification_codes', data, [])
    }

    // 发信：优先自定义 SMTP，其次尝试 Appwrite 原生邮件能力
    let sent = false
    if (env.SMTP_HOST) {
      const subject = `【小河日历】${purpose === 'register' ? '注册账号' : '重置密码'}验证码`
      sent = await sendSmtpMail({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT || 465),
        secure: env.SMTP_SECURE !== 'false',
        user: env.SMTP_USERNAME || '',
        pass: env.SMTP_PASSWORD || '',
        from: env.EMAIL_FROM || env.SMTP_USERNAME || 'noreply@menghuan.life',
        to: email,
        subject,
        text: `您的验证码是：${code}，5 分钟内有效。若非本人操作，请忽略此邮件。\n\n小河日历团队`,
      }).catch((e) => {
        ctx.log(`SMTP 发送失败: ${e.message}`)
        return false
      })
    }
    const requireCode = env.REQUIRE_EMAIL_CODE === 'true'
    const respData = sent ? { sent: true } : { sent: false, ...(requireCode ? {} : { dev_code: code }) }
    return ok(respData)
  }

  // 内部：校验并消费邮箱验证码
  async function verifyEmailCode(email, purpose, code) {
    const rows = await db.listAllRows('verification_codes', [Q.equal('email', [email]), Q.equal('purpose', [purpose])])
    const row = rows[0]
    if (!row || row.expires_at < Date.now() || (row.attempts || 0) >= 5) {
      throw new ApiError(ERR.EMAIL_CODE_INVALID, '验证码无效或已过期')
    }
    const hash = sha256Hex(`${purpose}:${email}:${String(code || '')}`)
    if (hash !== row.code_hash) {
      const nextAttempts = (row.attempts || 0) + 1
      await db.updateRow('verification_codes', row.$id, { attempts: nextAttempts })
      throw new ApiError(nextAttempts >= 5 ? ERR.EMAIL_CODE_INVALID : ERR.EMAIL_CODE_MISMATCH, nextAttempts >= 5 ? '验证码无效或已过期' : '验证码错误')
    }
    await db.deleteRow('verification_codes', row.$id)
  }

  // 4. 注册（复用 Appwrite Users API 创建用户，密码哈希由 Appwrite 托管）
  if (route === '/auth/register' && method === 'POST') {
    const email = normalizeEmail(body.email)
    if (!isValidEmail(email)) throw new ApiError(ERR.INVALID_EMAIL, '邮箱格式无效')
    const displayName = String(body.display_name || '').trim()
    if (!displayName || displayName.length > 100) throw new ApiError(ERR.INVALID_PARAM, '显示名称长度需在 1-100 字符之间')
    const password = await decryptPasswordIfNeeded(body.password, db, env)
    const strength = validatePasswordStrength(password)
    if (!strength.ok) throw new ApiError(ERR.INVALID_PARAM, strength.message)

    const requireCode = env.REQUIRE_EMAIL_CODE === 'true'
    if (requireCode || body.email_code) {
      if (body.email_code && String(body.email_code).length === 6) {
        await verifyEmailCode(email, 'register', body.email_code)
      } else if (requireCode) {
        throw new ApiError(ERR.EMAIL_CODE_INVALID, '请填写 6 位邮箱验证码')
      }
    }

    let appUser = await identity.findAppUserByEmail(email)
    if (appUser) {
      const hasPwd = typeof appUser.password === 'boolean' ? appUser.password : Boolean(appUser.password && String(appUser.password).length > 0)
      if (hasPwd) throw new ApiError(ERR.EMAIL_EXISTS, '该邮箱已注册，请直接登录')
      // 无密码 OAuth 账号补充密码与资料
      appUser = await db.call('PATCH', `/users/${appUser.$id}/password`, { password })
      appUser = await db.call('PATCH', `/users/${appUser.$id}/name`, { name: displayName })
    } else {
      appUser = await identity.findOrCreateAppUserByEmail({ email, password, name: displayName })
    }
    // 邮箱已验证（本地验证码已校验 / 宽松模式默认可用）
    await db.call('PATCH', `/users/${appUser.$id}/verification`, { emailVerification: true }).catch(() => undefined)

    const profile = await identity.getOrCreateProfile(appUser)
    await db.updateRow('profiles', profile.$id, { display_name: displayName, provider: 'local', updated_at: Date.now() }).catch(() => undefined)
    await identity.ensureDefaultCalendar({ ...profile, display_name: displayName, _appUser: appUser })

    const tokens = await identity.issueTokens({ ...profile, display_name: displayName, email }, appUser.$id)
    return ok(tokens, buildAuthSetCookieHeaders(tokens, env))
  }

  // 5. 刷新 Token（轮换 refresh token）
  if (route === '/auth/refresh' && method === 'POST') {
    const cookies = identity.parseCookies(headers.cookie || '')
    let refresh = body?.refresh_token || cookies.refresh_token || ''
    if (!refresh) {
      // 兼容传入 Appwrite session secret 的场景：校验后重签 JWT
      const auth = (headers.authorization || headers.Authorization || '').replace(/^Bearer\s+/i, '')
      if (auth) refresh = auth
    }
    if (!refresh) throw new ApiError(ERR.TOKEN_INVALID, '缺少 refresh token', 401)

    // 同实例并发互斥 + 跨实例 60 秒幂等回放缓存
    let inflight = inflightRefreshes.get(refresh)
    if (!inflight) {
      inflight = rotateRefreshToken(ctx, refresh).finally(() => {
        inflightRefreshes.delete(refresh)
      })
      inflightRefreshes.set(refresh, inflight)
    }
    const tokens = await inflight
    return ok(tokens, buildAuthSetCookieHeaders(tokens, env))
  }

  // 6. 登出：撤销该 refresh token 及对应 Appwrite Session
  if (route === '/auth/logout' && method === 'POST') {
    const cookies = identity.parseCookies(headers.cookie || '')
    const refresh = body?.refresh_token || cookies.refresh_token || ''
    // 若 body 传了 Bearer token 且未传 refresh_token，不支持从 access JWT 反推 refresh 明文（仅存哈希），故以 body/Cookie 为准
    const dot = refresh.indexOf('.')
    if (dot > 0) {
      await db.deleteRow('refresh_tokens', refresh.slice(0, dot)).catch(() => undefined)
      // 同步清除该 refresh 的幂等回放缓存，防止登出后 60 秒内重放取回新 token
      const replayKey = refreshReplayKey(refresh)
      const replayRows = await db.listRows('kv_store', [Q.equal('kv_key', [replayKey]), Q.limit(1)]).catch(() => ({ rows: [] }))
      for (const r of replayRows.rows || []) {
        if (r.kv_key === replayKey) await db.deleteRow('kv_store', r.$id).catch(() => undefined)
      }
    }
    try {
      const ctxAuth = await identity.authenticate(headers)
      if (ctxAuth.viaAppSession) {
        await db.asSession(ctxAuth.appSessionSecret).call('DELETE', '/account/sessions/current').catch(() => undefined)
      }
    } catch { /* 登出幂等 */ }
    return ok(null, { 'Set-Cookie': clearAuthCookies(env)[0] })
  }

  // 7. 重置密码（支持 Appwrite 原生 Recovery userId/secret 或自建 6 位验证码）
  if (route === '/auth/reset-password' && method === 'POST') {
    const email = normalizeEmail(body.email)
    if (!isValidEmail(email)) throw new ApiError(ERR.INVALID_EMAIL, '邮箱格式无效')
    const newPassword = await decryptPasswordIfNeeded(body.new_password, db, env)
    const strength = validatePasswordStrength(newPassword)
    if (!strength.ok) throw new ApiError(ERR.INVALID_PARAM, strength.message)

    const codeStr = String(body.email_code || '')
    if (/^\d{6}$/.test(codeStr)) {
      await verifyEmailCode(email, 'reset_password', codeStr)
    } else if (body.user_id && codeStr) {
      // Appwrite Recovery secret 模式
      await db.asSession('').call('PUT', '/account/recovery', {
        userId: body.user_id,
        secret: codeStr,
        password: newPassword,
      }).catch((e) => { throw new ApiError(ERR.EMAIL_CODE_INVALID, `重置失败: ${e.message}`) })
    } else {
      throw new ApiError(ERR.EMAIL_CODE_INVALID, '请提供有效的重置验证码')
    }

    const appUser = await identity.findAppUserByEmail(email)
    if (!appUser) throw new ApiError(ERR.EMAIL_CODE_INVALID, '账号不存在或验证码无效')
    await db.call('PATCH', `/users/${appUser.$id}/password`, { password: newPassword })
    await db.call('DELETE', `/users/${appUser.$id}/sessions`).catch(() => undefined)
    return ok(null, { 'Set-Cookie': clearAuthCookies(env)[0] })
  }

  // 8. 验证 Appwrite 会话 Secret（网页端/OAuth 登录后换发自签 JWT 对）
  if (route === '/auth/session' && method === 'POST') {
    const sessionSecret = body.session_secret || body.sessionSecret
    if (!sessionSecret) throw new ApiError(ERR.TOKEN_INVALID, '缺少 session_secret')
    try {
      const appUser = await db.asSession(sessionSecret).call('GET', '/account')
      const profile = await identity.getOrCreateProfile(appUser)
      await identity.ensureDefaultCalendar(profile)
      const tokens = await identity.issueTokens({ ...profile, email: appUser.email }, appUser.$id)
      return ok(tokens)
    } catch (e) {
      throw new ApiError(ERR.TOKEN_INVALID, 'Appwrite 会话无效: ' + (e.message || ''))
    }
  }

  // 9. Appwrite OAuth 回跳兑换（body: { user_id | userId, secret }）：网页与桌面端共用，内部创建 Appwrite 会话后签发业务 Token 对
  if (route === '/auth/oauth-exchange' && method === 'POST') {
    const userId = body.user_id || body.userId || body.tokenId
    const secret = body.secret
    if (!userId || !secret) throw new ApiError(ERR.INVALID_PARAM, '缺少 user_id 或 secret')
    const anon = new AppwriteHttpClient({ endpoint: env.APPWRITE_ENDPOINT, projectId: env.APPWRITE_PROJECT_ID })
    const resp = await anon.raw('POST', '/account/sessions/token', { tokenId: userId, secret })
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}))
      throw new ApiError(ERR.OAUTH_FAILED, `OAuth 会话创建失败: ${errJson.message || resp.status}`)
    }
    const setCookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : []
    const cookie = setCookies.find((c) => c.startsWith(`a_session_${env.APPWRITE_PROJECT_ID}=`))
    let sessionSecret = cookie ? decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('=')) : ''
    if (!sessionSecret) {
      // 降级：从 body 获取
      const j = await resp.json().catch(() => ({}))
      sessionSecret = j.secret || ''
    }
    if (!sessionSecret) throw new ApiError(ERR.OAUTH_FAILED, '未获取到 OAuth 会话凭证')
    const appUser = await db.asSession(sessionSecret).call('GET', '/account')
    const profile = await identity.getOrCreateProfile(appUser)
    await identity.ensureDefaultCalendar(profile)
    const tokens = await identity.issueTokens({ ...profile, email: appUser.email }, appUser.$id)
    // 只返回业务 Token JSON，不通过响应头外泄 Appwrite session secret
    return ok(tokens)
  }

  // 10. 获取 OAuth2 授权跳转 URL（复用 Appwrite 原生 OAuth）
  const oauthUrlMatch = route.match(/^\/auth\/oauth\/([a-zA-Z]+)\/authorize-url$/)
  if (oauthUrlMatch && method === 'GET') {
    const provider = oauthUrlMatch[1].toLowerCase()
    const successUrl = query.success || body.success || (env.CONSOLE_URL ? `${env.CONSOLE_URL}/auth/callback` : '')
    const failureUrl = query.failure || (env.CONSOLE_URL ? `${env.CONSOLE_URL}/auth/callback?error=oauth_failed` : '')
    const state = query.state || ''
    // Appwrite OAuth 跳转 URL：GET /account/sessions/oauth2/{provider}?project=...&success=...&failure=...
    const params = new URLSearchParams({
      project: env.APPWRITE_PROJECT_ID,
      ...(successUrl ? { success: successUrl } : {}),
      ...(failureUrl ? { failure: failureUrl } : {}),
    })
    const url = `${env.APPWRITE_ENDPOINT}/account/sessions/oauth2/${provider}?${params.toString()}`
    void state
    return ok(url)
  }

  // 11. 旧版 OAuth 路径兼容（/auth/oauth/:provider/callback 或 /auth/github）
  if ((/^\/auth\/oauth\/[a-zA-Z]+\/callback$/.test(route) || route === '/auth/github') && method === 'POST') {
    throw new ApiError(ERR.OAUTH_FAILED, '请使用 Appwrite 原生 OAuth 跳转登录（前端已自动集成）')
  }

  return null
}
