<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import type { TrashItem, TrashEntityType } from '../types'
import { itemKey } from '../types'
import { ApiError } from '../types'
import * as trashService from '../services/trash'
import { useTrashItem } from '../composables/useTrashItem'
import TrashToolbar from '../components/trash/TrashToolbar.vue'
import TrashList from '../components/trash/TrashList.vue'
import TrashCardGrid from '../components/trash/TrashCardGrid.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'

type ViewMode = 'list' | 'card'
type BannerType = 'success' | 'warning' | 'error' | null

// === 状态 ===
const items = ref<TrashItem[]>([])
const selectedIds = ref<Set<string>>(new Set())
const activeType = ref<TrashEntityType | undefined>(undefined)
const viewMode = ref<ViewMode>('list')
const loading = ref(false)
const errorMap = ref<Map<string, string>>(new Map())
const bannerMessage = ref('')
const bannerType = ref<BannerType>(null)
const bannerRetry = ref<(() => void) | null>(null)

// ConfirmDialog 状态
const dialogVisible = ref(false)
const dialogTitle = ref('')
const dialogMessage = ref('')
const dialogConfirmText = ref('确认')
const dialogDanger = ref(false)
const dialogConfirming = ref(false)
let dialogAction: (() => Promise<void>) | null = null

// === 计算属性 ===
const totalCount = computed(() => items.value.length)
const selectedCount = computed(() => selectedIds.value.size)
const filteredItems = computed(() => {
  if (!activeType.value) return items.value
  return items.value.filter(item => item.entity_type === activeType.value)
})

// === 生命周期 ===
onMounted(() => {
  document.title = '小河日历 - 回收站'
  fetchList()
})

// === 数据加载 ===
async function fetchList(): Promise<void> {
  loading.value = true
  clearBanner()
  try {
    items.value = await trashService.getTrashList(activeType.value)
  } catch (error) {
    showBanner('加载失败，请重试', 'error', fetchList)
  } finally {
    loading.value = false
  }
}

// === Banner 管理 ===
function showBanner(message: string, type: BannerType, retry?: () => void): void {
  bannerMessage.value = message
  bannerType.value = type
  bannerRetry.value = retry || null
  if (type === 'success') {
    setTimeout(() => { clearBanner() }, 3000)
  }
}

function clearBanner(): void {
  bannerMessage.value = ''
  bannerType.value = null
  bannerRetry.value = null
}

// === Tab 切换 ===
function handleTypeChange(type: TrashEntityType | undefined): void {
  if (selectedIds.value.size > 0) {
    showBanner('已清空选中项', 'success')
  }
  activeType.value = type
  selectedIds.value = new Set()
  errorMap.value = new Map()
  fetchList()
}

// === 视图切换 ===
function handleViewModeChange(mode: ViewMode): void {
  viewMode.value = mode
}

// === 选中管理 ===
function handleToggleSelect(key: string): void {
  const newSet = new Set(selectedIds.value)
  if (newSet.has(key)) {
    newSet.delete(key)
  } else {
    newSet.add(key)
  }
  selectedIds.value = newSet
}

function handleSelectAll(): void {
  const allKeys = filteredItems.value.map(itemKey)
  selectedIds.value = new Set(allKeys)
}

function handleClearSelection(): void {
  selectedIds.value = new Set()
}

// === 错误辅助 ===
function getErrorForRestore(error: unknown): { inline: boolean; message: string } {
  if (error instanceof ApiError) {
    if (error.code === 40401) return { inline: true, message: '请先恢复所属日历' }
    if (error.code === 404) return { inline: true, message: '所属日历已被永久删除，无法恢复' }
    if (error.code === 403) return { inline: false, message: '无权限执行此操作' }
    return { inline: false, message: error.message }
  }
  return { inline: false, message: '网络异常，请稍后重试' }
}

// === 单个恢复 ===
async function handleRestore(item: TrashItem): Promise<void> {
  clearBanner()
  try {
    await trashService.restoreEntity(item.entity_type, item.entity_id)
    showBanner('已恢复', 'success')
    selectedIds.value = new Set([...selectedIds.value].filter(k => k !== itemKey(item)))
    await fetchList()
  } catch (error) {
    const errInfo = getErrorForRestore(error)
    if (errInfo.inline) {
      const newMap = new Map(errorMap.value)
      newMap.set(itemKey(item), errInfo.message)
      errorMap.value = newMap
    } else {
      showBanner(errInfo.message, 'error', () => handleRestore(item))
    }
  }
}

// === 单个删除 ===
function handleDelete(item: TrashItem): void {
  const { entityTitle } = useTrashItem(() => item)
  openDialog({
    title: '永久删除',
    message: `确定要永久删除「${entityTitle.value}」吗？此操作不可撤销。`,
    confirmText: '删除',
    danger: true,
    action: async () => {
      await trashService.hardDeleteEntity(item.entity_type, item.entity_id)
      selectedIds.value = new Set([...selectedIds.value].filter(k => k !== itemKey(item)))
      await fetchList()
      showBanner('已永久删除', 'success')
    }
  })
}

// === 清空回收站 ===
function handleEmptyTrash(): void {
  openDialog({
    title: '清空回收站',
    message: '将永久删除回收站中的所有项目，此操作不可撤销。',
    confirmText: '全部清空',
    danger: true,
    action: async () => {
      await trashService.emptyTrash()
      selectedIds.value = new Set()
      errorMap.value = new Map()
      await fetchList()
      showBanner('回收站已清空', 'success')
    }
  })
}

// === 批量恢复 ===
async function handleBatchRestore(): Promise<void> {
  clearBanner()
  const selectedItems = filteredItems.value.filter(item => selectedIds.value.has(itemKey(item)))
  if (selectedItems.length === 0) return

  loading.value = true
  try {
    const result = await trashService.batchRestore(selectedItems)
    if (result.failed.length === 0) {
      showBanner(`已恢复 ${result.succeeded} 项`, 'success')
      selectedIds.value = new Set()
    } else if (result.succeeded > 0) {
      showBanner(`已恢复 ${result.succeeded}/${selectedItems.length} 项，${result.failed.length} 项失败`, 'warning')
      const newSelected = new Set<string>()
      const newErrors = new Map<string, string>()
      for (const fail of result.failed) {
        const key = itemKey(fail)
        newSelected.add(key)
        newErrors.set(key, '恢复失败')
      }
      selectedIds.value = newSelected
      errorMap.value = newErrors
    } else {
      showBanner('恢复失败', 'error')
    }
    await fetchList()
  } catch (error) {
    showBanner('批量恢复失败', 'error', handleBatchRestore)
  } finally {
    loading.value = false
  }
}

// === 批量删除 ===
function handleBatchDelete(): void {
  const count = selectedIds.value.size
  openDialog({
    title: '批量永久删除',
    message: `确定要永久删除选中的 ${count} 项吗？此操作不可撤销。`,
    confirmText: '删除',
    danger: true,
    action: async () => {
      const selectedItems = filteredItems.value.filter(item => selectedIds.value.has(itemKey(item)))
      loading.value = true
      try {
        const result = await trashService.batchDelete(selectedItems)
        if (result.failed.length === 0) {
          showBanner(`已删除 ${result.succeeded} 项`, 'success')
          selectedIds.value = new Set()
        } else if (result.succeeded > 0) {
          showBanner(`已删除 ${result.succeeded}/${selectedItems.length} 项，${result.failed.length} 项失败`, 'warning')
          const newSelected = new Set<string>()
          for (const fail of result.failed) {
            newSelected.add(itemKey(fail))
          }
          selectedIds.value = newSelected
        } else {
          showBanner('删除失败', 'error')
        }
        await fetchList()
      } catch (error) {
        showBanner('批量删除失败', 'error')
      } finally {
        loading.value = false
      }
    }
  })
}

// === Dialog 管理 ===
interface DialogConfig {
  title: string
  message: string
  confirmText: string
  danger: boolean
  action: () => Promise<void>
}

function openDialog(config: DialogConfig): void {
  dialogTitle.value = config.title
  dialogMessage.value = config.message
  dialogConfirmText.value = config.confirmText
  dialogDanger.value = config.danger
  dialogAction = config.action
  dialogConfirming.value = false
  dialogVisible.value = true
}

async function handleDialogConfirm(): Promise<void> {
  if (!dialogAction) return
  dialogConfirming.value = true
  try {
    await dialogAction()
  } catch (error) {
    showBanner('操作失败', 'error')
  } finally {
    dialogConfirming.value = false
    dialogVisible.value = false
    dialogAction = null
  }
}

function handleDialogCancel(): void {
  dialogVisible.value = false
  dialogAction = null
}
</script>

<template>
  <div class="trash-view">
    <!-- Banner -->
    <div v-if="bannerMessage" class="banner" :class="bannerType">
      <span>{{ bannerMessage }}</span>
      <button v-if="bannerRetry" class="retry-btn" @click="bannerRetry">重试</button>
      <button class="close-btn" @click="clearBanner">&times;</button>
    </div>

    <!-- Toolbar -->
    <TrashToolbar
      :active-type="activeType"
      :view-mode="viewMode"
      :selected-count="selectedCount"
      :total-count="totalCount"
      :loading="loading"
      @update:type="handleTypeChange"
      @update:view-mode="handleViewModeChange"
      @batch-restore="handleBatchRestore"
      @batch-delete="handleBatchDelete"
      @empty-trash="handleEmptyTrash"
      @select-all="handleSelectAll"
      @clear-selection="handleClearSelection"
    />

    <!-- Loading -->
    <div v-if="loading" class="loading-state">
      <div class="spinner-large"></div>
      <span>加载中...</span>
    </div>

    <!-- Empty State -->
    <div v-else-if="filteredItems.length === 0" class="empty-state">
      <span class="empty-icon">📅</span>
      <h3 class="empty-title">回收站为空</h3>
      <p class="empty-desc">删除的项目会出现在这里</p>
    </div>

    <!-- List View -->
    <TrashList
      v-else-if="viewMode === 'list'"
      :items="filteredItems"
      :selected-ids="selectedIds"
      :error-map="errorMap"
      @restore="handleRestore"
      @delete="handleDelete"
      @toggle-select="handleToggleSelect"
    />

    <!-- Card View -->
    <TrashCardGrid
      v-else
      :items="filteredItems"
      :selected-ids="selectedIds"
      :error-map="errorMap"
      @restore="handleRestore"
      @delete="handleDelete"
      @toggle-select="handleToggleSelect"
    />

    <!-- Confirm Dialog -->
    <ConfirmDialog
      :visible="dialogVisible"
      :title="dialogTitle"
      :message="dialogMessage"
      :confirm-text="dialogConfirmText"
      :danger="dialogDanger"
      :confirming="dialogConfirming"
      @confirm="handleDialogConfirm"
      @cancel="handleDialogCancel"
    />
  </div>
</template>

<style scoped>
.trash-view { animation: fadeIn var(--transition-normal); max-width: 1200px; margin: 0 auto; }
.banner { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-sm) var(--space-md); border-radius: var(--radius-md); margin-bottom: var(--space-md); font-size: var(--font-size-base); animation: slideUp var(--transition-fast); }
.banner.success { background: var(--success-light); color: var(--success-text); }
.banner.warning { background: var(--warning-light); color: var(--warning-text); }
.banner.error { background: var(--danger-light); color: var(--danger-color); }
.retry-btn { padding: var(--space-xs) var(--space-sm); font-size: var(--font-size-sm); color: var(--accent-color); background: transparent; border: 1px solid var(--accent-color); border-radius: var(--radius-sm); cursor: pointer; font-family: var(--font-family); }
.retry-btn:hover { background: var(--accent-light); }
.close-btn { margin-left: auto; padding: 0 var(--space-xs); background: transparent; border: none; font-size: var(--font-size-lg); color: var(--text-tertiary); cursor: pointer; line-height: 1; }
.close-btn:hover { color: var(--text-primary); }
.loading-state { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-3xl) 0; gap: var(--space-md); color: var(--text-tertiary); }
.spinner-large { width: 32px; height: 32px; border: 3px solid var(--border-color); border-top-color: var(--accent-color); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.empty-state { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-3xl) 0; gap: var(--space-sm); }
.empty-icon { font-size: 48px; opacity: 0.5; }
.empty-title { font-size: var(--font-size-lg); color: var(--text-primary); margin: 0; }
.empty-desc { font-size: var(--font-size-base); color: var(--text-tertiary); margin: 0; }
@media (max-width: 768px) {
  .trash-view { padding: 0; }
}
</style>