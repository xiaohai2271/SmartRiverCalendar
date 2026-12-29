import type { IAuthRepository, AuthResult, SsoSessionResult, SsoEvent, OAuthParams } from '../types/auth.repository'
import type { User } from '@/types/auth'
import { safeInvoke } from '@/utils/tauri'
import { RepositoryError, RepoErrorCodes } from '../errors'

/** 从 Rust 抛出的错误字符串中提取业务可读信息（去掉 HTTP 响应体包装） */
function formatRustAuthError(raw: unknown, fallback: string): string {
  const msg = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : ''
  if (!msg) return fallback
  const bizMatch = msg.match(/业务错误 \((\d+)\):\s*([^"\n]+)/)
  if (bizMatch) return bizMatch[2].trim()
  const clientMatch = msg.match(/"message"\s*:\s*"([^"]+)"/)
  if (clientMatch) return clientMatch[1]
  return msg.replace(/^登录失败:\s*/, '').replace(/^注册失败:\s*/, '') || fallback
}

/** Tauri 认证 Repository 实现 */
export class TauriAuthRepository implements IAuthRepository {
  private readonly platform = 'tauri' as const

  async login(email: string, encryptedPassword: string): Promise<AuthResult> {
    let response: {
      user_id: number
      access_token: string
      refresh_token: string
      expires_in: number
    } | null

    try {
      // 使用 invoke 而非 safeInvoke，避免网络错误/密码错误被吞成 null 后无法提示真实原因
      const { invoke } = await import('@tauri-apps/api/core')
      response = await invoke<{
        user_id: number
        access_token: string
        refresh_token: string
        expires_in: number
      }>('auth_login', {
        email,
        password: encryptedPassword,
      })
    } catch (error) {
      const message = formatRustAuthError(error, '登录请求失败，请检查网络连接')
      throw new RepositoryError({
        code: RepoErrorCodes.NETWORK_ERROR,
        message,
        platform: this.platform,
        cause: error,
      })
    }

    if (!response?.access_token) {
      throw new RepositoryError({
        code: RepoErrorCodes.VALIDATION_ERROR,
        message: '登录失败：无效的认证响应',
        platform: this.platform,
      })
    }

    return {
      userId: response.user_id,
      accessToken: response.access_token,
      refreshToken: response.refresh_token,
      expiresIn: response.expires_in,
    }
  }

  async register(email: string, encryptedPassword: string, displayName: string): Promise<AuthResult> {
    let response: {
      user_id: number
      access_token: string
      refresh_token: string
      expires_in: number
    } | null

    try {
      const { invoke } = await import('@tauri-apps/api/core')
      response = await invoke<{
        user_id: number
        access_token: string
        refresh_token: string
        expires_in: number
      }>('auth_register', {
        email,
        password: encryptedPassword,
        display_name: displayName,
      })
    } catch (error) {
      const message = formatRustAuthError(error, '注册请求失败，请检查网络连接')
      throw new RepositoryError({
        code: RepoErrorCodes.NETWORK_ERROR,
        message,
        platform: this.platform,
        cause: error,
      })
    }

    if (!response?.access_token) {
      throw new RepositoryError({
        code: RepoErrorCodes.VALIDATION_ERROR,
        message: '注册失败：无效的认证响应',
        platform: this.platform,
      })
    }

    return {
      userId: response.user_id,
      accessToken: response.access_token,
      refreshToken: response.refresh_token,
      expiresIn: response.expires_in,
    }
  }

  async logout(): Promise<void> {
    await safeInvoke('auth_logout')
  }

  async getCurrentUser(): Promise<User> {
    const response = await safeInvoke<{
      id: number
      email: string
      display_name: string
      avatar_url: string | null
      provider: string
    }>('auth_get_profile')

    if (!response) {
      throw new RepositoryError({
        code: RepoErrorCodes.NOT_FOUND,
        message: '未找到当前用户',
        platform: this.platform,
      })
    }

    return {
      id: String(response.id),
      email: response.email,
      displayName: response.display_name,
      avatarUrl: response.avatar_url ?? undefined,
      provider: (response.provider as User['provider']) || 'local',
    }
  }

  async checkAuthStatus(): Promise<boolean> {
    // 认证状态检查必须区分"未认证"和"系统错误"
    // 使用 invoke() 直接调用，让 Rust 端的 Err 能正确传播为异常
    // safeInvoke 会吞掉所有错误返回 null，导致系统故障也被误判为"未认证"
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const result = await invoke<boolean>('auth_check_status')
      return result === true
    } catch (error) {
      // Rust 端返回 Err 时，invoke() 会抛出异常
      // 解析错误前缀区分错误类型
      const message = error instanceof Error ? error.message : String(error)

      if (message.startsWith('TOKEN_LOAD_ERROR:')) {
        // Token 存储系统故障（数据库/解密），不是"未认证"，需要抛出让前端做差异化处理
        throw new RepositoryError({
          code: RepoErrorCodes.PLATFORM_UNAVAILABLE,
          message: `凭据存储访问失败: ${message.replace('TOKEN_LOAD_ERROR:', '')}`,
          platform: this.platform,
          cause: error,
        })
      }

      // 其他错误（网络、服务器等），同样需要区分
      throw new RepositoryError({
        code: RepoErrorCodes.NETWORK_ERROR,
        message: `认证状态检查失败: ${message}`,
        platform: this.platform,
        cause: error,
      })
    }
  }

  async refreshToken(): Promise<boolean> {
    const result = await safeInvoke<boolean>('auth_refresh_token')
    return result === true
  }

  async getPublicKey(): Promise<string> {
    const response = await safeInvoke<{ data: { public_key: string } }>('auth_get_public_key')
    const key = response?.data?.public_key

    if (!key) {
      throw new RepositoryError({
        code: RepoErrorCodes.PLATFORM_UNAVAILABLE,
        message: '获取 RSA 公钥失败',
        platform: this.platform,
      })
    }

    return key
  }

  // ─── SSO no-op 方法（桌面端不需要 SSO） ───

  async detectSsoSession(): Promise<SsoSessionResult> {
    return { loggedIn: false }
  }

  async notifySsoEvent(_event: SsoEvent): Promise<void> {
    // 桌面端不需要 SSO 广播
  }

  subscribeSsoEvents(_callback: (event: SsoEvent) => void): () => void {
    return () => {}
  }

  async loginWithOAuth(params: OAuthParams): Promise<AuthResult> {
    // 桌面端直接走 Appwrite 原生 OAuth2 Token 流程：
    // Rust 启动本地一次性 HTTP 监听并打开浏览器，单次 invoke 直接 await 返回业务 Token
    const { invoke } = await import('@tauri-apps/api/core')

    let timeout: ReturnType<typeof setTimeout> | null = null
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        void invoke('auth_oauth_cancel').catch(() => undefined)
        reject(new RepositoryError({
          code: RepoErrorCodes.NETWORK_ERROR,
          message: 'GitHub 登录超时（5 分钟未完成授权），请重试',
          platform: this.platform,
        }))
      }, 5 * 60 * 1000)
    })

    try {
      const response = await Promise.race([
        invoke<{
          user_id?: number
          userId?: number
          access_token?: string
          accessToken?: string
          refresh_token?: string
          refreshToken?: string
          expires_in?: number
          expiresIn?: number
        }>('auth_oauth_start', { provider: params.provider || 'github' }),
        timeoutPromise,
      ])

      const accessToken = response?.access_token ?? response?.accessToken
      if (!accessToken) {
        throw new RepositoryError({
          code: RepoErrorCodes.VALIDATION_ERROR,
          message: '登录失败：无效的认证响应',
          platform: this.platform,
        })
      }

      return {
        userId: response.user_id ?? response.userId ?? 0,
        accessToken,
        refreshToken: response.refresh_token ?? response.refreshToken ?? '',
        expiresIn: response.expires_in ?? response.expiresIn ?? 7200,
      }
    } catch (error) {
      if (error instanceof RepositoryError) throw error
      throw new RepositoryError({
        code: RepoErrorCodes.NETWORK_ERROR,
        message: formatRustAuthError(error, 'GitHub 登录失败'),
        platform: this.platform,
        cause: error,
      })
    } finally {
      if (timeout) clearTimeout(timeout)
    }
  }

  /** 取消正在进行的 GitHub OAuth 登录 */
  async cancelOAuthLogin(): Promise<void> {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('auth_oauth_cancel')
    } catch {
      // 取消失败可忽略
    }
  }
}
