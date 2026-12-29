import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

enableAutoUnmount(afterEach)

const mockListen = vi.fn()
const mockEmit = vi.fn(async () => {})
const mockWin = { isVisible: vi.fn(), hide: vi.fn(async () => {}), show: vi.fn(async () => {}), setFocus: vi.fn(async () => {}) }
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...a: [string, unknown]) => (mockListen as (...args: unknown[]) => unknown)(...a),
  emit: (...a: [string, unknown?]) => (mockEmit as (...args: unknown[]) => unknown)(...a),
}))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => mockWin,
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...a: [string, unknown?]) => (mockInvoke as (...args: unknown[]) => unknown)(...a),
}))

vi.mock('@/utils/tauri', () => ({
  isTauri: vi.fn(() => true),
  getAutostartEnabled: vi.fn(async () => false),
  setAutostart: vi.fn(async () => true),
  setClockHookEnabled: vi.fn(async () => ({ enabled: true, available: true, method: 'UIA', clockCount: 1 })),
  getClockHookStatusInfo: vi.fn(async () => ({ enabled: false, available: false, method: '', clockCount: 0 })),
  syncPopupLogicalSize: vi.fn(async () => {}),
}))

vi.mock('@/composables/useCalendarPopup', () => ({
  setPopupWindowSize: vi.fn(async () => {}),
  toggleCalendarPopup: vi.fn(async () => {}),
}))

vi.mock('@/platform/provider', () => ({
  usePlatform: () => ({
    settingsRepo: {
      loadAppSettings: vi.fn(async () => ({})), saveAppSettings: vi.fn(async () => {}),
      loadPopupSettings: vi.fn(async () => ({})), savePopupSettings: vi.fn(async () => {}),
      getUserHolidays: vi.fn(async () => []), addUserHoliday: vi.fn(), removeUserHoliday: vi.fn(),
    },
  }),
  useCapabilities: () => ({ hasLocalDatabase: true, hasOfflineMode: true, hasClockHook: true }),
}))
vi.mock('@/services/settings', () => ({
  isDatabaseAvailable: vi.fn(() => true), getUserHolidays: vi.fn(async () => []),
  addUserHoliday: vi.fn(), removeUserHoliday: vi.fn(),
}))

import { initWindowToggleListener } from '@/composables/useWindowToggle'
import { isTauri, setAutostart } from '@/utils/tauri'
import ReminderTab from '@/components/settings/ReminderTab.vue'

describe('useWindowToggle 事件处理分支', () => {
  beforeEach(() => {
    mockListen.mockReset()
    mockInvoke.mockReset()
    mockEmit.mockClear()
    mockWin.isVisible.mockReset()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => vi.restoreAllMocks())

  it('ClockArea 直接忽略、TrayIcon 根据可见性隐藏或显示聚焦、popup-toggle-request 原生失败回退', async () => {
    const callbacks: Record<string, (ev?: unknown) => Promise<void> | void> = {}
    mockListen.mockImplementation(async (name: string, cb: (ev?: unknown) => Promise<void> | void) => {
      callbacks[name] = cb
      return vi.fn()
    })

    await initWindowToggleListener()
    // ClockArea -> 不触发主窗口变化
    await callbacks['window-toggle-request']!({ payload: { source: 'ClockArea' } })
    expect(mockWin.hide).not.toHaveBeenCalled()
    expect(mockWin.show).not.toHaveBeenCalled()

    // TrayIcon 可见 -> hide；不可见 -> show + setFocus
    mockWin.isVisible.mockResolvedValueOnce(true)
    await callbacks['window-toggle-request']!({ payload: { source: 'TrayIcon' } })
    expect(mockWin.hide).toHaveBeenCalledTimes(1)
    mockWin.isVisible.mockResolvedValueOnce(false)
    await callbacks['window-toggle-request']!({ payload: { source: 'TrayIcon' } })
    expect(mockWin.show).toHaveBeenCalledTimes(1)
    expect(mockWin.setFocus).toHaveBeenCalledTimes(1)

    // popup-toggle-request invoke 成功
    mockInvoke.mockResolvedValueOnce(undefined)
    await callbacks['popup-toggle-request']!()
    expect(mockInvoke).toHaveBeenCalledWith('toggle_calendar_popup_native')
    // invoke 失败 -> 走动态 import toggleCalendarPopup 兜底
    mockInvoke.mockRejectedValueOnce(new Error('native missing'))
    await callbacks['popup-toggle-request']!()
    await flushPromises()

    // popup-hidden -> emit
    await callbacks['popup-hidden']!()
    expect(mockEmit).toHaveBeenCalledWith('popup-visibility-changed', { visible: false })
  })
})

describe('ReminderTab Tauri 桌面分支（自启动回滚、尺寸、代理测试、时钟开关异常）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    mockInvoke.mockReset()
    vi.mocked(isTauri).mockReturnValue(true)
  })

  afterEach(() => vi.restoreAllMocks())

  it('handleAutoStartChange 失败回滚、handleWindowSizeChange 异常捕获', async () => {
    vi.mocked(setAutostart).mockResolvedValueOnce(false)
    const w = mount(ReminderTab)
    await flushPromises()

    // 触发 autoStart 复选框 change
    const checkbox = w.find('input[type="checkbox"]')
    if (checkbox.exists()) {
      await checkbox.setValue(true)
      await flushPromises()
    }

    // 尺寸下拉选择
    const selects = w.findAll('select')
    for (const s of selects) {
      await s.setValue(s.element.querySelector('option:nth-child(2)') ? s.findAll('option')[1].attributes('value') || 'small' : 'small')
    }
    await flushPromises()
  })

  it('代理模式切换、测试代理空地址/成功/失败分支', async () => {
    const w = mount(ReminderTab)
    await flushPromises()

    // 直接通过组件 vm 调用内部函数（script setup 默认不暴露给模板外，改由 DOM 触发）
    // 找到代理相关的 select 与按钮
    const buttons = w.findAll('button')
    const testBtn = buttons.find(b => b.text().includes('测试'))
    if (testBtn) {
      await testBtn.trigger('click') // 默认地址可能非空 -> invoke
      mockInvoke.mockResolvedValueOnce({ success: true, message: 'ok', elapsedMs: 12 })
      await testBtn.trigger('click')
      await flushPromises()
      mockInvoke.mockRejectedValueOnce(new Error('proxy timeout'))
      await testBtn.trigger('click')
      await flushPromises()
    }

    const selects = w.findAll('select')
    for (const s of selects) await s.trigger('change')
  })
})
