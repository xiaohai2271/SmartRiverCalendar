<script setup lang="ts">
import type { Account, CalendarTypeConfig } from '../../types'
import AccountCard from './AccountCard.vue'

const props = defineProps<{
  accounts: Account[]
  loading: boolean
  types: CalendarTypeConfig[]
}>()

const emit = defineEmits<{
  toggle: [id: number, enabled: boolean]
  delete: [id: number]
}>()

function getTypeConfig(type: string): CalendarTypeConfig | undefined {
  return props.types.find(t => t.type === type)
}

function handleToggle(id: number, enabled: boolean) {
  emit('toggle', id, enabled)
}

function handleDelete(id: number) {
  emit('delete', id)
}
</script>

<template>
  <div class="account-list">
    <div v-if="loading" class="loading-state">
      加载中...
    </div>
    <div v-else-if="accounts.length === 0" class="empty-state">
      暂无已连接的第三方日历账户
    </div>
    <div v-else class="accounts-container">
      <AccountCard
        v-for="account in accounts"
        :key="account.id"
        :account="account"
        :type-config="getTypeConfig(account.type)"
        @toggle="handleToggle(account.id, $event)"
        @delete="handleDelete(account.id)"
      />
    </div>
  </div>
</template>

<style scoped>
.account-list {
  margin-top: var(--space-xl);
}

.loading-state,
.empty-state {
  text-align: center;
  padding: var(--space-xl);
  color: var(--text-secondary);
}

.accounts-container {
  display: flex;
  flex-direction: column;
}
</style>
