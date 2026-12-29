/**
 * 加密、JWT 与 Token 工具（基于 Node 内置 crypto）
 */
import crypto from 'node:crypto'

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64url')
}

function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url')
}

/** 从 kv_store 持久化读取或创建密钥/字符串配置 */
export async function getOrCreateSecret(db, keyName, factory) {
  const rows = await db.listRows('kv_store', [
    { method: 'equal', attribute: 'kv_key', values: [keyName] },
    { method: 'limit', values: [1] },
  ]).catch((e) => { throw e })
  const found = (rows.rows || []).find((r) => r.kv_key === keyName)
  if (found) return found.kv_value
  const value = typeof factory === 'function' ? factory() : String(factory)
  try {
    await db.createRow('kv_store', { kv_key: keyName, kv_value: value, updated_at: Date.now() }, [], `kv_${keyName}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36))
    return value
  } catch (e) {
    if (e.status === 409) {
      const retry = await db.listRows('kv_store', [{ method: 'equal', attribute: 'kv_key', values: [keyName] }, { method: 'limit', values: [1] }])
      const r2 = (retry.rows || []).find((r) => r.kv_key === keyName)
      if (r2) return r2.kv_value
    }
    throw e
  }
}

export async function getJwtSecret(db, env) {
  if (env.JWT_SECRET && env.JWT_SECRET.length >= 32) return env.JWT_SECRET
  const secret = await getOrCreateSecret(db, 'jwt_secret', () => crypto.randomBytes(48).toString('hex'))
  return secret
}

/** RSA 密钥对：优先环境变量 RSA_PRIVATE_KEY（PKCS8 Base64），否则持久化到 kv_store */
export async function getRsaKeyPair(db, env) {
  if (env.RSA_PRIVATE_KEY) {
    const priv = Buffer.from(env.RSA_PRIVATE_KEY, 'base64')
    const privateKey = crypto.createPrivateKey({ key: priv, format: 'der', type: 'pkcs8' })
    const publicKey = crypto.createPublicKey(privateKey)
    const pubDer = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    return { privateKey, publicKeyBase64: pubDer }
  }
  const raw = await getOrCreateSecret(db, 'rsa_keypair_json', () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
    const privB64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    const pubB64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
    return JSON.stringify({ privB64, pubB64 })
  })
  const parsed = JSON.parse(raw)
  return {
    privateKey: crypto.createPrivateKey({ key: Buffer.from(parsed.privB64, 'base64'), format: 'der', type: 'pkcs8' }),
    publicKeyBase64: parsed.pubB64,
  }
}

/** 兼容明文或 RSA-OAEP-SHA256 Base64 密文的密码字段 */
export async function decryptPasswordIfNeeded(value, db, env) {
  if (!value) return ''
  if (typeof value !== 'string') return String(value)
  // RSA 2048 密文标准 Base64 长度为 344 且以 = 结尾，密文长度 256 字节
  const clean = value.trim()
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(clean) && clean.length >= 300 && clean.length % 4 === 0) {
    try {
      const { privateKey } = await getRsaKeyPair(db, env)
      const plain = crypto.privateDecrypt({
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      }, Buffer.from(clean, 'base64'))
      return plain.toString('utf8')
    } catch {
      // 解密失败时按明文处理（避免超长明文密码误判）
    }
  }
  return value
}

/** AES-256-GCM 加密外部日历账号密码，输出 Base64(12字节IV || 密文+tag) */
export function aesEncrypt(plain, keyHexOrStr) {
  const key = Buffer.from(keyHexOrStr || '0123456789abcdef0123456789abcdef', 'utf8').subarray(0, 32)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, encrypted, tag]).toString('base64')
}

export function aesDecrypt(b64, keyHexOrStr) {
  const key = Buffer.from(keyHexOrStr || '0123456789abcdef0123456789abcdef', 'utf8').subarray(0, 32)
  const buf = Buffer.from(b64, 'base64')
  const iv = buf.subarray(0, 12)
  const tag = buf.subarray(buf.length - 16)
  const data = buf.subarray(12, buf.length - 16)
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

/** 签发 HS256 JWT */
export function signJwt(payload, secret, expiresInSec = 7200) {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'HS256', typ: 'JWT' }
  const body = { iat: now, exp: now + expiresInSec, ...payload }
  const encodedHeader = base64UrlEncode(JSON.stringify(header))
  const encodedBody = base64UrlEncode(JSON.stringify(body))
  const sig = crypto.createHmac('sha256', secret).update(`${encodedHeader}.${encodedBody}`).digest('base64url')
  return `${encodedHeader}.${encodedBody}.${sig}`
}

export function verifyJwt(token, secret) {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [h, b, s] = parts
  const expected = crypto.createHmac('sha256', secret).update(`${h}.${b}`).digest('base64url')
  const a = Buffer.from(s)
  const e = Buffer.from(expected)
  if (a.length !== e.length || !crypto.timingSafeEqual(a, e)) return null
  try {
    const payload = JSON.parse(base64UrlDecode(b).toString('utf8'))
    if (payload.exp && Date.now() / 1000 >= payload.exp) return { __expired: true }
    return payload
  } catch {
    return null
  }
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex')
}

export function randomTokenBytes(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url')
}

/** 密码强度校验（与旧后端一致：8-100 位，4 类字符含至少 3 类，禁常见弱密码） */
export function validatePasswordStrength(password) {
  if (!password || password.length < 8 || password.length > 100) {
    return { ok: false, message: '密码长度必须在 8-100 之间' }
  }
  const weakList = ['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'abc12345', 'iloveyou', 'admin123', 'letmein1', 'welcome1', 'monkey123', 'sunshine1', 'princess1']
  if (weakList.includes(password.toLowerCase())) {
    return { ok: false, message: '密码复杂度不足，需包含大写字母、小写字母、数字、特殊字符中的至少三种，且不能为常见弱密码' }
  }
  let classes = 0
  if (/[A-Z]/.test(password)) classes++
  if (/[a-z]/.test(password)) classes++
  if (/[0-9]/.test(password)) classes++
  if (/[^A-Za-z0-9]/.test(password)) classes++
  if (classes < 3) {
    return { ok: false, message: '密码复杂度不足，需包含大写字母、小写字母、数字、特殊字符中的至少三种，且不能为常见弱密码' }
  }
  return { ok: true }
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase()
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}
