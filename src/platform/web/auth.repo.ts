import type { IAuthRepository, AuthResult, SsoSessionResult, SsoEvent, OAuthParams } from '../types/auth.repository'
import type { User } from '@/types/auth'
import { WebApiClient } from './api-client'
import { transformWebUser, type ApiResponse, type WebUserProfile } from './transforms'
import { RepositoryError, RepoErrorCodes } from '../errors'

/** Web 认证 Repository 实现 */
export class WebAuthRepository implements IAuthRepository {
  private readonly platform = 'web' as const
  private readonly apiClient: WebApiClient

  constructor(apiClient: WebApiClient) {
    this.apiClient = apiClient
  }

  async login(email: string, encryptedPassword: string): Promise<AuthResult> {
    const data = await this.apiClient.post<
      ApiResponse<{ user_id: number; access_token: string; refresh_token: string; expires_in: number }>
    >('/auth/login', { email, password: encryptedPassword })

    if (data.code === 0 && data.data) {
      this.apiClient.setTokens(data.data.access_token, data.data.refresh_token)
      return {
        userId: data.data.user_id,
        accessToken: data.data.access_token,
        refreshToken: data.data.refresh_token,
        expiresIn: data.data.expires_in,
      }
    }

    throw new RepositoryError({
      code: RepoErrorCodes.VALIDATION_ERROR,
      message: `登录失败：${data.message ?? '无效的认证响应'}`,
      platform: this.platform,
    })
  }

  async register(email: string, encryptedPassword: string, displayName: string): Promise<AuthResult> {
    const data = await this.apiClient.post<
      ApiResponse<{ user_id: number; access_token: string; refresh_token: string; expires_in: number }>
    >('/auth/register', { email, password: encryptedPassword, display_name: displayName })

    if (data.code === 0 && data.data) {
      this.apiClient.setTokens(data.data.access_token, data.data.refresh_token)
      return {
        userId: data.data.user_id,
        accessToken: data.data.access_token,
        refreshToken: data.data.refresh_token,
        expiresIn: data.data.expires_in,
      }
    }

    throw new RepositoryError({
      code: RepoErrorCodes.VALIDATION_ERROR,
      message: `注册失败：${data.message ?? '无效的认证响应'}`,
      platform: this.platform,
    })
  }

  async logout(): Promise<void> {
    const refreshTokenSnapshot = this.apiClient.getRefreshToken()
    try {
      await this.apiClient.post('/auth/logout', refreshTokenSnapshot ? { refresh_token: refreshTokenSnapshot } : {})
    } finally {
      this.apiClient.clearTokens()
    }
  }

  async getCurrentUser(): Promise<User> {
    const data = await this.apiClient.get<ApiResponse<WebUserProfile>>('/user/profile')
    if (data.code === 0 && data.data) {
      return transformWebUser(data.data)
    }
    throw new RepositoryError({
      code: RepoErrorCodes.NOT_FOUND,
      message: '未找到当前用户',
      platform: this.platform,
    })
  }

  async checkAuthStatus(): Promise<boolean> {
    try {
      const data = await this.apiClient.get<ApiResponse<WebUserProfile>>('/user/profile')
      return data.code === 0 && data.data !== null
    } catch (error) {
      throw new RepositoryError({
        code: RepoErrorCodes.NETWORK_ERROR,
        message: '认证状态检查失败',
        platform: this.platform,
        cause: error,
      })
    }
  }

  async refreshToken(): Promise<boolean> {
    return this.apiClient.refreshTokens()
  }

  async getPublicKey(): Promise<string> {
    const data = await this.apiClient.get<ApiResponse<{ public_key: string }>>('/auth/public-key')
    const key = data?.data?.public_key

    if (!key) {
      throw new RepositoryError({
        code: RepoErrorCodes.PLATFORM_UNAVAILABLE,
        message: '获取 RSA 公钥失败',
        platform: this.platform,
      })
    }

    return key
  }

  // ─── SSO 方法 ───

  private ssoChannel: BroadcastChannel | null = null

  /** 兼容保留：0.3.0 起同根域 Cookie SSO 已停用，该方法不再触发 Cookie 探测 */
  setWasLoggedInGetter(getter: () => boolean): void {
    void getter
  }

  async detectSsoSession(): Promise<SsoSessionResult> {
    // 0.3.0 起迁移至跨子域 Appwrite Bearer JWT，服务端不再种有效 Cookie 会话，
    // 不再使用 credentials: 'include' 探测 Cookie（保留方法仅作接口兼容）
    return { loggedIn: false }
  }

  async notifySsoEvent(event: SsoEvent): Promise<void> {
    if (!this.ssoChannel) {
      this.ssoChannel = new BroadcastChannel('smart-river-calendar-sso')
    }
    this.ssoChannel.postMessage(event)
  }

  subscribeSsoEvents(callback: (event: SsoEvent) => void): () => void {
    if (!this.ssoChannel) {
      this.ssoChannel = new BroadcastChannel('smart-river-calendar-sso')
    }

    const handler = (e: MessageEvent) => {
      callback(e.data as SsoEvent)
    }
    this.ssoChannel.addEventListener('message', handler)

    return () => {
      this.ssoChannel?.removeEventListener('message', handler)
    }
  }

  async loginWithOAuth(_params: OAuthParams): Promise<AuthResult> {
    throw new RepositoryError({
      code: RepoErrorCodes.UNSUPPORTED_OPERATION,
      message: 'Web 端不支持 OAuth 登录',
      platform: this.platform,
    })
  }
}
