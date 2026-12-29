import apiClient from './api'
import type { ApiResponse, Account, ConnectAccountRequest } from '../types'
import { handleResponse, handleVoidResponse } from './handleResponse'

export async function listAccounts(): Promise<Account[]> {
  const response = await apiClient.get<ApiResponse<Account[] | null>>('/accounts')
  return handleResponse<Account[]>(response)
}

export async function connectAccount(request: ConnectAccountRequest): Promise<Account> {
  // HTTPS 明文直接传输密码，由服务端加密存储
  const response = await apiClient.post<ApiResponse<Account | null>>('/accounts/connect', request)
  return handleResponse<Account>(response)
}

export async function updateAccount(id: number, enabled: boolean): Promise<Account> {
  const response = await apiClient.put<ApiResponse<Account | null>>(`/accounts/${id}`, { enabled })
  return handleResponse<Account>(response)
}

export async function deleteAccount(id: number): Promise<void> {
  const response = await apiClient.delete<ApiResponse<unknown>>(`/accounts/${id}`)
  handleVoidResponse(response)
}
