import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import * as authService from '../services/auth'
import * as userService from '../services/user'
import { saveTokens, clearTokens, getStoredAccessToken, getStoredRefreshToken } from '../services/api'
import type { UserProfile, UpdateProfileRequest, TokenResponse } from '../types'

export const useAuthStore = defineStore('auth', () => {
  // 初始化即从 localStorage 恢复 token，避免刷新页面后 isAuthenticated 变 false
  const user = ref<UserProfile | null>(null)
  const accessToken = ref<string | null>(getStoredAccessToken())
  const refreshToken = ref<string | null>(getStoredRefreshToken())
  const initialized = ref(false)

  const isAuthenticated = computed(() => !!accessToken.value)

  function setTokens(access: string, refresh: string): void {
    accessToken.value = access
    refreshToken.value = refresh
    saveTokens(access, refresh)
  }

  function loginWithTokens(tokenResponse: TokenResponse): void {
    setTokens(tokenResponse.access_token, tokenResponse.refresh_token)
  }

  function clearAuthState(): void {
    user.value = null
    accessToken.value = null
    refreshToken.value = null
    clearTokens()
  }

  async function login(email: string, password: string): Promise<void> {
    const tokenResponse = await authService.login({ email, password })
    loginWithTokens(tokenResponse)
    await fetchProfile()
  }

  async function register(email: string, emailCode: string, password: string, displayName: string): Promise<void> {
    const tokenResponse = await authService.register({
      email,
      email_code: emailCode,
      password,
      display_name: displayName,
    })
    loginWithTokens(tokenResponse)
    await fetchProfile()
  }

  async function sendEmailCode(email: string, purpose: 'register' | 'reset_password'): Promise<void> {
    await authService.sendEmailCode({ email, purpose })
  }

  async function resetPassword(email: string, emailCode: string, newPassword: string): Promise<void> {
    await authService.resetPassword({
      email,
      email_code: emailCode,
      new_password: newPassword,
    })
  }

  async function setPassword(password: string): Promise<void> {
    await userService.setPassword({ password })
    clearAuthState()
  }

  async function logout(): Promise<void> {
    try {
      await authService.logout()
    } finally {
      clearAuthState()
    }
  }

  async function fetchProfile(): Promise<void> {
    user.value = await userService.getProfile()
  }

  async function updateProfile(data: UpdateProfileRequest): Promise<void> {
    user.value = await userService.updateProfile(data)
  }

  async function uploadAvatar(file: File): Promise<void> {
    const avatarUrl = await userService.uploadAvatar(file)
    if (user.value) {
      user.value = { ...user.value, avatar_url: avatarUrl }
    }
  }

  async function deleteAvatar(): Promise<void> {
    await userService.deleteAvatar()
    if (user.value) {
      user.value = { ...user.value, avatar_url: null }
    }
  }

  async function changePassword(oldPwd: string, newPwd: string): Promise<void> {
    await userService.updatePassword({ old_password: oldPwd, new_password: newPwd })
    clearAuthState()
  }

  /**
   * 根据 localStorage 中的 token 恢复用户会话。
   */
  async function initialize(): Promise<void> {
    initialized.value = true
    const storedAccess = getStoredAccessToken()
    const storedRefresh = getStoredRefreshToken()
    if (!accessToken.value && storedAccess) {
      setTokens(storedAccess, storedRefresh || '')
    }
    if (!accessToken.value) {
      clearAuthState()
      return
    }
    if (!user.value) {
      try {
        await fetchProfile()
      } catch {
        clearAuthState()
      }
    }
  }

  return {
    user,
    accessToken,
    refreshToken,
    initialized,
    isAuthenticated,
    setTokens,
    loginWithTokens,
    login,
    register,
    sendEmailCode,
    resetPassword,
    setPassword,
    logout,
    fetchProfile,
    updateProfile,
    uploadAvatar,
    deleteAvatar,
    changePassword,
    initialize,
  }
})
