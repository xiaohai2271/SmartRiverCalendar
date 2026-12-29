<script setup lang="ts">
import { ref, watch } from 'vue'
import type { TrashItem } from '../../types'
import { itemKey } from '../../types'
import { useTrashItem } from '../../composables/useTrashItem'

const props = defineProps<{
  item: TrashItem
  selected: boolean
  errorMessage?: string
}>()

const emit = defineEmits<{
  (e: 'restore', item: TrashItem): void
  (e: 'delete', item: TrashItem): void
  (e: 'toggle-select', key: string): void
}>()

const { entityTitle, entityIcon, entityLabel, deletedTimeText } = useTrashItem(() => props.item)

const showError = ref(false)
const localError = ref('')

watch(() => props.errorMessage, (val) => {
  if (val) {
    localError.value = val
    showError.value = true
    setTimeout(() => { showError.value = false }, 3000)
  }
})

function onToggleSelect(): void {
  emit('toggle-select', itemKey(props.item))
}

function onRestore(): void {
  emit('restore', props.item)
}

function onDelete(): void {
  emit('delete', props.item)
}
</script>

<template>
  <div class="trash-item" :class="{ selected }">
    <label class="checkbox-label">
      <input type="checkbox" :checked="selected" @change="onToggleSelect" :aria-label="'选择 ' + entityTitle" />
    </label>
    <span class="type-icon">{{ entityIcon }}</span>
    <span class="item-title" :title="entityTitle">{{ entityTitle }}</span>
    <span class="item-meta">
      <span class="type-label">{{ entityLabel }}</span>
      <span class="deleted-time">{{ deletedTimeText }}</span>
    </span>
    <div class="item-actions">
      <button class="fluent-button restore-btn" @click="onRestore">恢复</button>
      <button class="fluent-button delete-btn" @click="onDelete">删除</button>
    </div>
    <div v-if="showError" class="inline-error">{{ localError }}</div>
  </div>
</template>

<style scoped>
.trash-item { display: flex; align-items: center; gap: var(--space-md); padding: var(--space-md) var(--space-lg); border-bottom: 1px solid var(--border-color); transition: background var(--transition-fast); position: relative; flex-wrap: wrap; }
.trash-item:hover { background: var(--bg-hover); }
.trash-item.selected { background: var(--accent-light); }
.checkbox-label { display: flex; align-items: center; cursor: pointer; }
.checkbox-label input { width: 16px; height: 16px; cursor: pointer; accent-color: var(--accent-color); }
.type-icon { font-size: var(--font-size-lg); flex-shrink: 0; }
.item-title { flex: 1; font-size: var(--font-size-base); color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.item-meta { display: flex; align-items: center; gap: var(--space-sm); flex-shrink: 0; }
.type-label { font-size: var(--font-size-sm); color: var(--text-tertiary); background: var(--bg-tertiary); padding: 2px var(--space-sm); border-radius: var(--radius-sm); }
.deleted-time { font-size: var(--font-size-sm); color: var(--text-tertiary); white-space: nowrap; }
.item-actions { display: flex; gap: var(--space-sm); flex-shrink: 0; }
.restore-btn { padding: var(--space-xs) var(--space-md); font-size: var(--font-size-sm); color: var(--accent-color); }
.delete-btn { padding: var(--space-xs) var(--space-md); font-size: var(--font-size-sm); color: var(--danger-color); }
.inline-error { position: absolute; bottom: 2px; left: var(--space-lg); font-size: var(--font-size-sm); color: var(--danger-color); animation: slideUp var(--transition-fast); }
@media (max-width: 768px) {
  .trash-item { padding: var(--space-sm) var(--space-md); gap: var(--space-sm); }
}
@media (max-width: 480px) {
  .item-meta { display: none; }
  .restore-btn, .delete-btn { font-size: var(--font-size-sm); padding: var(--space-xs) var(--space-sm); }
}
</style>
