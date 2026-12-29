import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TauriAuthRepository } from '@/platform/tauri/auth.repo'
import { TauriSyncRepository } from '@/platform/tauri/sync.repo'
import { RepositoryError, RepoErrorCodes } from '@/platform/errors'

const mockInvoke = vi.fn()
const mockListen = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}))

vi.mock('@/utils/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/tauri')>()
  return {
    ...actual,
    safeInvoke: vi.fn(async (cmd: string, args?: unknown) => mockInvoke(cmd, args)),
  }
})

describe('TauriAuthRepository OAuth 原生直连', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
    mockListen.mockReset()
  })

  it('直接 await auth_oauth_start 并映射 snake_case Token 响应（无事件监听）', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'auth_oauth_start') {
        return {
          user_id: 42,
          access_token: 'at-new',
          refresh_token: 'rt-new',
          expires_in: 7200,
        }
      }
      return null
    })

    const repo = new TauriAuthRepository()
    const result = await repo.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })

    expect(mockInvoke).toHaveBeenCalledWith('auth_oauth_start', { provider: 'github' })
    expect(mockListen).not.toHaveBeenCalled()
    expect(result).toEqual({
      userId: 42,
      accessToken: 'at-new',
      refreshToken: 'rt-new',
      expiresIn: 7200,
    })
  })

  it('auth_oauth_start 抛错时包装为 RepositoryError', async () => {
    mockInvoke.mockRejectedValueOnce('OAuth 登录已取消')
    const repo = new TauriAuthRepository()
    await expect(
      repo.loginWithOAuth({ provider: 'github', clientId: '', redirectUri: '' })
    ).rejects.toMatchObject({
      code: RepoErrorCodes.NETWORK_ERROR,
      message: 'OAuth 登录已取消',
    })
  })

  it('cancelOAuthLogin 调用 auth_oauth_cancel', async () => {
    mockInvoke.mockResolvedValueOnce({ success: true })
    const repo = new TauriAuthRepository()
    await repo.cancelOAuthLogin()
    expect(mockInvoke).toHaveBeenCalledWith('auth_oauth_cancel')
  })
})

describe('TauriSyncRepository.deleteAccount', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
  })

  it('调用真实命令 delete_db_account 并传 { id: Number }', async () => {
    mockInvoke.mockResolvedValueOnce(undefined)
    const repo = new TauriSyncRepository()
    await repo.deleteAccount('7')
    expect(mockInvoke).toHaveBeenCalledWith('delete_db_account', { id: 7 })
  })

  it('非法 ID 抛出 RepositoryError 校验错误且不调用命令', async () => {
    const repo = new TauriSyncRepository()
    await expect(repo.deleteAccount('not-a-number')).rejects.toBeInstanceOf(RepositoryError)
    await expect(repo.deleteAccount('')).rejects.toMatchObject({ code: RepoErrorCodes.VALIDATION_ERROR })
    expect(mockInvoke).not.toHaveBeenCalled()
  })
})
