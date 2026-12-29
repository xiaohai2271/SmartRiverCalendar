import apiClient, { saveTokens, clearTokens, getStoredRefreshToken } from './api'
import type {
  ApiResponse,
  LoginRequest,
  RegisterRequest,
  TokenResponse,
  SendEmailCodeRequest,
  ResetPasswordRequest,
} from '../types'
import { handleResponse, handleVoidResponse } from './handleResponse'

/**
 * 邮箱密码登录（HTTPS 明文传输），成功后保存 token。
 */
export async function login(data: LoginRequest): Promise<TokenResponse> {
  const response = await apiClient.post<ApiResponse<TokenResponse | null>>('/auth/login', {
    email: data.email,
    password: data.password,
  })
  const tokens = handleResponse<TokenResponse>(response)
  saveTokens(tokens.access_token, tokens.refresh_token)
  return tokens
}

/**
 * 注册账号（HTTPS 明文传输），成功后保存 token。
 */
export async function register(data: RegisterRequest): Promise<TokenResponse> {
  const response = await apiClient.post<ApiResponse<TokenResponse | null>>('/auth/register', {
    email: data.email,
    email_code: data.email_code,
    password: data.password,
    display_name: data.display_name,
  })
  const tokens = handleResponse<TokenResponse>(response)
  saveTokens(tokens.access_token, tokens.refresh_token)
  return tokens
}

/**
 * 通过 Appwrite OAuth 回跳的 userId + secret 向 API Function 换取会话 token。
 */
export async function oauthExchange(userId: string, secret: string): Promise<TokenResponse> {
  const response = await apiClient.post<ApiResponse<TokenResponse | null>>('/auth/oauth-exchange', {
    user_id: userId,
    secret,
  })
  return handleResponse<TokenResponse>(response)
}

export async function sendEmailCode(data: SendEmailCodeRequest): Promise<void> {
  const response = await apiClient.post<ApiResponse<unknown>>('/auth/email/send-code', data)
  handleVoidResponse(response)
}

export async function resetPassword(data: ResetPasswordRequest): Promise<void> {
  const response = await apiClient.post<ApiResponse<unknown>>('/auth/reset-password', {
    email: data.email,
    email_code: data.email_code,
    new_password: data.new_password,
  })
  handleVoidResponse(response)
}

export async function refreshToken(refreshTokenValue?: string): Promise<TokenResponse> {
  const token = refreshTokenValue ?? getStoredRefreshToken()
  const response = await apiClient.post<ApiResponse<TokenResponse | null>>(
    '/auth/refresh',
    token ? { refresh_token: token } : {}
  )
  const tokens = handleResponse<TokenResponse>(response)
  saveTokens(tokens.access_token, tokens.refresh_token)
  return tokens
}

export async function logout(): Promise<void> {
  const refreshTokenSnapshot = getStoredRefreshToken()
  try {
    await apiClient.post('/auth/logout', refreshTokenSnapshot ? { refresh_token: refreshTokenSnapshot } : {})
  } catch (error) {
    console.error('登出接口请求失败:', error)
  } finally {
    clearTokens()
  }
}
