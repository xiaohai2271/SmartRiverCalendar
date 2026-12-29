<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { useAuthStore } from '../stores/auth'
import { useTheme } from '../composables/useTheme'
import { SITE_URL } from '../constants'

const authStore = useAuthStore()
const { isDark, toggleTheme } = useTheme()
const showDropdown = ref(false)
const showMobileMenu = ref(false)
const userMenuRef = ref<HTMLElement | null>(null)
const siteUrl = SITE_URL

function closeDropdown() {
  showDropdown.value = false
}

function toggleMobileMenu() {
  showMobileMenu.value = !showMobileMenu.value
}

function closeMobileMenu() {
  showMobileMenu.value = false
}

function getInitials(name: string): string {
  return name.charAt(0).toUpperCase()
}

function handleDocumentClick(e: MouseEvent) {
  if (showDropdown.value && userMenuRef.value && !userMenuRef.value.contains(e.target as Node)) {
    closeDropdown()
  }
}

onMounted(() => document.addEventListener('click', handleDocumentClick))
onUnmounted(() => document.removeEventListener('click', handleDocumentClick))
</script>

<template>
  <header class="site-header">
    <div class="header-container">
      <a :href="siteUrl" class="brand" title="返回小河日历官网">
        <svg class="brand-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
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
        <span class="brand-text">小河日历控制台</span>
      </a>
      <nav class="header-nav desktop-nav">
        <button class="theme-toggle" @click="toggleTheme" :title="isDark ? '切换浅色模式' : '切换深色模式'">
          <svg v-if="isDark" class="theme-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor"/>
          </svg>
          <svg v-else class="theme-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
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
        </button>
        <template v-if="!authStore.isAuthenticated">
          <router-link to="/login" class="fluent-button primary">登录</router-link>
        </template>
        <template v-else>
          <div class="user-menu" ref="userMenuRef">
            <button class="user-trigger" @click="showDropdown = !showDropdown">
              <img v-if="authStore.user?.avatar_url" :src="authStore.user.avatar_url" class="user-avatar" alt="avatar" />
              <span v-else class="avatar-placeholder">{{ getInitials(authStore.user?.display_name || '') }}</span>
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
                控制台
              </router-link>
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
              <button class="dropdown-item logout-item" @click="authStore.logout(); closeDropdown()">
                <svg class="dropdown-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  <polyline points="16 17 21 12 16 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  <line x1="21" y1="12" x2="9" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
                </svg>
                退出登录
              </button>
            </div>
          </div>
        </template>
      </nav>
      <button class="hamburger-btn" @click="toggleMobileMenu" :aria-expanded="showMobileMenu">
        <svg v-if="!showMobileMenu" class="hamburger-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <line x1="3" y1="6" x2="21" y2="6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="3" y1="12" x2="21" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="3" y1="18" x2="21" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
        <svg v-else class="hamburger-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <line x1="18" y1="6" x2="6" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <line x1="6" y1="6" x2="18" y2="18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
      </button>
    </div>
    <div v-if="showMobileMenu" class="mobile-menu" @click.self="closeMobileMenu">
      <div class="mobile-menu-content">
        <button class="mobile-theme-toggle" @click="toggleTheme">
          <svg v-if="isDark" class="theme-icon-large" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="currentColor"/>
          </svg>
          <svg v-else class="theme-icon-large" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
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
          <span>{{ isDark ? '深色模式' : '浅色模式' }}</span>
        </button>
        <template v-if="!authStore.isAuthenticated">
          <router-link to="/login" class="mobile-nav-link" @click="closeMobileMenu">登录</router-link>
          <router-link to="/register" class="mobile-nav-link primary" @click="closeMobileMenu">注册</router-link>
        </template>
        <template v-else>
          <div class="mobile-user-info">
            <img v-if="authStore.user?.avatar_url" :src="authStore.user.avatar_url" class="mobile-avatar" alt="avatar" />
            <span v-else class="mobile-avatar-placeholder">{{ getInitials(authStore.user?.display_name || '') }}</span>
            <span class="mobile-user-name">{{ authStore.user?.display_name || authStore.user?.email || '用户' }}</span>
          </div>
          <router-link to="/console/profile" class="mobile-nav-link" @click="closeMobileMenu">控制台</router-link>
          <button class="mobile-nav-link logout" @click="authStore.logout(); closeMobileMenu()">退出登录</button>
        </template>
      </div>
    </div>
  </header>
</template>

<style scoped>
.site-header { position: sticky; top: 0; z-index: 100; height: 56px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); backdrop-filter: blur(10px); }
.header-container { max-width: 1200px; height: 100%; margin: 0 auto; padding: 0 var(--space-xl); display: flex; align-items: center; justify-content: space-between; }
.brand { display: flex; align-items: center; gap: var(--space-sm); font-size: var(--font-size-lg); font-weight: 600; color: var(--text-primary); text-decoration: none; transition: color var(--transition-fast); }
.brand:hover { color: var(--accent-color); }
.brand-icon { width: 28px; height: 28px; color: var(--accent-color); }
.brand-text { display: block; }
.header-nav { display: flex; align-items: center; gap: var(--space-md); }
.theme-toggle { display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; padding: 0; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); cursor: pointer; transition: all var(--transition-fast); }
.theme-toggle:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.theme-icon { width: 18px; height: 18px; color: var(--text-secondary); }
.user-menu { position: relative; }
.user-trigger { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-xs) var(--space-sm); background: transparent; border: none; border-radius: var(--radius-lg); cursor: pointer; transition: all var(--transition-fast); }
.user-trigger:hover { background: var(--bg-hover); }
.user-avatar { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; }
.avatar-placeholder { width: 32px; height: 32px; border-radius: 50%; background: var(--accent-color); color: var(--bg-primary); font-size: var(--font-size-md); font-weight: 600; display: flex; align-items: center; justify-content: center; }
.user-name { font-size: var(--font-size-base); font-weight: 500; color: var(--text-primary); max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dropdown-arrow { width: 16px; height: 16px; color: var(--text-tertiary); transition: transform var(--transition-fast); }
.dropdown-arrow.rotated { transform: rotate(180deg); }
.dropdown-menu { position: absolute; top: calc(100% + var(--space-xs)); right: 0; min-width: 200px; background: var(--bg-secondary); border: 1px solid var(--border-color); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg); padding: var(--space-sm) 0; animation: scaleIn var(--transition-fast); }
.dropdown-header { padding: var(--space-sm) var(--space-md); }
.dropdown-user-name { display: block; font-size: var(--font-size-base); font-weight: 600; color: var(--text-primary); }
.dropdown-user-email { display: block; font-size: var(--font-size-sm); color: var(--text-tertiary); margin-top: var(--space-xs); }
.dropdown-divider { height: 1px; background: var(--border-color); margin: var(--space-xs) var(--space-md); }
.dropdown-item { display: flex; align-items: center; gap: var(--space-sm); width: 100%; padding: var(--space-sm) var(--space-md); color: var(--text-primary); font-size: var(--font-size-base); text-decoration: none; text-align: left; background: none; border: none; cursor: pointer; transition: background var(--transition-fast); }
.dropdown-item:hover { background: var(--bg-hover); }
.dropdown-icon { width: 18px; height: 18px; color: var(--text-secondary); }
.theme-item { color: var(--text-secondary); }
.logout-item { color: var(--input-error-text); }
.logout-item:hover { background: var(--bg-hover); }
.hamburger-btn { display: none; align-items: center; justify-content: center; width: 40px; height: 40px; padding: 0; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); cursor: pointer; transition: all var(--transition-fast); }
.hamburger-btn:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.hamburger-icon { width: 20px; height: 20px; color: var(--text-primary); }
.mobile-menu { display: none; position: absolute; top: 56px; left: 0; right: 0; background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); box-shadow: var(--shadow-lg); animation: slideDown var(--transition-normal); }
.mobile-menu-content { display: flex; flex-direction: column; padding: var(--space-md); gap: var(--space-sm); }
.mobile-theme-toggle { display: flex; align-items: center; gap: var(--space-sm); padding: var(--space-md); background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); color: var(--text-primary); font-size: var(--font-size-base); cursor: pointer; transition: all var(--transition-fast); }
.mobile-theme-toggle:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.theme-icon-large { width: 20px; height: 20px; color: var(--text-secondary); }
.mobile-user-info { display: flex; align-items: center; gap: var(--space-md); padding: var(--space-md); background: var(--bg-tertiary); border-radius: var(--radius-md); margin-bottom: var(--space-sm); }
.mobile-avatar { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; }
.mobile-avatar-placeholder { width: 40px; height: 40px; border-radius: 50%; background: var(--accent-color); color: var(--bg-primary); font-size: var(--font-size-lg); font-weight: 600; display: flex; align-items: center; justify-content: center; }
.mobile-user-name { font-size: var(--font-size-base); font-weight: 600; color: var(--text-primary); }
.mobile-nav-link { display: flex; align-items: center; justify-content: center; padding: var(--space-md); color: var(--text-primary); font-size: var(--font-size-base); font-weight: 500; text-decoration: none; background: var(--bg-tertiary); border: 1px solid var(--border-color); border-radius: var(--radius-md); transition: all var(--transition-fast); }
.mobile-nav-link:hover { background: var(--bg-hover); border-color: var(--accent-color); }
.mobile-nav-link.primary { background: var(--accent-color); border-color: var(--accent-color); color: var(--bg-primary); }
.mobile-nav-link.primary:hover { background: var(--accent-hover); }
.mobile-nav-link.logout { color: var(--input-error-text); cursor: pointer; }
@keyframes slideDown { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
@media (max-width: 768px) { .header-container { padding: 0 var(--space-md); } .desktop-nav { display: none; } .hamburger-btn { display: flex; } .mobile-menu { display: block; } }
@media (max-width: 480px) { .header-container { padding: 0 var(--space-sm); } .brand-text { font-size: var(--font-size-md); } }
</style>
