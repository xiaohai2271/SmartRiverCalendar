import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// jsdom 未实现 matchMedia，补充 mock 供 useTheme 调用
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  })),
})

const mockAuthStore = {
  isAuthenticated: false,
  initialized: false,
  user: null as { id: number; email: string } | null,
  initialize: vi.fn().mockResolvedValue(undefined),
}

vi.mock('../stores/auth', () => ({
  useAuthStore: () => mockAuthStore,
}))

describe('router guards & 路由表', () => {
  beforeEach(() => {
    vi.resetModules()
    setActivePinia(createPinia())
    window.history.replaceState({}, '', '/')
    mockAuthStore.isAuthenticated = false
    mockAuthStore.initialized = false
    mockAuthStore.user = null
    mockAuthStore.initialize.mockReset()
    mockAuthStore.initialize.mockImplementation(async () => {
      mockAuthStore.initialized = true
    })
  })

  async function loadRouter() {
    const { default: router, isSafeInternalRedirect } = await import('../router')
    return { router, isSafeInternalRedirect }
  }

  it('未登录访问 / 应重定向到 login', async () => {
    const { router } = await loadRouter()
    await router.push('/')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('已登录访问 / 应重定向到 profile', async () => {
    mockAuthStore.isAuthenticated = true
    mockAuthStore.user = { id: 1, email: 'a@b.com' }
    const { router } = await loadRouter()
    await router.push('/')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('profile')
  })

  it('未认证访问 requiresAuth 路由应重定向到 login 并携带 redirect', async () => {
    const { router } = await loadRouter()
    await router.push('/console/profile')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/console/profile')
  })

  it('已认证访问 login 带合法 redirect 时应跳到 redirect', async () => {
    mockAuthStore.isAuthenticated = true
    mockAuthStore.user = { id: 1, email: 'a@b.com' }
    const { router } = await loadRouter()
    await router.push('/login?redirect=/console/security')
    await router.isReady()
    expect(router.currentRoute.value.path).toBe('/console/security')
  })

  it('已认证访问 login 带开放重定向参数时应拒绝并跳 profile', async () => {
    mockAuthStore.isAuthenticated = true
    mockAuthStore.user = { id: 1, email: 'a@b.com' }
    const { router } = await loadRouter()
    await router.push('/login?redirect=//evil.com')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('profile')
  })

  it('首次导航即使 isAuthenticated 为 true 但 user 为空时也应调用 initialize', async () => {
    mockAuthStore.isAuthenticated = true
    mockAuthStore.user = null
    const { router } = await loadRouter()
    await router.push('/console/profile')
    await router.isReady()
    expect(mockAuthStore.initialize).toHaveBeenCalled()
  })

  it('auth/callback 路由公开可访问，client-login 与 caldav 路由已移除', async () => {
    const { router } = await loadRouter()
    await router.push('/client-login?session_id=123')
    await router.isReady()
    expect(router.hasRoute('ClientLogin')).toBe(false)
    expect(router.currentRoute.value.name).not.toBe('ClientLogin')

    await router.push('/auth/callback?userId=u&secret=s')
    await router.isReady()
    expect(router.currentRoute.value.name).toBe('OAuthCallback')
    expect(router.hasRoute('caldav')).toBe(false)
  })

  it('isSafeInternalRedirect 校验站内路径', async () => {
    const { isSafeInternalRedirect } = await loadRouter()
    expect(isSafeInternalRedirect('/console/profile')).toBe(true)
    expect(isSafeInternalRedirect('//evil.com')).toBe(false)
    expect(isSafeInternalRedirect('https://evil.com')).toBe(false)
  })
})
