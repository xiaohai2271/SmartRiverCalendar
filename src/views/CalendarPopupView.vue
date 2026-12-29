<script setup lang="ts">
/**
 * CalendarPopupView - 弹出窗口日历视图
 * 用于系统托盘点击后显示的简洁日历界面
 * 
 * 三段式布局：日期信息 + 月份导航 + 日历面板
 * 支持右键菜单、事件圆点点击、双击日期创建事件
 * 
 * 注意：窗口显示和隐藏由外部（系统托盘/主窗口）手动控制
 */
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useCalendarStore } from '@/stores/calendar'
import { useTodoStore } from '@/stores/todo'
import { usePopupSettingsStore } from '@/stores/popupSettings'
import { useSettingsStore } from '@/stores/settings'
import { usePlatform } from '@/platform/provider'
import { emit as tauriEmit, listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { setPopupWindowSize, hideCalendarPopup } from '@/composables/useCalendarPopup'
import { onSettingsChange } from '@/utils/broadcast'
import { POPUP_WINDOW_SIZES, type PopupNavigationPayload, type CalendarEvent, type PopupWindowSize, type PopupSettings } from '@/types'

// 子组件
import PopupDateInfo from '@/components/popup/PopupDateInfo.vue'
import PopupMonthNav from '@/components/popup/PopupMonthNav.vue'
import PopupCalendarGrid from '@/components/popup/PopupCalendarGrid.vue'
import PopupYearMonthPicker from '@/components/popup/PopupYearMonthPicker.vue'
import PopupContextMenu from '@/components/popup/PopupContextMenu.vue'

// Store 实例
const calendarStore = useCalendarStore()
const todoStore = useTodoStore()
const popupSettings = usePopupSettingsStore()
const settingsStore = useSettingsStore()

// ==================== 状态管理 ====================

// 弹出窗口独立的当前日期状态（不使用 calendarStore.currentDate）
const currentDate = ref(new Date())

// 选中的日期
const selectedDate = ref<Date | undefined>(undefined)

// 数据加载状态
const isLoading = ref(false)

// 右键菜单状态
const contextMenuVisible = ref(false)
const contextMenuPosition = ref({ x: 0, y: 0 })
const contextMenuDate = ref('')

// 年月选择器状态
const yearMonthPickerVisible = ref(false)

// 当前窗口尺寸（用于设置 data-size 属性）
const currentSize = ref(popupSettings.settings.popupWindowSize)

// ==================== 计算属性 ====================

// 今天日期（固定显示今天的信息，不受月份导航影响）
const today = computed(() => new Date())

// 当前日期是否有事件（使用独立查询，不依赖 Store loadedRange）
const popupEvents = ref<CalendarEvent[]>([])

async function loadPopupEvents() {
  const { eventRepo } = usePlatform()
  const visibleCalendarIds = calendarStore.visibleCalendars.map(c => c.id)
  if (visibleCalendarIds.length === 0) {
    popupEvents.value = []
    return
  }
  const d = currentDate.value
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
  const monthEnd = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999).getTime()
  try {
    popupEvents.value = await eventRepo.getByTimeRangeAndCalendars(monthStart, monthEnd, visibleCalendarIds)
  } catch {
    popupEvents.value = []
  }
}

const hasEventsOnSelectedDate = computed(() => {
  if (!contextMenuDate.value) return false
  const dateStr = contextMenuDate.value
  return popupEvents.value.some(event => {
    const eventDate = new Date(event.startTime)
    return formatDateToString(eventDate) === dateStr
  })
})

// 当前日期是否有待办
const hasTodosOnSelectedDate = computed(() => {
  if (!contextMenuDate.value) return false
  const targetDate = contextMenuDate.value
  return todoStore.todos.some(todo => {
    if (todo.completed || !todo.dueDate) return false
    return formatDateToString(new Date(todo.dueDate)) === targetDate
  })
})

// ==================== 日期工具函数 ====================

// 格式化日期为字符串 YYYY-MM-DD
function formatDateToString(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

// ==================== 尺寸响应 ====================

/**
 * 应用窗口尺寸设置（仅在设置中的尺寸档位真正变化时调用）
 * 设置 data-size 属性触发 CSS 变量切换，并同步更新实际窗口大小
 * 注意：窗口显示位置与尺寸由 Rust popup_controller 在隐藏状态下一次性设好，本视图不再在获焦/显示时二次 setSize
 * @param size 可选的尺寸值，如果不提供则从设置中读取
 */
async function applyWindowSize(size?: PopupWindowSize): Promise<void> {
  const targetSize = size || popupSettings.settings.popupWindowSize || 'medium'
  currentSize.value = targetSize

  try {
    await setPopupWindowSize(targetSize, { onlyIfChanged: true, reposition: false })
  } catch (error) {
    console.error('[CalendarPopup] 应用窗口尺寸失败:', error)
  }
}

// 监听 popupWindowSize 设置变更，实时响应
watch(
  () => popupSettings.settings.popupWindowSize,
  async (newSize) => {
    if (newSize !== currentSize.value) {
      console.log(`[CalendarPopup] 窗口尺寸设置变更: ${newSize}`)
      await applyWindowSize()
    }
  }
)

// 监听当前月份变化，重新加载弹窗事件
watch(currentDate, () => {
  loadPopupEvents()
}, { immediate: true })

// ==================== 主题同步 ====================

// 应用主题到弹窗根元素
// 优先使用传入的 theme 参数，否则从数据库读取最新主题设置
async function applyPopupTheme(theme?: 'light' | 'dark' | 'auto') {
  let targetTheme: 'light' | 'dark' | 'auto' | undefined = theme
  if (!targetTheme) {
    try {
      const { settingsRepo } = usePlatform()
      const appSettings = await settingsRepo.loadAppSettings()
      targetTheme = appSettings.theme
    } catch {
      targetTheme = settingsStore.settings.theme
    }
  }

  const root = document.documentElement
  root.classList.remove('dark', 'light')

  if (targetTheme === 'dark') {
    root.classList.add('dark')
  } else if (targetTheme === 'light') {
    root.classList.add('light')
  }
  // 'auto' 模式依赖 CSS 媒体查询，不添加额外 class

  // 同步更新 settingsStore（保持内存状态一致）
  if (targetTheme !== settingsStore.settings.theme) {
    settingsStore.settings.theme = targetTheme
  }
}

// ==================== 月份导航 ====================

function handlePrevMonth() {
  const newDate = new Date(currentDate.value)
  newDate.setMonth(newDate.getMonth() - 1)
  currentDate.value = newDate
}

function handleNextMonth() {
  const newDate = new Date(currentDate.value)
  newDate.setMonth(newDate.getMonth() + 1)
  currentDate.value = newDate
}

// 返回今天（预留功能，未来可在月份导航栏添加"今天"按钮）
// @ts-expect-error 预留功能，未来使用
function handleGoToday() {
  currentDate.value = new Date()
  selectedDate.value = new Date()
}

function handleOpenPicker() {
  yearMonthPickerVisible.value = true
}

function handleYearMonthConfirm(year: number, month: number) {
  currentDate.value = new Date(year, month - 1, 1)
  yearMonthPickerVisible.value = false
}

// ==================== 日历面板事件 ====================

function handleSelectDate(date: Date) {
  selectedDate.value = date
}

function handleCreateEvent(date: Date) {
  // 双击日期 - 发送导航事件到主界面创建事件
  const payload: PopupNavigationPayload = {
    action: 'createEvent',
    date: formatDateToString(date)
  }
  navigateToMain(payload)
}

function handleContextMenu(payload: { date: Date; x: number; y: number }) {
  contextMenuDate.value = formatDateToString(payload.date)
  contextMenuPosition.value = { x: payload.x, y: payload.y }
  contextMenuVisible.value = true
}

function handleViewEvent(event: CalendarEvent) {
  // 点击事件圆点 - 发送导航事件到主界面查看事件详情
  const payload: PopupNavigationPayload = {
    action: 'viewEventDetail',
    date: formatDateToString(new Date(event.startTime)),
    eventId: event.id
  }
  navigateToMain(payload)
}

// ==================== 右键菜单事件 ====================

function handleContextMenuAction(payload: PopupNavigationPayload) {
  contextMenuVisible.value = false
  navigateToMain(payload)
}

function handleContextMenuVisibleChange(visible: boolean) {
  contextMenuVisible.value = visible
}

// ==================== 导航到主界面 ====================

async function navigateToMain(payload: PopupNavigationPayload) {
  try {
    // 发送事件到主窗口
    await tauriEmit('popup-navigate', payload)

    // 统一走 hideCalendarPopup（同步托盘菜单 checked、区域矩形与过渡状态）
    await hideCalendarPopup({ force: true })
  } catch (error) {
    console.error('[CalendarPopup] 导航到主界面失败:', error)
  }
}

// ==================== 键盘事件 ====================

function handleKeydown(e: KeyboardEvent) {
  // 如果年月选择器或右键菜单打开，只处理 Escape
  if (yearMonthPickerVisible.value || contextMenuVisible.value) {
    if (e.key === 'Escape') {
      contextMenuVisible.value = false
      yearMonthPickerVisible.value = false
    }
    return
  }

  switch (e.key) {
    case 'Escape':
      // Escape 键关闭弹出窗口
      void hideCalendarPopup({ force: true })
      break
    
    case 'ArrowLeft':
      // 左箭头：选中日期减一天
      e.preventDefault()
      navigateSelectedDate(-1)
      break
    
    case 'ArrowRight':
      // 右箭头：选中日期加一天
      e.preventDefault()
      navigateSelectedDate(1)
      break
    
    case 'ArrowUp':
      // 上箭头：选中日期减一周
      e.preventDefault()
      navigateSelectedDate(-7)
      break
    
    case 'ArrowDown':
      // 下箭头：选中日期加一周
      e.preventDefault()
      navigateSelectedDate(7)
      break
    
    case 'Enter':
      // Enter 键：确认日期选择
      e.preventDefault()
      confirmSelectedDate()
      break
  }
}

// 导航选中日期
function navigateSelectedDate(deltaDays: number) {
  // 如果没有选中日期，默认选中今天
  if (!selectedDate.value) {
    selectedDate.value = new Date()
    return
  }

  // 计算新日期
  const newDate = new Date(selectedDate.value)
  newDate.setDate(newDate.getDate() + deltaDays)
  selectedDate.value = newDate

  // 如果新日期不在当前月份，更新当前月份
  if (newDate.getMonth() !== currentDate.value.getMonth() ||
      newDate.getFullYear() !== currentDate.value.getFullYear()) {
    currentDate.value = new Date(newDate.getFullYear(), newDate.getMonth(), 1)
  }
}

// 确认选中日期
function confirmSelectedDate() {
  if (!selectedDate.value) {
    // 如果没有选中日期，选中今天并确认
    selectedDate.value = new Date()
  }

  // 触发创建事件（与双击日期相同的行为）
  handleCreateEvent(selectedDate.value)
}

// ==================== 数据加载 ====================

async function loadData() {
  // 如果 calendarStore 未初始化，显示加载状态
  if (!calendarStore.isInitialized) {
    isLoading.value = true
    try {
      await calendarStore.initialize()
    } catch (error) {
      console.error('[CalendarPopup] 初始化日历数据失败:', error)
    } finally {
      isLoading.value = false
    }
  } else {
    // 已初始化，后台刷新数据
    isLoading.value = false
    // 可以在这里调用增量刷新方法（如果有的话）
  }
  
  // 重新加载 popupSettings（响应主窗口设置变更）
  await popupSettings.loadPopupSettings()

  // 加载待办数据（弹窗窗口拥有独立 Pinia，需在本窗口初始化）
  try {
    if (!todoStore.isInitialized) {
      await todoStore.initialize()
    }
  } catch (error) {
    console.error('[CalendarPopup] 初始化待办数据失败:', error)
  }
}

// ==================== 生命周期 ====================

/** 失焦自动隐藏防抖延迟（屏蔽 Windows 点击控件时的短暂焦点弹跳） */
const FOCUS_LOSS_HIDE_DELAY = 150
/** 窗口刚挂载后的保护窗口期（忽略启动阶段初始 blur） */
const OPEN_FOCUS_PROTECT_MS = 300
/** 手动切换显隐后的失焦隐藏保护期（与 Rust 端 BLUR_HIDE_PROTECT_MS 对齐） */
const MANUAL_TOGGLE_PROTECT_MS = 450

const KNOWN_POPUP_SETTING_KEYS: (keyof PopupSettings)[] = [
  'popupShowLunar',
  'popupShowLunarFestival',
  'popupShowSolarTerm',
  'popupShowHoliday',
  'popupShowEvents',
  'popupCalendarShowLunar',
  'popupWindowSize'
]

// 焦点变化监听器清理函数
let unlistenFocus: (() => void) | null = null

// 设置变更监听器清理函数
let unlistenSettings: (() => void) | null = null
let blurHideTimer: ReturnType<typeof setTimeout> | null = null
let unlistenPopupShown: (() => void) | null = null
let mountedAt = 0
let lastManualToggleAt = 0
let isUnmounted = false

/**
 * 请求后端在主线程统一执行失焦隐藏（与时钟点击显隐在同一队列串行处理，消除双写入者竞态）。
 * 返回是否实际执行了隐藏；调用失败时保守不隐藏，避免刚弹出时闪关。
 */
async function requestBlurHideViaController(): Promise<boolean> {
  try {
    const hidden = await invoke<boolean>('request_blur_hide_popup')
    return hidden === true
  } catch {
    // 非 Tauri 环境或未注册命令时回退到本地可见性检查隐藏
    try {
      const allowed = await invoke<boolean>('should_hide_popup_on_blur')
      if (allowed !== false) {
        await hideCalendarPopup({ force: true })
        return true
      }
    } catch { /* ignore */ }
    return false
  }
}

function clearBlurHideTimer() {
  if (blurHideTimer) {
    clearTimeout(blurHideTimer)
    blurHideTimer = null
  }
}

/**
 * 处理窗口焦点变化（抽为可测试函数逻辑）
 */
async function handleWindowFocusChange(_win: ReturnType<typeof getCurrentWebviewWindow>, focused: boolean) {
  if (focused) {
    clearBlurHideTimer()
    if (isUnmounted) return
    // 聚焦时只轻量刷新数据与主题，不再调用 applyWindowSize 改窗口尺寸（避免点时钟唤醒后尺寸/位置跳动）
    void loadPopupEvents()
    void applyPopupTheme()
    return
  }

  // 刚打开/挂载窗口的短暂保护期，或刚手动切换显隐的保护期，不响应初始 blur
  const now = Date.now()
  if (now - mountedAt < OPEN_FOCUS_PROTECT_MS || now - lastManualToggleAt < MANUAL_TOGGLE_PROTECT_MS) {
    return
  }

  clearBlurHideTimer()
  blurHideTimer = setTimeout(async () => {
    blurHideTimer = null
    if (isUnmounted) return
    try {
      // 若延迟结束仍处于手动切换保护窗口内，则跳过本次隐藏
      if (Date.now() - lastManualToggleAt < MANUAL_TOGGLE_PROTECT_MS) {
        return
      }
      // 直接交给 Rust 主线程控制器串行执行隐藏决策（与同时刻点击时钟的 show 操作同一队列）
      await requestBlurHideViaController()
    } catch (error) {
      console.warn('[CalendarPopup] 失焦自动隐藏检查失败:', error)
    }
  }, FOCUS_LOSS_HIDE_DELAY)
}

/**
 * 处理设置变更广播（所有 PopupSettings 键实时写回内存 store）
 */
function handleSettingsBroadcast(key: string, value: unknown) {
  console.log(`[CalendarPopup] 收到设置变更广播: ${key} =`, value)

  if (key === 'theme' && typeof value === 'string') {
    applyPopupTheme(value as 'light' | 'dark' | 'auto')
    return
  }

  if ((KNOWN_POPUP_SETTING_KEYS as string[]).includes(key)) {
    const typedKey = key as keyof PopupSettings
    if (typedKey === 'popupWindowSize' && typeof value === 'string') {
      popupSettings.settings.popupWindowSize = value as PopupWindowSize
      // watch 会检测 newSize !== currentSize 自动调用 applyWindowSize
    } else if (typedKey !== 'popupWindowSize' && typeof value === 'boolean') {
      popupSettings.settings[typedKey] = value
    }
  }
}

onMounted(async () => {
  mountedAt = Date.now()

  // 加载数据
  await loadData()

  // 应用初始主题
  await applyPopupTheme()

  // 同步窗口尺寸设置到 data-size 并同步逻辑尺寸到 Rust 控制器（窗口当前隐藏，不主动 setSize 挪动）
  currentSize.value = popupSettings.settings.popupWindowSize || 'medium'
  const dims = POPUP_WINDOW_SIZES[currentSize.value] || POPUP_WINDOW_SIZES.medium
  try { await invoke('sync_popup_logical_size', { width: dims.width, height: dims.height }) } catch { /* ignore */ }

  // 添加键盘事件监听
  window.addEventListener('keydown', handleKeydown)

  // 监听窗口焦点变化事件，用于在获得焦点时刷新数据
  mountedAt = Date.now()
  const win = getCurrentWebviewWindow()
  unlistenFocus = await win.onFocusChanged(async ({ payload: focused }) => {
    await handleWindowFocusChange(win, focused)
  })

  // 监听设置变更广播（实时响应主窗口的设置修改）
  unlistenSettings = onSettingsChange(handleSettingsBroadcast)

  // 监听 Rust 时钟控制器直接唤起小面板的事件：记录手动切换保护期并轻量刷新事件，不重置月份避免跳动
  try {
    unlistenPopupShown = await listen('popup-shown', () => {
      lastManualToggleAt = Date.now()
      clearBlurHideTimer()
      void loadPopupEvents()
    })
  } catch {
    // 非 Tauri 环境忽略
  }
})

onUnmounted(() => {
  isUnmounted = true
  clearBlurHideTimer()
  // 移除事件监听
  window.removeEventListener('keydown', handleKeydown)

  // 清理焦点监听器
  if (unlistenFocus) {
    unlistenFocus()
    unlistenFocus = null
  }

  if (unlistenPopupShown) {
    unlistenPopupShown()
    unlistenPopupShown = null
  }

  // 清理设置变更监听器
  if (unlistenSettings) {
    unlistenSettings()
    unlistenSettings = null
  }
})
</script>

<template>
  <div class="popup-container" :class="'popup-container-'+currentSize" :data-size="currentSize">

    <!-- 加载状态 -->
    <div v-if="isLoading" class="loading-overlay">
      <span class="loading-text">加载中...</span>
    </div>
    
    <!-- 主内容 -->
    <template v-else>
      <!-- 日期信息区域 -->
      <div class="popup-section date-info-section">
        <PopupDateInfo :date="today" :size="currentSize" />
      </div>
      
      <!-- 月份导航区域 -->
      <div class="popup-section month-nav-section">
        <PopupMonthNav
          :current-date="currentDate"
          @prev-month="handlePrevMonth"
          @next-month="handleNextMonth"
          @open-picker="handleOpenPicker"
        />
      </div>
      
      <!-- 日历面板区域 -->
      <div class="popup-section calendar-grid-section">
        <PopupCalendarGrid
          :key="currentSize"
          :current-date="currentDate"
          :selected-date="selectedDate"
          :size="currentSize"
          @select-date="handleSelectDate"
          @create-event="handleCreateEvent"
          @context-menu="handleContextMenu"
          @view-event="handleViewEvent"
        />
      </div>
    </template>
    
    <!-- 年月选择器 -->
    <PopupYearMonthPicker
      v-model="yearMonthPickerVisible"
      :current-date="currentDate"
      @confirm="handleYearMonthConfirm"
    />
    
    <!-- 右键菜单 -->
    <PopupContextMenu
      :visible="contextMenuVisible"
      :position="contextMenuPosition"
      :date="contextMenuDate"
      :has-events="hasEventsOnSelectedDate"
      :has-todos="hasTodosOnSelectedDate"
      @update:visible="handleContextMenuVisibleChange"
      @action="handleContextMenuAction"
    />
  </div>
</template>

<style src="@/styles/popup.scss"></style>

<style scoped>
.popup-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100%;
  background: var(--bg-primary);
  overflow: hidden;
  position: relative;
  /* 极细极光高光描边与 30px 深亚克力效果，彻底脱离低端扁平味 */
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-xl);
  backdrop-filter: blur(30px) saturate(190%);
  -webkit-backdrop-filter: blur(30px) saturate(190%);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.25);
}

.loading-overlay {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  width: 100%;
}

.loading-text {
  font-size: 14px;
  color: var(--text-secondary);
}

.popup-section {
  flex-shrink: 0;
}

.date-info-section {
  /* padding 由 popup.scss 的 CSS 变量系统控制 */
}

.month-nav-section {
  /* padding 由 popup.scss 的 CSS 变量系统控制 */
}

.calendar-grid-section {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  /* padding 由 popup.scss 的 CSS 变量系统控制 */
}
</style>
