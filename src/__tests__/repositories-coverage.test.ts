import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { WebEventRepository } from '@/platform/web/event.repo'
import { WebCalendarRepository } from '@/platform/web/calendar.repo'
import { WebTodoRepository } from '@/platform/web/todo.repo'
import type { WebApiClient } from '@/platform/web/api-client'
import { RepositoryError, RepoErrorCodes } from '@/platform/errors'
import { safeInvoke, safeInvokeWithResult } from '@/utils/tauri'
import { TauriSyncRepository } from '@/platform/tauri/sync.repo'
import { TauriAuthRepository } from '@/platform/tauri/auth.repo'

vi.mock('@/utils/tauri', () => ({
  safeInvoke: vi.fn(),
  safeInvokeWithResult: vi.fn(),
}))

const mockInvokeCore = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvokeCore(...args),
}))
const mockListen = vi.fn().mockResolvedValue(() => {})
vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}))

const okPage = (items: unknown[] = []) => ({ code: 0, message: 'ok', data: { items, total: items.length, page: 1, page_size: 100 } })
const okOne = (data: unknown) => ({ code: 0, message: 'ok', data })

const webEventRaw = {
  id: 1, title: 'E1', description: null, start_time: 100, end_time: 200, all_day: false,
  calendar_id: 2, color: null, reminder: null, repeat_rule: null, location: null, external_id: null,
}
const webCalRaw = { id: 2, name: 'C', color: '#fff', type: 'local', account_id: null, visible: true, sync_enabled: true }
const webTodoRaw = { id: 9, title: 'T', description: null, due_date: null, completed: false, priority: 'low', calendar_id: 2, external_id: null, created_at: 1, updated_at: 2 }

function makeApiClient() {
  return { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }
}

describe('Web Repository 正常、错误与离线分支覆盖', () => {
  let api: ReturnType<typeof makeApiClient>

  beforeEach(() => {
    api = makeApiClient()
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function expectNetworkError(promise: Promise<unknown>, fallbackMatch?: string) {
    try {
      await promise
      throw new Error('预期抛出 RepositoryError，但实际成功了')
    } catch (e) {
      expect(e).toBeInstanceOf(RepositoryError)
      expect((e as RepositoryError).code).toBe(RepoErrorCodes.NETWORK_ERROR)
      if (fallbackMatch) expect((e as RepositoryError).message).toContain(fallbackMatch)
    }
  }

  it('WebEventRepository 查询接口：成功、业务码非 0、无 message 默认文案', async () => {
    const repo = new WebEventRepository(api as unknown as WebApiClient)
    api.get.mockResolvedValueOnce(okPage([webEventRaw]))
    expect((await repo.getAll())[0].title).toBe('E1')
    api.get.mockResolvedValueOnce({ code: 1, message: '', data: null })
    await expectNetworkError(repo.getAll(), '无法获取事件列表')

    api.get.mockResolvedValueOnce(okPage([webEventRaw]))
    expect(await repo.getByCalendarId(2)).toHaveLength(1)
    api.get.mockResolvedValueOnce({ code: 1, message: '指定错误', data: null })
    await expectNetworkError(repo.getByCalendarId(2), '指定错误')

    api.get.mockResolvedValueOnce(okPage())
    expect(await repo.getByTimeRange(1, 2)).toEqual([])
    api.get.mockResolvedValueOnce({ code: 2, message: '', data: null })
    await expectNetworkError(repo.getByTimeRange(1, 2), '无法获取时间范围内的事件')

    api.get.mockResolvedValueOnce({ code: 0, data: { count: 5 } })
    expect(await repo.getCount()).toBe(5)
    api.get.mockResolvedValueOnce({ code: 1, message: '', data: null })
    await expectNetworkError(repo.getCount(), '无法获取事件数量')
  })

  it('WebEventRepository 创建/更新/删除与默认参数填充', async () => {
    const repo = new WebEventRepository(api as unknown as WebApiClient)
    api.post.mockResolvedValueOnce(okOne(webEventRaw))
    expect((await repo.create({ title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 2 })).id).toBe('1')
    expect(api.post).toHaveBeenCalledWith('/events', expect.objectContaining({ description: null, timezone: expect.any(String) }))
    api.post.mockResolvedValueOnce({ code: 5, message: '', data: null })
    await expectNetworkError(repo.create({ title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 2, description: 'd', timezone: 'UTC' }), '无法创建事件')

    api.put.mockResolvedValueOnce(okOne(webEventRaw))
    expect((await repo.update({ id: 1, title: 't2', startTime: 1, endTime: 2, allDay: true, calendarId: 2 })).title).toBe('E1')
    api.put.mockResolvedValueOnce({ code: 5, message: '', data: null })
    await expectNetworkError(repo.update({ id: 1, title: 't2', startTime: 1, endTime: 2, allDay: false, calendarId: 2 }), '无法更新事件')

    api.delete.mockResolvedValueOnce({ code: 0, data: null })
    await repo.delete(1)
    api.delete.mockResolvedValueOnce({ code: 9, message: '', data: null })
    await expectNetworkError(repo.delete(1), '无法删除事件')

    api.delete.mockResolvedValueOnce({ code: 0, data: null })
    await repo.deleteByCalendarAndTimeRange('2', 10, 20)
    expect(api.delete).toHaveBeenLastCalledWith('/events?calendar_id=2&start_time=10&end_time=20')
    await repo.deleteByCalendarAndTimeRange('not-a-number', 10, 20) // NaN 直接返回不发请求
    api.delete.mockResolvedValueOnce({ code: 1, message: '', data: null })
    await expectNetworkError(repo.deleteByCalendarAndTimeRange('2', 10, 20), '无法按范围删除事件')
  })

  it('WebEventRepository WithSync 离线分支、多日历/即将到来/搜索边界', async () => {
    const repo = new WebEventRepository(api as unknown as WebApiClient)
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    await expectNetworkError(repo.createWithSync({ title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 2 }), '网络不可用')
    await expectNetworkError(repo.updateWithSync({ id: 1, title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 2 }), '网络不可用')
    await expectNetworkError(repo.deleteWithSync(1), '网络不可用')

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
    api.post.mockResolvedValueOnce(okOne(webEventRaw))
    await expect(repo.createWithSync({ title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 2 })).resolves.toBeDefined()
    api.put.mockResolvedValueOnce(okOne(webEventRaw))
    await expect(repo.updateWithSync({ id: 1, title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 2 })).resolves.toBeDefined()
    api.delete.mockResolvedValueOnce({ code: 0 })
    await expect(repo.deleteWithSync(1)).resolves.toBeUndefined()

    expect(await repo.getByTimeRangeAndCalendars(1, 2, [])).toEqual([])
    api.get.mockResolvedValueOnce(okPage([webEventRaw]))
    expect(await repo.getByTimeRangeAndCalendars(1, 2, ['2', '3'])).toHaveLength(1)
    api.get.mockResolvedValueOnce({ code: 1, data: null })
    await expectNetworkError(repo.getByTimeRangeAndCalendars(1, 2, ['2']), '无法获取时间范围和日历内的事件')

    expect(await repo.getUpcoming(5, [])).toEqual([])
    api.get.mockResolvedValueOnce(okPage([webEventRaw]))
    expect(await repo.getUpcoming(5, ['2'])).toHaveLength(1)
    api.get.mockResolvedValueOnce({ code: 1, data: null })
    await expectNetworkError(repo.getUpcoming(5, ['2']), '无法获取即将到来的事件')

    expect(await repo.search('q', 5, [])).toEqual([])
    api.get.mockResolvedValueOnce(okPage([webEventRaw]))
    expect(await repo.search('会 议', 5, ['2'])).toHaveLength(1)
    expect(api.get).toHaveBeenLastCalledWith(expect.stringContaining(encodeURIComponent('会 议')))
    api.get.mockResolvedValueOnce({ code: 1, message: 'err', data: null })
    await expectNetworkError(repo.search('q', 5, ['2']), 'err')
  })

  it('WebCalendarRepository 全部方法成功与失败分支', async () => {
    const repo = new WebCalendarRepository(api as unknown as WebApiClient)
    api.get.mockResolvedValueOnce(okOne([webCalRaw]))
    expect(await repo.getAll()).toHaveLength(1)
    api.get.mockResolvedValueOnce({ code: 1, message: '', data: null })
    await expectNetworkError(repo.getAll(), '无法获取日历列表')

    api.post.mockResolvedValueOnce(okOne(webCalRaw))
    expect(await repo.create({ name: 'C', color: '#fff', type: 'local' })).toBeDefined()
    expect(api.post).toHaveBeenCalledWith('/calendars', expect.objectContaining({ account_id: null, visible: true, sync_enabled: false }))
    api.post.mockResolvedValueOnce({ code: 2, data: null })
    await expectNetworkError(repo.create({ name: 'C', color: '#fff', type: 'local', accountId: 3, visible: false, syncEnabled: true }), '无法创建日历')

    api.put.mockResolvedValueOnce(okOne(webCalRaw))
    expect(await repo.update({ id: 2, name: 'n' })).toBeDefined()
    api.put.mockResolvedValueOnce({ code: 2, message: '', data: null })
    await expectNetworkError(repo.update({ id: 2 }), '无法更新日历')

    api.delete.mockResolvedValueOnce({ code: 0 })
    await repo.delete(2)
    api.delete.mockResolvedValueOnce({ code: 3, message: 'no' })
    await expectNetworkError(repo.delete(2), 'no')

    api.put.mockResolvedValueOnce(okOne(webCalRaw))
    expect(await repo.updateType({ id: 2, type: 'online', syncEnabled: true })).toBeDefined()
    api.put.mockResolvedValueOnce({ code: 0, data: null })
    await expectNetworkError(repo.updateType({ id: 2, type: 'local', syncEnabled: false }), '无法更新日历类型')
  })

  it('WebTodoRepository 全部方法成功与失败分支（含 items 非数组边界）', async () => {
    const repo = new WebTodoRepository(api as unknown as WebApiClient)
    api.get.mockResolvedValueOnce(okPage([webTodoRaw]))
    expect(await repo.getAll()).toHaveLength(1)
    api.get.mockResolvedValueOnce({ code: 0, data: { items: 'not-array' } })
    await expectNetworkError(repo.getAll(), '无法获取待办列表')
    api.get.mockResolvedValueOnce({ code: 1, message: 'm', data: null })
    await expectNetworkError(repo.getAll(), 'm')

    api.get.mockResolvedValueOnce(okPage([webTodoRaw]))
    expect(await repo.getByCalendarId(2)).toHaveLength(1)
    api.get.mockResolvedValueOnce({ code: 0, data: null })
    await expectNetworkError(repo.getByCalendarId(2), '无法获取日历待办')

    api.post.mockResolvedValueOnce(okOne(webTodoRaw))
    expect(await repo.create({ title: 'T', calendarId: 2 })).toBeDefined()
    api.post.mockResolvedValueOnce({ code: 1, data: null })
    await expectNetworkError(repo.create({ title: 'T', calendarId: 2, description: 'd', dueDate: 1, completed: true, priority: 'high' }), '无法创建待办')

    api.put.mockResolvedValueOnce(okOne(webTodoRaw))
    expect(await repo.update({ id: 9, completed: true })).toBeDefined()
    api.put.mockResolvedValueOnce({ code: 1, message: '', data: null })
    await expectNetworkError(repo.update({ id: 9 }), '无法更新待办')

    api.delete.mockResolvedValueOnce({ code: 0 })
    await repo.delete(9)
    api.delete.mockResolvedValueOnce({ code: 1, message: '' })
    await expectNetworkError(repo.delete(9), '无法删除待办')
  })
})

describe('TauriSyncRepository 与 TauriAuthRepository 分支覆盖', () => {
  const mockSafeInvoke = vi.mocked(safeInvoke)
  const mockSafeInvokeWithResult = vi.mocked(safeInvokeWithResult)

  beforeEach(() => {
    mockSafeInvoke.mockReset().mockResolvedValue(null)
    mockSafeInvokeWithResult.mockReset().mockResolvedValue({ success: true })
    mockInvokeCore.mockReset().mockResolvedValue(true)
    mockListen.mockClear().mockResolvedValue(() => {})
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const extParams = { accountId: '1', accountType: 'caldav', serverUrl: 's', username: 'u', encryptedPassword: 'p', calendarUrl: 'cu' }

  it('TauriSyncRepository 账号连接、删除校验与外部日历映射', async () => {
    const repo = new TauriSyncRepository()
    mockSafeInvokeWithResult.mockResolvedValueOnce({
      success: true,
      account: { id: 5, account_type: 'caldav', server_url: 's', username: 'u', encrypted_password: 'p', display_name: 'D', enabled: true },
      calendars: [{ id: 'c1', name: 'n', color: 'c', url: 'u' }],
    } as never)
    const r = await repo.connectExchange('https://ex', 'u', 'p')
    expect(r.account?.id).toBe('5')
    expect(r.calendars?.[0].readOnly).toBe(false)

    mockSafeInvokeWithResult.mockResolvedValueOnce({ success: false, error: '认证失败' } as never)
    const r2 = await repo.connectCalDAV('s', 'u', 'p')
    expect(r2).toMatchObject({ success: false, error: '认证失败', account: undefined, calendars: undefined })

    mockSafeInvoke.mockResolvedValueOnce([{ id: 1, name: 'a', color: 'c', type: 'local', account_id: null, visible: true, sync_enabled: true, created_at: 1, updated_at: 2 }])
    expect(await repo.getAllAccounts()).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getAllAccounts()).rejects.toBeInstanceOf(RepositoryError)

    await expect(repo.deleteAccount('')).rejects.toBeInstanceOf(RepositoryError)
    await expect(repo.deleteAccount('abc')).rejects.toBeInstanceOf(RepositoryError)
    await expect(repo.deleteAccount('-1')).rejects.toBeInstanceOf(RepositoryError)
    await repo.deleteAccount('42')
    expect(mockSafeInvoke).toHaveBeenLastCalledWith('delete_db_account', { id: 42 })

    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await repo.getExternalCalendars(extParams)).toEqual([])
    mockSafeInvoke.mockResolvedValueOnce([{ id: '1', name: 'c', url: 'u', read_only: true }, { id: '2', name: 'c2', url: 'u2', readOnly: true }, { id: '3', name: 'c3', url: 'u3' }])
    const cals = await repo.getExternalCalendars(extParams)
    expect(cals.map(c => c.readOnly)).toEqual([true, true, false])
  })

  it('TauriSyncRepository 外部事件增删改查与同步触发分支', async () => {
    const repo = new TauriSyncRepository()
    const rawEv = { id: 1, title: 't', description: null, start_time: 1, end_time: 2, all_day: false, calendar_id: 1, color: null, reminder: null, repeat_rule: null, location: null, external_id: null, created_at: 1, updated_at: 1 }
    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.getExternalEvents({ ...extParams, calendarId: 'c', startTime: 1, endTime: 2 })).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getExternalEvents({ ...extParams, calendarId: 'c', startTime: 1, endTime: 2 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await repo.createExternalEvent({ ...extParams, event: { id: 'e', title: 't', startTime: 1, endTime: 2, allDay: false } })).toEqual({ success: false, error: 'Tauri 环境不可用' })
    mockSafeInvoke.mockResolvedValueOnce({ success: true, external_id: 'ext-1' })
    expect(await repo.createExternalEvent({ ...extParams, event: { id: 'e', title: 't', startTime: 1, endTime: 2, allDay: false } })).toEqual({ success: true, externalId: 'ext-1', error: undefined })

    mockSafeInvoke.mockResolvedValueOnce(null)
    expect((await repo.updateExternalEvent({ ...extParams, event: { id: 'e', title: 't', startTime: 1, endTime: 2, allDay: false } })).success).toBe(false)
    mockSafeInvoke.mockResolvedValueOnce({ success: true, external_id: 'ext-2' })
    expect((await repo.updateExternalEvent({ ...extParams, event: { id: 'e', title: 't', startTime: 1, endTime: 2, allDay: false } })).externalId).toBe('ext-2')

    mockSafeInvoke.mockResolvedValueOnce(null)
    expect((await repo.deleteExternalEvent({ ...extParams, eventId: 'e' })).success).toBe(false)
    mockSafeInvoke.mockResolvedValueOnce({ success: true })
    expect((await repo.deleteExternalEvent({ ...extParams, eventId: 'e' })).success).toBe(true)

    mockSafeInvoke.mockResolvedValueOnce({ success: true })
    expect(await repo.triggerCloudSync()).toBe(true)
    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await repo.triggerCloudSync()).toBe(false)

    mockSafeInvokeWithResult.mockResolvedValueOnce({ success: true } as never)
    expect(await repo.triggerExternalSync()).toBe(true)
    mockSafeInvokeWithResult.mockRejectedValueOnce(new Error('x'))
    expect(await repo.triggerExternalSync()).toBe(false)

    mockSafeInvokeWithResult.mockResolvedValueOnce({ success: true } as never)
    expect(await repo.startExternalSync(15)).toBe(true)
    mockSafeInvokeWithResult.mockRejectedValueOnce(new Error('x'))
    expect(await repo.startExternalSync(15)).toBe(false)

    mockSafeInvokeWithResult.mockResolvedValueOnce({ success: true } as never)
    expect(await repo.stopExternalSync()).toBe(true)
    mockSafeInvokeWithResult.mockRejectedValueOnce(new Error('x'))
    expect(await repo.stopExternalSync()).toBe(false)

    mockSafeInvoke.mockResolvedValueOnce({ success: true })
    expect(await repo.syncCalendarsFromServer()).toBe(true)
    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await repo.syncCalendarsFromServer()).toBe(false)
    mockSafeInvoke.mockRejectedValueOnce(new Error('sync fail'))
    await expect(repo.syncCalendarsFromServer()).rejects.toThrow('sync fail')

    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await repo.getSyncStatus()).toEqual({ status: 'idle', lastSyncAt: null, pendingChanges: 0 })
    mockSafeInvoke.mockResolvedValueOnce({ status: 'syncing', last_sync_at: 123, pending_changes: 4 })
    expect(await repo.getSyncStatus()).toEqual({ status: 'syncing', lastSyncAt: 123, pendingChanges: 4 })
  })

  it('TauriSyncRepository 自动同步定时器、待同步队列与事件订阅', async () => {
    const repo = new TauriSyncRepository()
    mockSafeInvoke.mockResolvedValue({ success: true })
    repo.startAutoSync(5)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(mockSafeInvoke).toHaveBeenCalledWith('cloud_sync_trigger')
    repo.startAutoSync(10) // 先 stop 再 start
    repo.stopAutoSync()
    repo.stopAutoSync() // 幂等

    await repo.recordPendingChange({ action: 'create', entityType: 'todo', entityId: '1', payload: '{}' })
    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await repo.pushPendingChanges()).toEqual({ pushed: 0, failed: 0 })
    mockSafeInvoke.mockResolvedValueOnce({ pushed: 3, failed: 1 })
    expect(await repo.pushPendingChanges()).toEqual({ pushed: 3, failed: 1 })

    const cb = vi.fn()
    await (await repo.onExternalSyncComplete(cb))()
    await (await repo.onSyncComplete(cb))()
    await (await repo.onSyncError(cb))()
    await (await repo.onAuthTokenExpired(cb))()
    expect(mockListen).toHaveBeenCalledTimes(4)
  })

  it('TauriAuthRepository 登录/注册错误格式解析、状态检查与公钥分支', async () => {
    const auth = new TauriAuthRepository()
    // 登录成功 / 无效响应 / 不同 Rust 错误字符串格式
    mockInvokeCore.mockResolvedValueOnce({ user_id: 1, access_token: 'at', refresh_token: 'rt', expires_in: 3600 })
    expect(await auth.login('a@b.c', 'pwd')).toEqual({ userId: 1, accessToken: 'at', refreshToken: 'rt', expiresIn: 3600 })
    mockInvokeCore.mockResolvedValueOnce({ user_id: 1 })
    await expect(auth.login('a@b.c', 'pwd')).rejects.toMatchObject({ code: RepoErrorCodes.VALIDATION_ERROR })
    mockInvokeCore.mockRejectedValueOnce(new Error('业务错误 (401): 邮箱或密码错误 '))
    await expect(auth.login('a@b.c', 'pwd')).rejects.toMatchObject({ message: '邮箱或密码错误' })
    mockInvokeCore.mockRejectedValueOnce('{"message": "账号被锁定"}')
    await expect(auth.login('a@b.c', 'pwd')).rejects.toMatchObject({ message: '账号被锁定' })
    mockInvokeCore.mockRejectedValueOnce('登录失败: 密码太短')
    await expect(auth.login('a@b.c', 'pwd')).rejects.toMatchObject({ message: '密码太短' })
    mockInvokeCore.mockRejectedValueOnce({})
    await expect(auth.login('a@b.c', 'pwd')).rejects.toMatchObject({ message: '登录请求失败，请检查网络连接' })

    mockInvokeCore.mockResolvedValueOnce({ user_id: 2, access_token: 'at2', refresh_token: 'rt2', expires_in: 60 })
    expect((await auth.register('a@b.c', 'p', 'name')).userId).toBe(2)
    mockInvokeCore.mockResolvedValueOnce(null)
    await expect(auth.register('a@b.c', 'p', 'name')).rejects.toBeInstanceOf(RepositoryError)
    mockInvokeCore.mockRejectedValueOnce('注册失败: 邮箱已存在')
    await expect(auth.register('a@b.c', 'p', 'name')).rejects.toMatchObject({ message: '邮箱已存在' })

    await auth.logout()
    mockSafeInvoke.mockResolvedValueOnce({ id: 3, email: 'e', display_name: 'n', avatar_url: null, provider: '' })
    expect(await auth.getCurrentUser()).toMatchObject({ id: '3', provider: 'local', avatarUrl: undefined })
    mockSafeInvoke.mockResolvedValueOnce({ id: 3, email: 'e', display_name: 'n', avatar_url: 'http://a', provider: 'github' })
    expect(await auth.getCurrentUser()).toMatchObject({ provider: 'github', avatarUrl: 'http://a' })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(auth.getCurrentUser()).rejects.toMatchObject({ code: RepoErrorCodes.NOT_FOUND })

    mockInvokeCore.mockResolvedValueOnce(true)
    expect(await auth.checkAuthStatus()).toBe(true)
    mockInvokeCore.mockResolvedValueOnce(false)
    expect(await auth.checkAuthStatus()).toBe(false)
    mockInvokeCore.mockRejectedValueOnce(new Error('TOKEN_LOAD_ERROR: db locked'))
    await expect(auth.checkAuthStatus()).rejects.toMatchObject({ code: RepoErrorCodes.PLATFORM_UNAVAILABLE })
    mockInvokeCore.mockRejectedValueOnce('network down')
    await expect(auth.checkAuthStatus()).rejects.toMatchObject({ code: RepoErrorCodes.NETWORK_ERROR })

    mockSafeInvoke.mockResolvedValueOnce(true)
    expect(await auth.refreshToken()).toBe(true)
    mockSafeInvoke.mockResolvedValueOnce(null)
    expect(await auth.refreshToken()).toBe(false)

    mockSafeInvoke.mockResolvedValueOnce({ data: { public_key: 'PK' } })
    expect(await auth.getPublicKey()).toBe('PK')
    mockSafeInvoke.mockResolvedValueOnce({ data: { public_key: '' } })
    await expect(auth.getPublicKey()).rejects.toBeInstanceOf(RepositoryError)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(auth.getPublicKey()).rejects.toBeInstanceOf(RepositoryError)

    expect(await auth.detectSsoSession()).toEqual({ loggedIn: false })
    await auth.notifySsoEvent({ type: 'login' } as never)
    const unsub = auth.subscribeSsoEvents(vi.fn())
    expect(typeof unsub).toBe('function')
    unsub()
  })

  it('TauriAuthRepository OAuth camelCase 回退、超时与取消分支', async () => {
    vi.useFakeTimers()
    const auth = new TauriAuthRepository()
    let cancelCalled = false
    mockInvokeCore.mockImplementation((cmd: string) => {
      if (cmd === 'auth_oauth_cancel') {
        cancelCalled = true
        return Promise.reject(new Error('cancel fail'))
      }
      return new Promise(() => {}) // 永不 resolve 触发超时
    })
    const p = auth.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })
    const assertion = expect(p).rejects.toMatchObject({ message: expect.stringContaining('登录超时') })
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    await assertion
    expect(cancelCalled).toBe(true)

    vi.useRealTimers()
    mockInvokeCore.mockReset().mockResolvedValueOnce({ accessToken: 'camel-at', userId: 99 })
    const r = await auth.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })
    expect(r).toEqual({ userId: 99, accessToken: 'camel-at', refreshToken: '', expiresIn: 7200 })
    mockInvokeCore.mockResolvedValueOnce({})
    await expect(auth.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })).rejects.toMatchObject({ code: RepoErrorCodes.VALIDATION_ERROR })
    mockInvokeCore.mockRejectedValueOnce('业务错误 (403): OAuth 已拒绝')
    await expect(auth.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })).rejects.toMatchObject({ message: 'OAuth 已拒绝' })

    mockInvokeCore.mockRejectedValueOnce(new Error('x'))
    await auth.cancelOAuthLogin() // catch 忽略不抛出
    mockInvokeCore.mockResolvedValueOnce(undefined)
    await auth.cancelOAuthLogin()
  })
})
