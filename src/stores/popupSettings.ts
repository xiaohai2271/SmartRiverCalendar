import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { PopupSettings, PopupWindowSize } from '../types'
import { broadcastSettingsChange } from '../utils/broadcast'
import { syncPopupLogicalSize } from '../utils/tauri'
import { POPUP_WINDOW_SIZES } from '../types'
import { usePlatform } from '@/platform/provider'

// 弹出面板默认设置
const DEFAULT_POPUP_SETTINGS: PopupSettings = {
  popupShowLunar: true,
  popupShowLunarFestival: true,
  popupShowSolarTerm: true,
  popupShowHoliday: true,
  popupShowEvents: true,
  popupCalendarShowLunar: true,
  popupWindowSize: 'medium'
}

export const usePopupSettingsStore = defineStore('popupSettings', () => {
  // 弹出面板设置状态
  const settings = ref<PopupSettings>({ ...DEFAULT_POPUP_SETTINGS })

  /**
   * 从 Repository 加载设置
   */
  async function loadPopupSettings(): Promise<void> {
    try {
      const { settingsRepo } = usePlatform()
      const loaded = await settingsRepo.loadPopupSettings()
      settings.value = { ...DEFAULT_POPUP_SETTINGS, ...loaded }
      console.log('[PopupSettings] 已加载设置:', settings.value)
      // 将当前尺寸档位逻辑宽高同步给 Rust 小面板控制器（时钟点击定位直接使用物理尺寸）
      const sizeKey = settings.value.popupWindowSize || 'medium'
      const dims = POPUP_WINDOW_SIZES[sizeKey] || POPUP_WINDOW_SIZES.medium
      void syncPopupLogicalSize(dims.width, dims.height)
    } catch (error) {
      console.error('[PopupSettings] 加载设置失败:', error)
    }
  }

  /**
   * 保存设置到 Repository
   */
  async function savePopupSettings(): Promise<void> {
    try {
      const { settingsRepo } = usePlatform()
      await settingsRepo.savePopupSettings(settings.value)
      console.log('[PopupSettings] 已保存设置')
    } catch (error) {
      console.error('[PopupSettings] 保存设置失败:', error)
    }
  }

  /**
   * 更新设置
   */
  async function updatePopupSettings(updates: Partial<PopupSettings>): Promise<void> {
    const oldValues = { ...settings.value }
    settings.value = { ...settings.value, ...updates }
    await savePopupSettings()

    // 广播每个变更的设置项
    for (const key of Object.keys(updates) as (keyof PopupSettings)[]) {
      const newValue = updates[key]
      const oldValue = oldValues[key]
      if (newValue !== undefined && newValue !== oldValue) {
        broadcastSettingsChange(key, newValue)
      }
    }
    if (updates.popupWindowSize) {
      const sizeKey = settings.value.popupWindowSize || 'medium'
      const dims = POPUP_WINDOW_SIZES[sizeKey] || POPUP_WINDOW_SIZES.medium
      void syncPopupLogicalSize(dims.width, dims.height)
    }

    console.log('[PopupSettings] 设置已更新:', updates)
  }

  /**
   * 重置设置为默认值
   */
  async function resetPopupSettings(): Promise<void> {
    const oldValues = { ...settings.value }
    settings.value = { ...DEFAULT_POPUP_SETTINGS }
    await savePopupSettings()
    // 广播与旧值不同的设置项，保证弹窗实时恢复默认
    for (const key of Object.keys(DEFAULT_POPUP_SETTINGS) as (keyof PopupSettings)[]) {
      const newValue = DEFAULT_POPUP_SETTINGS[key]
      if (newValue !== undefined && newValue !== oldValues[key]) {
        broadcastSettingsChange(key, newValue)
      }
    }
    console.log('[PopupSettings] 设置已重置为默认值')
  }

  /**
   * 更新弹出窗口尺寸
   */
  async function updateWindowSize(size: PopupWindowSize): Promise<void> {
    const oldSize = settings.value.popupWindowSize
    if (oldSize === size) {
      console.log('[PopupSettings] 窗口尺寸未改变，跳过更新:', size)
      return
    }

    await updatePopupSettings({ popupWindowSize: size })
    console.log('[PopupSettings] 窗口尺寸已更新:', size)
  }

  // 初始化时异步加载设置
  loadPopupSettings()

  return {
    settings,
    loadPopupSettings,
    savePopupSettings,
    updatePopupSettings,
    resetPopupSettings,
    updateWindowSize
  }
})
