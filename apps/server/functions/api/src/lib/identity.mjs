/**
 * 用户身份、个人资料与 Token 管理（复用 Appwrite Users/Account 认证）
 */
import crypto from 'node:crypto'
import { AppwriteHttpClient } from './appwrite.mjs'
import { Q, nextNumId } from './idgen.mjs'
import { signJwt, verifyJwt, sha256Hex, randomTokenBytes, normalizeEmail, getJwtSecret } from './crypto.mjs'
import { ApiError, ERR } from './response.mjs'

const ACCESS_TTL = 7200
const REFRESH_TTL = 30 * 24 * 3600

export class IdentityService {
  constructor(adminClient, env) {
    this.db = adminClient
    this.env = env
    this.endpoint = env.APPWRITE_ENDPOINT || 'https://app.menghuan.life/v1'
    this.projectId = env.APPWRITE_PROJECT_ID
    this.jwtSecretPromise = null
  }

  async jwtSecret() {
    if (!this.jwtSecretPromise) this.jwtSecretPromise = getJwtSecret(this.db, this.env)
    return this.jwtSecretPromise
  }

  async findAppUserByEmail(email) {
    const normalized = normalizeEmail(email)
    const res = await this.db.call('GET', `/users?queries[]=${encodeURIComponent(JSON.stringify({ method: 'equal', attribute: 'email', values: [normalized] }))}&queries[]=${encodeURIComponent(JSON.stringify({ method: 'limit', values: [1] }))}`)
    const list = res.users || []
    return list.find((u) => normalizeEmail(u.email) === normalized) || null
  }

  async findOrCreateAppUserByEmail({ email, password, name }) {
    const normalized = normalizeEmail(email)
    const existing = await this.findAppUserByEmail(normalized)
    if (existing) return existing
    const userId = crypto.randomBytes(12).toString('hex')
    try {
      return await this.db.call('POST', '/users', {
        userId,
        email: normalized,
        password,
        name: name || normalized.split('@')[0],
      })
    } catch (e) {
      if (e.status === 409) {
        const again = await this.findAppUserByEmail(normalized)
        if (again) return again
      }
      throw e
    }
  }

  async getOrCreateProfile(appUser) {
    const existingRows = await this.db.listAllRows('profiles', [Q.equal('user_id', [appUser.$id])])
    const provider = this.deriveProvider(appUser)
    if (existingRows.length > 0) {
      const row = existingRows[0]
      // 同步用户名变更
      const currentDisplay = row.display_name || appUser.name || '用户'
      const display = appUser.name && appUser.name !== row.display_name && row.display_name === appUser.email?.split('@')[0] ? appUser.name : currentDisplay
      return { ...row, display_name: display, _appUser: appUser }
    }
    const now = Date.now()
    const numId = await nextNumId(this.db, 'profiles', 'num_id')
    const displayName = (appUser.name && appUser.name !== appUser.email) ? appUser.name : (appUser.email ? appUser.email.split('@')[0] : `用户${numId}`)
    const data = {
      user_id: appUser.$id,
      num_id: numId,
      display_name: displayName.slice(0, 100) || `用户${numId}`,
      provider: this.deriveProvider(appUser),
      initialized: true,
      created_at: now,
      updated_at: now,
    }
    const perms = [
      `read("user:${appUser.$id}")`,
      `update("user:${appUser.$id}")`,
      `delete("user:${appUser.$id}")`,
    ]
    const row = await this.db.createRow('profiles', data, perms)
    // 新用户初始化默认在线账户与默认日历（幂等）
    await this.ensureDefaultCalendar({ ...row, _appUser: appUser }).catch(() => undefined)
    return { ...row, _appUser: appUser, ...data }
  }

  deriveProvider(appUser) {
    const identities = appUser.identities || []
    for (const idt of identities) {
      const p = (idt.provider || '').toLowerCase()
      if (p.includes('github')) return 'github'
      if (p.includes('google')) return 'google'
    }
    // 有密码即视为本地密码登录用户
    const hasPwd = typeof appUser.password === 'boolean' ? appUser.password : Boolean(appUser.password)
    return hasPwd ? 'local' : 'local'
  }

  async ensureDefaultCalendar(profile) {
    const cals = await this.db.listAllRows('calendars', [
      Q.equal('user_num_id', [profile.num_id]),
      Q.isNull('deleted_at'),
    ]).catch(() => [])
    const active = cals.filter((c) => c.deleted_at == null)
    if (active.length > 0) return active[0]
    const now = Date.now()
    const perms = profile._appUser ? [
      `read("user:${profile._appUser.$id}")`,
      `update("user:${profile._appUser.$id}")`,
      `delete("user:${profile._appUser.$id}")`,
    ] : []
    const accNumId = await nextNumId(this.db, 'accounts', 'num_id')
    const email = profile._appUser?.email || `user${profile.num_id}@local`
    const acc = await this.db.createRow('accounts', {
      num_id: accNumId,
      user_num_id: profile.num_id,
      type: 'online',
      server_url: '',
      username: email,
      encrypted_password: '',
      display_name: '在线日历',
      enabled: true,
      created_at: now,
      updated_at: now,
    }, perms)
    const calNumId = await nextNumId(this.db, 'calendars', 'num_id')
    const cal = await this.db.createRow('calendars', {
      num_id: calNumId,
      user_num_id: profile.num_id,
      name: `${profile.display_name}的日历`.slice(0, 100),
      color: '#4A90D9',
      type: 'online',
      account_num_id: acc.num_id,
      visible: true,
      sync_enabled: true,
      created_at: now,
      updated_at: now,
    }, perms)
    return cal
  }

  /** 为 Appwrite 用户签发业务 access/refresh token（存储 refresh 哈希供撤销与续期） */
  async issueTokens(profile, appUserId) {
    const now = Math.floor(Date.now() / 1000)
    const jti = crypto.randomUUID()
    const access = signJwt({
      sub: String(profile.num_id),
      uid: appUserId,
      email: profile.email || '',
      role: 'USER',
      type: 'access',
      jti,
    }, await this.jwtSecret(), ACCESS_TTL)

    const refreshPlain = randomTokenBytes(40)
    const refreshRowId = crypto.randomBytes(12).toString('hex')
    const permissions = []
    await this.db.createRow('refresh_tokens', {
      token_hash: sha256Hex(refreshPlain),
      user_id: appUserId,
      user_num_id: profile.num_id,
      expires_at: (now + REFRESH_TTL) * 1000,
      created_at: now * 1000,
    }, permissions, refreshRowId)
    // 把行 $id 编码进 refresh token 方便直接定位更新，格式 "<rowId>.<secret>"
    const refreshToken = `${refreshRowId}.${refreshPlain}`
    void now
    return {
      user_id: profile.num_id,
      access_token: access,
      refresh_token: refreshToken,
      expires_in: ACCESS_TTL,
    }
  }

  /** 校验请求身份：支持自签 JWT（Bearer），也支持直接传 Appwrite Session Secret 作为 Bearer */
  async authenticate(headers) {
    const auth = headers.authorization || headers.Authorization || ''
    let token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (!token) {
      const cookies = this.parseCookies(headers.cookie || '')
      token = cookies.access_token || ''
    }
    if (!token) throw new ApiError(ERR.UNAUTHORIZED, '未登录或登录状态已失效', 401)

    const secret = await this.jwtSecret()
    const payload = verifyJwt(token, secret)
    if (payload && !payload.__expired && payload.type === 'access') {
      const profile = await this.getProfileByNumId(Number(payload.sub))
      if (!profile) throw new ApiError(ERR.USER_NOT_FOUND, '用户不存在', 401)
      return { profile, appUserId: profile.user_id, tokenJti: payload.jti, viaAppSession: false }
    }

    // 兼容直接传 Appwrite Session Secret（浏览器 OAuth 登录场景）
    const appClient = this.db.asSession(token)
    try {
      const appUser = await appClient.call('GET', '/account')
      if (!appUser?.$id) throw new Error('invalid session')
      const profile = await this.getOrCreateProfile(appUser)
      return { profile, appUserId: appUser.$id, appSessionSecret: token, viaAppSession: true }
    } catch (e) {
      if (payload?.__expired) throw new ApiError(ERR.TOKEN_EXPIRED, '登录状态已过期，请刷新令牌', 401)
      throw new ApiError(ERR.TOKEN_INVALID, '无效的访问令牌', 401)
    }
  }

  async getProfileByNumId(numId) {
    const rows = await this.db.listAllRows('profiles', [Q.equal('num_id', [numId])])
    return rows[0] || null
  }

  async getAppUser(appUserId) {
    return this.db.call('GET', `/users/${appUserId}`)
  }

  parseCookies(raw) {
    const out = {}
    for (const part of String(raw || '').split(';')) {
      const idx = part.indexOf('=')
      if (idx < 0) continue
      const k = part.slice(0, idx).trim()
      const v = part.slice(idx + 1).trim()
      out[k] = decodeURIComponent(v)
    }
    return out
  }

  toUserProfileDTO(profile) {
    const appUser = profile._appUser
    const provider = (profile.provider || 'local').toLowerCase()
    // Appwrite User.password 属性返回哈希字符串（无密码用户为 null/空字符串）
    const hasPassword = appUser ? (typeof appUser.password === 'boolean' ? appUser.password : Boolean(appUser.password && String(appUser.password).length > 0)) : true
    return {
      id: profile.num_id,
      email: appUser?.email || profile.email || '',
      email_verified: appUser ? Boolean(appUser.emailVerification) : true,
      display_name: profile.display_name,
      avatar_url: profile.avatar_url || null,
      provider,
      has_password: hasPassword,
    }
  }

  /** 验证 Appwrite 原生邮箱密码登录（直接调用 Appwrite Account API） */
  async verifyEmailPassword(email, password) {
    const anon = new AppwriteHttpClient({ endpoint: this.endpoint, projectId: this.projectId })
    const resp = await anon.raw('POST', '/account/sessions/email', { email: normalizeEmail(email), password })
    if (!resp.ok) {
      const errBody = await resp.json().catch(() => ({}))
      this.lastAuthError = `status=${resp.status} type=${errBody.type || ''} message=${errBody.message || ''}`
      const code = resp.status === 429 ? ERR.RATE_LIMITED : ERR.BAD_CREDENTIALS
      throw new ApiError(code, code === ERR.RATE_LIMITED ? '尝试次数过多，请稍后再试' : '邮箱或密码错误')
    }
    const setCookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : []
    const cookie = setCookies.find((c) => c.startsWith(`a_session_${this.projectId}=`))
    let sessionSecret = ''
    if (cookie) {
      sessionSecret = decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('='))
    }
    if (!sessionSecret) throw new ApiError(ERR.INTERNAL, '获取会话凭证失败', 500)
    const me = await this.db.asSession(sessionSecret).call('GET', '/account')
    return { sessionSecret, appUser: me }
  }
}
