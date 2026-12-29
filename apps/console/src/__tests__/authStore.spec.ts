import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useAuthStore } from '../stores/auth'

const mockProfile = {
  id: 1,
  email: 'test@example.com',
  email_verified: true,
  display_name: '测试用户',
  avatar_url: null,
  provider: 'local',
  has_password: true,
}

vi.mock('../services/auth', () => ({
  login: vi.fn().mockResolvedValue({
    user_id: 1,
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    expires_in: 7200,
  }),
  register: vi.fn().mockResolvedValue({
    user_id: 2,
    access_token: 'reg-access',
    refresh_token: 'reg-refresh',
    expires_in: 7200,
  }),
  logout: vi.fn().mockResolvedValue(undefined),
  sendEmailCode: vi.fn().mockResolvedValue(undefined),
  resetPassword: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../services/user', () => {
  const profile = {
    id: 1,
    email: 'test@example.com',
    email_verified: true,
    display_name: '测试用户',
    avatar_url: null,
    provider: 'local',
    has_password: true,
  }
  return {
    getProfile: vi.fn().mockResolvedValue(profile),
    updateProfile: vi.fn().mockImplementation((data: { display_name?: string }) =>
      Promise.resolve({ ...profile, display_name: data.display_name || profile.display_name })
    ),
    uploadAvatar: vi.fn().mockResolvedValue('https://example.com/avatar.png'),
    deleteAvatar: vi.fn().mockResolvedValue(undefined),
    updatePassword: vi.fn().mockResolvedValue(undefined),
    setPassword: vi.fn().mockResolvedValue(undefined),
  }
})

describe('auth store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setActivePinia(createPinia())
  })

  describe('isAuthenticated', () => {
    it('无 token 时应为 false', () => {
      const store = useAuthStore()
      expect(store.isAuthenticated).toBe(false)
    })

    it('初始化应从 localStorage 恢复 access_token 使 isAuthenticated 为 true', () => {
      localStorage.setItem('access_token', 'stored-token')
      localStorage.setItem('refresh_token', 'stored-refresh')
      const store = useAuthStore()
      expect(store.isAuthenticated).toBe(true)
      expect(store.accessToken).toBe('stored-token')
    })
  })

  describe('login / loginWithTokens', () => {
    it('登录成功应保存 token 到 ref 与 localStorage 并获取用户信息', async () => {
      const store = useAuthStore()
      await store.login('test@example.com', 'Plain123')

      expect(store.accessToken).toBe('access-token')
      expect(store.refreshToken).toBe('refresh-token')
      expect(localStorage.getItem('access_token')).toBe('access-token')
      expect(localStorage.getItem('refresh_token')).toBe('refresh-token')
      expect(store.user?.email).toBe('test@example.com')
    })

    it('loginWithTokens 应写入 token 与 localStorage', () => {
      const store = useAuthStore()
      store.loginWithTokens({ user_id: 5, access_token: 'oauth-a', refresh_token: 'oauth-r', expires_in: 3600 })
      expect(store.accessToken).toBe('oauth-a')
      expect(localStorage.getItem('refresh_token')).toBe('oauth-r')
    })
  })

  describe('register', () => {
    it('注册成功应设置 token 和用户信息', async () => {
      const store = useAuthStore()
      await store.register('new@example.com', '123456', 'NewPlain123', '新用户')
      expect(store.accessToken).toBe('reg-access')
      expect(store.user?.email).toBe('test@example.com')
    })
  })

  describe('logout', () => {
    it('登出应清除用户信息和 localStorage token', async () => {
      localStorage.setItem('access_token', 'token')
      localStorage.setItem('refresh_token', 'refresh')
      const store = useAuthStore()
      store.user = mockProfile

      await store.logout()

      expect(store.user).toBeNull()
      expect(store.accessToken).toBeNull()
      expect(store.refreshToken).toBeNull()
      expect(localStorage.getItem('access_token')).toBeNull()
      expect(localStorage.getItem('refresh_token')).toBeNull()
    })
  })

  describe('password', () => {
    it('setPassword 成功应清除 token', async () => {
      localStorage.setItem('access_token', 'token')
      localStorage.setItem('refresh_token', 'refresh')
      const store = useAuthStore()
      store.user = { ...mockProfile, has_password: false }

      await store.setPassword('NewPlain123')

      expect(store.accessToken).toBeNull()
      expect(store.user).toBeNull()
      expect(localStorage.getItem('access_token')).toBeNull()
    })

    it('changePassword 成功应清除 token', async () => {
      localStorage.setItem('access_token', 'token')
      const store = useAuthStore()
      store.user = mockProfile

      await store.changePassword('Old123', 'New456')

      expect(store.accessToken).toBeNull()
      expect(store.user).toBeNull()
      expect(localStorage.getItem('access_token')).toBeNull()
    })
  })

  describe('initialize', () => {
    it('有 token 无用户时应获取 profile', async () => {
      localStorage.setItem('access_token', 'token')
      const store = useAuthStore()

      await store.initialize()
      expect(store.user?.email).toBe('test@example.com')
      expect(store.isAuthenticated).toBe(true)
    })

    it('获取 profile 失败应清除 token', async () => {
      const { getProfile } = await import('../services/user')
      vi.mocked(getProfile).mockRejectedValueOnce(new Error('Unauthorized'))

      localStorage.setItem('access_token', 'bad-token')
      const store = useAuthStore()

      await store.initialize()
      expect(store.accessToken).toBeNull()
      expect(store.user).toBeNull()
      expect(localStorage.getItem('access_token')).toBeNull()
    })
  })
})
