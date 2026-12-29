import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { WebApiClient, ApiHttpError } from '../api-client'
import { WebAuthRepository } from '../auth.repo'

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

describe('WebApiClient 刷新与并发安全', () => {
  let client: WebApiClient
  let mockFetch: ReturnType<typeof vi.fn>

  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    client = new WebApiClient()
    client.setApiUrl('https://test-api.example.com/v1')
    client.clearTokens()
    mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('并发 3 个 401 只触发 1 次 /auth/refresh，全部请求成功重试', async () => {
    client.setTokens('old-access', 'valid-refresh')

    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse(200, {
          code: 0,
          data: { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 },
        })
      }
      const auth = (init.headers as Record<string, string>)['Authorization']
      if (auth === 'Bearer old-access') {
        return jsonResponse(401, { code: 40102, message: 'expired' })
      }
      return jsonResponse(200, { code: 0, data: { auth } })
    })

    const results = await Promise.all([
      client.get('/resource/a'),
      client.get('/resource/b'),
      client.get('/resource/c'),
    ])

    expect(results).toEqual([
      { code: 0, data: { auth: 'Bearer new-access' } },
      { code: 0, data: { auth: 'Bearer new-access' } },
      { code: 0, data: { auth: 'Bearer new-access' } },
    ])

    const refreshCalls = mockFetch.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'))
    expect(refreshCalls).toHaveLength(1)
    expect(client.getRefreshToken()).toBe('new-refresh')
    expect(sessionStorage.getItem('src_refresh_token')).toBe('new-refresh')
  })

  it('刷新失败时所有并发请求都 reject（不挂起），且后续可重新发起刷新', async () => {
    client.setTokens('old-access', 'bad-refresh')

    let refreshShouldSucceed = false
    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/refresh')) {
        if (!refreshShouldSucceed) {
          return jsonResponse(401, { code: 40103, message: 'invalid refresh token' })
        }
        return jsonResponse(200, {
          code: 0,
          data: { access_token: 'fresh-access', refresh_token: 'fresh-refresh' },
        })
      }
      const auth = (init.headers as Record<string, string>)['Authorization']
      if (auth !== 'Bearer fresh-access') {
        return jsonResponse(401, { code: 40102, message: 'expired' })
      }
      return jsonResponse(200, { code: 0, data: true })
    })

    const settled = await Promise.allSettled([
      client.get('/a'),
      client.get('/b'),
      client.get('/c'),
    ])
    expect(settled.every(r => r.status === 'rejected')).toBe(true)
    expect(mockFetch.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'))).toHaveLength(1)

    // 下一次请求仍应能正常触发新刷新（refreshPromise 未残留）
    refreshShouldSucceed = true
    await expect(client.get('/d')).resolves.toEqual({ code: 0, data: true })
  })

  it('401 时若请求携带 token 已不等于当前内存 token，直接重试不重复刷新', async () => {
    // 先置为 stale-access，请求发出后模拟并发刷新更新内存 token
    client.setTokens('stale-access', 'my-refresh')
    mockFetch
      .mockImplementationOnce(async (_url: string, init: RequestInit) => {
        expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer stale-access')
        client.setTokens('newer-access', 'my-refresh')
        return jsonResponse(401, { code: 40102 })
      })
      .mockImplementationOnce(async (_url: string, init: RequestInit) => {
        return jsonResponse(200, { code: 0, data: (init.headers as Record<string, string>)['Authorization'] })
      })

    const result = await client.get('/data')

    expect(result).toEqual({ code: 0, data: 'Bearer newer-access' })
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockFetch.mock.calls.some(([url]) => String(url).endsWith('/auth/refresh'))).toBe(false)
  })

  it('logout 期间在途刷新完成后不写回 token（不复活 sessionStorage）', async () => {
    client.setTokens('old-access', 'my-refresh')

    let resolveRefresh!: (value: Response) => void
    const refreshGate = new Promise<Response>((resolve) => { resolveRefresh = resolve })

    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/refresh')) {
        return refreshGate
      }
      if (url.endsWith('/user/profile')) {
        return jsonResponse(401, { code: 40102 })
      }
      if (url.endsWith('/auth/logout')) {
        return jsonResponse(200, { code: 0, data: null })
      }
      return jsonResponse(200, { code: 0 })
    })

    const pendingGet = client.get('/user/profile').catch(err => err)
    // 确保刷新已发起
    await vi.waitFor(() => {
      expect(mockFetch.mock.calls.some(([url]) => String(url).endsWith('/auth/refresh'))).toBe(true)
    })

    const authRepo = new WebAuthRepository(client)
    await authRepo.logout()
    expect(client.getAccessToken()).toBeNull()
    expect(sessionStorage.getItem('src_access_token')).toBeNull()

    // 登出完成后旧刷新才返回成功
    resolveRefresh(jsonResponse(200, {
      code: 0,
      data: { access_token: 'zombie-access', refresh_token: 'zombie-refresh' },
    }))

    const outcome = await pendingGet
    expect(outcome).toBeInstanceOf(Error)
    expect(client.getAccessToken()).toBeNull()
    expect(client.getRefreshToken()).toBeNull()
    expect(sessionStorage.getItem('src_access_token')).toBeNull()
    expect(sessionStorage.getItem('src_refresh_token')).toBeNull()
  })

  it('/auth/login、/auth/logout、/auth/refresh 返回 401 不触发自动刷新且不携带旧 Bearer', async () => {
    client.setTokens('old-access', 'my-refresh')
    mockFetch.mockResolvedValue(jsonResponse(401, { code: 40101, message: 'unauthorized' }))

    // login 返回业务壳交由上层判断，不触发 refresh
    await expect(client.post('/auth/login', { email: 'a@b.com' })).resolves.toMatchObject({ code: 40101 })
    const loginInit = mockFetch.mock.calls[0][1] as RequestInit
    expect((loginInit.headers as Record<string, string>)['Authorization']).toBeUndefined()

    const authRepo = new WebAuthRepository(client)
    // logout 401 不触发 refresh，finally 清理本地 token
    await authRepo.logout()
    expect(client.getAccessToken()).toBeNull()
    expect(mockFetch.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'))).toHaveLength(0)
  })

  it('WebAuthRepository.refreshToken() 走共享锁只调一次底层 /auth/refresh', async () => {
    client.setTokens('old-access', 'my-refresh')
    mockFetch.mockResolvedValue(jsonResponse(200, {
      code: 0,
      data: { access_token: 'refreshed-access', refresh_token: 'refreshed-refresh', expires_in: 3600 },
    }))

    const authRepo = new WebAuthRepository(client)
    const results = await Promise.all([
      authRepo.refreshToken(),
      authRepo.refreshToken(),
      client.refreshTokens(),
    ])

    expect(results).toEqual([true, true, true])
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(client.getAccessToken()).toBe('refreshed-access')
  })

  it('非 JSON 响应（如 502 HTML）抛出带状态信息的 ApiHttpError 而非裸 SyntaxError', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => { throw new SyntaxError('Unexpected token < in JSON') },
    } as unknown as Response)

    await expect(client.get('/calendars')).rejects.toBeInstanceOf(ApiHttpError)
    await expect(client.get('/calendars')).rejects.toThrow(/502/)
  })

  it('重试后仍返回 401 且无业务壳时抛出 401 错误，有业务壳则返回上层判断', async () => {
    client.setTokens('old-access', 'my-refresh')
    let refreshCount = 0
    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/refresh')) {
        refreshCount += 1
        return jsonResponse(200, {
          code: 0,
          data: { access_token: 'new-access', refresh_token: 'new-refresh' },
        })
      }
      return {
        ok: false,
        status: 401,
        json: async () => ({ error: 'unauthorized' }),
      } as unknown as Response
    })

    await expect(client.get('/secure')).rejects.toMatchObject({ status: 401 })
    expect(refreshCount).toBe(1)
  })

  it('登出请求体携带 refresh_token 快照', async () => {
    client.setTokens('a-token', 'r-token')
    mockFetch.mockResolvedValue(jsonResponse(200, { code: 0, data: null }))

    const authRepo = new WebAuthRepository(client)
    await authRepo.logout()

    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/auth/logout'),
      expect.objectContaining({ body: JSON.stringify({ refresh_token: 'r-token' }) })
    )
    expect(sessionStorage.getItem('src_refresh_token')).toBeNull()
  })
})
