<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { ApiError } from '../types'

const router = useRouter()
const authStore = useAuthStore()

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const errorMessage = ref('')
const successMessage = ref('')

const setPasswordForm = ref({
  password: '',
  confirmPassword: ''
})
const setPasswordError = ref('')
const setPasswordSuccess = ref('')
const setPasswordLoading = ref(false)

const newPasswordError = ref('')
const confirmPasswordError = ref('')

const hasPassword = computed(() => authStore.user?.has_password ?? false)
const emailVerified = computed(() => authStore.user?.email_verified ?? false)
const isOAuth = computed(() => (authStore.user?.provider || 'local').toLowerCase() !== 'local')

const maskedEmail = computed(() => {
  const email = authStore.user?.email || ''
  if (!email) return ''
  const [local, domain] = email.split('@')
  if (!local || !domain) return email
  const maskedLocal = local.length <= 2 ? local : local.slice(0, 2) + '***'
  return `${maskedLocal}@${domain}`
})

const isValid = computed(() => {
  if (!currentPassword.value) return false
  if (!newPassword.value) return false
  if (newPassword.value.length < 8 || newPassword.value.length > 100) return false
  if (newPassword.value === currentPassword.value) return false
  if (newPassword.value !== confirmPassword.value) return false
  return true
})

const canSetPassword = computed(() => {
  const pwd = setPasswordForm.value.password
  const confirm = setPasswordForm.value.confirmPassword
  if (!pwd || !confirm) return false
  if (pwd.length < 8 || pwd.length > 100) return false
  if (pwd !== confirm) return false
  return true
})

const isLoading = ref(false)

const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,100}$/

watch(newPassword, (val) => {
  if (val.length > 0 && (val.length < 8 || val.length > 100)) {
    newPasswordError.value = '密码长度需在 8-100 位之间'
  } else if (val.length > 0 && !passwordRegex.test(val)) {
    newPasswordError.value = '密码需包含大小写字母和数字'
  } else if (val === currentPassword.value && val.length > 0) {
    newPasswordError.value = '新密码不能与当前密码相同'
  } else {
    newPasswordError.value = ''
  }
})

watch(confirmPassword, (val) => {
  if (val && val !== newPassword.value) {
    confirmPasswordError.value = '两次输入的密码不一致'
  } else {
    confirmPasswordError.value = ''
  }
})

watch(currentPassword, () => {
  if (newPassword.value) {
    if (newPassword.value === currentPassword.value) {
      newPasswordError.value = '新密码不能与当前密码相同'
    } else {
      newPasswordError.value = ''
    }
  }
})

watch(() => setPasswordForm.value.password, (val) => {
  setPasswordError.value = ''
  if (val.length > 0 && val.length < 8) {
    setPasswordError.value = '密码长度至少 8 位'
  } else if (val.length > 0 && !passwordRegex.test(val)) {
    setPasswordError.value = '密码需包含大小写字母和数字'
  }
})

watch(() => setPasswordForm.value.confirmPassword, (val) => {
  if (setPasswordError.value && !setPasswordForm.value.password) return
  if (val && val !== setPasswordForm.value.password) {
    setPasswordError.value = '两次输入的密码不一致'
  } else {
    setPasswordError.value = ''
  }
})

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 40105) return '当前密码错误'
    if (error.code === 40009) return '新密码不能与当前密码相同'
    return error.message
  }
  if (error instanceof Error) return error.message
  return '网络异常，请稍后重试'
}

function getSetPasswordErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 40112) return '密码已设置，请使用修改密码功能'
    if (error.code === 40001) return '请先绑定邮箱后再设置密码'
    return error.message
  }
  if (error instanceof Error) return error.message
  return '网络异常，请稍后重试'
}

async function handleSubmit(): Promise<void> {
  if (!isValid.value) return
  errorMessage.value = ''
  successMessage.value = ''
  isLoading.value = true
  try {
    await authStore.changePassword(currentPassword.value, newPassword.value)
    successMessage.value = '密码修改成功，请重新登录'
    setTimeout(() => { router.push('/login') }, 1500)
  } catch (error) {
    errorMessage.value = getErrorMessage(error)
  } finally {
    isLoading.value = false
  }
}

async function handleSetPassword(): Promise<void> {
  if (!canSetPassword.value) return
  setPasswordError.value = ''
  setPasswordSuccess.value = ''
  setPasswordLoading.value = true
  try {
    await authStore.setPassword(setPasswordForm.value.password)
    setPasswordSuccess.value = '密码设置成功，请重新登录'
    setTimeout(() => { router.push('/login') }, 1500)
  } catch (error) {
    setPasswordError.value = getSetPasswordErrorMessage(error)
  } finally {
    setPasswordLoading.value = false
  }
}
</script>

<template>
  <div class="security-view">
    <!-- 消息提示 -->
    <div v-if="successMessage" class="success-banner">{{ successMessage }}</div>
    <div v-if="errorMessage" class="error-banner">{{ errorMessage }}</div>

    <!-- 设置密码卡片（OAuth 用户未设置密码时显示） -->
    <div v-if="!hasPassword" class="fluent-card security-card set-password-card">
      <div class="card-header">
        <div class="header-icon set-password-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
            <circle cx="12" cy="16" r="1"/>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
          </svg>
        </div>
        <div class="header-content">
          <h3 class="card-title">设置密码</h3>
          <p class="card-subtitle">您通过第三方账号登录，设置密码后可使用邮箱密码登录</p>
        </div>
      </div>

      <div v-if="setPasswordSuccess" class="success-message">{{ setPasswordSuccess }}</div>
      <div v-if="setPasswordError" class="error-message">{{ setPasswordError }}</div>

      <form class="password-form" @submit.prevent="handleSetPassword">
        <div class="form-group">
          <label class="form-label">密码</label>
          <input v-model="setPasswordForm.password" type="password" class="fluent-input" :class="{ 'has-error': setPasswordError && setPasswordForm.password }" placeholder="请输入密码（8-100 位，需包含大小写字母和数字）" />
        </div>

        <div class="form-group">
          <label class="form-label">确认密码</label>
          <input v-model="setPasswordForm.confirmPassword" type="password" class="fluent-input" :class="{ 'has-error': setPasswordError && setPasswordForm.confirmPassword }" placeholder="请再次输入密码" />
        </div>

        <div class="form-actions">
          <button type="submit" class="fluent-button primary" :disabled="!canSetPassword || setPasswordLoading">
            {{ setPasswordLoading ? '保存中...' : '设置密码' }}
          </button>
        </div>
      </form>
    </div>

    <div class="security-grid">
      <!-- 修改密码卡片（已有密码时显示） -->
      <div v-if="hasPassword" class="fluent-card password-card">
        <div class="card-header">
          <div class="header-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
              <circle cx="12" cy="16" r="1"/>
              <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
            </svg>
          </div>
          <div class="header-content">
            <h3 class="card-title">修改密码</h3>
            <p class="card-subtitle">定期更换密码可以有效保护账号安全</p>
          </div>
        </div>

        <form class="password-form" @submit.prevent="handleSubmit">
          <div class="form-group">
            <label class="form-label">当前密码</label>
            <input v-model="currentPassword" type="password" class="fluent-input" placeholder="请输入当前密码" />
          </div>

          <div class="form-group">
            <label class="form-label">新密码</label>
            <input v-model="newPassword" type="password" class="fluent-input" :class="{ 'has-error': newPasswordError }" placeholder="请输入新密码（8-100 位，需包含大小写字母和数字）" />
            <div v-if="newPasswordError" class="error-text">{{ newPasswordError }}</div>
          </div>

          <div class="form-group">
            <label class="form-label">确认新密码</label>
            <input v-model="confirmPassword" type="password" class="fluent-input" :class="{ 'has-error': confirmPasswordError }" placeholder="请再次输入新密码" />
            <div v-if="confirmPasswordError" class="error-text">{{ confirmPasswordError }}</div>
          </div>

          <div class="form-actions">
            <button type="submit" class="fluent-button primary" :disabled="!isValid || isLoading">
              {{ isLoading ? '保存中...' : '保存修改' }}
            </button>
          </div>
        </form>
      </div>

      <!-- 邮箱信息卡片 -->
      <div class="fluent-card email-card">
        <div class="card-header">
          <div class="header-icon email-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/>
              <polyline points="22,6 12,13 2,6"/>
            </svg>
          </div>
          <div class="header-content">
            <h3 class="card-title">邮箱信息</h3>
            <p class="card-subtitle">您的邮箱及验证状态</p>
          </div>
        </div>

        <div class="email-info">
          <div class="email-row">
            <span class="email-label">邮箱地址</span>
            <span class="email-address">{{ maskedEmail }}</span>
          </div>
          <div class="email-row">
            <span class="email-label">验证状态</span>
            <span class="verification-badge" :class="emailVerified ? 'verified' : 'unverified'">
              <span v-if="emailVerified" class="badge-icon">✓</span>
              <span v-else class="badge-icon">!</span>
              {{ emailVerified ? '已验证' : '未验证' }}
            </span>
          </div>
          <div v-if="isOAuth" class="email-row">
            <span class="email-label">登录方式</span>
            <span class="provider-badge">第三方账号</span>
          </div>
        </div>
      </div>

      <!-- 安全提示卡片 -->
      <div class="fluent-card tips-card">
        <div class="card-header">
          <div class="header-icon tips-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/>
              <path d="M12 16v-4"/>
              <path d="M12 8h.01"/>
            </svg>
          </div>
          <div class="header-content">
            <h3 class="card-title">安全建议</h3>
            <p class="card-subtitle">遵循以下建议提高账号安全性</p>
          </div>
        </div>

        <ul class="tips-list">
          <li class="tip-item">
            <span class="tip-icon">✓</span>
            <span class="tip-text">定期更换密码，建议每 3-6 个月更新一次</span>
          </li>
          <li class="tip-item">
            <span class="tip-icon">✓</span>
            <span class="tip-text">使用强密码组合，包含字母、数字和特殊字符</span>
          </li>
          <li class="tip-item">
            <span class="tip-icon">✓</span>
            <span class="tip-text">不要在公共设备上保存登录状态</span>
          </li>
          <li class="tip-item">
            <span class="tip-icon">✓</span>
            <span class="tip-text">避免在多个网站使用相同的密码</span>
          </li>
          <li class="tip-item">
            <span class="tip-icon">✓</span>
            <span class="tip-text">发现异常登录请立即修改密码</span>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.security-view { animation: fadeIn var(--transition-normal); max-width: 800px; margin: 0 auto; }
.success-banner { background: var(--success-light); color: var(--success-text); padding: var(--space-md) var(--space-lg); border-radius: var(--radius-md); margin-bottom: var(--space-lg); animation: slideUp var(--transition-fast); }
.error-banner { background: var(--bg-active); color: var(--input-error-text); padding: var(--space-md) var(--space-lg); border-radius: var(--radius-md); margin-bottom: var(--space-lg); animation: slideUp var(--transition-fast); border: 1px solid var(--input-error-border); }
.set-password-card { margin-bottom: var(--space-xl); padding: var(--space-xl); }
.set-password-card:hover { transform: none; box-shadow: var(--shadow-fluent); }
.security-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-xl); }
.password-card { padding: var(--space-xl); }
.password-card:hover { transform: none; box-shadow: var(--shadow-fluent); }
.email-card { padding: var(--space-xl); }
.email-card:hover { transform: none; box-shadow: var(--shadow-fluent); }
.tips-card { padding: var(--space-xl); }
.tips-card:hover { transform: none; box-shadow: var(--shadow-fluent); }
.card-header { display: flex; align-items: flex-start; gap: var(--space-md); margin-bottom: var(--space-xl); }
.header-icon { width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; background: var(--accent-light); border-radius: var(--radius-md); color: var(--accent-color); flex-shrink: 0; }
.header-icon svg { width: 20px; height: 20px; }
.header-icon.set-password-icon { background: var(--warning-light); color: var(--warning-text); }
.header-icon.email-icon { background: var(--accent-light); color: var(--accent-color); }
.header-icon.tips-icon { background: var(--warning-light); color: var(--warning-text); }
.header-content { flex: 1; }
.card-title { font-size: var(--font-size-lg); font-weight: 600; color: var(--text-primary); margin-bottom: var(--space-xs); }
.card-subtitle { font-size: var(--font-size-sm); color: var(--text-secondary); }
.success-message { background: var(--success-light); color: var(--success-text); padding: var(--space-md); border-radius: var(--radius-md); margin-bottom: var(--space-lg); animation: slideUp var(--transition-fast); }
.error-message { background: var(--bg-active); color: var(--input-error-text); padding: var(--space-md); border-radius: var(--radius-md); margin-bottom: var(--space-lg); animation: slideUp var(--transition-fast); border: 1px solid var(--input-error-border); }
.password-form { display: flex; flex-direction: column; gap: var(--space-lg); }
.form-group { display: flex; flex-direction: column; gap: var(--space-xs); }
.form-label { font-size: var(--font-size-sm); font-weight: 500; color: var(--text-secondary); }
.fluent-input { width: 100%; padding: var(--space-sm) var(--space-md); background: var(--input-bg); border: 1px solid var(--input-border); border-radius: var(--input-radius); font-size: var(--font-size-base); color: var(--text-primary); font-family: var(--font-family); transition: border-color var(--transition-fast); }
.fluent-input:focus { outline: none; border-color: var(--input-focus-border); }
.fluent-input.has-error { border-color: var(--input-error-border); }
.error-text { font-size: var(--font-size-sm); color: var(--input-error-text); }
.form-actions { margin-top: var(--space-md); }
.email-info { display: flex; flex-direction: column; gap: var(--space-md); }
.email-row { display: flex; align-items: center; gap: var(--space-md); }
.email-label { font-size: var(--font-size-sm); color: var(--text-secondary); min-width: 80px; flex-shrink: 0; }
.email-address { font-size: var(--font-size-base); color: var(--text-primary); font-weight: 500; }
.verification-badge { display: inline-flex; align-items: center; gap: var(--space-xs); padding: var(--space-xs) var(--space-sm); border-radius: var(--radius-sm); font-size: var(--font-size-sm); font-weight: 500; }
.verification-badge.verified { background: var(--success-light); color: var(--success-text); }
.verification-badge.unverified { background: var(--warning-light); color: var(--warning-text); }
.badge-icon { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; font-size: var(--font-size-xs); }
.verification-badge.verified .badge-icon { background: var(--success-text); color: var(--bg-secondary); }
.verification-badge.unverified .badge-icon { background: var(--warning-text); color: var(--bg-secondary); }
.provider-badge { display: inline-flex; align-items: center; padding: var(--space-xs) var(--space-sm); background: var(--bg-active); border-radius: var(--radius-sm); font-size: var(--font-size-sm); color: var(--text-secondary); }
.tips-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--space-md); }
.tip-item { display: flex; align-items: flex-start; gap: var(--space-sm); }
.tip-icon { width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; background: var(--success-light); border-radius: 50%; font-size: var(--font-size-xs); color: var(--success-text); flex-shrink: 0; margin-top: 2px; }
.tip-text { font-size: var(--font-size-sm); color: var(--text-secondary); line-height: 1.5; flex: 1; }
.fluent-button:disabled { opacity: 0.5; cursor: not-allowed; }
@media (max-width: 768px) {
  .security-view { padding: 0 var(--space-sm); }
  .set-password-card { padding: var(--space-lg); }
  .security-grid { grid-template-columns: 1fr; gap: var(--space-lg); }
  .password-card, .email-card, .tips-card { padding: var(--space-lg); }
  .card-header { margin-bottom: var(--space-lg); }
  .card-title { font-size: var(--font-size-md); }
  .email-row { flex-direction: column; align-items: flex-start; gap: var(--space-xs); }
}
@media (max-width: 480px) {
  .set-password-card { padding: var(--space-md); }
  .password-card, .email-card, .tips-card { padding: var(--space-md); }
  .card-header { flex-direction: column; align-items: center; text-align: center; }
  .tips-list { gap: var(--space-sm); }
  .tip-text { font-size: var(--font-size-xs); }
}
</style>
