import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import OAuthCallbackView from '../views/OAuthCallbackView.vue'
import * as authService from '../services/auth'

const mockLoginWithTokens = vi.fn()
const mockFetchProfile = vi.fn().mockResolvedValue(undefined)

vi.mock('../services/auth', () => ({
  oauthExchange: vi.fn(),
}))

vi.mock('../stores/auth', () => ({
  useAuthStore: () => ({
    loginWithTokens: mockLoginWithTokens,
    fetchProfile: mockFetchProfile,
  }),
}))

function buildRouter(initialEntry: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/auth/callback', name: 'OAuthCallback', component: OAuthCallbackView },
      { path: '/console/profile', name: 'profile', component: { template: '<div />' } },
      { path: '/console/custom', name: 'custom', component: { template: '<div />' } },
      { path: '/login', name: 'login', component: { template: '<div />' } },
    ],
  })
  router.push(initialEntry)
  return router
}

describe('OAuthCallbackView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    mockFetchProfile.mockResolvedValue(undefined)
  })

  it('使用官方 userId + secret 兑换业务 Token 并跳转默认页', async () => {
    vi.mocked(authService.oauthExchange).mockResolvedValueOnce({
      user_id: 1,
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 7200,
    })
    const router = buildRouter('/auth/callback?userId=uid-1&secret=sec-1')
    await router.isReady()
    mount(OAuthCallbackView, { global: { plugins: [router] } })
    await flushPromises()

    expect(authService.oauthExchange).toHaveBeenCalledWith('uid-1', 'sec-1')
    expect(mockLoginWithTokens).toHaveBeenCalledWith(expect.objectContaining({ access_token: 'at' }))
    expect(router.currentRoute.value.path).toBe('/console/profile')
  })

  it('兼容 tokenId 回跳参数并优先使用已保存的安全 oauth_redirect', async () => {
    sessionStorage.setItem('oauth_redirect', '/console/custom')
    vi.mocked(authService.oauthExchange).mockResolvedValueOnce({
      user_id: 1,
      access_token: 'at2',
      refresh_token: 'rt2',
      expires_in: 7200,
    })
    const router = buildRouter('/auth/callback?tokenId=tok-1&secret=sec-2')
    await router.isReady()
    mount(OAuthCallbackView, { global: { plugins: [router] } })
    await flushPromises()

    expect(authService.oauthExchange).toHaveBeenCalledWith('tok-1', 'sec-2')
    expect(router.currentRoute.value.path).toBe('/console/custom')
  })

  it('缺少 secret 时不调用兑换并展示错误', async () => {
    const router = buildRouter('/auth/callback?userId=uid-only')
    await router.isReady()
    const wrapper = mount(OAuthCallbackView, { global: { plugins: [router] } })
    await flushPromises()

    expect(authService.oauthExchange).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('授权回调参数缺失')
  })
})
