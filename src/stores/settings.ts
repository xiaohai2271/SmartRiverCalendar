import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { AppSettings } from '../types'
import { usePlatform } from '@/platform/provider'
import { broadcastSettingsChange } from '../utils/broadcast'

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  defaultView: 'month',
  firstDayOfWeek: 1, // Monday
  defaultReminder: 15,
  startMinimized: false,
  autoStart: false,
  autoUpdate: true, // 默认开启自动更新
  // 日历显示设置（默认全部开启）
  showLunar: true,
  showLunarFestival: true,
  showSolarTerm: true,
  showHoliday: true,
  showMakeupDay: true,
  showWeekend: true,
  monthEventDisplayStyle: 'bar', // 月视图事件显示模式（默认横条）
  // 提醒设置
  allDayReminderTime: 'morning', // 全天事件提醒时间：前一天晚上/当天早上
  allDayReminderHour: 9, // 全天事件提醒小时（默认9点）
  reminderMode: 'standard', // 提醒强度：标准/强提醒/静默
  customReminderTitle: '', // 自定义通知标题模板
  customReminderBody: '', // 自定义通知正文模板
  // 系统集成设置
  clockHookEnabled: false, // 默认关闭，需用户主动开启
  clockHookBlockPopup: false, // 默认不阻止系统弹窗
  // 网络代理设置
  proxyMode: 'none', // 默认不走代理
  proxyHost: '',
  proxyPort: 0,
  proxyUsername: '',
  proxyPassword: '',
}

export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<AppSettings>({ ...DEFAULT_SETTINGS })

  // 单飞加载 Promise：外部可 await loadSettings() 获取真实持久化结果，避免启动时序竞态
  let loadPromise: Promise<void> | null = null

  /**
   * 从 Repository 加载设置
   */
  function loadSettings(): Promise<void> {
    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const { settingsRepo } = usePlatform()
          const loaded = await settingsRepo.loadAppSettings()
          settings.value = { ...DEFAULT_SETTINGS, ...loaded }
        } catch (e) {
          console.error('Failed to load settings:', e)
          loadPromise = null // 加载失败允许重试
        }
      })()
    }
    return loadPromise
  }

  /**
   * 保存设置到 Repository（失败记录日志不抛出，供普通非关键设置使用）
   */
  async function saveSettings(): Promise<void> {
    try {
      const { settingsRepo } = usePlatform()
      await settingsRepo.saveAppSettings(settings.value)
    } catch (e) {
      console.error('Failed to save settings:', e)
    }
  }

  /**
   * 严格保存设置：持久化失败时向上抛出异常，供需要回滚保证的关键开关（如系统时钟替换）使用
   */
  async function saveSettingsStrict(): Promise<void> {
    const { settingsRepo } = usePlatform()
    await settingsRepo.saveAppSettings(settings.value)
  }

  // 更新设置并自动保存，主题变更时广播给其他窗口（如弹窗）
  async function updateSettings(updates: Partial<AppSettings>): Promise<void> {
    // 检测主题变更，广播给其他窗口
    if (updates.theme !== undefined && updates.theme !== settings.value.theme) {
      broadcastSettingsChange('theme', updates.theme)
    }

    settings.value = { ...settings.value, ...updates }
    await saveSettings()
  }

  /**
   * 重置设置为默认值并保存
   */
  async function resetSettings(): Promise<void> {
    settings.value = { ...DEFAULT_SETTINGS }
    await saveSettings()
  }

  // 初始化加载设置
  loadSettings()

  return {
    settings,
    loadSettings,
    saveSettings,
    saveSettingsStrict,
    updateSettings,
    resetSettings
  }
})
