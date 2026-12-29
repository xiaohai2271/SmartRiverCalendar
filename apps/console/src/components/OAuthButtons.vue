<template>
  <div class="oauth-buttons">
    <div class="divider">
      <span class="divider-text">或使用第三方账号登录</span>
    </div>
    <div class="button-group">
      <button
        v-for="provider in providers"
        :key="provider.id"
        class="oauth-btn"
        :class="provider.id"
        type="button"
        @click="handleOAuthLogin"
      >
        <span class="provider-icon" v-html="provider.icon"></span>
        <span class="provider-name">{{ provider.name }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { OAuthProvider } from 'appwrite'
import { account } from '../services/appwrite'

const providers = [
  {
    id: 'github',
    name: 'GitHub',
    icon: '<svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>',
  },
]

const props = defineProps<{
  redirect?: string
}>()

const emit = defineEmits<{
  (e: 'error', message: string): void
}>()

const handleOAuthLogin = () => {
  try {
    // 记录当前站内 redirect 供回调完成后跳转
    const redirect = props.redirect || sessionStorage.getItem('oauth_redirect') || '/console/profile'
    sessionStorage.setItem('oauth_redirect', redirect)
    sessionStorage.setItem('oauth_provider', 'github')
    account.createOAuth2Session({
      provider: OAuthProvider.Github,
      success: `${window.location.origin}/auth/callback`,
      failure: `${window.location.origin}/auth/callback?error=oauth_failed`,
    })
  } catch (error) {
    console.error('启动 OAuth 授权失败:', error)
    emit('error', '跳转 GitHub 授权失败，请稍后重试')
  }
}
</script>

<style scoped>
.oauth-buttons {
  margin-top: var(--space-lg);
}

.divider {
  display: flex;
  align-items: center;
  margin-bottom: var(--space-md);
}

.divider::before,
.divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border-color);
}

.divider-text {
  padding: 0 var(--space-sm);
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
}

.button-group {
  display: flex;
  gap: var(--space-sm);
  justify-content: center;
}

.oauth-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-xs);
  padding: var(--space-sm) var(--space-md);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  background: var(--bg-tertiary);
  color: var(--text-primary);
  font-family: var(--font-family);
  font-size: var(--font-size-base);
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);
  user-select: none;
}

.oauth-btn:hover {
  border-color: var(--accent-color);
  background: var(--accent-light);
}

.oauth-btn:active {
  background: var(--bg-active);
  transform: scale(0.98);
}

.provider-icon {
  display: flex;
  align-items: center;
  line-height: 0;
}

.provider-name {
  font-size: var(--font-size-base);
}

@media (max-width: 480px) {
  .button-group {
    flex-direction: column;
  }

  .oauth-btn {
    width: 100%;
  }
}
</style>
