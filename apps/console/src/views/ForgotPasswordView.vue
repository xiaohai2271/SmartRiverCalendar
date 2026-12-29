<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { ApiError } from '../types'

const router = useRouter()
const authStore = useAuthStore()

const email = ref('')
const emailCode = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const showNewPassword = ref(false)
const showConfirmPassword = ref(false)
const loading = ref(false)
const errorMessage = ref('')
const successMessage = ref('')

const countdown = ref(0)
const sendingCode = ref(false)

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const emailError = computed(() => {
  if (!email.value) return '请输入邮箱'
  if (!emailRegex.test(email.value)) return '邮箱格式不正确'
  return ''
})

const emailValid = computed(() => email.value && emailRegex.test(email.value))
const canSendCode = computed(() => emailValid.value && countdown.value === 0 && !sendingCode.value)

const emailCodeError = computed(() => {
  if (!emailCode.value) return '请输入验证码'
  if (emailCode.value.length !== 6) return '验证码为 6 位数字'
  return ''
})

const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,100}$/

const newPasswordError = computed(() => {
  if (!newPassword.value) return '请输入新密码'
  if (newPassword.value.length < 8 || newPassword.value.length > 100) return '密码长度为 8-100 位'
  if (!passwordRegex.test(newPassword.value)) return '密码需包含大小写字母和数字'
  return ''
})

const confirmPasswordError = computed(() => {
  if (!confirmPassword.value) return '请确认新密码'
  if (confirmPassword.value !== newPassword.value) return '两次输入的密码不一致'
  return ''
})

const canSubmit = computed(() => {
  return emailValid.value &&
    !emailCodeError.value &&
    !newPasswordError.value &&
    !confirmPasswordError.value &&
    !loading.value
})

async function handleSendCode() {
  if (!canSendCode.value) return

  sendingCode.value = true
  errorMessage.value = ''

  try {
    await authStore.sendEmailCode(email.value, 'reset_password')
    successMessage.value = '验证码已发送，请查收邮件'
    countdown.value = 60
    const timer = setInterval(() => {
      countdown.value--
      if (countdown.value <= 0) {
        clearInterval(timer)
      }
    }, 1000)
  } catch (error) {
    if (error instanceof ApiError) {
      switch (error.code) {
        case 40022:
          errorMessage.value = '发送过于频繁，请稍后再试'
          break
        case 40023:
          errorMessage.value = '今日发送次数已达上限'
          break
        case 40109:
          errorMessage.value = '请求过于频繁，请稍后再试'
          break
        default:
          errorMessage.value = error.message
      }
    } else if (error instanceof Error) {
      errorMessage.value = error.message
    } else {
      errorMessage.value = '网络异常，请稍后重试'
    }
  } finally {
    sendingCode.value = false
  }
}

async function handleResetPassword() {
  if (!canSubmit.value) return

  loading.value = true
  errorMessage.value = ''
  successMessage.value = ''

  try {
    await authStore.resetPassword(email.value, emailCode.value, newPassword.value)
    successMessage.value = '密码重置成功，正在跳转登录页面...'
    setTimeout(() => {
      router.push('/login')
    }, 1500)
  } catch (error) {
    if (error instanceof ApiError) {
      switch (error.code) {
        case 40020:
        case 40021:
          errorMessage.value = '验证码错误或已过期'
          break
        case 40402:
          errorMessage.value = '该邮箱未注册'
          break
        default:
          errorMessage.value = error.message
      }
    } else if (error instanceof Error) {
      errorMessage.value = error.message
    } else {
      errorMessage.value = '网络异常，请稍后重试'
    }
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="forgot-password-page">
    <div class="forgot-password-card fluent-card">
      <h1 class="card-title">找回密码</h1>

      <div v-if="successMessage" class="success-banner">
        {{ successMessage }}
      </div>

      <div v-if="errorMessage" class="error-banner">
        {{ errorMessage }}
      </div>

      <form @submit.prevent="handleResetPassword" class="forgot-password-form">
        <div class="form-group">
          <label for="email">邮箱</label>
          <input
            id="email"
            v-model="email"
            type="email"
            placeholder="请输入邮箱"
            :class="{ 'input-error': emailError && email }"
          />
          <span v-if="emailError && email" class="error-text">{{ emailError }}</span>
        </div>

        <div class="form-group">
          <label for="emailCode">验证码</label>
          <div class="code-input-wrapper">
            <input
              id="emailCode"
              v-model="emailCode"
              type="text"
              maxlength="6"
              placeholder="请输入 6 位验证码"
              :class="{ 'input-error': emailCodeError && emailCode }"
              class="code-input"
            />
            <button
              type="button"
              class="fluent-button send-code-btn"
              :disabled="!canSendCode"
              @click="handleSendCode"
            >
              {{ sendingCode ? '发送中...' : countdown > 0 ? `${countdown}s 后重发` : '获取验证码' }}
            </button>
          </div>
          <span v-if="emailCodeError && emailCode" class="error-text">{{ emailCodeError }}</span>
        </div>

        <div class="form-group">
          <label for="newPassword">新密码</label>
          <div class="password-input-wrapper">
            <input
              id="newPassword"
              v-model="newPassword"
              :type="showNewPassword ? 'text' : 'password'"
              placeholder="请输入新密码（8-100 位，需包含大小写字母和数字）"
              :class="{ 'input-error': newPasswordError && newPassword }"
            />
            <button
              type="button"
              class="toggle-password"
              @click="showNewPassword = !showNewPassword"
            >
              <svg v-if="showNewPassword" class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
              <svg v-else class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
                <line x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            </button>
          </div>
          <span v-if="newPasswordError && newPassword" class="error-text">{{ newPasswordError }}</span>
        </div>

        <div class="form-group">
          <label for="confirmPassword">确认新密码</label>
          <div class="password-input-wrapper">
            <input
              id="confirmPassword"
              v-model="confirmPassword"
              :type="showConfirmPassword ? 'text' : 'password'"
              placeholder="请再次输入新密码"
              :class="{ 'input-error': confirmPasswordError && confirmPassword }"
            />
            <button
              type="button"
              class="toggle-password"
              @click="showConfirmPassword = !showConfirmPassword"
            >
              <svg v-if="showConfirmPassword" class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
              <svg v-else class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
                <line x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            </button>
          </div>
          <span v-if="confirmPasswordError && confirmPassword" class="error-text">{{ confirmPasswordError }}</span>
        </div>

        <button
          type="submit"
          class="fluent-button primary submit-btn"
          :disabled="!canSubmit"
        >
          {{ loading ? '重置中...' : '重置密码' }}
        </button>
      </form>

      <div class="card-footer">
        <router-link to="/login" class="link">
          返回登录
        </router-link>
      </div>
    </div>
  </div>
</template>

<style scoped>
.forgot-password-page { min-height: calc(100vh - 56px); display: flex; align-items: center; justify-content: center; padding: var(--space-md); }
.forgot-password-card { width: 100%; max-width: 400px; padding: var(--space-xl); }
.card-title { font-size: var(--font-size-xl); font-weight: 600; color: var(--text-primary); text-align: center; margin-bottom: var(--space-lg); }
.success-banner { background: var(--success-light); border: 1px solid var(--success-border, var(--success-color)); border-radius: var(--radius-md); padding: var(--space-md); color: var(--success-text); font-size: var(--font-size-base); margin-bottom: var(--space-lg); }
.error-banner { background: var(--warning-light); border: 1px solid var(--input-error-border); border-radius: var(--radius-md); padding: var(--space-md); color: var(--input-error-text); font-size: var(--font-size-base); margin-bottom: var(--space-lg); }
.forgot-password-form { display: flex; flex-direction: column; gap: var(--space-md); }
.form-group { display: flex; flex-direction: column; gap: var(--space-xs); }
.form-group label { font-size: var(--font-size-base); font-weight: 500; color: var(--text-primary); }
.form-group input { background: var(--input-bg); border: 1px solid var(--input-border); border-radius: var(--input-radius); padding: var(--space-sm) var(--space-md); font-size: var(--font-size-base); color: var(--text-primary); transition: border-color var(--transition-fast); outline: none; width: 100%; }
.form-group input:focus { border-color: var(--input-focus-border); }
.form-group input.input-error { border-color: var(--input-error-border); }
.error-text { font-size: var(--font-size-sm); color: var(--input-error-text); }
.code-input-wrapper { display: flex; gap: var(--space-sm); }
.code-input { flex: 1; min-width: 0; }
.send-code-btn { white-space: nowrap; padding: var(--space-sm) var(--space-md); font-size: var(--font-size-sm); flex-shrink: 0; }
.send-code-btn:disabled { opacity: 0.6; cursor: not-allowed; background: var(--text-tertiary); }
.password-input-wrapper { position: relative; }
.password-input-wrapper input { padding-right: 40px; }
.toggle-password { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: flex; align-items: center; justify-content: center; padding: var(--space-xs); background: transparent; border: none; cursor: pointer; transition: opacity var(--transition-fast); }
.eye-icon { width: 20px; height: 20px; color: var(--text-tertiary); }
.toggle-password:hover { opacity: 0.7; }
.submit-btn { width: 100%; margin-top: var(--space-sm); }
.submit-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.card-footer { text-align: center; margin-top: var(--space-lg); padding-top: var(--space-lg); border-top: 1px solid var(--border-color); }
.link { color: var(--accent-color); text-decoration: none; font-size: var(--font-size-base); transition: color var(--transition-fast); }
.link:hover { color: var(--accent-hover); }
@media (max-width: 768px) { .forgot-password-card { max-width: 100%; padding: var(--space-lg); } .card-title { font-size: var(--font-size-lg); } }
@media (max-width: 480px) { .forgot-password-card { padding: var(--space-md); } .card-title { font-size: var(--font-size-md); margin-bottom: var(--space-md); } .forgot-password-page { padding: var(--space-sm); } }
</style>
