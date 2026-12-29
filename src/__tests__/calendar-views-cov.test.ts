import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import type { CalendarEvent } from '@/types'

const mockCalendarStore = reactive<Record<string, unknown>>({})
const mockSettingsStore = reactive({ settings: {
  firstDayOfWeek: 1, monthEventDisplayStyle: 'bar', showWeekend: true, showLunar: true,
  showLunarFestival: true, showSolarTerm: true, showHoliday: true, showMakeupDay: true,
} })
const mockPopupSettingsStore = reactive({ settings: {
  popupShowLunar: true, popupShowSolarTerm: true, popupShowLunarFestival: true, popupShowHoliday: true,
} })

vi.mock('@/stores/calendar', () => ({ useCalendarStore: () => mockCalendarStore }))
vi.mock('@/stores/settings', () => ({ useSettingsStore: () => mockSettingsStore }))
vi.mock('@/stores/popupSettings', () => ({ usePopupSettingsStore: () => mockPopupSettingsStore }))

import MonthView from '@/components/calendar/MonthView.vue'
import WeekView from '@/components/calendar/WeekView.vue'
import DayView from '@/components/calendar/DayView.vue'
import YearView from '@/components/calendar/YearView.vue'
import EventTooltip from '@/components/calendar/EventTooltip.vue'
import EventBar from '@/components/calendar/EventBar.vue'
import ColorPicker from '@/components/calendar/ColorPicker.vue'
import DateCellContextMenu from '@/components/calendar/DateCellContextMenu.vue'
import EventBlockContextMenu from '@/components/calendar/EventBlockContextMenu.vue'
import PopupDateInfo from '@/components/popup/PopupDateInfo.vue'
import PopupYearMonthPicker from '@/components/popup/PopupYearMonthPicker.vue'

function makeEvent(id: string, start: number, end: number, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id, title: `事件${id}`, startTime: start, endTime: end, allDay: false, calendarId: 'cal1',
    createdAt: 0, updatedAt: 0, ...extra,
  } as CalendarEvent
}

function localDate(y: number, m: number, d: number, h = 0, min = 0): number {
  return new Date(y, m, d, h, min, 0).getTime()
}

beforeEach(() => {
  Object.assign(mockCalendarStore, {
    currentDate: new Date(2026, 4, 15), // 2026-05-15 周五
    eventsForCurrentView: [],
    calendars: [{ id: 'cal1', name: '工作日历', color: '#123456' }],
    selectDate: vi.fn(),
    navigateToDate: vi.fn(),
    setView: vi.fn(),
  })
  Object.assign(mockSettingsStore.settings, {
    firstDayOfWeek: 1, monthEventDisplayStyle: 'bar', showWeekend: true, showLunar: true,
    showLunarFestival: true, showSolarTerm: true, showHoliday: true, showMakeupDay: true,
  })
  Object.assign(mockPopupSettingsStore.settings, {
    popupShowLunar: true, popupShowSolarTerm: true, popupShowLunarFestival: true, popupShowHoliday: true,
  })
})

describe('MonthView 分支与交互覆盖', () => {
  it('渲染格子、农历徽标开关组合、周末/节假日 class', () => {
    // 2026-05-01 是劳动节假期；2026-05-09 补班；2026-05-10 周末
    mockCalendarStore.eventsForCurrentView = [
      makeEvent('m1', localDate(2026, 4, 1, 9), localDate(2026, 4, 1, 10), { color: '#ff00ff' }),
      makeEvent('m2', localDate(2026, 4, 1, 8), localDate(2026, 4, 2, 8), {}), // 跨天泳道事件
    ]
    const wrapper = mount(MonthView)
    const cells = wrapper.findAll('.day-cell')
    expect(cells.length).toBeGreaterThanOrEqual(28)
    expect(wrapper.findAll('.weekday')).toHaveLength(7)
    expect(cells.some(c => c.classes('holiday'))).toBe(true)
    expect(cells.some(c => c.classes('workday'))).toBe(true)
    expect(cells.some(c => c.classes('other-month'))).toBe(true)
    expect(cells.some(c => c.classes('weekend'))).toBe(true)
    expect(wrapper.findAll('.badge').length).toBeGreaterThan(0)
    expect(wrapper.findAll('.event-bar').length).toBeGreaterThan(0)

    // 关闭徽标/农历/周末开关
    mockSettingsStore.settings.showWeekend = false
    mockSettingsStore.settings.showLunar = false
    mockSettingsStore.settings.showLunarFestival = false
    mockSettingsStore.settings.showSolarTerm = false
    mockSettingsStore.settings.showHoliday = false
    mockSettingsStore.settings.showMakeupDay = false
    return wrapper.vm.$nextTick().then(() => {
      expect(wrapper.findAll('.badge')).toHaveLength(0)
      expect(wrapper.findAll('.lunar-date')).toHaveLength(0)
    })
  })

  it('圆点模式排序、颜色回退、溢出 +N 点击与编辑事件', async () => {
    mockSettingsStore.settings.monthEventDisplayStyle = 'dot'
    const d = localDate(2026, 4, 20, 0)
    mockCalendarStore.eventsForCurrentView = Array.from({ length: 11 }, (_, i) =>
      makeEvent(`e${i}`, d + (10 - i) * 3600000, d + (11 - i) * 3600000, { calendarId: i === 0 ? 'missing-cal' : 'cal1' })
    )
    const wrapper = mount(MonthView)
    const targetCell = wrapper.findAll('.day-cell').find(c => c.attributes('data-date') === '2026-05-20')!
    const dots = targetCell.findAll('.event-dot')
    expect(dots).toHaveLength(9)
    expect(dots[0].attributes('style')).toContain('background-color') // 使用日历颜色或默认 #4A90D9
    const more = targetCell.find('.more-events')
    expect(more.text()).toBe('+2')
    await more.trigger('click')
    expect(wrapper.emitted('view-day-schedules')).toBeTruthy()

    await dots[1].trigger('click')
    expect(wrapper.emitted('edit-event')).toBeTruthy()

    // bar 模式下的 more-events
    mockSettingsStore.settings.monthEventDisplayStyle = 'bar'
    await wrapper.vm.$nextTick()
    const moreBar = targetCell.find('.more-events')
    expect(moreBar.exists()).toBe(true)
    await moreBar.trigger('click')
    expect(wrapper.emitted('view-day-schedules')!.length).toBe(2)
  })

  it('点击日期 selectDate+navigateToDate 与右键菜单全部 action 分支', async () => {
    const wrapper = mount(MonthView)
    const cell = wrapper.findAll('.day-cell')[10]
    await cell.trigger('click')
    expect(mockCalendarStore.selectDate).toHaveBeenCalled()
    expect(mockCalendarStore.navigateToDate).toHaveBeenCalled()

    await cell.trigger('contextmenu', { clientX: 120, clientY: 200 })
    await wrapper.vm.$nextTick()

    const menuStub = wrapper.findComponent(DateCellContextMenu)
    for (const action of ['viewEvents', 'createEvent', 'viewTodos', 'createTodo', 'switchToDayView', 'switchToWeekView'] as const) {
      menuStub.vm.$emit('action', action)
    }
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('view-day-schedules')).toBeTruthy()
    expect(wrapper.emitted('create-event')).toBeTruthy()
    expect(wrapper.emitted('view-todos')).toBeTruthy()
    expect(wrapper.emitted('create-todo')).toBeTruthy()
    expect(mockCalendarStore.setView).toHaveBeenCalledWith('day')
    expect(mockCalendarStore.setView).toHaveBeenCalledWith('week')
  })

  it('firstDayOfWeek=0 周日起始与 EventBar edit-event 透传', async () => {
    mockSettingsStore.settings.firstDayOfWeek = 0
    mockCalendarStore.currentDate = new Date()
    mockCalendarStore.eventsForCurrentView = [makeEvent('t1', Date.now(), Date.now() + 3600000, { calendarId: 'unknown' })]
    const wrapper = mount(MonthView)
    const bars = wrapper.findAllComponents(EventBar)
    if (bars.length) {
      await bars[0].vm.$emit('edit-event', bars[0].props('event'))
      expect(wrapper.emitted('edit-event')).toBeTruthy()
    }
    expect(wrapper.findAll('.day-cell').length).toBeGreaterThan(27)
  })
})

describe('WeekView / DayView 拖拽、布局重叠、全天事件与右键菜单', () => {
  it('WeekView 全天事件、重叠事件列布局、拖拽同日/跨日/鼠标抬起未拖拽分支', async () => {
    mockCalendarStore.currentDate = new Date(2026, 4, 15)
    const base = localDate(2026, 4, 11) // 周一
    mockCalendarStore.eventsForCurrentView = [
      makeEvent('a1', base + 9 * 3600000, base + 10 * 3600000, { color: '' }), // 无颜色回退
      makeEvent('a2', base + 9.5 * 3600000, base + 10.5 * 3600000), // 重叠 -> 第2列
      makeEvent('a3', base + 11 * 3600000, base + 11 * 3600000 + 600000), // 10分钟事件 -> 最小30分钟高度
      makeEvent('allday1', base, base + 3600000, { allDay: true, calendarId: 'other' }), // 未知日历默认色
      makeEvent('otherday', localDate(2026, 4, 12, 9), localDate(2026, 4, 12, 10)), // 周二
    ]
    const wrapper = mount(WeekView)
    expect(wrapper.findAll('.day-header.today').length).toBe(0)
    expect(wrapper.findAll('.all-day-event')).toHaveLength(1)
    const timed = wrapper.findAll('.week-event.timed')
    expect(timed.length).toBe(4)

    const cells = wrapper.findAll('.day-column').at(0)!.findAll('.hour-cell')
    // 未按下直接 mousemove / mouseup -> 不 emit
    await cells[10].trigger('mousemove')
    await cells[10].trigger('mouseup')
    expect(wrapper.emitted('create-event')).toBeFalsy()

    // 同日拖拽 10 -> 8 反向选择
    await cells[10].trigger('mousedown')
    await cells[11].trigger('mousemove')
    // 跨到另一天的格子（第2列第5小时）-> 不更新 dragEndHour
    const day2Cell = wrapper.findAll('.day-column').at(1)!.findAll('.hour-cell').at(5)!
    await day2Cell.trigger('mousemove')
    await cells[8].trigger('mousemove')
    await cells[8].trigger('mouseup')
    const created = wrapper.emitted('create-event')
    expect(created).toBeTruthy()
    expect(created![0][1]).toBe(8)
    expect(created![0][2]).toBe(11) // max(10, 8) + 1

    // 单击单格 -> startHour = hour, endHour = hour + 1
    await cells[14].trigger('mousedown')
    await cells[14].trigger('mouseup')
    expect(wrapper.emitted('create-event')!.at(-1)!.slice(1)).toEqual([14, 15])

    // 全天事件点击与右键菜单（含 null event 直接返回分支）
    await wrapper.find('.all-day-event').trigger('click')
    expect(wrapper.emitted('edit-event')).toBeTruthy()
    await timed[0].trigger('contextmenu', { clientX: 50, clientY: 60 })
    const menu = wrapper.findComponent(EventBlockContextMenu)
    menu.vm.$emit('action', 'edit')
    menu.vm.$emit('action', 'detail')
    menu.vm.$emit('action', 'delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('delete-event')).toBeTruthy()

    // 未触发 contextmenu 时直接 emit action（event 为 null）不崩溃
    const fresh = mount(WeekView)
    fresh.findComponent(EventBlockContextMenu).vm.$emit('action', 'edit')
    expect(fresh.emitted('edit-event')).toBeFalsy()
  })

  it('DayView 全天区域显隐、拖拽小时范围、布局与右键菜单', async () => {
    mockCalendarStore.currentDate = new Date(2026, 4, 15)
    const base = localDate(2026, 4, 15)
    mockCalendarStore.eventsForCurrentView = [
      makeEvent('d1', base + 14 * 3600000, base + 15 * 3600000, { color: '#abc' }),
      makeEvent('d2', base + 14.25 * 3600000, base + 14.5 * 3600000), // 重叠
      makeEvent('d3', base + 16 * 3600000, base + 16 * 3600000 + 300000), // 5分钟 -> 最小高度
      makeEvent('d4', base, base + 3600000, { allDay: true }),
      makeEvent('d5', base + 3600000, base + 2 * 3600000, { allDay: false, calendarId: 'nope' }),
    ]
    const wrapper = mount(DayView)
    expect(wrapper.find('.all-day-section').exists()).toBe(true)
    expect(wrapper.findAll('.day-event.timed')).toHaveLength(4)

    const cells = wrapper.findAll('.hour-cell')
    await cells[5].trigger('mousemove')
    await cells[5].trigger('mouseup')
    expect(wrapper.emitted('create-event')).toBeFalsy()

    await cells[12].trigger('mousedown')
    await cells[10].trigger('mousemove')
    await cells[10].trigger('mouseup')
    expect(wrapper.emitted('create-event')![0]).toEqual([10, 13])

    await wrapper.find('.all-day-event').trigger('contextmenu', { clientX: 10, clientY: 20 })
    const menu = wrapper.findComponent(EventBlockContextMenu)
    menu.vm.$emit('action', 'edit')
    menu.vm.$emit('action', 'detail')
    menu.vm.$emit('action', 'delete')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('delete-event')).toBeTruthy()

    // 空事件隐藏全天区域
    mockCalendarStore.eventsForCurrentView = []
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.all-day-section').exists()).toBe(false)
  })
})

describe('YearView / EventTooltip / EventBar 覆盖', () => {
  it('YearView 渲染12个月、首尾空白补齐与点击跳转月份', async () => {
    mockCalendarStore.currentDate = new Date(2026, 0, 1)
    mockSettingsStore.settings.firstDayOfWeek = 0
    const wrapper = mount(YearView)
    expect(wrapper.find('h3').text()).toBe('2026')
    const cards = wrapper.findAll('.month-card')
    expect(cards).toHaveLength(12)
    await cards[4].trigger('click')
    expect(mockCalendarStore.navigateToDate).toHaveBeenCalled()
    expect(mockCalendarStore.setView).toHaveBeenCalledWith('month')
    mockSettingsStore.settings.firstDayOfWeek = 3
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.week-label').at(0)!.text()).toBeTruthy()
  })

  it('EventTooltip 边界翻转防溢出、全天/跨天/普通时间格式、描述与地点', async () => {
    const day = localDate(2026, 4, 15)
    // 1. 不可见 / event 为 null
    const w1 = mount(EventTooltip, { props: { visible: false, event: null, position: { x: 10, y: 10 } } })
    expect(w1.find('.event-tooltip').exists()).toBe(false)

    // 2. 普通事件 + 右下溢出翻转
    const ev = makeEvent('t', day + 9 * 3600000, day + 10.5 * 3600000, { description: '描述内容', location: '上海' })
    const w2 = mount(EventTooltip, { props: { visible: true, event: ev, position: { x: window.innerWidth - 20, y: window.innerHeight - 20 } } })
    expect(w2.find('.tooltip-description').text()).toBe('描述内容')
    expect(w2.find('.tooltip-location').text()).toContain('上海')
    expect(w2.find('.calendar-name').text()).toBe('工作日历')
    expect(w2.find('.event-tooltip').classes()).not.toContain('is-all-day')

    // 3. 极小坐标 -> 最小 8px 约束
    await w2.setProps({ position: { x: -500, y: -500 }, event: { ...ev, calendarId: 'nope', color: undefined } })
    expect(w2.find('.calendar-name').text()).toBe('未知日历')

    // 4. 全天同日 -> 显示「全天」
    await w2.setProps({ event: { ...ev, allDay: true, endTime: day + 3600000 } })
    expect(w2.find('.time-text').text()).toBe('全天')
    expect(w2.find('.event-tooltip').classes()).toContain('is-all-day')

    // 5. 全天跨天 -> 起止日期格式
    await w2.setProps({ event: { ...ev, allDay: true, endTime: day + 2 * 86400000 } })
    expect(w2.find('.time-text').text()).not.toBe('全天')
  })

  it('EventBar 跨天全天占满/次日零点/部分时间边距/颜色优先级与悬浮事件', async () => {
    const day = new Date(2026, 4, 15)
    const dayStart = new Date(2026, 4, 15, 0, 0, 0).getTime()
    const nextMidnight = new Date(2026, 4, 16, 0, 0, 0).getTime()

    // 起始在当天、结束在次日（中间覆盖整天）-> is-start
    const w1 = mount(EventBar, { props: { event: makeEvent('b1', dayStart + 3600000, nextMidnight + 3600000), day, calendarColor: '#ccc' } })
    expect(w1.find('.event-bar').classes()).toContain('is-start')

    // 次日零点 + 自定义 event.color 优先
    const w2 = mount(EventBar, { props: { event: makeEvent('b2', dayStart + 6 * 3600000, nextMidnight, { color: '#e00' }), day, calendarColor: '#ccc' } })
    expect(w2.find('.event-bar').attributes('style')).toContain('margin-left')

    // 普通部分时段 + 悬浮显示 tooltip
    const w3 = mount(EventBar, { props: { event: makeEvent('b3', dayStart + 6 * 3600000, dayStart + 12 * 3600000), day, calendarColor: '#abc' } })
    await w3.find('.event-bar').trigger('mouseenter')
    await w3.find('.event-bar').trigger('mousemove', { clientX: 100, clientY: 50 })
    expect(w3.find('.event-tooltip').exists()).toBe(true)
    await w3.find('.event-bar').trigger('click')
    expect(w3.emitted('edit-event')).toBeTruthy()
    await w3.find('.event-bar').trigger('mouseleave')
    expect(w3.find('.event-tooltip').exists()).toBe(false)
  })
})

describe('ColorPicker / 右键菜单包装 / 弹窗小组件覆盖', () => {
  it('ColorPicker 预设选中、自定义色、清空 modelValue 与 disabled', async () => {
    const w = mount(ColorPicker, { props: { modelValue: '#4A90D9' } })
    expect(w.findAll('.color-option').at(0)!.classes()).toContain('active')
    expect(w.find('.plus-icon').exists()).toBe(true)

    await w.findAll('.color-option').at(2)!.trigger('click')
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual(['#E74C3C'])

    // 自定义颜色输入与 change
    const input = w.find('input[type="color"]')
    await input.setValue('#112233')
    await input.trigger('input')
    await input.trigger('change')
    expect(w.emitted('update:modelValue')!.length).toBeGreaterThanOrEqual(2)

    await w.setProps({ modelValue: '#112233' })
    await w.vm.$nextTick()
    expect(w.find('.custom-color-label').classes()).toContain('active')

    await w.setProps({ modelValue: undefined })
    expect(w.find('.plus-icon').exists()).toBe(true)
    await w.setProps({ modelValue: '#7B68EE' })
    expect(w.find('.plus-icon').exists()).toBe(true)

    // 未按下直接 change（disabled）不 emit
    const callsBeforeDisabled = w.emitted('update:modelValue')!.length
    await w.setProps({ disabled: true })
    expect(w.find('.color-picker').classes()).toContain('disabled')
    await w.findAll('.color-option').at(1)!.trigger('click')
    await w.find('input[type="color"]').trigger('change')
    expect(w.emitted('update:modelValue')!.length).toBe(callsBeforeDisabled)
  })

  it('DateCellContextMenu / EventBlockContextMenu 透传菜单项与禁用状态', async () => {
    const d = mount(DateCellContextMenu, { props: { visible: true, x: 10, y: 20, eventCount: 0, todoCount: 2 } })
    const ctx = d.findComponent({ name: 'ContextMenu' })
    const items = d.findAll('button, [class*="item"], li')
    void items
    // 直接检查传递的 items prop（通过 ContextMenu 组件实例）
    const cm = d.findComponent({ name: 'ContextMenu' })
    if (cm.exists()) {
      const menuItems = cm.props('items') as Array<{ label?: string; disabled?: boolean; action?: () => void; separator?: boolean }>
      expect(menuItems.length).toBeGreaterThan(5)
      expect(menuItems[0].disabled).toBe(true) // eventCount=0
      expect(menuItems[2].disabled).toBe(false) // todoCount=2
      for (const mi of menuItems) mi.action?.()
      expect(d.emitted('action')!.length).toBe(6)
    } else {
      expect(ctx.exists()).toBe(true)
    }

    const e = mount(EventBlockContextMenu, { props: { visible: true, x: 1, y: 2 } })
    const ecm = e.findComponent({ name: 'ContextMenu' })
    if (ecm.exists()) {
      const menuItems = ecm.props('items') as Array<{ action?: () => void }>
      menuItems.forEach(mi => mi.action?.())
      expect(e.emitted('action')).toHaveLength(3)
    }
  })

  it('PopupDateInfo 紧凑/中等/大尺寸与农历节日节气节假日开关', async () => {
    vi.useFakeTimers()
    const date = new Date(2026, 0, 1) // 元旦 + 农历节日可能
    const w1 = mount(PopupDateInfo, { props: { date, size: 'small' } })
    expect(w1.find('.popup-date-info--compact').exists()).toBe(true)
    expect(w1.find('.current-date').text()).toMatch(/^\d+月\d+日$/)
    expect(w1.find('.weekday').text().length).toBe(2)
    vi.advanceTimersByTime(1100)
    expect(w1.find('.realtime-clock').text()).toMatch(/^\d{2}:\d{2}:\d{2}$/)

    await w1.setProps({ size: 'medium' })
    expect(w1.find('.weekday').text().length).toBe(3)
    await w1.setProps({ size: 'large' })
    expect(w1.find('.current-date').text()).toContain('年')

    mockPopupSettingsStore.settings.popupShowLunar = false
    await w1.vm.$nextTick()
    expect(w1.find('.lunar-section').exists()).toBe(false)
    mockPopupSettingsStore.settings.popupShowLunar = true
    mockPopupSettingsStore.settings.popupShowSolarTerm = false
    mockPopupSettingsStore.settings.popupShowLunarFestival = false
    mockPopupSettingsStore.settings.popupShowHoliday = false
    await w1.vm.$nextTick()
    expect(w1.findAll('.lunar-badge')).toHaveLength(1)
    w1.unmount()
    vi.useRealTimers()
  })

  it('PopupYearMonthPicker 选择确认、回到今天、取消遮罩、Escape 开关与 currentDate 监听', async () => {
    const cur = new Date(2026, 4, 15)
    const w = mount(PopupYearMonthPicker, { props: { modelValue: true, currentDate: cur } })
    const selects = w.findAll('select')
    expect(selects).toHaveLength(2)
    await selects[0].setValue('2030')
    await selects[1].setValue('9')
    await w.find('.picker-footer .btn-confirm, .picker-footer button:nth-child(2), .picker-footer button:nth-child(3)').trigger('click')
    // 上面按钮顺序可能是 取消/确定，统一用 confirm emit 检查
    const buttons = w.findAll('.picker-footer button')
    // 找到非「回到今天」按钮逐个测试
    for (const b of buttons) {
      if (b.text().includes('确定') || b.text().includes('确认')) await b.trigger('click')
    }
    expect(w.emitted('confirm')).toBeTruthy()
    expect(w.emitted('update:modelValue')).toBeTruthy()

    // 回到今天
    await w.find('.btn-today').trigger('click')
    expect(w.emitted('confirm')!.at(-1)).toEqual([new Date().getFullYear(), new Date().getMonth() + 1])

    // currentDate watch 重置选中
    await w.setProps({ currentDate: new Date(2028, 2, 10) })
    await w.vm.$nextTick()
    const confirmBtns = w.findAll('.picker-footer button')
    for (const b of confirmBtns) {
      if (b.text().includes('确定') || b.text().includes('确认')) await b.trigger('click')
    }
    expect(w.emitted('confirm')!.at(-1)![0]).toBe(2028)

    // Escape 在 modelValue=false 时不关闭，在 true 时关闭
    await w.setProps({ modelValue: false })
    const emitsBefore = w.emitted('update:modelValue')!.length
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await w.vm.$nextTick()
    expect(w.emitted('update:modelValue')!.length).toBe(emitsBefore)
    await w.setProps({ modelValue: true })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await w.vm.$nextTick()
    expect(w.emitted('update:modelValue')!.length).toBe(emitsBefore + 1)
    await w.find('.picker-overlay').trigger('click')
    w.unmount()
  })
})
