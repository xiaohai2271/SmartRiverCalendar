<script setup lang="ts">
import type { TrashEntityType } from '../../types'

type ViewMode = 'list' | 'card'

defineProps<{
  activeType: TrashEntityType | undefined
  viewMode: ViewMode
  selectedCount: number
  totalCount: number
  loading: boolean
}>()

const emit = defineEmits<{
  (e: 'update:type', type: TrashEntityType | undefined): void
  (e: 'update:viewMode', mode: ViewMode): void
  (e: 'batch-restore'): void
  (e: 'batch-delete'): void
  (e: 'empty-trash'): void
  (e: 'select-all'): void
  (e: 'clear-selection'): void
}>()

const typeTabs: { value: TrashEntityType | undefined; label: string }[] = [
  { value: undefined, label: '全部' },
  { value: 'calendar', label: '日历' },
  { value: 'event', label: '事件' },
  { value: 'todo', label: '待办' }
]

function setType(type: TrashEntityType | undefined): void {
  emit('update:type', type)
}

function setViewMode(mode: ViewMode): void {
  emit('update:viewMode', mode)
}
</script>

<template>
  <div class="trash-toolbar">
    <div class="toolbar-row">
      <div class="type-tabs">
        <button
          v-for="tab in typeTabs"
          :key="String(tab.value)"
          class="type-tab"
          :class="{ active: activeType === tab.value }"
          @click="setType(tab.value)"
        >{{ tab.label }}</button>
      </div>
      <div class="toolbar-right">
        <div class="view-toggle">
          <button class="toggle-btn" :class="{ active: viewMode === 'list' }" @click="setViewMode('list')" title="列表视图">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          </button>
          <button class="toggle-btn" :class="{ active: viewMode === 'card' }" @click="setViewMode('card')" title="卡片视图">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
          </button>
        </div>
        <button class="fluent-button empty-btn" :disabled="loading || totalCount === 0" @click="emit('empty-trash')">清空回收站</button>
      </div>
    </div>
    <div v-if="selectedCount > 0" class="batch-bar">
      <label class="select-all-label">
        <input type="checkbox" :checked="selectedCount === totalCount" @change="selectedCount === totalCount ? emit('clear-selection') : emit('select-all')" />
        <span>已选 {{ selectedCount }} 项</span>
      </label>
      <div class="batch-actions">
        <button class="fluent-button batch-restore-btn" :disabled="loading" @click="emit('batch-restore')">批量恢复</button>
        <button class="fluent-button batch-delete-btn" :disabled="loading" @click="emit('batch-delete')">批量删除</button>
      </div>
      <button class="clear-btn" @click="emit('clear-selection')">取消选择</button>
    </div>
  </div>
</template>

<style scoped>
.trash-toolbar { margin-bottom: var(--space-lg); }
.toolbar-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-md); flex-wrap: wrap; }
.type-tabs { display: flex; gap: var(--space-xs); }
.type-tab { padding: var(--space-sm) var(--space-md); font-size: var(--font-size-base); color: var(--text-secondary); background: transparent; border: 1px solid transparent; border-radius: var(--radius-md); cursor: pointer; transition: all var(--transition-fast); font-family: var(--font-family); }
.type-tab:hover { color: var(--text-primary); background: var(--bg-hover); }
.type-tab.active { color: var(--accent-color); background: var(--accent-light); border-color: var(--accent-color); }
.toolbar-right { display: flex; align-items: center; gap: var(--space-sm); }
.view-toggle { display: flex; border: 1px solid var(--border-color); border-radius: var(--radius-md); overflow: hidden; }
.toggle-btn { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; background: transparent; border: none; cursor: pointer; color: var(--text-tertiary); transition: all var(--transition-fast); }
.toggle-btn:hover { color: var(--text-primary); background: var(--bg-hover); }
.toggle-btn.active { color: var(--accent-color); background: var(--accent-light); }
.toggle-btn svg { width: 18px; height: 18px; }
.empty-btn { font-size: var(--font-size-sm); color: var(--danger-color); border-color: var(--danger-color); }
.empty-btn:hover { background: var(--danger-light); }
.empty-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.batch-bar { display: flex; align-items: center; gap: var(--space-md); margin-top: var(--space-md); padding: var(--space-sm) var(--space-md); background: var(--accent-light); border: 1px solid var(--accent-color); border-radius: var(--radius-md); animation: slideUp var(--transition-fast); }
.select-all-label { display: flex; align-items: center; gap: var(--space-sm); font-size: var(--font-size-base); color: var(--text-primary); }
.select-all-label input { width: 16px; height: 16px; accent-color: var(--accent-color); cursor: pointer; }
.batch-actions { display: flex; gap: var(--space-sm); }
.batch-restore-btn { padding: var(--space-xs) var(--space-md); font-size: var(--font-size-sm); color: var(--accent-color); }
.batch-delete-btn { padding: var(--space-xs) var(--space-md); font-size: var(--font-size-sm); color: var(--danger-color); }
.batch-restore-btn:disabled, .batch-delete-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.clear-btn { margin-left: auto; padding: var(--space-xs) var(--space-sm); font-size: var(--font-size-sm); color: var(--text-tertiary); background: transparent; border: none; cursor: pointer; }
.clear-btn:hover { color: var(--text-primary); }
@media (max-width: 768px) {
  .toolbar-row { flex-direction: column; align-items: flex-start; }
  .toolbar-right { width: 100%; justify-content: space-between; }
  .type-tab { font-size: var(--font-size-md); padding: var(--space-sm) var(--space-md); }
}
@media (max-width: 480px) {
  .batch-bar { flex-wrap: wrap; position: sticky; bottom: 0; z-index: 10; }
  .batch-actions { width: 100%; }
  .batch-restore-btn, .batch-delete-btn { flex: 1; }
}
</style>
