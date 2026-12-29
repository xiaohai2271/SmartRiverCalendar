<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import type { Account, ConnectAccountRequest } from '../types'
import { CALENDAR_TYPES } from '../types'
import { ApiError } from '../types'
import * as accountApi from '../services/account'
import CalendarTypeSelector from '../components/third-party/CalendarTypeSelector.vue'
import ConnectForm from '../components/third-party/ConnectForm.vue'
import AccountList from '../components/third-party/AccountList.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'

const accounts = ref<Account[]>([])
const loading = ref(false)
const connectLoading = ref(false)
const showConnectForm = ref(false)
const selectedType = ref(CALENDAR_TYPES[0]?.type || 'exchange')
const successMessage = ref('')
const errorMessage = ref('')

// 删除确认
const showDeleteConfirm = ref(false)
const deleteAccountId = ref<number | null>(null)

const selectedConfig = computed(() => {
  return CALENDAR_TYPES.find(t => t.type === selectedType.value)
})

onMounted(() => {
  document.title = '第三方日历配置'
  loadAccounts()
})

async function loadAccounts() {
  loading.value = true
  try {
    accounts.value = await accountApi.listAccounts()
  } catch (error) {
    showError('加载账户列表失败')
  } finally {
    loading.value = false
  }
}

async function handleConnect(request: ConnectAccountRequest) {
  connectLoading.value = true
  try {
    const account = await accountApi.connectAccount(request)
    accounts.value.push(account)
    showConnectForm.value = false
    showSuccess('账户连接成功')
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 40001) {
        showError('请求参数错误，请检查输入')
      } else if (error.code === 40905) {
        showError('该账户已存在')
      } else {
        showError(error.message || '连接失败，请稍后重试')
      }
    } else {
      showError('连接失败，请稍后重试')
    }
  } finally {
    connectLoading.value = false
  }
}

async function handleToggle(id: number, enabled: boolean) {
  try {
    const account = await accountApi.updateAccount(id, enabled)
    const index = accounts.value.findIndex(a => a.id === id)
    if (index !== -1) {
      accounts.value[index] = account
    }
    showSuccess(enabled ? '账户已启用' : '账户已禁用')
  } catch (error) {
    showError('操作失败，请稍后重试')
  }
}

function handleDeleteRequest(id: number) {
  deleteAccountId.value = id
  showDeleteConfirm.value = true
}

async function handleDeleteConfirm() {
  if (deleteAccountId.value === null) return

  try {
    await accountApi.deleteAccount(deleteAccountId.value)
    accounts.value = accounts.value.filter(a => a.id !== deleteAccountId.value)
    showSuccess('账户已删除')
  } catch (error) {
    showError('删除失败，请稍后重试')
  } finally {
    showDeleteConfirm.value = false
    deleteAccountId.value = null
  }
}

function showSuccess(message: string) {
  successMessage.value = message
  setTimeout(() => { successMessage.value = '' }, 3000)
}

function showError(message: string) {
  errorMessage.value = message
  setTimeout(() => { errorMessage.value = '' }, 3000)
}
</script>

<template>
  <div class="third-party-view">
    <!-- 消息提示 -->
    <div v-if="successMessage" class="success-banner">{{ successMessage }}</div>
    <div v-if="errorMessage" class="error-banner">{{ errorMessage }}</div>

    <!-- 页面标题 -->
    <div class="page-header">
      <h2>第三方日历配置</h2>
      <button
        class="fluent-button primary"
        @click="showConnectForm = !showConnectForm"
      >
        {{ showConnectForm ? '收起' : '连接新账户' }}
      </button>
    </div>

    <!-- 连接触发器 -->
    <div v-if="showConnectForm" class="connect-section">
      <CalendarTypeSelector
        :types="CALENDAR_TYPES"
        :selected="selectedType"
        @update:selected="selectedType = $event"
      />
      <ConnectForm
        v-if="selectedConfig"
        :loading="connectLoading"
        :config="selectedConfig"
        @connect="handleConnect"
      />
    </div>

    <!-- 账户列表 -->
    <AccountList
      :accounts="accounts"
      :loading="loading"
      :types="CALENDAR_TYPES"
      @toggle="handleToggle"
      @delete="handleDeleteRequest"
    />

    <!-- 删除确认弹窗 -->
    <ConfirmDialog
      :visible="showDeleteConfirm"
      title="确认删除"
      message="确定要删除这个第三方日历账户吗？删除后将无法恢复。"
      :danger="true"
      @confirm="handleDeleteConfirm"
      @cancel="showDeleteConfirm = false"
    />
  </div>
</template>

<style scoped>
.third-party-view {
  animation: fadeIn var(--transition-normal);
  max-width: 800px;
  margin: 0 auto;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-xl);
}

h2 {
  color: var(--text-primary);
  margin: 0;
}

.success-banner {
  background: var(--success-light);
  color: var(--success-text);
  padding: var(--space-md) var(--space-lg);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-lg);
  animation: slideUp var(--transition-fast);
}

.error-banner {
  background: var(--bg-active);
  color: var(--input-error-text);
  padding: var(--space-md) var(--space-lg);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-lg);
  animation: slideUp var(--transition-fast);
  border: 1px solid var(--input-error-border);
}

.connect-section {
  margin-bottom: var(--space-xl);
}

.primary {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: var(--accent-button-text);
}

.primary:hover {
  background: var(--accent-hover);
}

@media (max-width: 768px) {
  .third-party-view {
    padding: 0 var(--space-sm);
  }

  .page-header {
    flex-direction: column;
    gap: var(--space-md);
    align-items: stretch;
  }
}
</style>
