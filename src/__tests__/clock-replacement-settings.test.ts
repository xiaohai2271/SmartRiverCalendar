import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

enableAutoUnmount(afterEach)

const mockSetClockHookEnabled = vi.fn()
const mockGetClockHookStatusInfo = vi.fn()

vi.mock('../utils/tauri', () => ({
  isTauri: vi.fn(() => true),
  getAutostartEnabled: vi.fn(() => Promise.resolve(false)),
  setAutostart: vi.fn(() => Promise.resolve(true)),
  setClockHookEnabled: (...args: unknown[]) => mockSetClockHookEnabled(...args),
  getClockHookStatusInfo: (...args: unknown[]) => mockGetClockHookStatusInfo(...args),
  syncPopupLogicalSize: vi.fn(() => Promise.resolve()),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}))

vi.mock('../composables/useCalendarPopup', () => ({
  setPopupWindowSize: vi.fn(() => Promise.resolve()),
}))

vi.mock('@/platform/provider', () => ({
  usePlatform: () => ({
    settingsRepo: {
      loadAppSettings: vi.fn().mockResolvedValue({}),
      saveAppSettings: vi.fn().mockResolvedValue(undefined),
      loadPopupSettings: vi.fn().mockResolvedValue({}),
      savePopupSettings: vi.fn().mockResolvedValue(undefined),
      getUserHolidays: vi.fn().mockResolvedValue([]),
      addUserHoliday: vi.fn(),
      removeUserHoliday: vi.fn(),
    },
  }),
  useCapabilities: () => ({
    hasLocalDatabase: true,
    hasOfflineMode: true,
    hasClockHook: true,
  }),
}))

vi.mock('@/services/settings', () => ({
  isDatabaseAvailable: vi.fn(() => true),
  getUserHolidays: vi.fn().mockResolvedValue([]),
  addUserHoliday: vi.fn(),
  removeUserHoliday: vi.fn(),
}))

import ReminderTab from '../components/settings/ReminderTab.vue'
import SystemTab from '../components/settings/SystemTab.vue'
import { useSettingsStore } from '../stores/settings'

describe('系统时钟替换系统日历 — 设置开关（合并为单一开关、即时生效、失败回滚）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockSetClockHookEnabled.mockReset()
    mockGetClockHookStatusInfo.mockReset()
    mockGetClockHookStatusInfo.mockResolvedValue({ enabled: false, available: false, method: '', clockCount: 0 })
  })

  it('ReminderTab 合并为单一替换开关，不再暴露独立的阻止系统弹窗子开关', async () => {
    const wrapper = mount(ReminderTab)
    await flushPromises()
    expect(wrapper.text()).toContain('点击系统时钟打开日历面板（替代系统日历）')
    expect(wrapper.text()).not.toContain('阻止系统日历弹窗')
  })

  it('开启开关调用 setClockHookEnabled(true) 并展示后端定位方式（无需重启）', async () => {
    mockSetClockHookEnabled.mockResolvedValue({ enabled: true, available: true, method: 'UI 自动化定位', clockCount: 1 })
    const wrapper = mount(ReminderTab)
    await flushPromises()
    const store = useSettingsStore()

    await wrapper.find('[data-testid="clock-hook-toggle"]').setValue(true)
    await flushPromises()

    expect(mockSetClockHookEnabled).toHaveBeenCalledWith(true)
    expect(store.settings.clockHookEnabled).toBe(true)
    expect(wrapper.text()).toContain('UI 自动化定位')
  })

  it('关闭开关立即调用 setClockHookEnabled(false) 恢复系统原生日历', async () => {
    mockSetClockHookEnabled.mockResolvedValue({ enabled: false, available: false, method: '', clockCount: 0 })
    const store = useSettingsStore()
    await store.updateSettings({ clockHookEnabled: true })
    const wrapper = mount(ReminderTab)
    await flushPromises()

    const input = wrapper.find('[data-testid="clock-hook-toggle"]')
    ;(input.element as HTMLInputElement).checked = false
    await input.trigger('change')
    await flushPromises()

    expect(mockSetClockHookEnabled).toHaveBeenCalledWith(false)
    expect(store.settings.clockHookEnabled).toBe(false)
  })

  it('开启失败（如安全软件拦截钩子）时回滚开关并显示错误原因', async () => {
    mockSetClockHookEnabled.mockRejectedValue(new Error('SetWindowsHookExW 被拦截'))
    const wrapper = mount(ReminderTab)
    await flushPromises()
    const store = useSettingsStore()

    await wrapper.find('[data-testid="clock-hook-toggle"]').setValue(true)
    await flushPromises()

    expect(store.settings.clockHookEnabled).toBe(false)
    expect(wrapper.text()).toContain('SetWindowsHookExW 被拦截')
  })

  it('SystemTab 同样使用合并后的单一开关并处理开启失败回滚', async () => {
    mockSetClockHookEnabled.mockRejectedValue(new Error('无权限安装钩子'))
    const wrapper = mount(SystemTab)
    await flushPromises()
    const store = useSettingsStore()
    expect(wrapper.text()).not.toContain('阻止系统日历弹窗')

    await wrapper.find('[data-testid="clock-hook-toggle"]').setValue(true)
    await flushPromises()

    expect(mockSetClockHookEnabled).toHaveBeenCalledWith(true)
    expect(store.settings.clockHookEnabled).toBe(false)
    expect(wrapper.text()).toContain('无权限安装钩子')
  })
})
