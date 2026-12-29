import apiClient from './api'
import type { ApiResponse, TrashItem, TrashEntityType } from '../types'
import { handleResponse, handleVoidResponse } from './handleResponse'

export async function getTrashList(type?: TrashEntityType): Promise<TrashItem[]> {
  const params = type ? { type } : {}
  const response = await apiClient.get<ApiResponse<TrashItem[] | null>>('/trash', { params })
  return handleResponse<TrashItem[]>(response)
}

export async function restoreEntity(entityType: TrashEntityType, id: number): Promise<void> {
  const response = await apiClient.post<ApiResponse<unknown>>(`/trash/${entityType}/${id}/restore`)
  handleVoidResponse(response)
}

export async function hardDeleteEntity(entityType: TrashEntityType, id: number): Promise<void> {
  const response = await apiClient.delete<ApiResponse<unknown>>(`/trash/${entityType}/${id}`)
  handleVoidResponse(response)
}

export async function emptyTrash(): Promise<void> {
  const response = await apiClient.delete<ApiResponse<unknown>>('/trash/empty')
  handleVoidResponse(response)
}

export async function batchRestore(items: TrashItem[]): Promise<{ succeeded: number; failed: TrashItem[] }> {
  let succeeded = 0
  const failed: TrashItem[] = []
  for (const item of items) {
    try {
      await restoreEntity(item.entity_type, item.entity_id)
      succeeded++
    } catch {
      failed.push(item)
    }
  }
  return { succeeded, failed }
}

export async function batchDelete(items: TrashItem[]): Promise<{ succeeded: number; failed: TrashItem[] }> {
  let succeeded = 0
  const failed: TrashItem[] = []
  for (const item of items) {
    try {
      await hardDeleteEntity(item.entity_type, item.entity_id)
      succeeded++
    } catch {
      failed.push(item)
    }
  }
  return { succeeded, failed }
}