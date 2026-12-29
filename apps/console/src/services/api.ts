import axios, { AxiosInstance, InternalAxiosRequestConfig, AxiosResponse, AxiosError } from 'axios'
import { ApiError } from '../types'
import type { ApiResponse } from '../types'

export const BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) || 'https://calendar-api.functions.app.menghuan.life/v1'

// Token 存取工具（供 axios 拦截器与 auth service 共用）
export function getStoredAccessToken(): string | null {
  return localStorage.getItem('access_token')
}

export function getStoredRefreshToken(): string | null {
  return localStorage.getItem('refresh_token')
}

export function saveTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem('access_token', accessToken)
  if (refreshToken) {
    localStorage.setItem('refresh_token', refreshToken)
  }
}

/** 认证代数：登出或清理 token 时递增，使在途刷新结果失效（不重新写回 localStorage） */
let authEpoch = 0

export function clearTokens(): void {
  authEpoch += 1
  localStorage.removeItem('access_token')
  localStorage.removeItem('refresh_token')
}

const apiClient: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
})

let refreshPromise: Promise<string> | null = null
const TOKEN_EXPIRED_CODES = [40102, 40103]
const NO_REFRESH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout', '/auth/oauth-exchange', '/auth/reset-password']

/**
 * 使用 refresh_token 换取新的 TokenResponse（走裸 axios，避免触发自身拦截器循环）。
 * 共享同一 refreshPromise，并发调用只触发一次刷新请求。
 */
function refreshTokens(): Promise<string> {
  if (!refreshPromise) {
    const p = doRefreshTokens().finally(() => {
      if (refreshPromise === p) {
        refreshPromise = null
      }
    })
    refreshPromise = p
  }
  return refreshPromise
}

async function doRefreshTokens(): Promise<string> {
  const storedRefreshToken = getStoredRefreshToken()
  const epoch = authEpoch
  const response = await axios.post<ApiResponse<{ access_token: string; refresh_token: string; expires_in: number }>>(
    `${BASE_URL}/auth/refresh`,
    storedRefreshToken ? { refresh_token: storedRefreshToken } : {},
    { withCredentials: true }
  )

  if (response.data.code !== 0 || !response.data.data) {
    throw new ApiError(response.data.code || 40102, response.data.message || '登录状态已过期')
  }

  if (epoch !== authEpoch) {
    throw new ApiError(40102, '认证状态已变更，已丢弃过期的刷新结果')
  }

  saveTokens(response.data.data.access_token, response.data.data.refresh_token)
  return response.data.data.access_token
}

apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = getStoredAccessToken()
    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`
    }
    // multipart 表单上传时不写死 Content-Type，交由浏览器生成 boundary
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
      delete config.headers['Content-Type']
    }
    return config
  },
  (error: unknown) => Promise.reject(error)
)

apiClient.interceptors.response.use(
  (response: AxiosResponse) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as (InternalAxiosRequestConfig & { _retry?: boolean }) | undefined
    const responseData = error.response?.data as ApiResponse<unknown> | undefined
    const businessCode = responseData?.code ?? error.response?.status
    const isTokenExpired = typeof businessCode === 'number' && TOKEN_EXPIRED_CODES.includes(businessCode)
    const requestUrl = originalRequest?.url || ''
    const skipRefresh = NO_REFRESH_PATHS.some(path => requestUrl.includes(path))

    if (isTokenExpired && originalRequest && !originalRequest._retry && !skipRefresh) {
      originalRequest._retry = true

      try {
        const authHeader = originalRequest.headers?.Authorization as string | undefined
        const requestToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : getStoredAccessToken()
        const currentToken = getStoredAccessToken()

        let newToken: string
        if (currentToken && requestToken && requestToken !== currentToken) {
          // 本请求发出时的 token 已被其他请求的并发刷新更新，直接复用最新 token 重试
          newToken = currentToken
        } else {
          newToken = await refreshTokens()
        }

        originalRequest.headers = originalRequest.headers || {}
        originalRequest.headers.Authorization = `Bearer ${newToken}`
        return apiClient(originalRequest)
      } catch (refreshError) {
        clearTokens()
        if (window.location.pathname !== '/login') {
          window.location.href = '/login'
        }
        return Promise.reject(refreshError)
      }
    }

    if (responseData && typeof responseData.code === 'number') {
      return Promise.reject(new ApiError(responseData.code, responseData.message || error.message))
    }

    return Promise.reject(error)
  }
)

export default apiClient
