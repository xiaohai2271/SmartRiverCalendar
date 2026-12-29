<template>
  <div class="popup-tab">
    <div class="settings-section">
      <h3>精简面板设置</h3>

      <!-- 日期详情显示农历 -->
      <div class="setting-item">
        <label>日期详情显示农历</label>
        <input
          type="checkbox"
          :checked="popupSettingsStore.settings.popupShowLunar"
          @change="handleToggle('popupShowLunar', ($event.target as HTMLInputElement).checked)"
        />
      </div>

      <!-- 显示农历节日 -->
      <div class="setting-item">
        <label>显示农历节日</label>
        <input
          type="checkbox"
          :checked="popupSettingsStore.settings.popupShowLunarFestival"
          @change="handleToggle('popupShowLunarFestival', ($event.target as HTMLInputElement).checked)"
        />
      </div>

      <!-- 显示节气 -->
      <div class="setting-item">
        <label>显示节气</label>
        <input
          type="checkbox"
          :checked="popupSettingsStore.settings.popupShowSolarTerm"
          @change="handleToggle('popupShowSolarTerm', ($event.target as HTMLInputElement).checked)"
        />
      </div>

      <!-- 显示节假日/调休 -->
      <div class="setting-item">
        <label>显示节假日/调休</label>
        <input
          type="checkbox"
          :checked="popupSettingsStore.settings.popupShowHoliday"
          @change="handleToggle('popupShowHoliday', ($event.target as HTMLInputElement).checked)"
        />
      </div>

      <!-- 显示日程事件 -->
      <div class="setting-item">
        <label>显示日程事件</label>
        <input
          type="checkbox"
          :checked="popupSettingsStore.settings.popupShowEvents"
          @change="handleToggle('popupShowEvents', ($event.target as HTMLInputElement).checked)"
        />
      </div>

      <!-- 日历格子显示农历 -->
      <div class="setting-item">
        <label>日历格子显示农历</label>
        <input
          type="checkbox"
          :checked="popupSettingsStore.settings.popupCalendarShowLunar"
          @change="handleToggle('popupCalendarShowLunar', ($event.target as HTMLInputElement).checked)"
        />
      </div>

      <!-- 窗口尺寸 -->
      <div class="setting-item">
        <label>窗口尺寸</label>
        <select
          :value="popupSettingsStore.settings.popupWindowSize || 'medium'"
          data-testid="popup-tab-window-size-select"
          @change="handleWindowSizeChange"
        >
          <option value="small">紧凑模式</option>
          <option value="medium">默认大小</option>
          <option value="large">宽松视口</option>
        </select>
      </div>

      <!-- 恢复默认设置 -->
      <div class="setting-item">
        <label>恢复默认设置</label>
        <button type="button" class="fluent-button" @click="popupSettingsStore.resetPopupSettings()">
          恢复默认设置
        </button>
      </div>

    </div>
  </div>
</template>

<script setup lang="ts">
import { usePopupSettingsStore } from '../../stores/popupSettings'
import type { PopupSettings, PopupWindowSize } from '../../types'

// 获取精简面板设置 store
const popupSettingsStore = usePopupSettingsStore()

function handleToggle(key: keyof Omit<PopupSettings, 'popupWindowSize'>, value: boolean): void {
  void popupSettingsStore.updatePopupSettings({ [key]: value })
}

function handleWindowSizeChange(event: Event): void {
  const select = event.target as HTMLSelectElement
  void popupSettingsStore.updatePopupSettings({ popupWindowSize: select.value as PopupWindowSize })
}
</script>

<style scoped>
.popup-tab {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
}

.settings-section {
  background: var(--bg-secondary);
  border-radius: var(--radius-lg);
  padding: 20px;
}

.settings-section h3 {
  font-size: 16px;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-color);
}

.setting-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 0;
}

.setting-item label {
  font-size: 14px;
}

.setting-item select {
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  background: var(--bg-primary);
  color: var(--text-primary);
  min-width: 150px;
}

.setting-item input[type="checkbox"] {
  width: 20px;
  height: 20px;
  cursor: pointer;
}
</style>
