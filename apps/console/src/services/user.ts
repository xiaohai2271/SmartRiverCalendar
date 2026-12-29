import apiClient from './api'
import type { ApiResponse, UserProfile, UpdateProfileRequest, UpdatePasswordRequest, AvatarUploadResponse, SetPasswordRequest } from '../types'
import { handleResponse, handleVoidResponse } from './handleResponse'

export async function getProfile(): Promise<UserProfile> {
  const response = await apiClient.get<ApiResponse<UserProfile | null>>('/user/profile')
  return handleResponse<UserProfile>(response)
}

export async function updateProfile(data: UpdateProfileRequest): Promise<UserProfile> {
  const response = await apiClient.put<ApiResponse<UserProfile | null>>('/user/profile', data)
  return handleResponse<UserProfile>(response)
}

export async function uploadAvatar(file: File): Promise<string> {
  const formData = new FormData()
  formData.append('file', file)
  const response = await apiClient.post<ApiResponse<AvatarUploadResponse | null>>('/user/avatar', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  const result = handleResponse<AvatarUploadResponse>(response)
  return result.avatar_url
}

export async function deleteAvatar(): Promise<void> {
  const response = await apiClient.delete<ApiResponse<unknown>>('/user/avatar')
  handleVoidResponse(response)
}

export async function updatePassword(data: UpdatePasswordRequest): Promise<void> {
  const response = await apiClient.put<ApiResponse<unknown>>('/user/password', {
    old_password: data.old_password,
    new_password: data.new_password,
  })
  handleVoidResponse(response)
}

export async function setPassword(data: SetPasswordRequest): Promise<void> {
  const response = await apiClient.post<ApiResponse<unknown>>('/user/password/set', {
    password: data.password,
  })
  handleVoidResponse(response)
}
