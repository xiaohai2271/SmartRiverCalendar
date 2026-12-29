import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as tauri from '@/utils/tauri'

const mockInvoke = vi.fn()
const mockAutoEnable = vi.fn()
const mockAutoDisable = vi.fn()
const mockAutoIsEnabled = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/plugin-autostart', () => ({
  enable: (...args: unknown[]) => mockAutoEnable(...args),
  disable: (...args: unknown[]) => mockAutoDisable(...args),
  isEnabled: (...args: unknown[]) => mockAutoIsEnabled(...args),
}))

function setTauriEnv(enabled: boolean) {
  if (enabled) {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, writable: true, configurable: true })
  } else {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  }
}

const rawCal = {
  id: 3, name: '工作', color: '#ff0000', type: 'caldav', account_id: 7,
  visible: true, sync_enabled: false, created_at: 100, updated_at: 200,
}
const rawEvent = {
  id: 11, title: '会议', description: null, start_time: 1000, end_time: 2000,
  all_day: false, calendar_id: 3, color: null, reminder: null,
  repeat_rule: null, location: null, external_id: null, created_at: 100, updated_at: 200,
}
const rawTodo = {
  id: 5, title: '买牛奶', description: null, due_date: null, completed: false,
  priority: 'high', calendar_id: 3, created_at: 100, updated_at: 200,
}
const rawAccount = {
  id: 7, type: 'caldav', server_url: 'https://cal.example.com', username: 'u',
  encrypted_password: 'enc', display_name: null, enabled: true, created_at: 1, updated_at: 2,
}

describe('tauri.ts 工具函数全量分支覆盖', () => {
  beforeEach(() => {
    setTauriEnv(true)
    mockInvoke.mockReset().mockResolvedValue(null)
    mockAutoEnable.mockReset().mockResolvedValue(undefined)
    mockAutoDisable.mockReset().mockResolvedValue(undefined)
    mockAutoIsEnabled.mockReset().mockResolvedValue(true)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('isTauri 在有/无 __TAURI_INTERNALS__ 时返回正确布尔值', () => {
    expect(tauri.isTauri()).toBe(true)
    setTauriEnv(false)
    expect(tauri.isTauri()).toBe(false)
  })

  it('safeInvoke 非 Tauri 返回 null，异常返回 null，成功返回数据', async () => {
    setTauriEnv(false)
    expect(await tauri.safeInvoke('cmd')).toBeNull()
    setTauriEnv(true)
    mockInvoke.mockResolvedValueOnce({ ok: 1 })
    expect(await tauri.safeInvoke('cmd', { a: 1 })).toEqual({ ok: 1 })
    mockInvoke.mockRejectedValueOnce(new Error('boom'))
    expect(await tauri.safeInvoke('cmd')).toBeNull()
  })

  it('transformCalendar / transformEvent / transformTodo / transformAccount 空值与解析分支', () => {
    expect(tauri.transformCalendar(rawCal).accountId).toBe('7')
    expect(tauri.transformCalendar({ ...rawCal, account_id: null }).accountId).toBeUndefined()

    const evFull = tauri.transformEvent({
      ...rawEvent, description: 'desc', color: '#0f0', reminder: 15,
      repeat_rule: '{"freq":"DAILY"}', location: '北京', external_id: 'ext',
    })
    expect(evFull.repeatRule).toEqual({ freq: 'DAILY' })
    expect(evFull.location).toBe('北京')
    expect(tauri.transformEvent({ ...rawEvent, repeat_rule: '{bad json' }).repeatRule).toBeUndefined()
    expect(tauri.transformEvent(rawEvent).reminder).toBeUndefined()

    expect(tauri.transformTodo({ ...rawTodo, description: 'd', due_date: 500 }).dueDate).toBe(500)
    expect(tauri.transformTodo(rawTodo).dueDate).toBeUndefined()

    expect(tauri.transformAccount(rawAccount).displayName).toBeUndefined()
    expect(tauri.transformAccount({ ...rawAccount, display_name: '显示名' }).displayName).toBe('显示名')
  })

  it('日历 CRUD 参数默认值与返回映射', async () => {
    mockInvoke.mockResolvedValueOnce([rawCal])
    expect(await tauri.invokeGetCalendars()).toHaveLength(1)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeGetCalendars()).toEqual([])

    mockInvoke.mockResolvedValueOnce(rawCal)
    expect(await tauri.invokeCreateCalendar({ name: '工作', color: '#f00', type: 'local' })).not.toBeNull()
    expect(mockInvoke).toHaveBeenLastCalledWith('create_calendar', {
      name: '工作', color: '#f00', calendarType: 'local', accountId: null, visible: true, syncEnabled: false,
    })
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeCreateCalendar({ name: 'a', color: '#fff', type: 'local', accountId: 9, visible: false, syncEnabled: true })).toBeNull()

    mockInvoke.mockResolvedValueOnce(rawCal)
    await tauri.invokeUpdateCalendar({ id: 3, name: '新名' })
    expect(mockInvoke).toHaveBeenLastCalledWith('update_calendar', {
      id: 3, name: '新名', color: null, visible: null, syncEnabled: null,
    })
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeUpdateCalendar({ id: 3, color: '#123', visible: true, syncEnabled: false })).toBeNull()

    // invokeDeleteCalendar 判定 result !== null；undefined !== null 为 true（Tauri void 返回序列化为 null，这里测 null 分支）
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeDeleteCalendar(3)).toBe(false)
    mockInvoke.mockResolvedValueOnce(undefined)
    expect(await tauri.invokeDeleteCalendar(3)).toBe(true)
    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.invokeDeleteCalendar(3)).toBe(true)
  })

  it('事件 CRUD 参数默认值与返回映射', async () => {
    mockInvoke.mockResolvedValueOnce([rawEvent])
    expect(await tauri.invokeGetEvents()).toHaveLength(1)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeGetEvents()).toEqual([])
    mockInvoke.mockResolvedValueOnce([rawEvent])
    expect(await tauri.invokeGetEventsByCalendar(3)).toHaveLength(1)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeGetEventsByCalendar(3)).toEqual([])

    mockInvoke.mockResolvedValueOnce(rawEvent)
    await tauri.invokeCreateEvent({ title: 't', startTime: 1, endTime: 2, allDay: true, calendarId: 3 })
    expect(mockInvoke).toHaveBeenLastCalledWith('create_event', {
      title: 't', description: null, startTime: 1, endTime: 2, allDay: true, calendarId: 3,
      color: null, reminder: null, repeatRule: null, location: null, externalId: null,
    })
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeCreateEvent({
      title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 3,
      description: 'd', color: 'c', reminder: 5, repeatRule: 'r', location: 'l', externalId: 'e',
    })).toBeNull()

    mockInvoke.mockResolvedValueOnce(rawEvent)
    await tauri.invokeUpdateEvent({ id: 11, title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 3 })
    expect(mockInvoke).toHaveBeenLastCalledWith('update_event', expect.objectContaining({ id: 11, reminder: null }))
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeUpdateEvent({ id: 11, title: 't', startTime: 1, endTime: 2, allDay: false, calendarId: 3 })).toBeNull()

    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.invokeDeleteEvent(11)).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeDeleteEvent(11)).toBe(false)
  })

  it('待办 CRUD 参数默认值与返回映射', async () => {
    mockInvoke.mockResolvedValueOnce([rawTodo])
    expect(await tauri.invokeGetTodos()).toHaveLength(1)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeGetTodos()).toEqual([])

    mockInvoke.mockResolvedValueOnce(rawTodo)
    await tauri.invokeCreateTodo({ title: 'x', calendarId: 3 })
    expect(mockInvoke).toHaveBeenLastCalledWith('create_todo', {
      title: 'x', description: null, dueDate: null, completed: null, priority: null, calendarId: 3,
    })
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeCreateTodo({ title: 'x', calendarId: 3, description: 'd', dueDate: 1, completed: true, priority: 'low' })).toBeNull()

    mockInvoke.mockResolvedValueOnce(rawTodo)
    await tauri.invokeUpdateTodo({ id: 5, completed: false })
    expect(mockInvoke).toHaveBeenLastCalledWith('update_todo', {
      id: 5, title: null, description: null, dueDate: null, completed: false, priority: null, calendarId: null,
    })
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeUpdateTodo({ id: 5, title: 't', description: 'd', dueDate: 1, priority: 'high', calendarId: 2 })).toBeNull()

    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.invokeDeleteTodo(5)).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeDeleteTodo(5)).toBe(false)
  })

  it('账号与外部连接工具函数分支', async () => {
    mockInvoke.mockResolvedValueOnce([rawAccount])
    expect(await tauri.invokeGetAllDbAccounts()).toHaveLength(1)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeGetAllDbAccounts()).toEqual([])

    // safeInvokeWithResult
    setTauriEnv(false)
    expect(await tauri.safeInvokeWithResult('connect_exchange')).toEqual({ success: false, error: 'Tauri 环境不可用' })
    setTauriEnv(true)
    mockInvoke.mockResolvedValueOnce({ success: true })
    expect(await tauri.safeInvokeWithResult('cmd')).toEqual({ success: true })
    mockInvoke.mockRejectedValueOnce(new Error('网络超时'))
    expect(await tauri.safeInvokeWithResult('cmd')).toEqual({ success: false, error: '网络超时' })
    mockInvoke.mockRejectedValueOnce('纯字符串错误')
    expect(await tauri.safeInvokeWithResult('cmd')).toEqual({ success: false, error: '纯字符串错误' })

    mockInvoke.mockResolvedValueOnce({ success: true })
    await tauri.invokeConnectExchange(null, 'u', 'p')
    expect(mockInvoke).toHaveBeenLastCalledWith('connect_exchange', { server_url: null, username: 'u', password: 'p' })
    mockInvoke.mockResolvedValueOnce({ success: true })
    await tauri.invokeConnectCalDAV('https://s', 'u', 'p')
    expect(mockInvoke).toHaveBeenLastCalledWith('connect_caldav', { serverUrl: 'https://s', username: 'u', password: 'p' })

    mockInvoke.mockResolvedValueOnce([{ id: '1', read_only: true }, { id: '2', read_only: false }])
    const cals = await tauri.invokeGetExternalCalendars({ id: 1, type: 'caldav', serverUrl: 's', username: 'u', encryptedPassword: 'e' })
    expect(cals?.[0].readOnly).toBe(true)
    expect(cals?.[1].readOnly).toBe(false)
    mockInvoke.mockResolvedValueOnce([{ id: '3' }])
    const calsDefault = await tauri.invokeGetExternalCalendars({})
    expect(calsDefault?.[0].readOnly).toBe(false)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.invokeGetExternalCalendars({})).toBeNull()

    mockInvoke.mockResolvedValueOnce([rawAccount])
    expect(await tauri.invokeGetAllAccounts()).toHaveLength(1)

    await tauri.invokeDeleteAccount('12')
    expect(mockInvoke).toHaveBeenLastCalledWith('delete_db_account', { id: 12 })
    await tauri.invokeDeleteAccount(8)
    expect(mockInvoke).toHaveBeenLastCalledWith('delete_db_account', { id: 8 })
    for (const bad of ['', 'abc', '0', -2, 1.5]) {
      await expect(tauri.invokeDeleteAccount(bad)).rejects.toThrow('无效的账号 ID')
    }
  })

  it('自启动设置与查询的成功/失败/非 Tauri 分支', async () => {
    setTauriEnv(false)
    expect(await tauri.setAutostart(true)).toBe(false)
    expect(await tauri.getAutostartEnabled()).toBe(false)
    setTauriEnv(true)
    expect(await tauri.setAutostart(true)).toBe(true)
    expect(mockAutoEnable).toHaveBeenCalled()
    expect(await tauri.setAutostart(false)).toBe(true)
    expect(mockAutoDisable).toHaveBeenCalled()
    mockAutoEnable.mockRejectedValueOnce(new Error('权限不足'))
    expect(await tauri.setAutostart(true)).toBe(false)
    expect(await tauri.getAutostartEnabled()).toBe(true)
    mockAutoIsEnabled.mockRejectedValueOnce(new Error('查询失败'))
    expect(await tauri.getAutostartEnabled()).toBe(false)
  })

  it('窗口控制与置顶/自动隐藏包装函数', async () => {
    await tauri.minimizeToTray()
    expect(mockInvoke).toHaveBeenLastCalledWith('minimize_to_tray', undefined)
    await tauri.showMainWindow()
    expect(mockInvoke).toHaveBeenLastCalledWith('show_main_window', undefined)
    await tauri.hideMainWindow()
    expect(mockInvoke).toHaveBeenLastCalledWith('hide_main_window', undefined)

    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.isWindowVisible()).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.isWindowVisible()).toBe(false)
    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.toggleAlwaysOnTop()).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.toggleAlwaysOnTop()).toBe(false)
    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.getAlwaysOnTop()).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.getAlwaysOnTop()).toBe(false)
    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.toggleAutoHide()).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.toggleAutoHide()).toBe(false)
    mockInvoke.mockResolvedValueOnce(true)
    expect(await tauri.getAutoHide()).toBe(true)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.getAutoHide()).toBe(false)
  })

  it('时钟钩子旧兼容接口与状态接口', async () => {
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.getClockHookStatus()).toBe('未启用')
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.isClockHookAvailable()).toBe(false)
    await tauri.syncPopupLogicalSize(340, 480)
    expect(mockInvoke).toHaveBeenLastCalledWith('sync_popup_logical_size', { width: 340, height: 480 })

    const info = { enabled: true, available: true, method: 'uia', clockCount: 1 }
    mockInvoke.mockResolvedValueOnce(info)
    expect(await tauri.getClockHookStatusInfo()).toEqual(info)
    setTauriEnv(false)
    expect((await tauri.getClockHookStatusInfo()).enabled).toBe(false)
    expect((await tauri.setClockHookEnabled(true)).enabled).toBe(false)
  })

  it('调试、API 配置与日志级别函数的非 Tauri 与 null 分支', async () => {
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.debugGetTableSchema()).toEqual([])
    mockInvoke.mockResolvedValueOnce([{ name: 't', columns: [] }])
    expect(await tauri.debugGetTableSchema()).toHaveLength(1)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.debugGetTableData('t')).toEqual([])
    mockInvoke.mockResolvedValueOnce([{ a: 1 }])
    expect(await tauri.debugGetTableData('t')).toEqual([{ a: 1 }])
    await tauri.debugOpenDevTools()
    expect(mockInvoke).toHaveBeenLastCalledWith('debug_open_devtools', undefined)
    mockInvoke.mockResolvedValueOnce(null)
    expect(await tauri.debugGetLogs()).toEqual([])
    mockInvoke.mockResolvedValueOnce([{ message: 'm' }])
    expect(await tauri.debugGetLogs()).toHaveLength(1)
    await tauri.debugClearLogs()
    expect(mockInvoke).toHaveBeenLastCalledWith('debug_clear_logs', undefined)

    setTauriEnv(false)
    expect(await tauri.getApiConfig()).toBeNull()
    expect(await tauri.switchApiConfig('a', 'b')).toBeNull()
    expect(await tauri.getLogLevel()).toBeNull()
    expect(await tauri.setLogLevel('info')).toBeNull()

    setTauriEnv(true)
    mockInvoke.mockResolvedValueOnce({ apiUrl: 'u', platformUrl: 'p' })
    expect(await tauri.getApiConfig()).toEqual({ apiUrl: 'u', platformUrl: 'p' })
    mockInvoke.mockResolvedValueOnce({ success: true, apiUrl: 'u2', platformUrl: 'p2' })
    expect(await tauri.switchApiConfig('u2', 'p2')).toEqual({ success: true, apiUrl: 'u2', platformUrl: 'p2' })
    mockInvoke.mockResolvedValueOnce('debug')
    expect(await tauri.getLogLevel()).toBe('debug')
    mockInvoke.mockResolvedValueOnce('warn')
    expect(await tauri.setLogLevel('warn')).toBe('warn')
  })
})
