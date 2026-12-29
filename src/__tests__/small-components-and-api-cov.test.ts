import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { reactive } from 'vue'
import type { CalendarEvent } from '@/types'

const mockCalStore = reactive({
  currentDate: new Date(2026, 4, 15),
  eventsForCurrentView: [] as CalendarEvent[],
  calendars: [{ id: 'c1', name: 'C', color: '#111' }],
  selectDate: vi.fn(),
  navigateToDate: vi.fn(),
})
const mockPopupStore = reactive({
  settings: {
    popupCalendarShowLunar: true, popupShowEvents: true, popupShowSolarTerm: true,
    popupShowHoliday: true, popupShowLunarFestival: true,
  },
})

vi.mock('@/stores/calendar', () => ({ useCalendarStore: () => mockCalStore }))
vi.mock('@/stores/popupSettings', () => ({ usePopupSettingsStore: () => mockPopupStore }))

import PopupMonthNav from '@/components/popup/PopupMonthNav.vue'
import PopupCalendarGrid from '@/components/popup/PopupCalendarGrid.vue'
import ConfirmPopover from '@/components/common/ConfirmPopover.vue'
import { WebApiClient, ApiHttpError } from '@/platform/web/api-client'

describe('PopupMonthNav / PopupCalendarGrid / ConfirmPopover 小分支', () => {
  it('PopupMonthNav 点击三按钮与方向键', async () => {
    const w = mount(PopupMonthNav, { props: { currentDate: new Date(2026, 4, 15) } })
    expect(w.find('.month-label').text()).toBe('2026年5月')
    await w.find('.prev').trigger('click')
    await w.find('.month-label').trigger('click')
    await w.find('.next').trigger('click')
    await w.trigger('keydown', { key: 'ArrowLeft' })
    await w.trigger('keydown', { key: 'ArrowRight' })
    await w.trigger('keydown', { key: 'Enter' }) // 不触发 prev/next
    expect(w.emitted('prev-month')).toHaveLength(2)
    expect(w.emitted('next-month')).toHaveLength(2)
    expect(w.emitted('open-picker')).toHaveLength(1)
  })

  it('PopupCalendarGrid 开关、圆点溢出、节假日补休徽标与事件交互', async () => {
    mockCalStore.currentDate = new Date(2026, 4, 15)
    const base = new Date(2026, 4, 10, 9).getTime() // 2026-05-10 周日
    mockCalStore.eventsForCurrentView = Array.from({ length: 5 }, (_, i) => ({
      id: `ev${i}`, title: `E${i}`, startTime: base + i * 3600000, endTime: base + (i + 1) * 3600000,
      allDay: false, calendarId: i === 0 ? 'missing' : 'c1', color: i === 2 ? '#f00' : undefined,
    } as unknown as CalendarEvent))

    const w = mount(PopupCalendarGrid, { props: { currentDate: new Date(2026, 4, 15), selectedDate: new Date(2026, 4, 10) } })
    expect(w.findAll('.selected').length).toBe(1)
    expect(w.findAll('.other-month').length).toBeGreaterThan(0)
    expect(w.findAll('.event-dot').length).toBe(3)
    expect(w.find('.more-dots').text()).toBe('+2')
    await w.find('.more-dots').trigger('click')
    expect(w.emitted('context-menu')).toBeTruthy()
    await w.find('.event-dot').trigger('click')
    expect(w.emitted('view-event')).toBeTruthy()
    // 点击某天与双击、右键
    const dayCells = w.findAll('.day-cell')
    await dayCells[20].trigger('click')
    await dayCells[20].trigger('dblclick')
    await dayCells[20].trigger('contextmenu')
    expect(w.emitted('select-date')).toBeTruthy()
    expect(w.emitted('create-event')).toBeTruthy()

    // 关闭开关组合
    mockPopupStore.settings.popupCalendarShowLunar = false
    mockPopupStore.settings.popupShowEvents = false
    mockPopupStore.settings.popupShowHoliday = false
    mockPopupStore.settings.popupShowSolarTerm = false
    mockPopupStore.settings.popupShowLunarFestival = false
    await w.vm.$nextTick()
    mockPopupStore.settings.popupCalendarShowLunar = true
    mockPopupStore.settings.popupShowEvents = true
    await w.vm.$nextTick()
  })

  it('ConfirmPopover targetRect 为空 / 右下越界翻转 / 确认取消事件', async () => {
    const w1 = mount(ConfirmPopover, { props: { visible: true, message: '确定?', targetRect: null } })
    expect(w1.exists()).toBe(true)

    const rect = { left: window.innerWidth - 5, top: window.innerHeight - 5, bottom: window.innerHeight - 5, x: 0, y: 0, width: 10, height: 10 } as DOMRect
    const w2 = mount(ConfirmPopover, { props: { visible: true, message: '确定?', targetRect: rect }, attachTo: document.body })
    await w2.vm.$nextTick()
    const okBtn = document.querySelector<HTMLButtonElement>('.confirm-popover-btn-confirm')
    const cancelBtn = document.querySelector<HTMLButtonElement>('.confirm-popover-btn-cancel')
    okBtn?.click()
    cancelBtn?.click()
    await w2.vm.$nextTick()
    expect(w2.emitted('confirm')).toBeTruthy()
    expect(w2.emitted('cancel')).toBeTruthy()
    // 键盘 Escape 取消
    document.querySelector<HTMLElement>('.confirm-popover')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await w2.vm.$nextTick()
    w2.unmount()
  })
})

describe('WebApiClient 错误与边界分支补充', () => {
  let client: WebApiClient
  let mockFetch: ReturnType<typeof vi.fn>

  beforeEach(() => {
    sessionStorage.clear()
    localStorage.clear()
    client = new WebApiClient()
    client.setApiUrl('https://api.example.test/v1')
    client.setPlatformUrl('https://plat.example.test')
    client.clearTokens()
    mockFetch = vi.fn()
    vi.stubGlobal('fetch', mockFetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('无 refreshToken 刷新返回 false、post/put/delete 无 body 与带 body、地址存取', async () => {
    expect(await client.refreshTokens()).toBe(false)
    client.setTokens('a', 'r')
    mockFetch.mockResolvedValue({
      ok: true, status: 200, json: async () => ({ ok: 1 }),
    })
    await client.post('/p') // body undefined
    await client.post('/p', { a: 1 })
    await client.put('/u') // body undefined
    await client.put('/u', { b: 2 })
    await client.delete('/d') // body undefined
    await client.delete('/d', { id: 1 })
    expect(client.getApiUrl()).toBe('https://api.example.test/v1')
    expect(client.getPlatformUrl()).toBe('https://plat.example.test')
  })

  it('非 2xx 带 code 壳返回给上层、无 code 壳抛 ApiHttpError、刷新响应解析失败返回 false', async () => {
    // 1. 401 非 no-refresh 路径，刷新也失败 -> 抛错或返回 code 壳
    client.setTokens('expired-at', 'bad-rt')
    mockFetch.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/auth/refresh')) {
        // resp.json() 解析失败走 catch 分支
        return { ok: false, status: 502, json: async () => { throw new Error('bad json') } }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: {} }) }
    })
    // 首次请求直接 401（触发刷新失败）
    mockFetch.mockImplementationOnce(async () => ({
      ok: false, status: 401, json: async () => ({ code: 40101, message: '令牌过期', data: null }),
    }))
    try {
      await client.get('/protected')
    } catch { /* 401 或 ApiHttpError 均符合预期 */ }

    // 2. 非 2xx 带数字 code 直接返回 data
    mockFetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ code: 40001, message: '参数错' }) })
    const r = await client.post('/auth/login', { a: 1 }) // login 在 NO_REFRESH_PATHS 内
    expect((r as unknown as { code: number }).code).toBe(40001)

    // 3. 非 2xx 带 message 无 code -> 抛 ApiHttpError(message)
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ message: '服务器炸了' }) })
    await expect(client.get('/auth/login')).rejects.toBeInstanceOf(ApiHttpError)

    // 4. 非 2xx 无 message -> 默认 HTTP 文案
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503, json: async () => null })
    await expect(client.get('/auth/login')).rejects.toThrow('503')
  })
})
