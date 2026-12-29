import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { InternalAxiosRequestConfig } from 'axios'

/* eslint-disable @typescript-eslint/no-explicit-any */
let mockRequestHandlers: Array<{ fulfilled: any; rejected: any }> = []
let mockResponseHandlers: Array<{ fulfilled: any; rejected: any }> = []

const axiosMock: any = {
  post: vi.fn(),
  create: vi.fn(() => {
    mockRequestHandlers = []
    mockResponseHandlers = []
    const mockFn: any = vi.fn()
    mockFn.interceptors = {
      request: {
        use: vi.fn((fulfilled: any, rejected: any) => {
          mockRequestHandlers.push({ fulfilled, rejected })
        }),
        handlers: mockRequestHandlers,
      },
      response: {
        use: vi.fn((fulfilled: any, rejected: any) => {
          mockResponseHandlers.push({ fulfilled, rejected })
        }),
        handlers: mockResponseHandlers,
      },
    }
    return mockFn
  }),
}

vi.mock('axios', () => ({
  __esModule: true,
  default: axiosMock,
  ...axiosMock,
}))

describe('api 模块', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.resetModules()
    window.history.replaceState({}, '', '/login')
  })

  it('请求拦截器应从 localStorage 读取 token 并注入 Authorization header', async () => {
    localStorage.setItem('access_token', 'my-access-token')
    const { default: apiClient } = await import('../services/api')

    const config = { headers: {} as Record<string, string> }
    const result = mockRequestHandlers[0].fulfilled(config)

    expect(result.headers.Authorization).toBe('Bearer my-access-token')
    expect(apiClient).toBeDefined()
  })

  it('无 token 时不注入 Authorization header', async () => {
    await import('../services/api')
    const config = { headers: {} as Record<string, string> }
    const result = mockRequestHandlers[0].fulfilled(config)
    expect(result.headers.Authorization).toBeUndefined()
  })

  it('FormData 请求应删除写死的 Content-Type', async () => {
    await import('../services/api')
    const formData = new FormData()
    formData.append('file', new Blob(['x']), 'a.png')
    const config = { headers: { 'Content-Type': 'application/json' }, data: formData }
    const result = mockRequestHandlers[0].fulfilled(config)
    expect(result.headers['Content-Type']).toBeUndefined()
  })

  it('401 且响应体带业务 code 时应抛出带 response 兼容的 ApiError', async () => {
    await import('../services/api')
    const error = {
      message: 'Request failed',
      response: { status: 200, data: { code: 40020, message: '验证码已过期' } },
      config: { headers: {}, url: '/auth/register' },
    }
    await expect(mockResponseHandlers[0].rejected(error)).rejects.toMatchObject({
      code: 40020,
      response: { data: { code: 40020, message: '验证码已过期' } },
    })
  })

  it('40102 错误应触发刷新并重试原请求', async () => {
    localStorage.setItem('access_token', 'old-token')
    localStorage.setItem('refresh_token', 'valid-refresh-token')

    axiosMock.post.mockResolvedValueOnce({
      data: { code: 0, data: { access_token: 'new-access-token', refresh_token: 'new-refresh-token', expires_in: 3600 } },
    })

    const apiModule = await import('../services/api')
    const retryMock = apiModule.default as unknown as ReturnType<typeof vi.fn>
    retryMock.mockResolvedValueOnce({ status: 200, data: { ok: true } })

    const error = {
      response: { status: 401, data: { code: 40102, message: 'token expired' } },
      config: { headers: {}, url: '/user/profile' } as unknown as InternalAxiosRequestConfig,
    }

    await expect(mockResponseHandlers[0].rejected(error)).resolves.toEqual({ status: 200, data: { ok: true } })

    expect(axiosMock.post).toHaveBeenCalledWith(
      expect.stringContaining('/auth/refresh'),
      { refresh_token: 'valid-refresh-token' },
      expect.anything(),
    )
    expect(localStorage.getItem('access_token')).toBe('new-access-token')
    expect(localStorage.getItem('refresh_token')).toBe('new-refresh-token')
  })

  it('token 刷新失败应清除认证状态并跳转登录', async () => {
    localStorage.setItem('access_token', 'bad-token')
    localStorage.setItem('refresh_token', 'invalid-refresh-token')
    axiosMock.post.mockRejectedValueOnce(new Error('Refresh failed'))

    await import('../services/api')
    const error = {
      response: { status: 401, data: { code: 40103, message: 'expired' } },
      config: { headers: {}, url: '/user/profile' },
    }

    await expect(mockResponseHandlers[0].rejected(error)).rejects.toThrow('Refresh failed')
    expect(localStorage.getItem('access_token')).toBeNull()
    expect(localStorage.getItem('refresh_token')).toBeNull()
  })

  it('并发 3 个 401 只触发 1 次 /auth/refresh，且全部重试成功', async () => {
    localStorage.setItem('access_token', 'old-token')
    localStorage.setItem('refresh_token', 'valid-refresh')

    axiosMock.post.mockResolvedValueOnce({
      data: { code: 0, data: { access_token: 'new-token', refresh_token: 'new-refresh', expires_in: 3600 } },
    })

    const apiModule = await import('../services/api')
    const retryMock = apiModule.default as unknown as ReturnType<typeof vi.fn>
    retryMock.mockResolvedValue({ status: 200, data: { ok: true } })

    const makeError = () => ({
      response: { status: 401, data: { code: 40102, message: 'expired' } },
      config: { headers: { Authorization: 'Bearer old-token' }, url: '/user/profile' },
    })

    const results = await Promise.all([
      mockResponseHandlers[0].rejected(makeError()),
      mockResponseHandlers[0].rejected(makeError()),
      mockResponseHandlers[0].rejected(makeError()),
    ])

    expect(results).toHaveLength(3)
    expect(axiosMock.post).toHaveBeenCalledTimes(1)
    expect(retryMock).toHaveBeenCalledTimes(3)
    expect(localStorage.getItem('refresh_token')).toBe('new-refresh')
  })

  it('refresh 失败时并发请求全部 reject 不挂起，且不留存 refreshPromise', async () => {
    localStorage.setItem('access_token', 'old-token')
    localStorage.setItem('refresh_token', 'bad-refresh')

    axiosMock.post.mockRejectedValueOnce(new Error('Refresh failed'))

    await import('../services/api')
    const makeError = () => ({
      response: { status: 401, data: { code: 40102, message: 'expired' } },
      config: { headers: { Authorization: 'Bearer old-token' }, url: '/user/profile' },
    })

    const results = await Promise.allSettled([
      mockResponseHandlers[0].rejected(makeError()),
      mockResponseHandlers[0].rejected(makeError()),
      mockResponseHandlers[0].rejected(makeError()),
    ])

    expect(results.every(r => r.status === 'rejected')).toBe(true)
    expect(axiosMock.post).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('access_token')).toBeNull()
  })

  it('/auth/refresh 返回 401 不进入自动刷新分支（不重复请求 refresh）', async () => {
    localStorage.setItem('access_token', 'old-token')
    localStorage.setItem('refresh_token', 'bad-refresh')

    await import('../services/api')
    const error = {
      message: 'Unauthorized',
      response: { status: 401, data: { code: 40102, message: 'refresh expired' } },
      config: { headers: {}, url: '/auth/refresh' },
    }

    await expect(mockResponseHandlers[0].rejected(error)).rejects.toMatchObject({ code: 40102 })
    expect(axiosMock.post).not.toHaveBeenCalled()
  })

  it('logout 清理 token 后，在途刷新结果不回写 localStorage', async () => {
    localStorage.setItem('access_token', 'old-token')
    localStorage.setItem('refresh_token', 'my-refresh')

    let resolveRefresh!: (value: unknown) => void
    axiosMock.post.mockImplementationOnce(() => new Promise(resolve => { resolveRefresh = resolve }))

    const apiModule = await import('../services/api')
    const error = {
      response: { status: 401, data: { code: 40102, message: 'expired' } },
      config: { headers: { Authorization: 'Bearer old-token' }, url: '/user/profile' },
    }

    const pending = mockResponseHandlers[0].rejected(error).catch((err: unknown) => err)
    await vi.waitFor(() => expect(axiosMock.post).toHaveBeenCalledTimes(1))

    // 模拟登出清理本地 token（epoch 递增）
    apiModule.clearTokens()

    resolveRefresh({
      data: { code: 0, data: { access_token: 'zombie-token', refresh_token: 'zombie-refresh' } },
    })

    const outcome = await pending
    expect(outcome).toBeInstanceOf(Error)
    expect(localStorage.getItem('access_token')).toBeNull()
    expect(localStorage.getItem('refresh_token')).toBeNull()
  })
})
