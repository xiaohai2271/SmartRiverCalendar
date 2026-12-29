import { describe, it, expect, vi, beforeEach } from 'vitest'
import apiClient from '../services/api'
import * as accountService from '../services/account'
import { handleResponse } from '../services/handleResponse'
import { ApiError } from '../types'

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}))

describe('account service & handleResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('connectAccount 应直接传明文密码（不做 RSA 加密）', async () => {
    const account = { id: 1, type: 'exchange', server_url: 'https://mail.example.com', username: 'u', display_name: 'u', enabled: true, created_at: 1, updated_at: 1 }
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: account } })

    const result = await accountService.connectAccount({
      type: 'exchange',
      server_url: 'https://mail.example.com',
      username: 'u',
      password: 'PlainSecret!23',
    })

    expect(apiClient.post).toHaveBeenCalledWith('/accounts/connect', expect.objectContaining({ password: 'PlainSecret!23' }))
    expect(result.id).toBe(1)
  })

  it('handleResponse 在 code 非 0 时抛出的 ApiError 兼容 error.response.data.code', () => {
    try {
      handleResponse({ data: { code: 40901, message: '会话已存在', data: null } })
      expect.fail('应抛出异常')
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      expect((err as ApiError).response?.data.code).toBe(40901)
    }
  })
})
