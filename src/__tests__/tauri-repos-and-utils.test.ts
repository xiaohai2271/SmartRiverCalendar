import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TauriEventRepository } from '@/platform/tauri/event.repo'
import { TauriCalendarRepository } from '@/platform/tauri/calendar.repo'
import { TauriTodoRepository } from '@/platform/tauri/todo.repo'
import { TauriReminderRepository } from '@/platform/tauri/reminder.repo'
import { TauriSettingsRepository } from '@/platform/tauri/settings.repo'
import { RepositoryError } from '@/platform/errors'
import { safeInvoke } from '@/utils/tauri'
import * as holidayData from '@/utils/holidayData'
import * as helpers from '@/utils/helpers'
import * as connectivity from '@/utils/connectivity'
import { settingsChannel, broadcastSettingsChange, onSettingsChange, broadcastWindowToggleRequest, onWindowToggleRequest } from '@/utils/broadcast'

vi.mock('@/utils/tauri', () => ({
  safeInvoke: vi.fn(),
}))

const mockSafeInvoke = vi.mocked(safeInvoke)

const rawEv = {
  id: 1, title: 'E', description: null, start_time: 100, end_time: 200, all_day: false,
  calendar_id: 2, color: null, reminder: null, repeat_rule: null, location: null, external_id: null,
  created_at: 1, updated_at: 1,
}
const rawCal = { id: 2, name: 'C', color: '#fff', type: 'local', account_id: null, visible: true, sync_enabled: true, created_at: 1, updated_at: 2 }
const rawTodo = { id: 3, title: 'T', description: null, due_date: null, completed: false, priority: 'low', calendar_id: 2, created_at: 1, updated_at: 2 }

describe('Tauri Event / Calendar / Todo Repository 分支覆盖', () => {
  beforeEach(() => mockSafeInvoke.mockReset())

  it('TauriEventRepository 查询、CRUD、WithSync 成功与 PLATFORM_UNAVAILABLE 分支', async () => {
    const repo = new TauriEventRepository()
    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.getAll()).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getAll()).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.getByCalendarId(2)).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getByCalendarId(2)).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.getByTimeRange(1, 200)).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getByTimeRange(1, 200)).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawEv)
    expect((await repo.create({ title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })).id).toBe('1')
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.create({ title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawEv)
    expect(await repo.update({ id: 1, title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })).toBeDefined()
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.update({ id: 1, title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(true)
    await repo.delete(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.delete(1)).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawEv)
    await repo.createWithSync({ title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.createWithSync({ title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawEv)
    await repo.updateWithSync({ id: 1, title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.updateWithSync({ id: 1, title: 'E', startTime: 100, endTime: 200, allDay: false, calendarId: 2 })).rejects.toBeInstanceOf(RepositoryError)

    // deleteWithSync 源码要求 result !== null（Rust 返回非 null 值才算成功）
    mockSafeInvoke.mockResolvedValueOnce(true as never)
    await repo.deleteWithSync(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.deleteWithSync(1)).rejects.toBeInstanceOf(RepositoryError)

    await repo.deleteByCalendarAndTimeRange('bad', 1, 2)
    expect(mockSafeInvoke).not.toHaveBeenCalledWith('delete_events_by_calendar_and_time_range', expect.anything())
    await repo.deleteByCalendarAndTimeRange('2', 1, 2)
    expect(mockSafeInvoke).toHaveBeenCalledWith('delete_events_by_calendar_and_time_range', { calendarId: 2, startTime: 1, endTime: 2 })

    expect(await repo.getByTimeRangeAndCalendars(1, 2, [])).toEqual([])
    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.getByTimeRangeAndCalendars(1, 2, ['2'])).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getByTimeRangeAndCalendars(1, 2, ['2'])).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(7)
    expect(await repo.getCount()).toBe(7)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getCount()).rejects.toBeInstanceOf(RepositoryError)

    expect(await repo.getUpcoming(5, [])).toEqual([])
    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.getUpcoming(5, ['2'])).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getUpcoming(5, ['2'])).rejects.toBeInstanceOf(RepositoryError)

    expect(await repo.search('q', 5, [])).toEqual([])
    mockSafeInvoke.mockResolvedValueOnce([rawEv])
    expect(await repo.search('q', 5, ['2'])).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.search('q', 5, ['2'])).rejects.toBeInstanceOf(RepositoryError)
  })

  it('TauriCalendarRepository 与 TauriTodoRepository 全方法成功/失败分支', async () => {
    const calRepo = new TauriCalendarRepository()
    mockSafeInvoke.mockResolvedValueOnce([rawCal])
    expect(await calRepo.getAll()).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(calRepo.getAll()).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawCal)
    await calRepo.create({ name: 'C', color: '#f00', type: 'local' })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(calRepo.create({ name: 'C', color: '#f00', type: 'local' })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawCal)
    await calRepo.update({ id: 2 })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(calRepo.update({ id: 2 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(undefined) // void 成功非 null
    await calRepo.delete(2)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(calRepo.delete(2)).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawCal)
    await calRepo.updateType({ id: 2, type: 'online', syncEnabled: true })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(calRepo.updateType({ id: 2, type: 'local', syncEnabled: false })).rejects.toBeInstanceOf(RepositoryError)

    const todoRepo = new TauriTodoRepository()
    mockSafeInvoke.mockResolvedValueOnce([rawTodo])
    expect(await todoRepo.getAll()).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(todoRepo.getAll()).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce([rawTodo])
    expect(await todoRepo.getByCalendarId(2)).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(todoRepo.getByCalendarId(2)).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawTodo)
    await todoRepo.create({ title: 't', calendarId: 2 })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(todoRepo.create({ title: 't', calendarId: 2 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(rawTodo)
    await todoRepo.update({ id: 3 })
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(todoRepo.update({ id: 3 })).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(true)
    await todoRepo.delete(3)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(todoRepo.delete(3)).rejects.toBeInstanceOf(RepositoryError)
  })
})

describe('TauriReminderRepository localStorage 队列与过期清理', () => {
  let repo: TauriReminderRepository

  beforeEach(() => {
    localStorage.clear()
    repo = new TauriReminderRepository()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('loadQueue / saveQueue 正常、空 items、坏 JSON 分支', async () => {
    expect(await repo.loadQueue()).toEqual([])
    await repo.saveQueue([{ id: '1', title: 'r' } as never])
    expect(await repo.loadQueue()).toHaveLength(1)
    localStorage.setItem('reminder_queue', '{}')
    expect(await repo.loadQueue()).toEqual([])
    localStorage.setItem('reminder_queue', '{bad')
    expect(await repo.loadQueue()).toEqual([])
  })

  it('发送标记、稍后提醒时间与已读状态判断', async () => {
    expect(await repo.isReminderSent('k1')).toBe(false)
    await repo.markReminderSent('k1')
    expect(await repo.isReminderSent('k1')).toBe(true)

    expect(await repo.getSnoozeTime('a')).toBeNull()
    await repo.setSnoozeTime('a', 12345)
    expect(await repo.getSnoozeTime('a')).toBe(12345)
    localStorage.setItem('reminder_snooze_bad', 'not-num')
    expect(await repo.getSnoozeTime('bad')).toBeNull()
    await repo.clearSnoozeTime('a')
    expect(await repo.getSnoozeTime('a')).toBeNull()

    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    expect(await repo.isReminderViewed('v1', 60000)).toBe(false)
    await repo.markReminderAsViewed('v1')
    expect(await repo.isReminderViewed('v1', 60000)).toBe(true)
    vi.spyOn(Date, 'now').mockReturnValue(now + 500)
    expect(await repo.isReminderViewed('v1', 100)).toBe(false)
    vi.restoreAllMocks()
    localStorage.setItem('reminder_viewed_bad', 'nan-value')
    expect(await repo.isReminderViewed('bad', 60000)).toBe(false)
  })

  it('cleanupExpiredRecords 间隔未到跳过、超期清理 sent 与 viewed', async () => {
    const now = 100 * 24 * 60 * 60 * 1000
    localStorage.setItem('reminder_last_cleanup_time', String(now - 1000))
    await repo.cleanupExpiredRecords(now)
    expect(localStorage.getItem('reminder_last_cleanup_time')).toBe(String(now - 1000))

    localStorage.removeItem('reminder_last_cleanup_time')
    localStorage.setItem(`reminder_sent_x_${now - 8 * 86400000}`, '1') // 8天前 -> 删
    localStorage.setItem(`reminder_sent_x_${now - 1000}`, '1') // 刚发 -> 留
    localStorage.setItem('reminder_sent_bad_nan', '1') // NaN -> 留
    localStorage.setItem('reminder_viewed_old', String(now - 2 * 3600000)) // 2小时前 -> 删
    localStorage.setItem('reminder_viewed_fresh', String(now - 1000)) // 1秒内 -> 留
    localStorage.setItem('reminder_viewed_nan', 'abc') // NaN -> 留
    localStorage.setItem('other_key', '1')

    await repo.cleanupExpiredRecords(now)
    expect(localStorage.getItem(`reminder_sent_x_${now - 8 * 86400000}`)).toBeNull()
    expect(localStorage.getItem(`reminder_sent_x_${now - 1000}`)).toBe('1')
    expect(localStorage.getItem('reminder_sent_bad_nan')).toBe('1')
    expect(localStorage.getItem('reminder_viewed_old')).toBeNull()
    expect(localStorage.getItem('reminder_viewed_fresh')).not.toBeNull()
    expect(localStorage.getItem('reminder_viewed_nan')).not.toBeNull()
    expect(localStorage.getItem('reminder_last_cleanup_time')).toBe(String(now))
  })
})

describe('TauriSettingsRepository DB 可用性、JSON 解析与本地迁移', () => {
  beforeEach(() => {
    localStorage.clear()
    mockSafeInvoke.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })

  afterEach(() => vi.restoreAllMocks())

  it('数据库不可用时返回默认设置', async () => {
    mockSafeInvoke.mockResolvedValue(null) // getSetting('__db_test__') 不抛错但返回 null
    // getSetting 不抛错视为可用，让 get_all_settings 返回 null 测默认值分支
    mockSafeInvoke.mockReset()
    mockSafeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_setting') return 'ok'
      return null
    })
    const repo = new TauriSettingsRepository()
    const s = await repo.loadAppSettings()
    expect(s).toBeDefined()
    const p = await repo.loadPopupSettings()
    expect(p).toBeDefined()
  })

  it('isDatabaseAvailable 抛错走缓存 false 并返回默认设置', async () => {
    mockSafeInvoke.mockImplementation(async () => { throw new Error('db down') })
    const repo = new TauriSettingsRepository()
    const s = await repo.loadAppSettings()
    expect(s.theme).toBeDefined()
    await repo.migrateFromLocalStorage() // dbAvailable=false 直接返回
  })

  it('loadSettings 合并合法 JSON 与非法 JSON 回退原字符串', async () => {
    mockSafeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_setting') return 'ok'
      if (cmd === 'get_all_settings') return [['app.theme', '"dark"'], ['app.customRaw', 'plain-string']]
      return undefined
    })
    const repo = new TauriSettingsRepository()
    const s = await repo.loadAppSettings() as unknown as Record<string, unknown>
    expect(s.theme).toBe('dark')
    expect(s.customRaw).toBe('plain-string')
    // 缓存已生效，再调 getSetting 次数不增加
    const callsBefore = mockSafeInvoke.mock.calls.filter(c => c[0] === 'get_setting').length
    await repo.loadPopupSettings()
    expect(mockSafeInvoke.mock.calls.filter(c => c[0] === 'get_setting').length).toBe(callsBefore)
  })

  it('节假日增删查接口成功与失败分支', async () => {
    const repo = new TauriSettingsRepository()
    mockSafeInvoke.mockResolvedValueOnce([{ date: '2026-01-01', name: '元旦', category: 'holiday' }])
    expect(await repo.getUserHolidays()).toHaveLength(1)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.getUserHolidays()).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce('ok')
    await repo.addUserHoliday('2026-05-01', '劳动', 'holiday')
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.addUserHoliday('2026-05-01', '劳动', 'holiday', 'api')).rejects.toBeInstanceOf(RepositoryError)

    mockSafeInvoke.mockResolvedValueOnce(true)
    expect(await repo.removeUserHoliday('2026-05-01', 'holiday')).toBe(true)
    mockSafeInvoke.mockResolvedValueOnce(null)
    await expect(repo.removeUserHoliday('2026-05-01', 'holiday')).rejects.toBeInstanceOf(RepositoryError)
  })

  it('migrateFromLocalStorage 幂等跳过、正常迁移与坏 JSON 容错', async () => {
    // 已有 DB 数据直接跳过
    mockSafeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_setting') return 'ok'
      if (cmd === 'get_all_settings') return [['app.theme', '"dark"']]
      return null
    })
    const r1 = new TauriSettingsRepository()
    await r1.migrateFromLocalStorage()
    expect(mockSafeInvoke.mock.calls.some(c => c[0] === 'set_setting')).toBe(false)

    // 空 DB + localStorage 完整数据（含部分坏 JSON）
    localStorage.setItem('app-settings', JSON.stringify({ theme: 'light', fontSize: 14 }))
    localStorage.setItem('popup-settings', '{bad-json')
    localStorage.setItem('user-holidays', JSON.stringify({ holidays: { '2026-01-01': '元旦' }, makeupDays: { '2026-01-02': '补班' } }))
    const migrated: string[] = []
    mockSafeInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'get_setting') return 'ok'
      if (cmd === 'get_all_settings') return []
      if (cmd === 'set_setting') { migrated.push(String(args?.key)); return null }
      if (cmd === 'add_user_holiday') { return undefined }
      return null
    })
    const r2 = new TauriSettingsRepository()
    await r2.migrateFromLocalStorage()
    expect(migrated).toContain('app.theme')
    expect(migrated).toContain('app.fontSize')

    // 三个都坏 JSON 的分支
    localStorage.setItem('app-settings', '{bad1')
    localStorage.setItem('popup-settings', '{bad2')
    localStorage.setItem('user-holidays', '{bad3')
    const r3 = new TauriSettingsRepository()
    await r3.migrateFromLocalStorage()
  })
})

describe('broadcast / holidayData / helpers / connectivity 工具函数覆盖', () => {
  it('broadcast 设置与窗口切换广播、过滤与取消监听', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const sCb = vi.fn()
    const wCb = vi.fn()
    const listeners: Array<(ev: { data: unknown }) => void> = []
    const addSpy = vi.spyOn(settingsChannel, 'addEventListener').mockImplementation((_type: string, fn: unknown) => {
      listeners.push(fn as (ev: { data: unknown }) => void)
    })
    const removeSpy = vi.spyOn(settingsChannel, 'removeEventListener').mockImplementation(() => {})

    const offS = onSettingsChange(sCb)
    const offW = onWindowToggleRequest(wCb)

    broadcastSettingsChange('theme', 'dark')
    broadcastWindowToggleRequest({ windowLabel: 'main', action: 'toggle' } as never)

    const fire = (data: unknown) => listeners.forEach(fn => fn({ data }))
    fire(null)
    fire({ type: 'other' })
    fire({ type: 'settings-change', key: 'k', value: 1 })
    fire({ type: 'window-toggle-request', windowLabel: 'w' })

    expect(sCb).toHaveBeenCalledWith('k', 1)
    expect(sCb).toHaveBeenCalledTimes(1)
    expect(wCb).toHaveBeenCalledTimes(1)

    offS()
    offW()
    expect(removeSpy).toHaveBeenCalledTimes(2)
    addSpy.mockRestore()
    removeSpy.mockRestore()

    // postMessage 抛错走 catch
    const spy = vi.spyOn(settingsChannel, 'postMessage').mockImplementation(() => { throw new Error('closed') })
    broadcastSettingsChange('x', 1)
    broadcastWindowToggleRequest({} as never)
    expect(spy).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })

  it('holidayData 增删改查、导入导出与不可变拷贝', () => {
    holidayData.addHoliday('2099-01-01', '测试节')
    expect(holidayData.getAllHolidays()['2099-01-01']).toBe('测试节')
    holidayData.addMakeupDay('2099-01-02', '测试补班')
    expect(holidayData.getAllMakeupDays()['2099-01-02']).toBe('测试补班')

    const copy = holidayData.getAllHolidays()
    copy['2099-01-01'] = '被改'
    expect(holidayData.getAllHolidays()['2099-01-01']).toBe('测试节')

    const exported = holidayData.exportHolidayData()
    expect(exported.holidays['2099-01-01']).toBe('测试节')
    expect(exported.makeupDays['2099-01-02']).toBe('测试补班')

    holidayData.importHolidayData({ holidays: { '2099-02-01': '导入节' }, makeupDays: { '2099-02-02': '导入补' } })
    expect(holidayData.getAllHolidays()['2099-02-01']).toBe('导入节')
    holidayData.importHolidayData({}) // 空字段不报错

    holidayData.removeHoliday('2099-01-01')
    holidayData.removeHoliday('2099-02-01')
    holidayData.removeMakeupDay('2099-01-02')
    holidayData.removeMakeupDay('2099-02-02')
    expect(holidayData.getAllHolidays()['2099-01-01']).toBeUndefined()
  })

  it('helpers 防抖、节流、ID、平台 UA 判断', async () => {
    vi.useFakeTimers()
    const fn = vi.fn()
    const deb = helpers.debounce(fn, 100)
    deb(1)
    deb(2)
    vi.advanceTimersByTime(120)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledWith(2)

    const th = helpers.throttle(fn, 100)
    th('a')
    th('b')
    expect(fn).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(110)
    th('c')
    expect(fn).toHaveBeenCalledTimes(3)
    vi.useRealTimers()

    expect(helpers.clamp(15, 0, 10)).toBe(10)
    expect(helpers.clamp(-1, 0, 10)).toBe(0)
    expect(helpers.deepClone({ a: [1] })).toEqual({ a: [1] })
    expect(helpers.generateId('pre')).toMatch(/^pre_\d+_/)

    const uaDesc = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
    for (const [ua, expected] of [
      ['Windows NT 10.0', 'win'],
      ['Macintosh Intel Mac OS X', 'mac'],
      ['Linux Android 14', 'android'],
      ['iPhone OS 17', 'ios'],
    ] as const) {
      Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true })
      expect(helpers.isWindows()).toBe(expected === 'win')
      expect(helpers.isMacOS()).toBe(expected === 'mac')
      expect(helpers.isAndroid()).toBe(expected === 'android')
      expect(helpers.isIOS()).toBe(expected === 'ios')
    }
    Object.defineProperty(window, '__TAURI__', { value: {}, configurable: true })
    expect(helpers.isTauri()).toBe(true)
    delete (window as unknown as Record<string, unknown>).__TAURI__
    expect(helpers.isTauri()).toBe(false)
    if (uaDesc) Object.defineProperty(navigator, 'userAgent', uaDesc)
  })

  it('connectivity 覆盖 health 成功、HEAD 降级、GET 兜底、异常与平台关键字', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const run = async (apiBehavior: (url: string, init?: { method?: string }) => unknown, platBehavior: () => unknown) => {
      fetchMock.mockImplementation(async (input: string, init?: { method?: string }) => {
        if (String(input).startsWith('http://plat')) return platBehavior()
        return apiBehavior(String(input), init)
      })
      return connectivity.checkConnectivity('http://api', 'http://plat')
    }

    // 1. health ok + 平台含关键字
    const r1 = await run(() => ({ ok: true, status: 200 }), () => ({ ok: true, status: 200, text: async () => '小河日历' }))
    expect(r1.apiUrl.reachable).toBe(true)
    expect(r1.platformUrl.keywordFound).toBe(true)

    // 2. health 404 -> HEAD 200；平台无关键字
    const r2 = await run(
      (_url, init) => (init?.method === 'HEAD' ? { status: 200 } : { ok: false, status: 404 }),
      () => ({ ok: true, status: 200, text: async () => '其他' }),
    )
    expect(r2.apiUrl.reachable).toBe(true)
    expect(r2.platformUrl.keywordFound).toBe(false)

    // 3. health 500 -> HEAD 503 -> 不可达；平台 HTTP 500
    const r3 = await run(
      (_url, init) => (init?.method === 'HEAD' ? { status: 503 } : { ok: false, status: 500 }),
      () => ({ ok: false, status: 500 }),
    )
    expect(r3.apiUrl.reachable).toBe(false)
    expect(r3.apiUrl.error).toContain('503')
    expect(r3.platformUrl.error).toBe('HTTP 500')

    // 4. health 404 -> HEAD 抛错 -> GET 200 成功；平台 text() 抛错回退 keywordFound=null
    let headFailed = false
    const r4 = await run(
      (_url, init) => {
        if (init?.method === 'HEAD') { headFailed = true; throw new Error('head fail') }
        if (headFailed) return { status: 200 }
        return { ok: false, status: 404 }
      },
      () => ({ ok: true, status: 200, text: async () => { throw new Error('cors body') } }),
    )
    expect(r4.apiUrl.reachable).toBe(true)
    expect(r4.platformUrl.keywordFound).toBeNull()

    // 5. health 直接抛错 / GET 也失败 / 平台抛错 -> 内层 catch 包装为「请求失败」
    const r5 = await run(
      () => { throw new Error('h') },
      () => { throw new Error('p') },
    )
    expect(r5.apiUrl.reachable).toBe(false)
    expect(r5.apiUrl.error).toBe('Error: 请求失败')
    expect(r5.platformUrl.reachable).toBe(false)

    // 6. GET 兜底也失败 -> 同样走内层 catch
    let headTried = false
    const r6 = await run(
      (_url, init) => {
        if (init?.method === 'HEAD') { headTried = true; throw new Error('head') }
        if (headTried) throw new Error('get')
        return { ok: false, status: 404 }
      },
      () => ({ ok: true, status: 200, text: async () => '小河日历' }),
    )
    expect(r6.apiUrl.reachable).toBe(false)
    expect(r6.platformUrl.keywordFound).toBe(true)

    vi.unstubAllGlobals()
  })
})
