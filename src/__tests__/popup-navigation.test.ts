import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, defineComponent, provide } from 'vue'
import { routerKey } from 'vue-router'
import {
  createPopupNavigationHandler,
  type PopupNavigationDeps
} from '../composables/usePopupNavigation'
import {
  usePendingNavigation,
  parseLocalDateStr,
  getLocalDayRange
} from '../composables/usePendingNavigation'
import type { CalendarEvent, Todo } from '../types'

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: { getByLabel: vi.fn().mockResolvedValue(null) },
  getCurrentWebviewWindow: () => ({ label: 'main' })
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve())
}))

const mockEventRepo = {
  getByTimeRange: vi.fn(),
  getAll: vi.fn(),
  getByTimeRangeAndCalendars: vi.fn().mockResolvedValue([])
}
const mockTodoRepo = {
  getAll: vi.fn().mockResolvedValue([])
}

vi.mock('@/platform/provider', () => ({
  usePlatform: () => ({
    eventRepo: mockEventRepo,
    todoRepo: mockTodoRepo,
    calendarRepo: { getAll: vi.fn().mockResolvedValue([]) },
    settingsRepo: { loadAppSettings: vi.fn().mockResolvedValue({}) }
  }),
  useCapabilities: () => ({ dataPriority: 'local-first' })
}))

import CalendarView from '../views/CalendarView.vue'
import TodosView from '../views/TodosView.vue'
import { useTodoStore } from '../stores/todo'

function makeEvent(id: string, startTime: number, title = `事件${id}`): CalendarEvent {
  return {
    id,
    title,
    startTime,
    endTime: startTime + 3600_000,
    allDay: false,
    calendarId: '1',
    createdAt: startTime,
    updatedAt: startTime
  }
}

describe('parseLocalDateStr 本地日期解析', () => {
  it('按本地时区解析 YYYY-MM-DD 不偏移日期', () => {
    const d = parseLocalDateStr('2026-12-29')
    expect(d).not.toBeNull()
    expect(d!.getFullYear()).toBe(2026)
    expect(d!.getMonth()).toBe(11)
    expect(d!.getDate()).toBe(29)
  })

  it('非法日期（2月30日、13月、乱字符串、空值）返回 null 且不抛异常', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(parseLocalDateStr('2026-02-30')).toBeNull()
    expect(parseLocalDateStr('2026-13-01')).toBeNull()
    expect(parseLocalDateStr('2026-1-5')).toBeNull()
    expect(parseLocalDateStr('not-a-date')).toBeNull()
    expect(parseLocalDateStr('')).toBeNull()
    expect(parseLocalDateStr(undefined)).toBeNull()
    expect(warnSpy).toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('getLocalDayRange 返回当天 00:00:00 到 23:59:59.999 的本地时间戳', () => {
    const range = getLocalDayRange('2026-05-20')!
    expect(new Date(range.start).getHours()).toBe(0)
    expect(new Date(range.end).getHours()).toBe(23)
    expect(range.end - range.start).toBe(24 * 3600 * 1000 - 1)
  })
})

describe('createPopupNavigationHandler 弹窗与提醒导航分发', () => {
  let push: ReturnType<typeof vi.fn>
  let deps: PopupNavigationDeps
  let handler: ReturnType<typeof createPopupNavigationHandler>
  let pendingNav: ReturnType<typeof usePendingNavigation>
  let locateState: { view: string; date?: Date; selected?: Date }
  let notify: ReturnType<typeof vi.fn>

  beforeEach(() => {
    pendingNav = usePendingNavigation()
    pendingNav.resetIntentForTest()
    push = vi.fn().mockResolvedValue(undefined)
    notify = vi.fn()
    locateState = { view: 'month' }
    mockEventRepo.getByTimeRange.mockReset().mockResolvedValue([])
    mockEventRepo.getAll.mockReset().mockResolvedValue([])

    deps = {
      router: { push: push as never },
      calendarStore: {
        events: [],
        setView: (v) => { locateState.view = v },
        navigateToDate: (d) => { locateState.date = d },
        selectDate: (d) => { locateState.selected = d }
      },
      todoStore: {
        todos: [],
        initialize: vi.fn().mockResolvedValue(undefined)
      },
      pendingNav,
      eventRepo: {
        getByTimeRange: (s, e) => mockEventRepo.getByTimeRange(s, e),
        getAll: () => mockEventRepo.getAll()
      },
      notify: notify as unknown as (message: string) => void
    }
    handler = createPopupNavigationHandler(deps)
  })

  it('createEvent：跳转日历页并发布预填日期的事件创建意图', async () => {
    await handler.handlePopupNavigate({ action: 'createEvent', date: '2026-12-31' })
    expect(push).toHaveBeenCalledWith('/calendar')
    expect(pendingNav.intent.value).toMatchObject({ target: 'event-create', date: '2026-12-31' })
  })

  it('createEvent：非法日期不跳转也不发布意图', async () => {
    await handler.handlePopupNavigate({ action: 'createEvent', date: '2026-02-30' })
    expect(push).not.toHaveBeenCalled()
    expect(pendingNav.intent.value).toBeNull()
  })

  it('viewEvents：跳转日历页并切换到日视图定位当天', async () => {
    await handler.handlePopupNavigate({ action: 'viewEvents', date: '2026-08-15' })
    expect(push).toHaveBeenCalledWith('/calendar')
    expect(locateState.view).toBe('day')
    expect(locateState.date?.getDate()).toBe(15)
    expect(locateState.date?.getMonth()).toBe(7)
    expect(locateState.selected?.getDate()).toBe(15)
  })

  it('viewEventDetail：内存找到事件时定位当天并发布详情意图', async () => {
    const ts = new Date(2026, 3, 10, 14, 0).getTime()
    deps.calendarStore.events.push(makeEvent('e1', ts))
    await handler.handlePopupNavigate({ action: 'viewEventDetail', date: '2026-04-10', eventId: 'e1' })
    expect(locateState.view).toBe('day')
    expect(locateState.date?.getDate()).toBe(10)
    expect(pendingNav.intent.value).toMatchObject({ target: 'event-detail', itemId: 'e1', date: '2026-04-10' })
  })

  it('viewEventDetail：内存未找到时通过 eventRepo.getByTimeRange 当天范围查到', async () => {
    const ts = new Date(2026, 3, 10, 9, 0).getTime()
    mockEventRepo.getByTimeRange.mockResolvedValue([makeEvent('e2', ts)])
    await handler.handlePopupNavigate({ action: 'viewEventDetail', date: '2026-04-10', eventId: 'e2' })
    expect(mockEventRepo.getByTimeRange).toHaveBeenCalledWith(
      expect.any(Number),
      expect.any(Number)
    )
    expect(pendingNav.intent.value).toMatchObject({ target: 'event-detail', itemId: 'e2' })
  })

  it('viewEventDetail：仍找不到事件时提示并仅定位当天，不崩溃不发布详情意图', async () => {
    await handler.handlePopupNavigate({ action: 'viewEventDetail', date: '2026-04-10', eventId: 'missing' })
    expect(locateState.view).toBe('day')
    expect(notify).toHaveBeenCalled()
    expect(pendingNav.intent.value).toBeNull()
  })

  it('createTodo：跳转待办页并发布预填截止日期意图', async () => {
    await handler.handlePopupNavigate({ action: 'createTodo', date: '2026-12-29' })
    expect(push).toHaveBeenCalledWith('/todos')
    expect(pendingNav.intent.value).toMatchObject({ target: 'todo-create', date: '2026-12-29' })
  })

  it('viewTodos：跳转待办页并发布截止日期过滤意图', async () => {
    await handler.handlePopupNavigate({ action: 'viewTodos', date: '2026-12-29' })
    expect(push).toHaveBeenCalledWith('/todos')
    expect(pendingNav.intent.value).toMatchObject({ target: 'todo-due-date', date: '2026-12-29' })
  })

  it('viewTodos：非法日期忽略并告警', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await handler.handlePopupNavigate({ action: 'viewTodos', date: '2026-11-31' })
    expect(push).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('openMain：跳转首页 /', async () => {
    await handler.handlePopupNavigate({ action: 'openMain', date: '2026-12-29' })
    expect(push).toHaveBeenCalledWith('/')
  })

  it('提醒查看事件（无 date 参数）：通过 getAll 找到后定位事件实际日期并发布详情意图', async () => {
    const ts = new Date(2026, 5, 18, 10, 0).getTime()
    mockEventRepo.getAll.mockResolvedValue([makeEvent('rem-e', ts)])
    await handler.handleReminderView({ action: 'view', itemId: 'rem-e', type: 'event' })
    expect(locateState.date?.getFullYear()).toBe(2026)
    expect(locateState.date?.getMonth()).toBe(5)
    expect(locateState.date?.getDate()).toBe(18)
    expect(pendingNav.intent.value).toMatchObject({ target: 'event-detail', itemId: 'rem-e' })
  })

  it('提醒查看事件找不到时不崩溃并提示', async () => {
    await handler.handleReminderView({ action: 'view', itemId: 'none', type: 'event' })
    expect(notify).toHaveBeenCalled()
    expect(pendingNav.intent.value).toBeNull()
  })

  it('提醒查看待办：先初始化 todoStore，找到后跳转并发布详情意图', async () => {
    deps.todoStore.todos.push({ id: 't9' })
    await handler.handleReminderView({ action: 'view', itemId: 't9', type: 'todo' })
    expect(deps.todoStore.initialize).toHaveBeenCalled()
    expect(push).toHaveBeenCalledWith('/todos')
    expect(pendingNav.intent.value).toMatchObject({ target: 'todo-detail', itemId: 't9' })
  })

  it('提醒查看待办找不到时提示且不崩溃', async () => {
    await handler.handleReminderView({ action: 'view', itemId: 'missing-todo', type: 'todo' })
    expect(notify).toHaveBeenCalled()
    expect(pendingNav.intent.value).toBeNull()
  })

  it('连续触发相同意图会产生递增 nonce，不会被跳过', async () => {
    await handler.handlePopupNavigate({ action: 'createTodo', date: '2026-12-29' })
    const firstNonce = pendingNav.intent.value?.nonce
    // 模拟视图已消费清空
    pendingNav.clearIntent(firstNonce)
    await handler.handlePopupNavigate({ action: 'createTodo', date: '2026-12-29' })
    expect(pendingNav.intent.value?.nonce).toBeGreaterThan(firstNonce!)
  })
})

describe('视图层消费一次性导航意图', () => {
  enableAutoUnmount(afterEach)

  beforeEach(() => {
    setActivePinia(createPinia())
    const pendingNav = usePendingNavigation()
    pendingNav.resetIntentForTest()
    mockEventRepo.getByTimeRange.mockReset().mockResolvedValue([])
    mockEventRepo.getAll.mockReset().mockResolvedValue([])
  })

  const stubs = {
    MonthView: true,
    WeekView: true,
    DayView: true,
    YearView: true,
    ColorPicker: true,
    Transition: { template: '<div><slot /></div>' }
  }

  function makeTestRouter(initialPath = '/calendar') {
    return {
      currentRoute: { value: { path: initialPath, fullPath: initialPath, query: {}, params: {} } },
      push: vi.fn().mockResolvedValue(undefined),
      replace: vi.fn().mockResolvedValue(undefined),
      afterEach: vi.fn(() => () => {}),
      resolve: vi.fn((p: string) => ({ path: p })),
      options: { routes: [] }
    }
  }

  async function mountCalendar(options: { stubs?: Record<string, unknown> } = {}) {
    const testRouter = makeTestRouter('/calendar')
    const { h } = await import('vue')
    const Wrapper = defineComponent({
      setup() {
        provide(routerKey, testRouter as never)
        return () => h(CalendarView)
      }
    })
    return mount(Wrapper, {
      global: {
        stubs: options.stubs ? { ...stubs, ...options.stubs } : stubs
      }
    })
  }

  it('CalendarView：组件后挂载时 immediate 消费 event-create 意图，预填日期并只消费一次', async () => {
    const pendingNav = usePendingNavigation()
    pendingNav.publishIntent({ target: 'event-create', date: '2026-12-25' })

    const wrapper = await mountCalendar()
    await flushPromises()

    const dateInputs = wrapper.findAll('input[type="date"]')
    expect(wrapper.find('[data-testid="event-modal"]').exists()).toBe(true)
    expect((dateInputs[0].element as HTMLInputElement).value).toBe('2026-12-25')
    expect(pendingNav.tryConsume(pendingNav.intent.value!.nonce)).toBeNull()

    // 关闭弹窗后即使意图引用仍在，已消费 nonce 也不会重复触发
    await wrapper.find('[data-testid="event-cancel-btn"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="event-modal"]').exists()).toBe(false)
  })

  it('CalendarView：已在当前路由再次触发 event-create 时重新打开新建弹窗并更新日期', async () => {
    const pendingNav = usePendingNavigation()
    const wrapper = await mountCalendar()
    await flushPromises()

    pendingNav.publishIntent({ target: 'event-create', date: '2027-01-05' })
    await flushPromises()
    expect(pendingNav.intent.value?.nonce).toBe(1)
    expect(wrapper.find('[data-testid="event-modal"]').exists()).toBe(true)
    expect((wrapper.findAll('input[type="date"]')[0].element as HTMLInputElement).value).toBe('2027-01-05')

    await wrapper.find('[data-testid="event-cancel-btn"]').trigger('click')
    await flushPromises()

    pendingNav.publishIntent({ target: 'event-create', date: '2027-02-14' })
    await flushPromises()
    expect(wrapper.find('[data-testid="event-modal"]').exists()).toBe(true)
    expect((wrapper.findAll('input[type="date"]')[0].element as HTMLInputElement).value).toBe('2027-02-14')
  })

  it('CalendarView：event-detail 意图打开只读详情弹窗（从 eventRepo 兜底查询）', async () => {
    const ts = new Date(2026, 11, 20, 10, 0).getTime()
    mockEventRepo.getByTimeRange.mockResolvedValue([makeEvent('ev-99', ts, '年度复盘会')])
    const pendingNav = usePendingNavigation()
    pendingNav.publishIntent({ target: 'event-detail', itemId: 'ev-99', date: '2026-12-20' })

    const wrapper = await mountCalendar({
      stubs: { EventDetailModal: { props: ['visible', 'event'], template: '<div v-if="visible" class="mock-detail">{{ event?.title }}</div>' } }
    })
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('年度复盘会')
    })
    expect(pendingNav.tryConsume(pendingNav.intent.value!.nonce)).toBeNull()
  })

  it('TodosView：todo-create 预填截止日期，todo-due-date 过滤并支持点击标签清除', async () => {
    const todoStore = useTodoStore()
    const d1 = new Date(2026, 11, 29).getTime()
    const d2 = new Date(2026, 11, 30).getTime()
    const initialTodos: Todo[] = [
      { id: '1', title: '写总结', dueDate: d1, completed: false, priority: 'high', calendarId: '1', createdAt: d1, updatedAt: d1 },
      { id: '2', title: '健身', dueDate: d2, completed: false, priority: 'low', calendarId: '1', createdAt: d2, updatedAt: d2 }
    ]
    todoStore.todos = initialTodos
    mockTodoRepo.getAll.mockResolvedValueOnce(initialTodos)

    const pendingNav = usePendingNavigation()
    pendingNav.publishIntent({ target: 'todo-due-date', date: '2026-12-29' })

    const wrapper = mount(TodosView, {
      global: {
        stubs: { ContextMenu: true, ConfirmPopover: true, TodoDetailModal: true, TransitionGroup: { template: '<div><slot /></div>' } }
      }
    })
    await nextTick()

    expect(wrapper.findAll('[data-testid="todo-item"]').length).toBe(1)
    const tag = wrapper.find('[data-testid="due-date-filter-tag"]')
    expect(tag.exists()).toBe(true)
    expect(tag.text()).toContain('12月29日截止')

    await tag.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="due-date-filter-tag"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="todo-item"]').length).toBe(2)

    // todo-create 预填
    pendingNav.publishIntent({ target: 'todo-create', date: '2026-12-29' })
    await nextTick()
    const input = wrapper.find('input[type="date"]').element as HTMLInputElement
    expect(input.value).toBe('2026-12-29')
  })

  it('TodosView：todo-detail 意图打开对应待办详情，找不到时不崩溃', async () => {
    const todoStore = useTodoStore()
    const d1 = new Date(2026, 11, 29).getTime()
    const initialTodos: Todo[] = [
      { id: 't-1', title: '买牛奶', dueDate: d1, completed: false, priority: 'medium', calendarId: '1', createdAt: d1, updatedAt: d1 }
    ]
    todoStore.todos = initialTodos
    mockTodoRepo.getAll.mockResolvedValueOnce(initialTodos)

    const pendingNav = usePendingNavigation()
    pendingNav.publishIntent({ target: 'todo-detail', itemId: 't-1' })

    const wrapper = mount(TodosView, {
      global: {
        stubs: {
          ContextMenu: true,
          ConfirmPopover: true,
          TransitionGroup: { template: '<div><slot /></div>' },
          TodoDetailModal: { props: ['visible', 'todo'], template: '<div class="mock-todo-detail">{{ visible ? todo?.title : "" }}</div>' }
        }
      }
    })
    await flushPromises()
    expect(wrapper.find('.mock-todo-detail').text()).toBe('买牛奶')

    // 找不到的 ID 不崩溃且不打开详情
    pendingNav.publishIntent({ target: 'todo-detail', itemId: 'not-exist' })
    await nextTick()
    expect(wrapper.find('.mock-todo-detail').text()).toBe('买牛奶')
  })
})
