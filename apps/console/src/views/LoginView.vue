<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { ApiError } from '../types'
import OAuthButtons from '../components/OAuthButtons.vue'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const email = ref('')
const password = ref('')
const showPassword = ref(false)
const loading = ref(false)
const errorMessage = ref('')

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const emailError = computed(() => {
  if (!email.value) return '请输入邮箱'
  if (!emailRegex.test(email.value)) return '邮箱格式不正确'
  return ''
})

const passwordError = computed(() => {
  if (!password.value) return '请输入密码'
  if (password.value.length < 6 || password.value.length > 100) return '密码长度为6-100位'
  return ''
})

const canSubmit = computed(() => {
  return !emailError.value && !passwordError.value && !loading.value
})

const redirectPath = computed(() => {
  const target = route.query.redirect
  return typeof target === 'string' && target.startsWith('/') && !target.startsWith('//')
    ? target
    : '/console/profile'
})

async function handleLogin() {
  if (!canSubmit.value) return

  loading.value = true
  errorMessage.value = ''

  try {
    await authStore.login(email.value, password.value)
    router.push(redirectPath.value)
  } catch (error) {
    if (error instanceof ApiError) {
      switch (error.code) {
        case 40105:
          errorMessage.value = '邮箱或密码错误'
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

const handleOAuthError = (message: string) => {
  // 显示错误通知
  console.error(message)
}
</script>

<template>
  <div class="login-page">
    <div class="login-card fluent-card">
      <h1 class="card-title">登录</h1>

      <div v-if="errorMessage" class="error-banner">
        {{ errorMessage }}
      </div>

      <form @submit.prevent="handleLogin" class="login-form">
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
          <label for="password">密码</label>
          <div class="password-input-wrapper">
            <input
              id="password"
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              placeholder="请输入密码"
              :class="{ 'input-error': passwordError && password }"
            />
            <button
              type="button"
              class="toggle-password"
              @click="showPassword = !showPassword"
            >
              <svg v-if="showPassword" class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
              <svg v-else class="eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/>
                <line x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            </button>
          </div>
          <span v-if="passwordError && password" class="error-text">{{ passwordError }}</span>
        </div>

        <button
          type="submit"
          class="fluent-button primary submit-btn"
          :disabled="!canSubmit"
        >
          {{ loading ? '登录中...' : '登录' }}
        </button>
      </form>

      <OAuthButtons :redirect="redirectPath" @error="handleOAuthError" />

      <div class="card-footer">
        <div class="forgot-password-link">
          <router-link to="/forgot-password" class="link-secondary">
            忘记密码？
          </router-link>
        </div>
        <router-link to="/register" class="link">
          还没有账号？立即注册
        </router-link>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-page { min-height: calc(100vh - 56px); display: flex; align-items: center; justify-content: center; padding: var(--space-md); }
.login-card { width: 100%; max-width: 400px; padding: var(--space-xl); }
.card-title { font-size: var(--font-size-xl); font-weight: 600; color: var(--text-primary); text-align: center; margin-bottom: var(--space-lg); }
.error-banner { background: var(--warning-light); border: 1px solid var(--input-error-border); border-radius: var(--radius-md); padding: var(--space-md); color: var(--input-error-text); font-size: var(--font-size-base); margin-bottom: var(--space-lg); }
.login-form { display: flex; flex-direction: column; gap: var(--space-md); }
.form-group { display: flex; flex-direction: column; gap: var(--space-xs); }
.form-group label { font-size: var(--font-size-base); font-weight: 500; color: var(--text-primary); }
.form-group input { background: var(--input-bg); border: 1px solid var(--input-border); border-radius: var(--input-radius); padding: var(--space-sm) var(--space-md); font-size: var(--font-size-base); color: var(--text-primary); transition: border-color var(--transition-fast); outline: none; width: 100%; }
.form-group input:focus { border-color: var(--input-focus-border); }
.form-group input.input-error { border-color: var(--input-error-border); }
.error-text { font-size: var(--font-size-sm); color: var(--input-error-text); }
.password-input-wrapper { position: relative; }
.password-input-wrapper input { padding-right: 40px; }
.toggle-password { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: flex; align-items: center; justify-content: center; padding: var(--space-xs); background: transparent; border: none; cursor: pointer; transition: opacity var(--transition-fast); }
.eye-icon { width: 20px; height: 20px; color: var(--text-tertiary); }
.toggle-password:hover { opacity: 0.7; }
.submit-btn { width: 100%; margin-top: var(--space-sm); }
.submit-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.card-footer { text-align: center; margin-top: var(--space-lg); padding-top: var(--space-lg); border-top: 1px solid var(--border-color); display: flex; flex-direction: column; gap: var(--space-sm); }
.link { color: var(--accent-color); text-decoration: none; font-size: var(--font-size-base); transition: color var(--transition-fast); }
.link:hover { color: var(--accent-hover); }
.forgot-password-link { margin-bottom: var(--space-xs); }
.link-secondary { color: var(--text-secondary); font-size: var(--font-size-sm); text-decoration: none; transition: color var(--transition-fast); }
.link-secondary:hover { color: var(--accent-color); }
@media (max-width: 768px) { .login-card { max-width: 100%; padding: var(--space-lg); } .card-title { font-size: var(--font-size-lg); } }
@media (max-width: 480px) { .login-card { padding: var(--space-md); } .card-title { font-size: var(--font-size-md); margin-bottom: var(--space-md); } .login-page { padding: var(--space-sm); } }
</style>
