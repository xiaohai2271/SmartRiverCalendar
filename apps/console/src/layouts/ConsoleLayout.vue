<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { useTheme } from '../composables/useTheme'
import { SITE_URL } from '../constants'

const router = useRouter()
const route = useRoute()
const authStore = useAuthStore()
const { isDark, toggleTheme } = useTheme()

const showDropdown = ref(false)
const userMenuRef = ref<HTMLElement | null>(null)

function handleLogout(): void {
  showDropdown.value = false
  authStore.logout().finally(() => {
    router.push('/login')
  })
}

function closeDropdown(): void {
  showDropdown.value = false
}

function handleDocumentClick(e: MouseEvent) {
  if (showDropdown.value && userMenuRef.value && !userMenuRef.value.contains(e.target as Node)) {
    closeDropdown()
  }
}

watch(() => route.path, () => { closeDropdown() })

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  document.title = '小河日历 - 控制台'
})

onUnmounted(() => {
  document.removeEventListener('click', handleDocumentClick)
  document.title = '小河日历 - 用户控制台'
})

const siteUrl = SITE_URL
const tabs = [
  { path: '/console/profile', label: '个人信息' },
  { path: '/console/security', label: '账号安全' },
  { path: '/console/third-party', label: '第三方日历' },
  { path: '/console/trash', label: '回收站' }
]
</script>

<template>
  <div class="console-layout">
    <!-- 顶栏 -->
    <header class="top-bar">
      <div class="top-bar-left">
        <a :href="siteUrl" class="logo-link" title="返回小河日历官网">
          <svg class="logo-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="3" y="4" width="18" height="17" rx="2" stroke="currentColor" stroke-width="2"/>
            <line x1="3" y1="9" x2="21" y2="9" stroke="currentColor" stroke-width="2"/>
            <line x1="7" y1="2" x2="7" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <line x1="17" y1="2" x2="17" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <rect x="7" y="12" width="2" height="2" fill="currentColor"/>
            <rect x="11" y="12" width="2" height="2" fill="currentColor"/>
            <rect x="15" y="12" width="2" height="2" fill="currentColor"/>
            <rect x="7" y="16" width="2" height="2" fill="currentColor"/>
            <rect x="11" y="16" width="2" height="2" fill="currentColor"/>
          </svg>
          <span class="logo-text">小河日历 · 控制台</span>
        </a>
      </div>
      <div class="top-bar-right">
        <button class="theme-toggle" @click="toggleTheme" :title="isDark ? '切换到浅色模式' : '切换到深色模式'">
          <svg v-if="isDark" class="theme-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="5"/>
            <line x1="12" y1="1" x2="12" y2="3"/>
            <line x1="12" y1="21" x2="12" y2="23"/>
            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
            <line x1="1" y1="12" x2="3" y2="12"/>
            <line x1="21" y1="12" x2="23" y2="12"/>
            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
          </svg>
          <svg v-else class="theme-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
          </svg>
        </button>
        <div class="user-menu" ref="userMenuRef">
          <button class="user-trigger" @click="showDropdown = !showDropdown">
            <div class="avatar">
              <img v-if="authStore.user?.avatar_url" :src="authStore.user.avatar_url" alt="头像" />
              <span v-else class="avatar-placeholder">{{ authStore.user?.display_name?.[0] || authStore.user?.email?.[0] || '?' }}</span>
            </div>
            <span class="user-name">{{ authStore.user?.display_name || authStore.user?.email || '用户' }}</span>
            <svg class="dropdown-arrow" :class="{ 'rotated': showDropdown }" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <polyline points="6 9 12 15 18 9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <div v-if="showDropdown" class="dropdown-menu">
            <div class="dropdown-header">
              <span class="dropdown-user-name">{{ authStore.user?.display_name || '用户' }}</span>
              <span class="dropdown-user-email">{{ authStore.user?.email || '' }}</span>
            </div>
            <div class="dropdown-divider"></div>
            <router-link to="/console/profile" class="dropdown-item" @click="closeDropdown">
              <svg class="dropdown-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2" stroke="currentColor" stroke-width="2"/>
                <line x1="8" y1="21" x2="16" y2="21" stroke="currentColor" stroke-width="2"/>
                <line x1="12" y1="17" x2="12" y2="21" stroke="currentColor" stroke-width="2"/>
              </svg>
              个人信息
            </router-link>
            <a :href="siteUrl" class="dropdown-item" @click="closeDropdown">
              返回官网
            </a>
            <button class="dropdown-item theme-item" @click="toggleTheme">
              <svg v-if="isDark" class="dropdown-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor"/>
              </svg>
              <svg v-else class="dropdown-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <circle cx="12" cy="12" r="5" fill="currentColor"/>
                <line x1="12" y1="1" x2="12" y2="3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="12" y1="21" x2="12" y2="23" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="1" y1="12" x2="3" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="21" y1="12" x2="23" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              </svg>
              {{ isDark ? '深色模式' : '浅色模式' }}
            </button>
            <div class="dropdown-divider"></div>
            <button class="dropdown-item logout-item" @click="handleLogout">
              <svg class="dropdown-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                <polyline points="16 17 21 12 16 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                <line x1="21" y1="12" x2="9" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              </svg>
              退出登录
            </button>
          </div>
        </div>
      </div>
    </header>

    <!-- 水平标签栏 -->
    <nav class="tab-bar">
      <div class="tab-container">
        <router-link
          v-for="tab in tabs"
          :key="tab.path"
          :to="tab.path"
          class="tab-link"
          :class="{ active: route.path === tab.path }"
        >
          {{ tab.label }}
        </router-link>
      </div>
    </nav>

    <!-- 内容区 -->
    <main class="content-area">
      <router-view />
    </main>
  </div>
</template>

<style scoped>
.console-layout { min-height: 100vh; display: flex; flex-direction: column; background: var(--bg-body); }
.top-bar { height: 48px; display: flex; align-items: center; justify-content: space-between; padding: 0 var(--space-lg); background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); position: sticky; top: 0; z-index: 100; }
.top-bar-left { display: flex; align-items: center; }
.logo-link { display: flex; align-items: center; gap: var(--space-sm); color: var(--accent-color); text-decoration: none; transition: opacity var(--transition-fast); }
.logo-link:hover { opacity: 0.8; }
.logo-icon { width: 28px; height: 28px; }
.logo-text { font-size: var(--font-size-md); font-weight: 600; color: var(--text-primary); }
.top-bar-right { display: flex; align-items: center; gap: var(--space-md); }
.theme-toggle { width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; background: transparent; border: none; border-radius: var(--radius-md); color: var(--text-secondary); cursor: pointer; transition: all var(--transition-fast); }
.theme-toggle:hover { background: var(--bg-hover); color: var(--text-primary); }
.theme-icon { width: 20px; height: 20px; }
.user-menu { position: relative; }
.user-trigger { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-xs) var(--space-sm); background: transparent; border: none; border-radius: var(--radius-lg); cursor: pointer; transition: all var(--transition-fast); }
.user-trigger:hover { background: var(--bg-hover); }
.avatar { width: 32px; height: 32px; border-radius: 50%; background: var(--accent-light); display: flex; align-items: center; justify-content: center; overflow: hidden; }
.avatar img { width: 100%; height: 100%; object-fit: cover; }
.avatar-placeholder { font-size: var(--font-size-sm); font-weight: 600; color: var(--accent-color); }
.user-name { font-size: var(--font-size-base); color: var(--text-primary); max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dropdown-arrow { width: 16px; height: 16px; color: var(--text-tertiary); transition: transform var(--transition-fast); }
.dropdown-arrow.rotated { transform: rotate(180deg); }
.dropdown-menu { position: absolute; top: calc(100% + 4px); right: 0; min-width: 200px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg); padding: var(--space-sm) 0; z-index: 101; animation: scaleIn var(--transition-fast); }
.dropdown-header { padding: var(--space-sm) var(--space-md); }
.dropdown-user-name { display: block; font-size: var(--font-size-base); font-weight: 600; color: var(--text-primary); }
.dropdown-user-email { display: block; font-size: var(--font-size-sm); color: var(--text-tertiary); margin-top: var(--space-xs); }
.dropdown-divider { height: 1px; background: var(--border-color); margin: var(--space-xs) var(--space-md); }
.dropdown-item { display: flex; align-items: center; gap: var(--space-sm); width: 100%; padding: var(--space-sm) var(--space-md); color: var(--text-primary); text-decoration: none; font-size: var(--font-size-base); background: transparent; border: none; cursor: pointer; text-align: left; transition: background var(--transition-fast); }
.dropdown-item:hover { background: var(--bg-hover); }
.dropdown-icon { width: 18px; height: 18px; color: var(--text-secondary); }
.theme-item { color: var(--text-secondary); }
.logout-item { color: var(--input-error-text); }
.logout-item:hover { background: var(--bg-hover); }
.tab-bar { background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); padding: 0 var(--space-xl); }
.tab-container { display: flex; gap: var(--space-xl); max-width: 1200px; margin: 0 auto; }
.tab-link { display: flex; align-items: center; padding: var(--space-md) 0; color: var(--tab-inactive-text); text-decoration: none; font-size: var(--font-size-base); font-weight: 500; border-bottom: 2px solid transparent; transition: all var(--transition-fast); position: relative; }
.tab-link:hover { color: var(--text-primary); }
.tab-link.active { color: var(--tab-active-text); border-bottom-color: var(--tab-active-border); }
.content-area { flex: 1; padding: var(--space-xl); max-width: 1200px; margin: 0 auto; width: 100%; }
@media (max-width: 768px) {
  .top-bar { padding: 0 var(--space-md); }
  .user-name { display: none; }
  .tab-bar { padding: 0 var(--space-md); }
  .tab-container { gap: var(--space-lg); }
  .tab-link { padding: var(--space-sm) 0; font-size: var(--font-size-sm); }
  .content-area { padding: var(--space-md); }
}
@media (max-width: 480px) {
  .top-bar { padding: 0 var(--space-sm); }
  .tab-bar { padding: 0 var(--space-sm); }
  .tab-container { gap: var(--space-md); }
  .content-area { padding: var(--space-sm); }
}
@media (max-width: 480px) {
  .top-bar { padding: 0 var(--space-sm); }
  .back-btn span { display: none; }
  .tab-bar { padding: 0 var(--space-sm); }
  .tab-container { gap: var(--space-md); }
  .content-area { padding: var(--space-sm); }
}
</style>
