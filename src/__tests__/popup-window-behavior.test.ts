import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

// ==================== Mock Tauri 底层 API ====================
const mockInvoke = vi.fn().mockResolvedValue(undefined)
const mockTauriEmit = vi.fn().mockResolvedValue(undefined)

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args)
}))

vi.mock('@tauri-apps/api/event', () => ({
  emit: (...args: unknown[]) => mockTauriEmit(...args),
  listen: vi.fn(() => Promise.resolve(() => {}))
}))

vi.mock('@tauri-apps/api/window', () => ({
  availableMonitors: vi.fn().mockResolvedValue([
    { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } }
  ]),
  PhysicalPosition: class FakePhysicalPosition {
    x: number
    y: number
    constructor(x: number, y: number) {
      this.x = x
      this.y = y
    }
  },
  LogicalSize: class FakeLogicalSize {
    width: number
    height: number
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
    }
  }
}))

// 当前模拟窗口实例（供 getByLabel 与 getCurrentWebviewWindow 共用）
let mockWin: ReturnType<typeof createMockWindow>
let focusListener: ((e: { payload: boolean }) => void) | null = null
let settingsBroadcastHandler: ((key: string, value: unknown) => void) | null = null

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: {
    getByLabel: vi.fn(async () => mockWin)
  },
  getCurrentWebviewWindow: () => mockWin
}))

vi.mock('../utils/broadcast', () => ({
  onSettingsChange: vi.fn((cb: (key: string, value: unknown) => void) => {
    settingsBroadcastHandler = cb
    return () => { settingsBroadcastHandler = null }
  }),
  broadcastSettingsChange: vi.fn()
}))

const mockLoadAppSettings = vi.fn().mockResolvedValue({ theme: 'light' })
const mockLoadPopupSettings = vi.fn().mockResolvedValue({})

vi.mock('@/platform/provider', () => ({
  usePlatform: () => ({
    eventRepo: {
      getByTimeRangeAndCalendars: vi.fn().mockResolvedValue([]),
      getByTimeRange: vi.fn().mockResolvedValue([])
    },
    calendarRepo: {
      getAll: vi.fn().mockResolvedValue([{ id: '1', name: '默认日历', color: '#4A90D9', visible: true, type: 'local' }]),
      create: vi.fn()
    },
    todoRepo: {
      getAll: vi.fn().mockResolvedValue([])
    },
    settingsRepo: {
      loadAppSettings: mockLoadAppSettings,
      saveAppSettings: vi.fn(),
      loadPopupSettings: mockLoadPopupSettings,
      savePopupSettings: vi.fn().mockResolvedValue(undefined)
    }
  }),
  useCapabilities: () => ({ dataPriority: 'local-first' })
}))

import { usePopupSettingsStore } from '../stores/popupSettings'
import { useTodoStore } from '../stores/todo'
import { resetPopupState, showCalendarPopup, hideCalendarPopup, setPopupWindowSize } from '../composables/useCalendarPopup'
import CalendarPopupView from '../views/CalendarPopupView.vue'
import PopupCalendarGrid from '../components/popup/PopupCalendarGrid.vue'
import CalendarDisplayTab from '../components/settings/CalendarDisplayTab.vue'
import PopupTab from '../components/settings/PopupTab.vue'
import { broadcastSettingsChange } from '../utils/broadcast'

function createMockWindow() {
  const state = {
    visible: false,
    focused: true,
    x: 1200,
    y: 480,
    width: 340,
    height: 480
  }
  return {
    label: 'calendar-popup',
    _state: state,
    show: vi.fn(async () => { state.visible = true }),
    hide: vi.fn(async () => { state.visible = false }),
    setFocus: vi.fn(async () => { state.focused = true }),
    isFocused: vi.fn(async () => state.focused),
    isVisible: vi.fn(async () => state.visible),
    outerPosition: vi.fn(async () => ({ x: state.x, y: state.y })),
    innerPosition: vi.fn(async () => ({ x: state.x, y: state.y })),
    innerSize: vi.fn(async () => ({ width: state.width, height: state.height })),
    outerSize: vi.fn(async () => ({ width: state.width, height: state.height })),
    setSize: vi.fn(async (size: { width: number; height: number }) => {
      state.width = size.width
      state.height = size.height
    }),
    setPosition: vi.fn(async (pos: { x: number; y: number }) => {
      state.x = pos.x
      state.y = pos.y
    }),
    onFocusChanged: vi.fn(async (cb: (e: { payload: boolean }) => void) => {
      focusListener = cb
      return () => { focusListener = null }
    })
  }
}

const mountStubs = {
  PopupDateInfo: true,
  PopupMonthNav: true,
  PopupCalendarGrid: true,
  PopupYearMonthPicker: true
}

enableAutoUnmount(afterEach)

describe('精简面板窗口显隐与同步（不再依赖 set_popup_window_rect IPC）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockInvoke.mockClear().mockResolvedValue(undefined)
    mockTauriEmit.mockClear().mockResolvedValue(undefined)
    mockWin = createMockWindow()
    resetPopupState()
  })

  afterEach(() => {
    resetPopupState()
    vi.useRealTimers()
  })

  it('showCalendarPopup 定位、显示并聚焦小面板，同步托盘菜单勾选且不调用矩形同步 IPC', async () => {
    await showCalendarPopup('Primary', { left: 1800, top: 1040, right: 1900, bottom: 1080 })

    expect(mockInvoke).not.toHaveBeenCalledWith('set_popup_window_rect', expect.anything())
    expect(mockWin.setPosition).toHaveBeenCalled()
    expect(mockWin.show).toHaveBeenCalled()
    expect(mockWin.setFocus).toHaveBeenCalled()
    expect(mockTauriEmit).toHaveBeenCalledWith('popup-visibility-changed', { visible: true })
  })

  it('非 Windows 命令抛错不影响 show 与 hide 显示隐藏', async () => {
    mockInvoke.mockRejectedValue(new Error('command not found'))
    await expect(showCalendarPopup()).resolves.toBeUndefined()
    expect(mockWin.show).toHaveBeenCalled()
    expect(mockWin.setFocus).toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(250)
    await expect(hideCalendarPopup({ force: true })).resolves.toBeUndefined()
    expect(mockWin.hide).toHaveBeenCalled()
  })

  it('hideCalendarPopup 隐藏窗口并发送可见性广播同步托盘菜单，不再写旧矩形 IPC', async () => {
    mockWin._state.visible = true
    await hideCalendarPopup({ force: true })

    expect(mockWin.hide).toHaveBeenCalled()
    expect(mockInvoke).not.toHaveBeenCalledWith('set_popup_window_rect', expect.anything())
    expect(mockTauriEmit).toHaveBeenCalledWith('calendar-popup-visibility-changed', { visible: false })
    expect(mockTauriEmit).toHaveBeenCalledWith('popup-visibility-changed', { visible: false })
  })

  it('setPopupWindowSize 开启 onlyIfChanged + reposition:false 时尺寸未变不调用 setSize/setPosition', async () => {
    mockWin._state.width = 340
    mockWin._state.height = 480
    await setPopupWindowSize('medium', { onlyIfChanged: true, reposition: false })
    expect(mockWin.setSize).not.toHaveBeenCalled()
    expect(mockWin.setPosition).not.toHaveBeenCalled()
  })

  it('setPopupWindowSize 尺寸变化且 reposition:false 时保持原位置（不挪到右下角）', async () => {
    mockWin._state.width = 340
    mockWin._state.height = 480
    mockWin._state.x = 1000
    mockWin._state.y = 450
    await setPopupWindowSize('large', { onlyIfChanged: true, reposition: false })
    expect(mockWin.setSize).toHaveBeenCalledWith(expect.objectContaining({ width: 400, height: 560 }))
    expect(mockWin.setPosition).not.toHaveBeenCalled()
    expect(mockWin._state.x).toBe(1000)
  })
})

describe('CalendarPopupView 焦点自动隐藏、统一隐藏入口、设置广播与当日待办', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    mockInvoke.mockReset().mockImplementation(async (cmd: string) => {
      if (cmd === 'request_blur_hide_popup') {
        if (mockWin._state.focused || !mockWin._state.visible) return false
        mockWin._state.visible = false
        mockWin.hide()
        return true
      }
      return undefined
    })
    mockTauriEmit.mockClear().mockResolvedValue(undefined)
    mockLoadAppSettings.mockClear().mockResolvedValue({ theme: 'light' })
    mockLoadPopupSettings.mockClear().mockResolvedValue({})
    mockWin = createMockWindow()
    focusListener = null
    settingsBroadcastHandler = null
    resetPopupState()
  })

  afterEach(() => {
    resetPopupState()
    vi.useRealTimers()
  })

  async function mountPopupView() {
    const wrapper = mount(CalendarPopupView, {
      global: {
        stubs: {
          ...mountStubs,
          PopupContextMenu: {
            props: ['visible', 'hasEvents', 'hasTodos'],
            template: '<div class="ctx-menu" :data-has-todos="hasTodos" />'
          }
        }
      }
    })
    await flushPromises()
    // 跨过启动 300ms 初始焦点保护期
    vi.advanceTimersByTime(350)
    await flushPromises()
    return wrapper
  }

  it('onFocusChanged：获得焦点时不重复调用 win.setFocus() 也不重定位窗口', async () => {
    await mountPopupView()
    mockWin.setFocus.mockClear()
    mockWin.setPosition.mockClear()

    expect(focusListener).toBeDefined()
    focusListener!({ payload: true })
    await flushPromises()

    expect(mockWin.setFocus).not.toHaveBeenCalled()
    expect(mockWin.setPosition).not.toHaveBeenCalled()
    expect(mockWin.setSize).not.toHaveBeenCalled()
  })

  it('窗口挂载与获焦时不调用 setSize/setPosition（尺寸由 Rust 控制器在隐藏态一次设好，防布局跳动）', async () => {
    mockWin.setSize.mockClear()
    mockWin.setPosition.mockClear()
    await mountPopupView()
    focusListener!({ payload: true })
    await flushPromises()
    expect(mockWin.setSize).not.toHaveBeenCalled()
    expect(mockWin.setPosition).not.toHaveBeenCalled()
  })

  it('失焦自动隐藏：打开 300ms 保护期内的初始 blur 被忽略', async () => {
    const wrapper = mount(CalendarPopupView, {
      global: { stubs: { ...mountStubs, PopupContextMenu: true } }
    })
    await flushPromises()
    // 尚在挂载后 300ms 内
    expect(focusListener).toBeDefined()
    focusListener!({ payload: false })
    mockWin._state.focused = false
    vi.advanceTimersByTime(300)
    await flushPromises()

    expect(mockWin.hide).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('失焦自动隐藏：短暂 blur 后 150ms 内恢复焦点不隐藏', async () => {
    await mountPopupView()
    mockWin.hide.mockClear()

    focusListener!({ payload: false })
    vi.advanceTimersByTime(80)
    mockWin._state.focused = true
    focusListener!({ payload: true })
    await flushPromises()

    vi.advanceTimersByTime(300)
    await flushPromises()
    expect(mockWin.hide).not.toHaveBeenCalled()
  })

  it('失焦自动隐藏：持续失焦 150ms 后交由 Rust 主线程唯一写入者 request_blur_hide_popup 执行隐藏', async () => {
    await mountPopupView()
    mockWin.hide.mockClear()
    mockWin._state.visible = true
    mockWin._state.focused = false
    // 模拟 Rust 主线程控制器判定允许隐藏并执行 hide
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'request_blur_hide_popup') {
        mockWin._state.visible = false
        return true
      }
      return undefined
    })

    focusListener!({ payload: false })
    vi.advanceTimersByTime(149)
    await flushPromises()
    expect(mockInvoke).not.toHaveBeenCalledWith('request_blur_hide_popup')

    vi.advanceTimersByTime(50)
    await flushPromises()

    expect(mockInvoke).toHaveBeenCalledWith('request_blur_hide_popup')
    expect(mockInvoke).not.toHaveBeenCalledWith('set_popup_window_rect', expect.anything())
  })

  it('失焦自动隐藏：后端返回 false（处于手动切换保护期或刚点击时钟）时不隐藏，防竞态', async () => {
    await mountPopupView()
    mockWin._state.visible = true
    mockWin._state.focused = false
    mockInvoke.mockResolvedValue(false)

    focusListener!({ payload: false })
    vi.advanceTimersByTime(200)
    await flushPromises()

    expect(mockInvoke).toHaveBeenCalledWith('request_blur_hide_popup')
    expect(mockWin.hide).not.toHaveBeenCalled()
  })

  it('失焦 150ms 后若 isFocused 又变回 true 则不隐藏', async () => {
    await mountPopupView()
    mockWin.hide.mockClear()
    mockWin._state.focused = false
    focusListener!({ payload: false })

    // 未触发 focus 事件但 isFocused 查询时已恢复
    vi.advanceTimersByTime(100)
    mockWin._state.focused = true
    vi.advanceTimersByTime(100)
    await flushPromises()
    expect(mockWin.hide).not.toHaveBeenCalled()
  })

  it('Escape 键统一走 hideCalendarPopup（清空 rect 并同步托盘 checked）', async () => {
    await mountPopupView()
    mockWin.hide.mockClear()
    mockWin._state.visible = true

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    vi.advanceTimersByTime(50)
    await flushPromises()

    expect(mockWin.hide).toHaveBeenCalledTimes(1)
    expect(mockInvoke).not.toHaveBeenCalledWith('set_popup_window_rect', expect.anything())
    expect(mockTauriEmit).toHaveBeenCalledWith('popup-visibility-changed', { visible: false })
  })

  it('onSettingsChange 收到布尔开关与 popupWindowSize 广播时写回 popupSettings store 并实时响应', async () => {
    await mountPopupView()
    const store = usePopupSettingsStore()
    expect(typeof settingsBroadcastHandler).toBe('function')

    settingsBroadcastHandler!('popupShowSolarTerm', false)
    settingsBroadcastHandler!('popupCalendarShowLunar', false)
    settingsBroadcastHandler!('popupShowEvents', false)
    await flushPromises()

    expect(store.settings.popupShowSolarTerm).toBe(false)
    expect(store.settings.popupCalendarShowLunar).toBe(false)
    expect(store.settings.popupShowEvents).toBe(false)

    // 尺寸变更触发 applyWindowSize（不重定位到右下角）
    mockWin.setPosition.mockClear()
    settingsBroadcastHandler!('popupWindowSize', 'small')
    await flushPromises()
    expect(store.settings.popupWindowSize).toBe('small')
    expect(mockWin.setPosition).not.toHaveBeenCalled()
  })

  it('hasTodosOnSelectedDate：右键日期有当天未完成待办时返回 true，已完成或无待办时 false', async () => {
    const todoStore = useTodoStore()
    const today = new Date()
    today.setHours(10, 0, 0, 0)
    const ts = today.getTime()
    todoStore.todos = [
      { id: 'todo1', title: '今日待办', dueDate: ts, completed: false, priority: 'medium', calendarId: '1', createdAt: ts, updatedAt: ts },
      { id: 'todo2', title: '明日待办', dueDate: ts + 86400_000, completed: false, priority: 'low', calendarId: '1', createdAt: ts, updatedAt: ts }
    ]
    todoStore.isInitialized = true

    const wrapper = await mountPopupView()

    // 通过键盘或直接触发子组件 context-menu 事件打开指定日期的右键菜单
    const gridStub = wrapper.findComponent({ name: 'PopupCalendarGrid' })
    // stub 为 true 时找不到组件 name，直接从 DOM stub 触发或使用 emitted 事件
    void gridStub
    const calendarGrid = wrapper.findAllComponents({ name: 'Stub' })
    void calendarGrid

    // 从模板中找到渲染的 popup-calendar-grid 根组件 VM 触发事件
    const vmChildren = (wrapper.vm as unknown as { $: { subTree: { component?: unknown } } })
    void vmChildren

    // 直接触发 render 出的组件事件：通过 findAllComponents 按模板匹配
    const gridComp = wrapper.findComponent(PopupCalendarGrid)
    expect(gridComp.exists()).toBe(true)
    gridComp.vm.$emit('context-menu', { date: new Date(today), x: 20, y: 20 })
    await flushPromises()

    expect(wrapper.find('.ctx-menu').attributes('data-has-todos')).toBe('true')

    // 标记完成后变 false
    todoStore.todos[0].completed = true
    await flushPromises()
    expect(wrapper.find('.ctx-menu').attributes('data-has-todos')).toBe('false')
  })
})

describe('PopupCalendarGrid 农历节日/节气/节假日开关控制格子显示', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('popupShowHoliday 为 false 时隐藏节假日文字与补班徽标；popupShowSolarTerm 为 false 时回退为农历日期文字', async () => {
    // 选择一个已知节气日期：2026-06-21 夏至（周日，同时含周末休徽标），再测法定节假日的开关
    const store = usePopupSettingsStore()
    store.settings.popupCalendarShowLunar = true
    store.settings.popupShowSolarTerm = true

    // 2026 年 1 月 1 日为元旦（节假日）与小寒前非节气日
    const currentDate = new Date(2026, 0, 15)
    const wrapper = mount(PopupCalendarGrid, {
      props: { currentDate, size: 'medium' }
    })
    await flushPromises()

    const hasHolidayBadge = () => wrapper.findAll('span.badge').some(b => b.attributes('title') === '元旦')
    expect(hasHolidayBadge()).toBe(true)

    store.settings.popupShowHoliday = false
    await flushPromises()
    expect(hasHolidayBadge()).toBe(false)

    // 测试节气开关：2026-01-05 为小寒
    const janMonth = new Date(2026, 0, 15)
    store.settings.popupShowHoliday = true
    store.settings.popupShowSolarTerm = true
    await wrapper.setProps({ currentDate: janMonth })
    await flushPromises()
    expect(wrapper.html()).toContain('小寒')

    store.settings.popupShowSolarTerm = false
    await flushPromises()
    expect(wrapper.html()).not.toContain('小寒')
  })
})

describe('精简面板设置 UI：updatePopupSettings 广播与恢复默认', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    mockLoadPopupSettings.mockResolvedValue({})
    vi.mocked(broadcastSettingsChange).mockClear()
  })

  it('CalendarDisplayTab 开关变更与窗口尺寸下拉调用 updatePopupSettings 并广播', async () => {
    const store = usePopupSettingsStore()
    await store.loadPopupSettings()
    const updateSpy = vi.spyOn(store, 'updatePopupSettings')

    const wrapper = mount(CalendarDisplayTab)
    const toggle = wrapper.find('[data-testid="popup-toggle-lunar"]')
    await toggle.setValue(false)
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledWith({ popupShowLunar: false })
    expect(broadcastSettingsChange).toHaveBeenCalledWith('popupShowLunar', false)

    const select = wrapper.find('[data-testid="popup-window-size-select"]')
    expect(select.exists()).toBe(true)
    await select.setValue('large')
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledWith({ popupWindowSize: 'large' })
    expect(broadcastSettingsChange).toHaveBeenCalledWith('popupWindowSize', 'large')
  })

  it('CalendarDisplayTab「恢复默认设置」按钮调用 resetPopupSettings 并广播差异设置', async () => {
    const store = usePopupSettingsStore()
    await store.loadPopupSettings()
    await store.updatePopupSettings({ popupShowLunar: false, popupWindowSize: 'large' })
    vi.mocked(broadcastSettingsChange).mockClear()
    const resetSpy = vi.spyOn(store, 'resetPopupSettings')

    const wrapper = mount(CalendarDisplayTab)
    await wrapper.find('[data-testid="reset-popup-settings-btn"]').trigger('click')
    await flushPromises()

    expect(resetSpy).toHaveBeenCalled()
    expect(store.settings.popupShowLunar).toBe(true)
    expect(store.settings.popupWindowSize).toBe('medium')
    expect(broadcastSettingsChange).toHaveBeenCalledWith('popupShowLunar', true)
    expect(broadcastSettingsChange).toHaveBeenCalledWith('popupWindowSize', 'medium')
  })

  it('PopupTab 提供尺寸下拉与开关广播（不再使用裸 savePopupSettings）', async () => {
    const store = usePopupSettingsStore()
    await store.loadPopupSettings()
    const saveSpy = vi.spyOn(store, 'savePopupSettings')
    const updateSpy = vi.spyOn(store, 'updatePopupSettings')

    const wrapper = mount(PopupTab)
    await wrapper.find('[data-testid="popup-tab-window-size-select"]').setValue('small')
    await flushPromises()

    expect(updateSpy).toHaveBeenCalledWith({ popupWindowSize: 'small' })
    expect(saveSpy).not.toHaveBeenCalled()
  })
})
