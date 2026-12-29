/**
 * API Function 核心库纯逻辑单元测试（不依赖网络）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

import { signJwt, verifyJwt, validatePasswordStrength, aesEncrypt, aesDecrypt, sha256Hex } from '../functions/api/src/lib/crypto.mjs'
import { compareVersions } from '../functions/api/src/routes/updater.mjs'
import { parseIcsEvents } from '../functions/api/src/routes/external.mjs'
import { createTarGzFromDir, parseTar } from '../scripts/lib/tarball.mjs'

const require = createRequire(import.meta.url)
require('node-appwrite') // 确认依赖存在

test('JWT 签发与校验：正确密钥通过、过期拒绝、篡改拒绝', () => {
  const secret = 'test-secret-key-at-least-32-characters-long'
  const token = signJwt({ sub: '123', uid: 'abc', type: 'access', jti: 'jti-1' }, secret, 3600)
  const decoded = verifyJwt(token, secret)
  assert.equal(decoded.sub, '123')
  assert.equal(decoded.uid, 'abc')

  const tampered = token.slice(0, -2) + 'AA'
  assert.equal(verifyJwt(tampered, secret), null)

  const wrongSecret = verifyJwt(token, 'wrong-secret')
  assert.equal(wrongSecret, null)

  const expired = signJwt({ sub: '123' }, secret, -10)
  assert.equal(verifyJwt(expired, secret)?.__expired, true)
})

test('RSA-OAEP-SHA256 加密解密互逆', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pubB64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const plain = '测试密码Aa1!@#'
  const pub = crypto.createPublicKey({ key: Buffer.from(pubB64, 'base64'), format: 'der', type: 'spki' })
  const cipher = crypto.publicEncrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(plain, 'utf8'))
  const decrypted = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, cipher).toString('utf8')
  assert.equal(decrypted, plain)
})

test('AES-256-GCM 加解密与篡改检测', () => {
  const key = '1234567890abcdef1234567890abcdef'
  const enc = aesEncrypt('外部邮箱密码示例', key)
  assert.equal(aesDecrypt(enc, key), '外部邮箱密码示例')
  const corrupted = Buffer.from(enc, 'base64')
  corrupted[14] ^= 0xff
  assert.throws(() => aesDecrypt(corrupted.toString('base64'), key))
})

test('密码强度校验边界：长度、字符类别与常见弱密码', () => {
  assert.equal(validatePasswordStrength('Short1!').ok, false)
  assert.equal(validatePasswordStrength('alllowercaseonly').ok, false)
  assert.equal(validatePasswordStrength('Password123').ok, false) // password123 在常见弱密码表中
  // 显式验证弱密码表
  assert.equal(validatePasswordStrength('password123').ok, false)
  assert.equal(validatePasswordStrength('StrongPass123!').ok, true)
})

test('版本比较 compareVersions', () => {
  assert.ok(compareVersions('0.2.2', '0.2.0') > 0)
  assert.ok(compareVersions('v1.0.0', '1.0.0') === 0)
  assert.ok(compareVersions('0.2.0', '0.2.2') < 0)
  assert.ok(compareVersions('1.0.0-beta', '1.0.0') === 0)
})

test('ICS 事件解析：处理折行、日期与 RRULE', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:uid-001@example.com',
    'SUMMARY:产品评审会',
    'DTSTART;TZID=Asia/Shanghai:20270101T093000',
    'DTEND;TZID=Asia/Shanghai:20270101T103000',
    'DESCRIPTION:讨论下一\\, 季度的路线',
    'LOCATION:3楼会议室',
    'RRULE:FREQ=WEEKLY;COUNT=5',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const events = parseIcsEvents(ics)
  assert.equal(events.length, 1)
  assert.equal(events[0].externalId, 'uid-001@example.com')
  assert.equal(events[0].title, '产品评审会')
  assert.equal(events[0].description, '讨论下一, 季度的路线')
  assert.equal(events[0].repeatRule, 'FREQ=WEEKLY;COUNT=5')
  // Asia/Shanghai 09:30 对应 UTC 01:30
  assert.equal(events[0].startTime, Date.UTC(2027, 0, 1, 1, 30, 0))
})

test('纯 Node tar.gz 打包与解包结构完整（中文文件名/内容）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'river-tar-'))
  try {
    fs.mkdirSync(path.join(tmp, 'src'))
    fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}')
    fs.writeFileSync(path.join(tmp, 'src', 'index.js'), 'console.log("中文内容 ok")\n')
    const archive = createTarGzFromDir(tmp)
    const entries = parseTar(zlib.gunzipSync(archive))
    assert.deepEqual(entries.map((e) => e.name).sort(), ['package.json', 'src/index.js'])
    const indexEntry = entries.find((e) => e.name === 'src/index.js')
    assert.equal(indexEntry.data.toString('utf8'), 'console.log("中文内容 ok")\n')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  assert.ok(sha256Hex('a').length === 64)
})
