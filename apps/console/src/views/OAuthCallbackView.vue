<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { oauthExchange } from '../services/auth'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const loading = ref(true)
const error = ref('')
const retryAvailable = ref(false)
let lastCredentials: { tokenId: string; secret: string } | null = null

const goLogin = () => {
  router.push('/login')
}

function isSafeInternalRedirect(target: string | null): target is string {
  return !!target && target.startsWith('/') && !target.startsWith('//')
}

async function runExchange(tokenId: string, secret: string): Promise<void> {
  loading.value = true
  error.value = ''
  retryAvailable.value = false

  try {
    const tokenResponse = await oauthExchange(tokenId, secret)
    // 网页 OAuth 回跳统一使用 Appwrite 官方 userId/tokenId + secret 兑换业务 Token
    authStore.loginWithTokens(tokenResponse)
    await authStore.fetchProfile()
    const savedRedirect = sessionStorage.getItem('oauth_redirect')
    sessionStorage.removeItem('oauth_redirect')
    const redirect = isSafeInternalRedirect(savedRedirect) ? savedRedirect : '/console/profile'
    await router.push(redirect)
  } catch (err) {
    error.value = err instanceof Error ? err.message : '登录遇到阻碍，请重新尝试。'
    retryAvailable.value = true
    loading.value = false
  }
}

onMounted(async () => {
  const { userId, tokenId: rawTokenId, secret, error: oauthError } = route.query
  const tokenId = typeof userId === 'string' && userId ? userId : (typeof rawTokenId === 'string' ? rawTokenId : '')

  if (oauthError) {
    error.value = '授权已取消或失败，请重新尝试。'
    loading.value = false
    return
  }

  if (!tokenId || typeof secret !== 'string' || !secret) {
    error.value = '授权回调参数缺失，请重新登录。'
    loading.value = false
    return
  }

  lastCredentials = { tokenId, secret }
  await runExchange(tokenId, secret)
})

function handleRetry(): void {
  if (lastCredentials) {
    void runExchange(lastCredentials.tokenId, lastCredentials.secret)
  }
}
</script>

<template>
  <div class="oauth-callback-container">
    <div v-if="loading" class="status-box">
      <div class="spinner"></div>
      <p>安全连接中，正在登录...</p>
    </div>
    <div v-else-if="error" class="status-box error">
      <div class="error-icon">⚠️</div>
      <p class="error-msg">{{ error }}</p>
      <div class="action-row">
        <button v-if="retryAvailable" class="fluent-button primary" @click="handleRetry">重试登录</button>
        <button class="fluent-button" @click="goLogin">返回登录页</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.oauth-callback-container { display: flex; align-items: center; justify-content: center; height: 100vh; background: var(--bg-body); }
.status-box { text-align: center; padding: var(--space-xl); background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-md); max-width: 420px; }
.spinner { border: 4px solid var(--border-color); border-top: 4px solid var(--accent-color); border-radius: 50%; width: 40px; height: 40px; animation: spin 1s linear infinite; margin: 0 auto var(--space-md); }
@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
.status-box p { color: var(--text-primary); font-size: var(--font-size-base); }
.error-icon { font-size: 36px; margin-bottom: var(--space-sm); }
.error-msg { margin-bottom: var(--space-lg); color: var(--input-error-text); }
.action-row { display: flex; gap: var(--space-sm); justify-content: center; }
</style>
