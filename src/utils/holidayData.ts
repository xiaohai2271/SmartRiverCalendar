// 法定节假日数据（初始来自国务院官方核对的 2024–2027 基线，支持服务端热更新）
// 格式: 'YYYY-MM-DD': '节日名称'
// 服务端数据源：GET https://calendar-api.functions.app.menghuan.life/v1/official-holidays

import { ref } from 'vue'
import officialSeed from './officialHolidaySeed.json'

/** 响应式数据版本号：服务端动态下发更新后自增，驱动引用它的 Vue 计算属性/组件自动重渲染 */
export const holidayDataRevision = ref(0)

/** 当前生效的官方节假日与补休数据（内存中作为模块级真相源） */
export const HOLIDAYS: Record<string, string> = {}
export const MAKEUP_DAYS: Record<string, string> = {}

export function getOfficialSeedData(): { version: number; holidays: Record<string, string>; makeupDays: Record<string, string> } {
  return {
    version: officialSeed.version,
    holidays: { ...officialSeed.holidays },
    makeupDays: { ...officialSeed.makeupDays },
  }
}

/** 替换当前生效的官方节假日数据（服务端下发新版本时调用，清空旧官方表防残留过期日期） */
export function replaceOfficialHolidayData(holidays: Record<string, string>, makeupDays: Record<string, string>): void {
  for (const k of Object.keys(HOLIDAYS)) delete HOLIDAYS[k]
  for (const k of Object.keys(MAKEUP_DAYS)) delete MAKEUP_DAYS[k]
  Object.assign(HOLIDAYS, holidays)
  Object.assign(MAKEUP_DAYS, makeupDays)
  holidayDataRevision.value += 1
}

/** 初始化写入内置官方基线 */
replaceOfficialHolidayData(officialSeed.holidays, officialSeed.makeupDays)

// 农历节日映射（民俗节日，与法定节假日放假安排区分）
export const LUNAR_FESTIVALS: Record<string, string> = {
  '正月初一': '春节',
  '正月十五': '元宵节',
  '二月初二': '龙抬头',
  '三月初三': '上巳节',
  '五月初五': '端午节',
  '六月初六': '天贶节',
  '七月初七': '七夕节',
  '七月十五': '中元节',
  '八月初一': '天医节',
  '八月十五': '中秋节',
  '九月初九': '重阳节',
  '十月初一': '寒衣节',
  '十月十五': '下元节',
  '腊月初八': '腊八节',
  '腊月廿三': '小年',
  '腊月三十': '除夕',
}

// 添加/更新节假日（供运行时调用）
export function addHoliday(date: string, name: string): void {
  HOLIDAYS[date] = name
  holidayDataRevision.value += 1
}

// 添加/更新补休日期（供运行时调用）
export function addMakeupDay(date: string, name: string): void {
  MAKEUP_DAYS[date] = name
  holidayDataRevision.value += 1
}

// 移除节假日（供运行时调用）
export function removeHoliday(date: string): void {
  delete HOLIDAYS[date]
  holidayDataRevision.value += 1
}

// 移除补休日期（供运行时调用）
export function removeMakeupDay(date: string): void {
  delete MAKEUP_DAYS[date]
  holidayDataRevision.value += 1
}

// 获取所有节假日数据（供设置页面使用）
export function getAllHolidays(): Record<string, string> {
  return { ...HOLIDAYS }
}

// 获取所有补休数据（供设置页面使用）
export function getAllMakeupDays(): Record<string, string> {
  return { ...MAKEUP_DAYS }
}

// 导出数据供持久化
export function exportHolidayData(): { holidays: Record<string, string>; makeupDays: Record<string, string> } {
  return {
    holidays: { ...HOLIDAYS },
    makeupDays: { ...MAKEUP_DAYS }
  }
}

// 从持久化数据导入
export function importHolidayData(data: { holidays?: Record<string, string>; makeupDays?: Record<string, string> }): void {
  if (data.holidays) {
    Object.entries(data.holidays).forEach(([date, name]) => {
      HOLIDAYS[date] = name
    })
  }
  if (data.makeupDays) {
    Object.entries(data.makeupDays).forEach(([date, name]) => {
      MAKEUP_DAYS[date] = name
    })
  }
  holidayDataRevision.value += 1
}
