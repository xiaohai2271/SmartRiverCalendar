<script setup lang="ts">
import type { Account, CalendarTypeConfig } from '../../types'

const props = defineProps<{
  account: Account
  typeConfig: CalendarTypeConfig | undefined
}>()

const emit = defineEmits<{
  toggle: [enabled: boolean]
  delete: []
}>()

function handleToggle() {
  emit('toggle', !props.account.enabled)
}

function handleDelete() {
  emit('delete')
}
</script>

<template>
  <div class="account-card fluent-card">
    <div class="card-header">
      <span class="icon">{{ typeConfig?.icon || '📅' }}</span>
      <span class="display-name">{{ typeConfig?.label || account.type }} - {{ account.display_name || account.username }}</span>
    </div>
    <div class="card-body">
      <div class="info-row">
        <span class="label">用户名:</span>
        <span class="value">{{ account.username }}</span>
      </div>
      <div v-if="account.server_url" class="info-row">
        <span class="label">服务器:</span>
        <span class="value">{{ account.server_url }}</span>
      </div>
    </div>
    <div class="card-actions">
      <button
        class="fluent-button"
        :class="{ 'primary': account.enabled, 'secondary': !account.enabled }"
        @click="handleToggle"
      >
        {{ account.enabled ? '禁用' : '启用' }}
      </button>
      <button class="fluent-button danger" @click="handleDelete">
        删除
      </button>
    </div>
  </div>
</template>

<style scoped>
.account-card {
  padding: var(--space-lg);
  margin-bottom: var(--space-md);
}

.card-header {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-bottom: var(--space-md);
}

.icon {
  font-size: 1.5rem;
}

.display-name {
  font-weight: 600;
  color: var(--text-primary);
}

.card-body {
  margin-bottom: var(--space-md);
}

.info-row {
  display: flex;
  gap: var(--space-sm);
  margin-bottom: var(--space-xs);
}

.label {
  color: var(--text-secondary);
  min-width: 80px;
}

.value {
  color: var(--text-primary);
  word-break: break-all;
}

.card-actions {
  display: flex;
  gap: var(--space-sm);
  justify-content: flex-end;
}

.primary {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: var(--accent-button-text);
}

.primary:hover {
  background: var(--accent-hover);
}

.secondary {
  background: var(--bg-tertiary);
  border-color: var(--border-color);
  color: var(--text-primary);
}

.danger {
  background: var(--danger-color);
  border-color: var(--danger-color);
  color: var(--accent-button-text);
}

.danger:hover {
  background: var(--danger-hover);
}
</style>
