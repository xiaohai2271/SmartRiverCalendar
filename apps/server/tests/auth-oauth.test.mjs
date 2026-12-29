/**
 * OAuth 路由收敛测试：/auth/oauth-exchange 契约与已移除的 /auth/client/session 路由
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { handleAuthRoute } from '../functions/api/src/routes/auth.mjs'
import { AppwriteHttpClient } from '../functions/api/src/lib/appwrite.mjs'
import { ERR } from '../functions/api/src/lib/response.mjs'

test('旧 /auth/client/session 系列路由已移除：handleAuthRoute 返回 null（不再命中任何路由）', async () => {
  const ctx = { body: { provider: 'github', code_challenge: 'a'.repeat(64) }, query: {}, headers: {}, db: {}, identity: {}, env: {} }
  for (const [method, path] of [
    ['POST', '/auth/client/session'],
    ['GET', '/auth/client/session/some-id'],
    ['POST', '/auth/client/session/some-id/bind'],
    ['POST', '/auth/client/session/some-id/confirm'],
    ['POST', '/auth/client/session/some-id/fail'],
  ]) {
    const out = await handleAuthRoute(ctx, path, method)
    assert.equal(out, null, `${method} ${path} 不应再被处理`)
  }
})

test('POST /auth/oauth-exchange：保持 { tokenId, secret } 请求 Appwrite 与业务 Token 契约，不泄露 X-Appwrite-Session-Secret 响应头', async () => {
  const origRaw = AppwriteHttpClient.prototype.raw
  const rawCalls = []
  AppwriteHttpClient.prototype.raw = async function (method, path, body) {
    rawCalls.push({ method, path, body })
    return {
      ok: true,
      status: 201,
      headers: {
        getSetCookie: () => [`a_session_proj_test=${encodeURIComponent('appwrite-session-secret')}; Path=/; HttpOnly`],
      },
      json: async () => ({}),
    }
  }

  const asSessionSecrets = []
  const db = {
    asSession(secret) {
      asSessionSecrets.push(secret)
      return {
        async call(method, path) {
          assert.equal(method, 'GET')
          assert.equal(path, '/account')
          return { $id: 'appuser_1', email: 'oauth@example.com' }
        },
      }
    },
  }
  const tokens = { user_id: 1001, access_token: 'biz-access', refresh_token: 'biz-refresh', expires_in: 7200 }
  const identity = {
    async getOrCreateProfile(appUser) {
      assert.equal(appUser.$id, 'appuser_1')
      return { $id: 'prof_1', num_id: 1001 }
    },
    async ensureDefaultCalendar() {},
    async issueTokens(profile, userId) {
      assert.equal(profile.email, 'oauth@example.com')
      assert.equal(userId, 'appuser_1')
      return tokens
    },
  }

  try {
    for (const body of [
      { user_id: 'tok_snake', secret: 'sec_1' },
      { userId: 'tok_camel', secret: 'sec_2' },
      { tokenId: 'tok_direct', secret: 'sec_3' },
    ]) {
      const expectedId = body.user_id || body.userId || body.tokenId
      const out = await handleAuthRoute(
        { db, identity, env: { APPWRITE_ENDPOINT: 'https://app.example.com/v1', APPWRITE_PROJECT_ID: 'proj_test' }, body, query: {}, headers: {} },
        '/auth/oauth-exchange',
        'POST'
      )
      assert.equal(out.statusCode, 200)
      assert.deepEqual(JSON.parse(out.body), { code: 0, message: 'success', data: tokens })
      assert.equal(out.headers?.['X-Appwrite-Session-Secret'], undefined)
      assert.equal(out.headers?.['x-appwrite-session-secret'], undefined)
      const last = rawCalls.at(-1)
      assert.deepEqual(last, { method: 'POST', path: '/account/sessions/token', body: { tokenId: expectedId, secret: body.secret } })
    }
    assert.deepEqual(asSessionSecrets, ['appwrite-session-secret', 'appwrite-session-secret', 'appwrite-session-secret'])
  } finally {
    AppwriteHttpClient.prototype.raw = origRaw
  }
})

test('POST /auth/oauth-exchange：缺少参数返回 40001，Appwrite 拒绝时返回 40108', async () => {
  const env = { APPWRITE_ENDPOINT: 'https://app.example.com/v1', APPWRITE_PROJECT_ID: 'proj_test' }
  await assert.rejects(
    () => handleAuthRoute({ body: { user_id: 'only-id' }, query: {}, headers: {}, env }, '/auth/oauth-exchange', 'POST'),
    (e) => e.code === ERR.INVALID_PARAM
  )

  const origRaw = AppwriteHttpClient.prototype.raw
  AppwriteHttpClient.prototype.raw = async () => ({
    ok: false,
    status: 401,
    headers: { getSetCookie: () => [] },
    json: async () => ({ message: 'Invalid token' }),
  })
  try {
    await assert.rejects(
      () => handleAuthRoute({ body: { user_id: 'u', secret: 'bad' }, query: {}, headers: {}, env }, '/auth/oauth-exchange', 'POST'),
      (e) => e.code === ERR.OAUTH_FAILED && e.message.includes('Invalid token')
    )
  } finally {
    AppwriteHttpClient.prototype.raw = origRaw
  }
})
