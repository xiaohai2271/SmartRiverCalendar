import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  HOLIDAYS,
  MAKEUP_DAYS,
  holidayDataRevision,
  getOfficialSeedData,
} from '@/utils/holidayData'
import { getLunarInfo, isWorkDay, refreshHolidayCache } from '@/utils/lunar'
import { getAllMergedHolidays, getAvailableYears } from '@/utils/holidayStorage'

vi.mock('@/services/settings', () => ({
  isDatabaseAvailable: vi.fn(() => false),
  getUserHolidays: vi.fn(async () => []),
  addUserHoliday: vi.fn(async () => {}),
  removeUserHoliday: vi.fn(async () => {}),
  loadFromLocalStorage: vi.fn((key: string) => localStorage.getItem(key)),
}))
import {
  applyRemoteHolidayData,
  restoreCachedOfficialHolidays,
  fetchRemoteOfficialHolidays,
  __resetOfficialHolidayFetchForTest,
  type OfficialHolidayPayload,
} from '@/services/officialHolidays'

describe('官方节假日数据准确性（2024–2027）', () => {
  beforeEach(async () => {
    // 恢复内置官方基线
    const seed = getOfficialSeedData()
    localStorage.clear()
    applyRemoteHolidayData({ version: seed.version, updatedAt: Date.now(), holidays: seed.holidays, makeupDays: seed.makeupDays })
    await refreshHolidayCache()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('2026 年春节为 2月15–23 日（正月初一 2月17 日），不再出现错误的 1月17 日', () => {
    expect(HOLIDAYS['2026-02-15']).toBe('春节')
    expect(HOLIDAYS['2026-02-17']).toBe('春节')
    expect(HOLIDAYS['2026-02-23']).toBe('春节')
    expect(HOLIDAYS['2026-02-24']).toBeUndefined()
    expect(HOLIDAYS['2026-01-17']).toBeUndefined()
    expect(MAKEUP_DAYS['2026-02-14']).toBe('春节调休')
    expect(MAKEUP_DAYS['2026-02-28']).toBe('春节调休')
    expect(MAKEUP_DAYS['2026-01-04']).toBe('元旦调休')
    expect(MAKEUP_DAYS['2026-09-20']).toBe('国庆调休')
    expect(MAKEUP_DAYS['2026-10-10']).toBe('国庆调休')
  })

  it('2027 年官方放假调休严格符合国办发明电〔2026〕10号', () => {
    // 元旦 1.1–1.3
    expect(HOLIDAYS['2027-01-01']).toBe('元旦')
    expect(HOLIDAYS['2027-01-03']).toBe('元旦')
    expect(HOLIDAYS['2027-01-04']).toBeUndefined()
    // 春节 2.5–2.13，1.31 与 2.14 补班
    expect(HOLIDAYS['2027-02-05']).toBe('春节')
    expect(HOLIDAYS['2027-02-13']).toBe('春节')
    expect(MAKEUP_DAYS['2027-01-31']).toBe('春节调休')
    expect(MAKEUP_DAYS['2027-02-14']).toBe('春节调休')
    // 清明 4.3–4.5
    expect(HOLIDAYS['2027-04-03']).toBe('清明节')
    expect(HOLIDAYS['2027-04-05']).toBe('清明节')
    // 劳动节 5.1–5.5，5.8 补班
    expect(HOLIDAYS['2027-05-01']).toBe('劳动节')
    expect(HOLIDAYS['2027-05-05']).toBe('劳动节')
    expect(MAKEUP_DAYS['2027-05-08']).toBe('劳动调休')
    // 端午 6.9 一天、中秋 9.15 一天（均周三无调休）
    expect(HOLIDAYS['2027-06-09']).toBe('端午节')
    expect(HOLIDAYS['2027-06-10']).toBeUndefined()
    expect(HOLIDAYS['2027-09-15']).toBe('中秋节')
    expect(HOLIDAYS['2027-09-16']).toBeUndefined()
    // 国庆 10.1–10.7，9.26 与 10.9 补班
    expect(HOLIDAYS['2027-10-01']).toBe('国庆节')
    expect(HOLIDAYS['2027-10-07']).toBe('国庆节')
    expect(MAKEUP_DAYS['2027-09-26']).toBe('国庆调休')
    expect(MAKEUP_DAYS['2027-10-09']).toBe('国庆调休')
  })

  it('getLunarInfo 对放假/补班/普通周末判断正确且缓存未初始化也有正确兜底', () => {
    const spring2027 = getLunarInfo(new Date(2027, 1, 6)) // 正月初一 2027-02-06
    expect(spring2027.isHoliday).toBe(true)
    expect(spring2027.isWorkDay).toBe(false)
    expect(spring2027.holidayName).toBe('春节')
    expect(isWorkDay(new Date(2027, 1, 6))).toBe(false)

    const makeup = getLunarInfo(new Date(2027, 0, 31)) // 1月31日周日补班
    expect(makeup.isWorkDay).toBe(true)
    expect(makeup.isHoliday).toBe(false)
    expect(makeup.holidayName).toBeUndefined()
    expect(makeup.workDayName).toBe('春节调休')
    expect(isWorkDay(new Date(2027, 0, 31))).toBe(true)
  })

  it('合并年份下拉包含 2027 以及未来服务端下发的新年份（如 2028）', async () => {
    const seed = getOfficialSeedData()
    const remote: OfficialHolidayPayload = {
      version: seed.version + 100,
      updatedAt: Date.now(),
      holidays: { ...seed.holidays, '2028-01-01': '元旦', '2028-01-25': '春节' },
      makeupDays: { ...seed.makeupDays, '2028-01-22': '春节调休' },
    }
    const applied = applyRemoteHolidayData(remote)
    expect(applied).toBe(true)
    expect(HOLIDAYS['2028-01-25']).toBe('春节')
    expect(holidayDataRevision.value).toBeGreaterThan(0)

    await refreshHolidayCache()
    const years = await getAvailableYears()
    expect(years).toContain(2027)
    expect(years).toContain(2028)
    expect(years[0]).toBe(2028)

    const merged = await getAllMergedHolidays()
    expect(merged['2028-01-22']).toEqual({ name: '春节调休', type: 'makeup' })

    // localStorage 持久化恢复
    const revBefore = holidayDataRevision.value
    restoreCachedOfficialHolidays()
    expect(holidayDataRevision.value).toBe(revBefore + 1)
    expect(HOLIDAYS['2028-01-25']).toBe('春节')
  })

  it('拒绝低版本或非法格式的远端数据覆盖，支持从服务端拉取接口', async () => {
    const currentVersion = Number(JSON.parse(localStorage.getItem('official-holiday-remote-meta-v1') || '{"version":0}').version)
    const stale: OfficialHolidayPayload = {
      version: Math.max(1, currentVersion - 10),
      updatedAt: Date.now(),
      holidays: { '2099-01-01': '错误旧数据' },
      makeupDays: {},
    }
    expect(applyRemoteHolidayData(stale)).toBe(false)
    expect(HOLIDAYS['2099-01-01']).toBeUndefined()
    expect(applyRemoteHolidayData({ version: 9999999999, holidays: {} } as never)).toBe(false)

    // 模拟 fetch 拉取服务端新数据
    const seed = getOfficialSeedData()
    const newPayload = {
      code: 0, message: 'success',
      data: { version: currentVersion + 500, updatedAt: Date.now(), holidays: { ...seed.holidays, '2029-01-01': '元旦' }, makeupDays: {} },
    }
    __resetOfficialHolidayFetchForTest()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => newPayload } as Response)))
    expect(await fetchRemoteOfficialHolidays({ force: true })).toBe(true)
    await refreshHolidayCache()
    expect(HOLIDAYS['2029-01-01']).toBe('元旦')
    expect(MAKEUP_DAYS['2027-01-31']).toBeUndefined() // 替换模式，非本批次的旧字段若未包含会被清掉（此处仅测试自定义 payload）

    // 拉取网络失败静默返回 false 不抛错
    __resetOfficialHolidayFetchForTest()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))
    expect(await fetchRemoteOfficialHolidays({ force: true })).toBe(false)
  })

  it('HolidayTab 提供同步最新节假日按钮并在点击后拉取服务端数据', async () => {
    const { mount, flushPromises } = await import('@vue/test-utils')
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const seed = getOfficialSeedData()
    const payload = { code: 0, data: { version: Date.now(), updatedAt: Date.now(), holidays: { ...seed.holidays, '2028-05-01': '劳动节' }, makeupDays: {} } }
    __resetOfficialHolidayFetchForTest()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload } as Response)))

    const { default: HolidayTab } = await import('@/components/settings/HolidayTab.vue')
    const wrapper = mount(HolidayTab, { global: { mocks: { confirm: () => true } } })
    await flushPromises()
    const btn = wrapper.find('[data-testid="sync-official-holidays-btn"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('同步最新节假日')
    await btn.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('已从服务端同步最新法定节假日安排')
    wrapper.unmount()
  })
})
