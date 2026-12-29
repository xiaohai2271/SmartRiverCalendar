import type { ApiResponse } from '../types'
import { ApiError } from '../types'

/**
 * 统一处理 API 响应：code === 0 返回 data，否则抛出带 response 兼容结构的 ApiError。
 */
export function handleResponse<T>(response: { data: ApiResponse<T | null> }): T {
  const body = response.data
  if (!body || body.code !== 0) {
    throw new ApiError(body?.code ?? -1, body?.message || '请求失败')
  }
  if (body.data === null || body.data === undefined) {
    throw new ApiError(body.code, body.message || 'Response data is null')
  }
  return body.data
}

/**
 * 处理允许 data 为 null 的接口（如发送验证码、重置密码、删除等）。
 */
export function handleVoidResponse(response: { data: ApiResponse<unknown> }): void {
  const body = response.data
  if (!body || body.code !== 0) {
    throw new ApiError(body?.code ?? -1, body?.message || '请求失败')
  }
}
