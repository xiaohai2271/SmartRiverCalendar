<script setup lang="ts">
import type { TrashItem } from '../../types'
import { itemKey } from '../../types'
import TrashItemComponent from './TrashItem.vue'

defineProps<{
  items: TrashItem[]
  selectedIds: Set<string>
  errorMap: Map<string, string>
}>()

const emit = defineEmits<{
  (e: 'restore', item: TrashItem): void
  (e: 'delete', item: TrashItem): void
  (e: 'toggle-select', key: string): void
}>()
</script>

<template>
  <div class="trash-list">
    <TrashItemComponent
      v-for="item in items"
      :key="itemKey(item)"
      :item="item"
      :selected="selectedIds.has(itemKey(item))"
      :error-message="errorMap.get(itemKey(item))"
      @restore="emit('restore', $event)"
      @delete="emit('delete', $event)"
      @toggle-select="emit('toggle-select', $event)"
    />
  </div>
</template>

<style scoped>
.trash-list { border: 1px solid var(--border-color); border-radius: var(--radius-lg); overflow: hidden; background: var(--bg-secondary); }
</style>
