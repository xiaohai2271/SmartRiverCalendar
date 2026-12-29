export interface ApiResponse<T> {
  code: number
  message: string
  data: T | null
}

export interface LoginRequest {
  email: string
  password: string
}

export interface RegisterRequest {
  email: string
  email_code?: string
  password: string
  display_name: string
}

// 邮箱验证码请求
export interface SendEmailCodeRequest {
  email: string
  purpose: 'register' | 'reset_password'
}

// 重置密码请求
export interface ResetPasswordRequest {
  email: string
  email_code: string
  new_password: string
}

// 设置密码请求（OAuth 用户）
export interface SetPasswordRequest {
  password: string
}

export interface RefreshTokenRequest {
  refresh_token: string
}

export interface TokenResponse {
  user_id: number
  access_token: string
  refresh_token: string
  expires_in: number
}

export interface UserProfile {
  id: number
  email: string
  email_verified: boolean
  display_name: string
  avatar_url: string | null
  provider: string
  has_password: boolean
}

export interface UpdateProfileRequest {
  display_name?: string
  avatar_url?: string
}

export interface AvatarUploadResponse {
  avatar_url: string
}

export interface UpdatePasswordRequest {
  old_password: string
  new_password: string
}

/**
 * 统一业务异常，兼容旧代码中的 error.response?.data?.code 读取方式
 */
export class ApiError extends Error {
  code: number
  response: { data: { code: number; message: string } }

  constructor(code: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.response = { data: { code, message } }
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

// === Trash Types ===

export type TrashEntityType = 'calendar' | 'event' | 'todo'

export interface CalendarEntityData {
  name: string
  color: string
  type: string
  account_id?: number | null
  visible?: boolean
  sync_enabled?: boolean
  created_at?: number
  updated_at?: number
}

export interface EventEntityData {
  title: string
  description?: string | null
  start_time: number
  end_time: number
  all_day: boolean
  calendar_id: number
  timezone?: string | null
  color?: string | null
  reminder?: number | null
  repeat_rule?: string | null
  created_at?: number
  updated_at?: number
}

export interface TodoEntityData {
  title: string
  description?: string | null
  due_date: number | null
  completed: boolean
  priority?: number | null
  calendar_id: number
  created_at?: number
  updated_at?: number
}

export interface TrashItem {
  entity_type: TrashEntityType
  entity_id: number
  deleted_at: number
  entity_data: CalendarEntityData | EventEntityData | TodoEntityData
}

/** 复合键辅助函数，解决 entity_id 跨类型不唯一问题 */
export const itemKey = (item: TrashItem): string => `${item.entity_type}:${item.entity_id}`

export interface PageResponse<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

// === Third-Party Calendar Types ===

export interface Account {
  id: number
  type: string
  server_url: string
  username: string
  display_name: string
  enabled: boolean
  created_at: number
  updated_at: number
}

export interface ConnectAccountRequest {
  type: string
  server_url?: string
  username: string
  password: string
}

export interface CalendarTypeConfig {
  type: string
  label: string
  icon: string
  description: string
  fields: FormField[]
}

export interface FormField {
  name: string
  label: string
  type: 'text' | 'email' | 'password' | 'url'
  required: boolean
  placeholder: string
  validation?: RegExp
  helpText?: string
}

export const CALENDAR_TYPES: CalendarTypeConfig[] = [
  {
    type: 'exchange',
    label: 'Exchange',
    icon: '📧',
    description: 'Microsoft Exchange 日历（企业邮箱）',
    fields: [
      {
        name: 'server_url',
        label: '服务器地址',
        type: 'url',
        required: true,
        placeholder: 'https://mail.example.com/EWS/Exchange.asmx',
        helpText: 'Exchange Web Services (EWS) 地址'
      },
      {
        name: 'username',
        label: '用户名',
        type: 'email',
        required: true,
        placeholder: 'user@example.com',
        validation: /^[^\s@]+@[^\s@]+\.[^\s@]+$/
      },
      {
        name: 'password',
        label: '密码',
        type: 'password',
        required: true,
        placeholder: '••••••••'
      }
    ]
  },
  {
    type: 'caldav',
    label: 'CalDAV',
    icon: '🍎',
    description: 'CalDAV 协议日历（iCloud、Google 等）',
    fields: [
      {
        name: 'server_url',
        label: '服务器地址',
        type: 'url',
        required: true,
        placeholder: 'https://caldav.icloud.com',
        helpText: 'CalDAV 服务器地址'
      },
      {
        name: 'username',
        label: '用户名',
        type: 'email',
        required: true,
        placeholder: 'user@example.com'
      },
      {
        name: 'password',
        label: '密码',
        type: 'password',
        required: true,
        placeholder: '••••••••'
      }
    ]
  }
]
