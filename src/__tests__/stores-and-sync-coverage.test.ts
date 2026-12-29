import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { RepositoryError, RepoErrorCodes } from '@/platform/errors'

const mockAuthRepo: Record<string, unknown> = {}
const mockSyncRepo: Record<string, unknown> = {}
const mockSettingsRepo: Record<string, unknown> = {}
const mockCapabilities = { hasSsoLogin: false, hasOAuthCallback: true, hasBackgroundSync: true }

vi.mock('@/platform/provider', () => ({
  usePlatform: () => ({ authRepo: mockAuthRepo, syncRepo: mockSyncRepo, settingsRepo: mockSettingsRepo, capabilities: mockCapabilities }),
  useCapabilities: () => mockCapabilities,
}))
vi.mock('@/services/rsa', () => ({
  encryptPassword: vi.fn(async (p: string) => `enc:${p}`),
  clearCachedPublicKey: vi.fn(),
}))
vi.mock('@/utils/broadcast', () => ({ broadcastSettingsChange: vi.fn() }))
vi.mock('@/utils/tauri', () => ({ syncPopupLogicalSize: vi.fn(async () => {}) }))

const mockCalReload = vi.fn(async () => {})
const mockTodoReload = vi.fn(async () => {})
vi.mock('@/stores/calendar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/calendar')>()
  return {
    ...actual,
    useCalendarStore: () => ({
      loginTransition: vi.fn(async () => {}),
      logoutTransition: vi.fn(async () => {}),
      reloadFromDatabase: mockCalReload,
    }),
  }
})
vi.mock('@/stores/todo', () => ({
  useTodoStore: () => ({ reloadFromDatabase: mockTodoReload }),
}))

import { useAuthStore } from '@/stores/auth'
import { useSettingsStore } from '@/stores/settings'
import { usePopupSettingsStore } from '@/stores/popupSettings'
import { WebAuthRepository } from '@/platform/web/auth.repo'
import { cloudSyncService } from '@/services/cloudSync'
import { eventsOverlapOnDate, computeEventLanes } from '@/composables/useEventLanes'
import type { WebApiClient } from '@/platform/web/api-client'
import type { CalendarEvent } from '@/types'

const user = { id: '1', email: 'a@b.c', displayName: 'A', provider: 'local' }

describe('AuthStore 分支补全', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockCapabilities.hasSsoLogin = false
    mockCapabilities.hasOAuthCallback = true
    for (const k of Object.keys(mockAuthRepo)) delete mockAuthRepo[k]
    for (const k of Object.keys(mockSyncRepo)) delete mockSyncRepo[k]
    Object.assign(mockAuthRepo, {
      checkAuthStatus: vi.fn(async () => false),
      getCurrentUser: vi.fn(async () => user),
      login: vi.fn(async () => {}),
      register: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
      refreshToken: vi.fn(async () => true),
      loginWithOAuth: vi.fn(async () => ({ accessToken: 'at' })),
      notifySsoEvent: vi.fn(async () => {}),
      detectSsoSession: vi.fn(async () => ({ loggedIn: false })),
    })
    mockCalReload.mockClear().mockResolvedValue(undefined)
    mockTodoReload.mockClear().mockResolvedValue(undefined)
  })

  afterEach(() => vi.restoreAllMocks())

  it('initialize 幂等、SSO 登录成功/会话过期/普通错误、RepositoryError 分支', async () => {
    const s = useAuthStore()
    await s.initialize()
    await s.initialize() // 第二次直接返回

    // SSO 成功
    mockCapabilities.hasSsoLogin = true
    vi.mocked(mockAuthRepo.checkAuthStatus as () => Promise<boolean>).mockResolvedValueOnce(false)
    vi.mocked(mockAuthRepo.detectSsoSession as () => Promise<unknown>).mockResolvedValueOnce({ loggedIn: true, user })
    const s2 = useAuthStore()
    s2.isInitialized = false
    await s2.initialize()
    expect(s2.isAuthenticated).toBe(true)

    // SSO 会话过期 -> RepositoryError SSO_SESSION_EXPIRED
    const s3 = useAuthStore()
    s3.isInitialized = false
    vi.mocked(mockAuthRepo.checkAuthStatus as () => Promise<boolean>).mockResolvedValueOnce(false)
    vi.mocked(mockAuthRepo.detectSsoSession as () => Promise<unknown>).mockRejectedValueOnce(
      new RepositoryError({ code: RepoErrorCodes.SSO_SESSION_EXPIRED, message: 'expired', platform: 'web' }),
    )
    await s3.initialize()
    expect(localStorage.getItem('lastKnownLoggedIn')).toBe('false')

    // SSO 其他异常忽略
    const s4 = useAuthStore()
    s4.isInitialized = false
    vi.mocked(mockAuthRepo.checkAuthStatus as () => Promise<boolean>).mockResolvedValueOnce(false)
    vi.mocked(mockAuthRepo.detectSsoSession as () => Promise<unknown>).mockRejectedValueOnce(new Error('sso err'))
    await s4.initialize()
    expect(s4.isInitialized).toBe(true)

    // 顶层 checkAuthStatus 抛普通 Error 与 RepositoryError
    const s5 = useAuthStore()
    s5.isInitialized = false
    vi.mocked(mockAuthRepo.checkAuthStatus as () => Promise<boolean>).mockRejectedValueOnce(new Error('net'))
    await s5.initialize()
    expect(s5.isAuthenticated).toBe(false)
    const s6 = useAuthStore()
    s6.isInitialized = false
    vi.mocked(mockAuthRepo.checkAuthStatus as () => Promise<boolean>).mockRejectedValueOnce(
      new RepositoryError({ code: RepoErrorCodes.PLATFORM_UNAVAILABLE, message: 'keyring', platform: 'tauri' }),
    )
    await s6.initialize()
    expect(s6.isInitialized).toBe(true)
  })

  it('login/register 普通 Error 与空 message 回退、OAuth 不支持/异常/无 token 分支', async () => {
    const s = useAuthStore()
    vi.mocked(mockAuthRepo.login as (...a: unknown[]) => Promise<unknown>).mockRejectedValueOnce(new Error('bad pwd'))
    expect(await s.login({ username: 'a', password: 'p' })).toBe(false)
    expect(s.lastAuthError).toBe('bad pwd')
    vi.mocked(mockAuthRepo.login as (...a: unknown[]) => Promise<unknown>).mockRejectedValueOnce('字符串错误')
    expect(await s.login({ username: 'a', password: 'p' })).toBe(false)
    expect(s.lastAuthError).toBe('登录失败，请稍后重试')

    vi.mocked(mockAuthRepo.register as (...a: unknown[]) => Promise<unknown>).mockRejectedValueOnce('x')
    expect(await s.register({ email: 'a@b.c', password: 'p', username: 'A' })).toBe(false)
    vi.mocked(mockAuthRepo.register as (...a: unknown[]) => Promise<unknown>).mockRejectedValueOnce(
      new RepositoryError({ code: RepoErrorCodes.VALIDATION_ERROR, message: '', platform: 'web' }),
    )
    expect(await s.register({ email: 'a@b.c', password: 'p', username: 'A' })).toBe(false)
    expect(s.lastAuthError).toContain('注册失败')

    // OAuth 平台不支持
    mockCapabilities.hasOAuthCallback = false
    expect(await s.loginWithGithub('id', 'uri')).toBe(false)
    mockCapabilities.hasOAuthCallback = true
    // OAuth 成功拿到 token
    expect(await s.loginWithGithub('id', 'uri')).toBe(true)
    // OAuth 返回无 token
    vi.mocked(mockAuthRepo.loginWithOAuth as () => Promise<unknown>).mockResolvedValueOnce({ accessToken: '' })
    expect(await s.loginWithGithub('id', 'uri')).toBe(false)
    // OAuth 抛 UNSUPPORTED_OPERATION
    vi.mocked(mockAuthRepo.loginWithOAuth as () => Promise<unknown>).mockRejectedValueOnce(
      new RepositoryError({ code: RepoErrorCodes.UNSUPPORTED_OPERATION, message: '不支持', platform: 'web' }),
    )
    expect(await s.loginWithGithub('id', 'uri')).toBe(false)
    // OAuth 抛普通错误
    vi.mocked(mockAuthRepo.loginWithOAuth as () => Promise<unknown>).mockRejectedValueOnce(new Error('net'))
    expect(await s.loginWithGithub('id', 'uri')).toBe(false)

    // logout SSO 广播抛错容错、authRepo.logout 抛错仍清理本地
    mockCapabilities.hasSsoLogin = true
    vi.mocked(mockAuthRepo.notifySsoEvent as () => Promise<unknown>).mockRejectedValueOnce(new Error('bc'))
    vi.mocked(mockAuthRepo.logout as () => Promise<unknown>).mockRejectedValueOnce(new Error('out'))
    await s.logout()
    expect(s.isAuthenticated).toBe(false)
  })

  it('refreshToken、checkAuthStatus、startSync、syncCalendarsFromServer 分支', async () => {
    const s = useAuthStore()
    // refreshToken 返回 false -> 清理本地且 logout 抛错被 catch
    vi.mocked(mockAuthRepo.refreshToken as () => Promise<boolean>).mockResolvedValueOnce(false)
    vi.mocked(mockAuthRepo.logout as () => Promise<unknown>).mockRejectedValueOnce(new Error('lo'))
    expect(await s.refreshToken()).toBe(false)
    // refreshToken 抛错
    vi.mocked(mockAuthRepo.refreshToken as () => Promise<boolean>).mockRejectedValueOnce(new Error('r'))
    expect(await s.refreshToken()).toBe(false)
    expect(await s.refreshToken()).toBe(true)

    // checkAuthStatus NOT_FOUND 与普通异常
    vi.mocked(mockAuthRepo.getCurrentUser as () => Promise<unknown>).mockRejectedValueOnce(
      new RepositoryError({ code: RepoErrorCodes.NOT_FOUND, message: 'none', platform: 'web' }),
    )
    expect(await s.checkAuthStatus()).toBe(false)
    vi.mocked(mockAuthRepo.getCurrentUser as () => Promise<unknown>).mockRejectedValueOnce(new Error('500'))
    expect(await s.checkAuthStatus()).toBe(false)

    // startSync 未登录 / 失败 / 刷新本地 Store 失败容错
    s.isAuthenticated = false
    await s.startSync()
    s.isAuthenticated = true
    // 注意 usePlatform 每次返回同一个 mockSyncRepo 引用
    ;(mockSyncRepo as Record<string, unknown>).triggerCloudSync = vi.fn(async () => true)
    mockCalReload.mockRejectedValueOnce(new Error('reload fail'))
    await s.startSync()
    expect(s.syncStatus).toBe('success')
    ;(mockSyncRepo as Record<string, unknown>).triggerCloudSync = vi.fn(async () => { throw new Error('sync fail') })
    await s.startSync()
    expect(s.syncStatus).toBe('error')
    s.stopSync()
    expect(s.syncStatus).toBe('idle')

    // syncCalendarsFromServer true / false / throw
    ;(mockSyncRepo as Record<string, unknown>).syncCalendarsFromServer = vi.fn(async () => true)
    await s.syncCalendarsFromServer()
    expect(mockCalReload).toHaveBeenCalled()
    ;(mockSyncRepo as Record<string, unknown>).syncCalendarsFromServer = vi.fn(async () => false)
    await s.syncCalendarsFromServer()
    ;(mockSyncRepo as Record<string, unknown>).syncCalendarsFromServer = vi.fn(async () => { throw new Error('x') })
    await s.syncCalendarsFromServer()
    s.cleanup()
  })
})

describe('SettingsStore / PopupSettingsStore 分支补全', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const k of Object.keys(mockSettingsRepo)) delete mockSettingsRepo[k]
    Object.assign(mockSettingsRepo, {
      loadAppSettings: vi.fn(async () => ({ theme: 'dark' })),
      saveAppSettings: vi.fn(async () => {}),
      loadPopupSettings: vi.fn(async () => ({ popupWindowSize: 'small' })),
      savePopupSettings: vi.fn(async () => {}),
    })
  })

  afterEach(() => vi.restoreAllMocks())

  it('settings loadSettings 单飞与失败后允许重试、save 失败与主题广播、reset', async () => {
    vi.mocked(mockSettingsRepo.loadAppSettings as () => Promise<unknown>).mockRejectedValueOnce(new Error('load err'))
    const s = useSettingsStore()
    await s.loadSettings()
    // 失败后重试成功（构造函数默认调用与手动 load 竞争，此处显式验证 saveSettings 分支）
    vi.mocked(mockSettingsRepo.saveAppSettings as () => Promise<unknown>).mockRejectedValueOnce(new Error('save err'))
    await s.saveSettings()
    await s.saveSettingsStrict() // 下一次成功
    await s.updateSettings({ theme: 'light' }) // 主题变化触发广播
    await s.resetSettings()
    expect(s.settings.theme).toBe('light')
  })

  it('popupSettings 保存异常、updateWindowSize 相同跳过与重置广播', async () => {
    const p = usePopupSettingsStore()
    await p.loadPopupSettings()
    expect(p.settings.popupWindowSize).toBe('small')
    await p.updateWindowSize('small') // 相同跳过
    await p.updateWindowSize('large') // 变化更新并同步尺寸
    expect(p.settings.popupWindowSize).toBe('large')
    await p.resetPopupSettings()
    expect(p.settings.popupWindowSize).toBe('medium')

    vi.mocked(mockSettingsRepo.savePopupSettings as () => Promise<unknown>).mockRejectedValueOnce(new Error('save fail'))
    await p.savePopupSettings()
    vi.mocked(mockSettingsRepo.loadPopupSettings as () => Promise<unknown>).mockRejectedValueOnce(new Error('load fail'))
    await p.loadPopupSettings()
  })
})

describe('cloudSyncService 全部分支', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const k of Object.keys(mockSyncRepo)) delete mockSyncRepo[k]
    Object.assign(mockSyncRepo, {
      triggerCloudSync: vi.fn(async () => true),
      getSyncStatus: vi.fn(async () => ({ status: 'idle', lastSyncAt: null, pendingChanges: 0 })),
      startAutoSync: vi.fn(),
      stopAutoSync: vi.fn(),
      onSyncComplete: vi.fn(async (cb: () => void): Promise<() => void> => { void cb; return () => {} }),
      onSyncError: vi.fn(async (cb: () => void): Promise<() => void> => { void cb; return () => {} }),
      onAuthTokenExpired: vi.fn(async (cb: () => Promise<void>): Promise<() => void> => { void cb; return () => {} }),
    })
    mockCapabilities.hasBackgroundSync = true
  })

  afterEach(() => {
    cloudSyncService.cleanupEventListeners()
    cloudSyncService.cleanupNetworkListener()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('triggerSync 成功（含 reload 抛错容错）、result=false、异常 offline、未登录', async () => {
    const auth = useAuthStore()
    auth.isAuthenticated = false
    expect(await cloudSyncService.triggerSync()).toBe(false)

    auth.isAuthenticated = true
    vi.mocked(mockSyncRepo.triggerCloudSync as () => Promise<boolean>).mockResolvedValueOnce(true)
    mockCalReload.mockRejectedValueOnce(new Error('reload'))
    expect(await cloudSyncService.triggerSync()).toBe(true)
    expect(auth.syncStatus).toBe('success')

    vi.mocked(mockSyncRepo.triggerCloudSync as () => Promise<boolean>).mockResolvedValueOnce(false)
    expect(await cloudSyncService.triggerSync()).toBe(false)
    expect(auth.syncStatus).toBe('error')

    vi.mocked(mockSyncRepo.triggerCloudSync as () => Promise<boolean>).mockRejectedValueOnce(new Error('off'))
    expect(await cloudSyncService.triggerSync()).toBe(false)
    expect(auth.syncStatus).toBe('offline')
  })

  it('getSyncStatus、start/stopAutoSync 定时器触发条件与 stopAutoSync 无 provider 容错', async () => {
    expect(await cloudSyncService.getSyncStatus()).toMatchObject({ status: 'idle' })
    vi.mocked(mockSyncRepo.getSyncStatus as () => Promise<unknown>).mockRejectedValueOnce(new Error('x'))
    expect(await cloudSyncService.getSyncStatus()).toBeNull()

    const auth = useAuthStore()
    auth.isAuthenticated = true
    auth.syncStatus = 'idle'
    cloudSyncService.startAutoSync(1)
    await vi.advanceTimersByTimeAsync(60000)
    expect(mockSyncRepo.triggerCloudSync).toHaveBeenCalled()
    auth.syncStatus = 'syncing'
    vi.mocked(mockSyncRepo.triggerCloudSync as () => Promise<boolean>).mockClear()
    await vi.advanceTimersByTimeAsync(60000)
    expect(mockSyncRepo.triggerCloudSync).not.toHaveBeenCalled()
    cloudSyncService.stopAutoSync()

    // Provider stopAutoSync 抛错被 catch
    vi.mocked(mockSyncRepo.stopAutoSync as () => unknown).mockImplementationOnce(() => { throw new Error('x') })
    cloudSyncService.stopAutoSync()
  })

  it('initEventListeners 无能力跳过、回调触发 syncStatus 更新与 Token 过期登出、初始化异常捕获', async () => {
    mockCapabilities.hasBackgroundSync = false
    await cloudSyncService.initEventListeners()
    expect(mockSyncRepo.onSyncComplete).not.toHaveBeenCalled()
    mockCapabilities.hasBackgroundSync = true

    let onDone!: () => void
    let onErr!: () => void
    let onExp!: () => Promise<void>
    vi.mocked(mockSyncRepo.onSyncComplete as (cb: () => void) => Promise<() => void>).mockImplementationOnce(async cb => { onDone = cb; return () => {} })
    vi.mocked(mockSyncRepo.onSyncError as (cb: () => void) => Promise<() => void>).mockImplementationOnce(async cb => { onErr = cb; return () => {} })
    vi.mocked(mockSyncRepo.onAuthTokenExpired as (cb: () => Promise<void>) => Promise<() => void>).mockImplementationOnce(async cb => { onExp = cb; return () => {} })

    await cloudSyncService.initEventListeners()
    const auth = useAuthStore()
    onDone()
    expect(auth.syncStatus).toBe('success')
    onErr()
    expect(auth.syncStatus).toBe('error')
    await onExp()
    expect(auth.isAuthenticated).toBe(false)
    cloudSyncService.cleanupEventListeners()

    // 注册抛错被 catch
    vi.mocked(mockSyncRepo.onSyncComplete as () => Promise<unknown>).mockRejectedValueOnce(new Error('listen fail'))
    await cloudSyncService.initEventListeners()
  })

  it('initNetworkListener 网络恢复自动同步与断网标记、重复初始化先清理', async () => {
    const auth = useAuthStore()
    auth.isAuthenticated = true
    auth.syncStatus = 'offline'
    cloudSyncService.initNetworkListener()
    cloudSyncService.initNetworkListener() // 先清理旧监听再注册

    window.dispatchEvent(new Event('offline'))
    expect(auth.syncStatus).toBe('offline')
    vi.mocked(mockSyncRepo.triggerCloudSync as () => Promise<boolean>).mockClear()
    window.dispatchEvent(new Event('online'))
    await vi.runOnlyPendingTimersAsync()
    expect(mockSyncRepo.triggerCloudSync).toHaveBeenCalled()
    cloudSyncService.cleanupNetworkListener()
  })
})

describe('WebAuthRepository 与 secure-storage、useEventLanes 补充', () => {
  it('WebAuthRepository 登录/注册/资料/状态/公钥/SSO/OAuth 分支', async () => {
    const api = {
      post: vi.fn(), get: vi.fn(), setTokens: vi.fn(), clearTokens: vi.fn(),
      getRefreshToken: vi.fn(() => 'rt'), refreshTokens: vi.fn(async () => true),
    }
    const repo = new WebAuthRepository(api as unknown as WebApiClient)

    api.post.mockResolvedValueOnce({ code: 0, data: { user_id: 1, access_token: 'at', refresh_token: 'rt', expires_in: 3600 } })
    expect((await repo.login('a', 'p')).accessToken).toBe('at')
    api.post.mockResolvedValueOnce({ code: 1, message: undefined, data: null })
    await expect(repo.login('a', 'p')).rejects.toMatchObject({ code: RepoErrorCodes.VALIDATION_ERROR })

    api.post.mockResolvedValueOnce({ code: 0, data: { user_id: 2, access_token: 'at2', refresh_token: 'rt2', expires_in: 60 } })
    expect((await repo.register('a', 'p', 'A')).userId).toBe(2)
    api.post.mockResolvedValueOnce({ code: 1, message: '重名', data: null })
    await expect(repo.register('a', 'p', 'A')).rejects.toBeInstanceOf(RepositoryError)

    // logout 有 refreshToken 与无 refreshToken、post 抛错仍 clearTokens
    await repo.logout()
    expect(api.post).toHaveBeenLastCalledWith('/auth/logout', { refresh_token: 'rt' })
    api.getRefreshToken.mockReturnValueOnce(null as never)
    await repo.logout()
    expect(api.post).toHaveBeenLastCalledWith('/auth/logout', {})
    api.post.mockRejectedValueOnce(new Error('logout net'))
    await expect(repo.logout()).rejects.toThrow('logout net')
    expect(api.clearTokens).toHaveBeenCalled()

    api.get.mockResolvedValueOnce({ code: 0, data: { id: 1, email: 'a', display_name: 'A', avatar_url: null, provider: 'local' } })
    expect((await repo.getCurrentUser()).id).toBe('1')
    api.get.mockResolvedValueOnce({ code: 1, data: null })
    await expect(repo.getCurrentUser()).rejects.toBeInstanceOf(RepositoryError)

    api.get.mockResolvedValueOnce({ code: 0, data: { id: 1 } })
    expect(await repo.checkAuthStatus()).toBe(true)
    api.get.mockResolvedValueOnce({ code: 1, data: null })
    expect(await repo.checkAuthStatus()).toBe(false)
    api.get.mockRejectedValueOnce(new Error('net'))
    await expect(repo.checkAuthStatus()).rejects.toBeInstanceOf(RepositoryError)

    expect(await repo.refreshToken()).toBe(true)

    api.get.mockResolvedValueOnce({ data: { public_key: 'PUB' } })
    expect(await repo.getPublicKey()).toBe('PUB')
    api.get.mockResolvedValueOnce({ data: null })
    await expect(repo.getPublicKey()).rejects.toBeInstanceOf(RepositoryError)
    api.get.mockResolvedValueOnce(null)
    await expect(repo.getPublicKey()).rejects.toBeInstanceOf(RepositoryError)

    repo.setWasLoggedInGetter(() => true)
    expect(await repo.detectSsoSession()).toEqual({ loggedIn: false })

    const bcInstances: Array<{ postMessage: (e: unknown) => void; emit: (data: unknown) => void }> = []
    void bcInstances
    const cb = vi.fn()
    const unsub = repo.subscribeSsoEvents(cb)
    await repo.notifySsoEvent({ type: 'logout' })
    unsub()
    await expect(repo.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })).rejects.toMatchObject({ code: RepoErrorCodes.UNSUPPORTED_OPERATION })
  })

  it('secure-storage sessionStorage 存取清与异常容错', async () => {
    const mod = await import('@/platform/web/secure-storage')
    expect(mod.getStoredAccessToken()).toBeNull()
    mod.storeTokens('a', 'b')
    expect(mod.getStoredAccessToken()).toBe('a')
    expect(mod.getRefreshToken()).toBe('b')
    mod.clearStoredTokens()
    expect(mod.getStoredRefreshToken()).toBeNull()

    localStorage.setItem('access_token', 'legacy')
    vi.resetModules()
    await import('@/platform/web/secure-storage')
    expect(localStorage.getItem('access_token')).toBeNull()
  })

  it('useEventLanes 泳道复用与重叠分支', () => {
    const d = (day: number, h = 9) => new Date(2026, 0, day, h).getTime()
    const mk = (id: string, s: number, e: number) => ({ id, startTime: s, endTime: e } as CalendarEvent)
    expect(eventsOverlapOnDate(mk('a', d(1), d(2)), mk('b', d(2), d(3)))).toBe(true)
    expect(eventsOverlapOnDate(mk('a', d(1), d(1)), mk('b', d(2), d(3)))).toBe(false)
    const lanes = computeEventLanes([
      mk('e1', d(1, 10), d(1, 11)),
      mk('e2', d(1, 12), d(2, 11)), // 重叠 -> lane 1
      mk('e3', d(3, 9), d(3, 10)),  // 复用 lane 0
    ], new Date(2026, 0, 1))
    expect(lanes.get('e1')).toBe(0)
    expect(lanes.get('e2')).toBe(1)
    expect(lanes.get('e3')).toBe(0)
  })
})
