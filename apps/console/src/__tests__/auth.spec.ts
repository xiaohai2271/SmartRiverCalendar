import { describe, it, expect, vi, beforeEach } from 'vitest'
import apiClient from '../services/api'
import * as authService from '../services/auth'
import { ApiError } from '../types'

vi.mock('../services/api', () => {
  const mockClient = {
    post: vi.fn(),
    get: vi.fn(),
  }
  return {
    default: mockClient,
    saveTokens: vi.fn((access: string, refresh: string) => {
      localStorage.setItem('access_token', access)
      localStorage.setItem('refresh_token', refresh)
    }),
    clearTokens: vi.fn(() => {
      localStorage.removeItem('access_token')
      localStorage.removeItem('refresh_token')
    }),
    getStoredRefreshToken: vi.fn(() => localStorage.getItem('refresh_token')),
  }
})

describe('auth service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  describe('login', () => {
    it('登录成功应使用明文密码请求并存储 token', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: { user_id: 1, access_token: 'access-123', refresh_token: 'refresh-456', expires_in: 7200 },
        },
      })

      const result = await authService.login({ email: 'test@example.com', password: 'Plain123' })

      expect(apiClient.post).toHaveBeenCalledWith('/auth/login', {
        email: 'test@example.com',
        password: 'Plain123',
      })
      expect(result.access_token).toBe('access-123')
      expect(localStorage.getItem('access_token')).toBe('access-123')
      expect(localStorage.getItem('refresh_token')).toBe('refresh-456')
    })

    it('业务错误 code !== 0 应抛出带 response 的 ApiError', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({
        data: { code: 40105, message: '密码错误', data: null },
      })

      try {
        await authService.login({ email: 'test@example.com', password: 'wrong' })
        expect.fail('应抛出 ApiError')
      } catch (err) {
        expect(err).toBeInstanceOf(ApiError)
        expect((err as ApiError).code).toBe(40105)
        expect((err as ApiError).response.data.code).toBe(40105)
        expect((err as ApiError).response.data.message).toBe('密码错误')
      }
    })

    it('登录返回 null data 应抛出错误', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({
        data: { code: 0, message: 'success', data: null },
      })
      await expect(authService.login({ email: 'test@example.com', password: 'Test123' }))
        .rejects.toThrow()
    })
  })

  describe('register', () => {
    it('注册成功应传明文密码和验证码并保存 token', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: { user_id: 2, access_token: 'access-reg', refresh_token: 'refresh-reg', expires_in: 7200 },
        },
      })

      const result = await authService.register({
        email: 'new@example.com',
        password: 'PlainNew123',
        display_name: '新用户',
        email_code: '123456',
      })

      expect(apiClient.post).toHaveBeenCalledWith('/auth/register', {
        email: 'new@example.com',
        password: 'PlainNew123',
        display_name: '新用户',
        email_code: '123456',
      })
      expect(result.user_id).toBe(2)
      expect(localStorage.getItem('access_token')).toBe('access-reg')
    })
  })

  describe('oauthExchange', () => {
    it('应使用 user_id 和 secret 调用 /auth/oauth-exchange 且不在本地直接存 token', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: { user_id: 3, access_token: 'oauth-access', refresh_token: 'oauth-refresh', expires_in: 7200 },
        },
      })

      const result = await authService.oauthExchange('appwrite-user-id', 'appwrite-secret')

      expect(apiClient.post).toHaveBeenCalledWith('/auth/oauth-exchange', {
        user_id: 'appwrite-user-id',
        secret: 'appwrite-secret',
      })
      expect(result.access_token).toBe('oauth-access')
      // oauthExchange 只返回 token，由调用方（如 OAuthCallbackView 通过 authStore）决定保存
      expect(localStorage.getItem('access_token')).toBeNull()
    })
  })

  describe('resetPassword & sendEmailCode', () => {
    it('发送验证码应传 purpose', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: null } })
      await authService.sendEmailCode({ email: 'a@b.com', purpose: 'register' })
      expect(apiClient.post).toHaveBeenCalledWith('/auth/email/send-code', { email: 'a@b.com', purpose: 'register' })
    })

    it('重置密码应传明文新密码', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: null } })
      await authService.resetPassword({ email: 'a@b.com', email_code: '123456', new_password: 'NewPlain1' })
      expect(apiClient.post).toHaveBeenCalledWith('/auth/reset-password', {
        email: 'a@b.com',
        email_code: '123456',
        new_password: 'NewPlain1',
      })
    })
  })

  describe('refreshToken', () => {
    it('刷新成功应携带 refresh_token 并更新存储', async () => {
      vi.mocked(apiClient.post).mockResolvedValueOnce({
        data: {
          code: 0,
          message: 'success',
          data: { user_id: 1, access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 7200 },
        },
      })

      const result = await authService.refreshToken('old-refresh')
      expect(apiClient.post).toHaveBeenCalledWith('/auth/refresh', { refresh_token: 'old-refresh' })
      expect(result.access_token).toBe('new-access')
      expect(localStorage.getItem('access_token')).toBe('new-access')
    })
  })

  describe('logout', () => {
    it('登出成功应清除本地 token', async () => {
      localStorage.setItem('access_token', 'a')
      localStorage.setItem('refresh_token', 'r')
      vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: null } })

      await authService.logout()

      expect(apiClient.post).toHaveBeenCalledWith('/auth/logout', { refresh_token: 'r' })
      expect(localStorage.getItem('access_token')).toBeNull()
      expect(localStorage.getItem('refresh_token')).toBeNull()
    })

    it('登出接口失败也应清除本地 token', async () => {
      localStorage.setItem('access_token', 'a')
      vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('Network error'))

      await authService.logout()
      expect(localStorage.getItem('access_token')).toBeNull()
    })
  })

  describe('已移除的桌面中转接口', () => {
    it('不再导出 bindClientSession / confirmClientSession / failClientSession', () => {
      expect('bindClientSession' in authService).toBe(false)
      expect('confirmClientSession' in authService).toBe(false)
      expect('failClientSession' in authService).toBe(false)
    })
  })
})
