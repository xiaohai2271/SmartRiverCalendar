/**
 * Appwrite 资源声明单一数据源
 * provision.mjs 据此幂等创建/更新 TablesDB、Bucket、Function 配置
 */

export const DATABASE_ID = 'main'
export const API_FUNCTION_ID = 'api'
export const API_FUNCTION_DOMAIN = 'calendar-api.functions.app.menghuan.life'

const str = (key, size, extra = {}) => ({ key, type: 'varchar', size, required: false, array: false, ...extra })
const int = (key, extra = {}) => ({ key, type: 'integer', required: false, array: false, ...extra })
const bool = (key, extra = {}) => ({ key, type: 'boolean', required: false, array: false, ...extra })
const text = (key, extra = {}) => ({ key, type: 'text', required: false, array: false, ...extra })
const idx = (key, columns, type = 'key') => ({ key, type, columns, orders: columns.map(() => 'ASC') })

/** 业务表定义（所有业务表启用行级安全 rowSecurity，并带 user_num_id / 归属列隔离） */
export const TABLES = [
  {
    $id: 'profiles',
    name: 'profiles',
    rowSecurity: true,
    columns: [
      str('user_id', 64, { required: true }),          // Appwrite 用户 ID
      int('num_id', { required: true }),                // 对外数字用户 ID
      str('display_name', 100, { required: true }),
      str('avatar_url', 512),
      str('avatar_file_id', 64),
      str('provider', 50, { default: 'local' }),
      bool('initialized', { default: false }),
      int('created_at', { required: true }),
      int('updated_at', { required: true }),
    ],
    indexes: [
      idx('uq_profiles_user_id', ['user_id'], 'unique'),
      idx('uq_profiles_num_id', ['num_id'], 'unique'),
    ],
  },
  {
    $id: 'calendars',
    name: 'calendars',
    rowSecurity: true,
    columns: [
      int('num_id', { required: true }),
      int('user_num_id', { required: true }),
      str('name', 100, { required: true }),
      str('color', 32, { required: true }),
      str('type', 32, { default: 'online' }),
      int('account_num_id'),
      bool('visible', { default: true }),
      bool('sync_enabled', { default: false }),
      str('client_id', 64),
      int('created_at', { required: true }),
      int('updated_at', { required: true }),
      int('deleted_at'),
    ],
    indexes: [
      idx('uq_cal_num_id', ['num_id'], 'unique'),
      idx('idx_cal_user', ['user_num_id', 'deleted_at']),
    ],
  },
  {
    $id: 'events',
    name: 'events',
    rowSecurity: true,
    columns: [
      int('num_id', { required: true }),
      int('user_num_id', { required: true }),
      str('title', 500, { required: true }),
      text('description'),
      int('start_time', { required: true }),
      int('end_time', { required: true }),
      bool('all_day', { default: false }),
      int('calendar_num_id', { required: true }),
      str('timezone', 64, { default: 'UTC' }),
      str('color', 32),
      int('reminder'),
      text('repeat_rule'),
      str('location', 500),
      text('external_id'),
      str('client_id', 64),
      str('parent_event_id', 64),
      str('sync_etag', 255),
      int('created_at', { required: true }),
      int('updated_at', { required: true }),
      int('deleted_at'),
    ],
    indexes: [
      idx('uq_ev_num_id', ['num_id'], 'unique'),
      idx('idx_ev_user_time', ['user_num_id', 'start_time']),
      idx('idx_ev_cal', ['user_num_id', 'calendar_num_id']),
    ],
  },
  {
    $id: 'todos',
    name: 'todos',
    rowSecurity: true,
    columns: [
      int('num_id', { required: true }),
      int('user_num_id', { required: true }),
      str('title', 500, { required: true }),
      text('description'),
      int('due_date'),
      bool('completed', { default: false }),
      str('priority', 20, { default: 'medium' }),
      int('calendar_num_id', { required: true }),
      text('external_id'),
      str('client_id', 64),
      int('created_at', { required: true }),
      int('updated_at', { required: true }),
      int('deleted_at'),
    ],
    indexes: [
      idx('uq_todo_num_id', ['num_id'], 'unique'),
      idx('idx_todo_user_cal', ['user_num_id', 'calendar_num_id']),
    ],
  },
  {
    $id: 'accounts',
    name: 'accounts',
    rowSecurity: true,
    columns: [
      int('num_id', { required: true }),
      int('user_num_id', { required: true }),
      str('type', 32, { required: true }),
      str('server_url', 500, { required: true }),
      str('username', 200, { required: true }),
      text('encrypted_password'),
      str('display_name', 200),
      bool('enabled', { default: true }),
      int('created_at', { required: true }),
      int('updated_at', { required: true }),
    ],
    indexes: [
      idx('uq_acc_num_id', ['num_id'], 'unique'),
      idx('idx_acc_user', ['user_num_id', 'type']),
    ],
  },
  {
    $id: 'app_settings',
    name: 'app_settings',
    rowSecurity: true,
    columns: [
      int('user_num_id', { required: true }),
      str('setting_key', 200, { required: true }),
      text('setting_value', { required: true }),
      str('description', 500, { default: '' }),
      int('updated_at', { required: true }),
    ],
    indexes: [
      idx('uq_setting_user_key', ['user_num_id', 'setting_key'], 'unique'),
    ],
  },
  {
    $id: 'user_holidays',
    name: 'user_holidays',
    rowSecurity: true,
    columns: [
      int('num_id', { required: true }),
      int('user_num_id', { required: true }),
      str('date', 10, { required: true }),
      str('name', 200, { required: true }),
      str('category', 20, { required: true }),
      str('source', 20, { default: 'custom' }),
      int('created_at', { required: true }),
    ],
    indexes: [
      idx('uq_holiday_user_date_cat', ['user_num_id', 'date', 'category'], 'unique'),
    ],
  },
  {
    $id: 'reminder_acks',
    name: 'reminder_acks',
    rowSecurity: true,
    columns: [
      int('user_num_id', { required: true }),
      str('item_type', 20, { required: true }),
      int('item_num_id', { required: true }),
      str('action', 20, { required: true }),
      int('created_at', { required: true }),
    ],
    indexes: [
      idx('idx_ack_user_item', ['user_num_id', 'item_type', 'item_num_id']),
    ],
  },
  {
    $id: 'sync_states',
    name: 'sync_states',
    rowSecurity: true,
    columns: [
      int('user_num_id', { required: true }),
      int('account_num_id', { required: true }),
      int('calendar_num_id', { required: true }),
      str('sync_token', 500),
      int('last_sync_at'),
      int('sync_window_start'),
      int('sync_window_end'),
    ],
    indexes: [
      idx('uq_sync_acc_cal', ['user_num_id', 'account_num_id', 'calendar_num_id'], 'unique'),
    ],
  },
  // 已废弃（v0.3.0 起桌面 OAuth 直连 Appwrite 原生 OAuth2 Token，不再使用 client_sessions 中转表）。
  // 表定义保留仅为兼容线上已有表，避免 provision 或人工清理误删线上历史数据。
  {
    $id: 'client_sessions',
    name: 'client_sessions',
    description: '已废弃（v0.3.0 起桌面 OAuth 直连 Appwrite OAuth2 Token，不再使用）',
    rowSecurity: true,
    columns: [
      str('session_key', 64, { required: true }),
      str('status', 20, { required: true }),
      str('provider', 50, { required: true }),
      str('code_challenge', 64, { required: true }),
      int('user_num_id'),
      text('token_payload'),
      int('created_at', { required: true }),
      int('expires_at', { required: true }),
    ],
    indexes: [
      idx('uq_client_session_key', ['session_key'], 'unique'),
    ],
  },
  {
    $id: 'verification_codes',
    name: 'verification_codes',
    rowSecurity: true,
    columns: [
      str('email', 255, { required: true }),
      str('purpose', 32, { required: true }),
      str('code_hash', 128, { required: true }),
      int('attempts', { default: 0 }),
      int('send_count', { default: 1 }),
      int('window_start'),
      int('expires_at', { required: true }),
      int('created_at', { required: true }),
    ],
    indexes: [
      idx('uq_vc_email_purpose', ['email', 'purpose'], 'unique'),
    ],
  },
  {
    $id: 'refresh_tokens',
    name: 'refresh_tokens',
    rowSecurity: true,
    columns: [
      str('token_hash', 128, { required: true }),
      str('user_id', 64, { required: true }),
      int('user_num_id', { required: true }),
      int('expires_at', { required: true }),
      int('created_at', { required: true }),
    ],
    indexes: [
      idx('uq_rt_token_hash', ['token_hash'], 'unique'),
      idx('idx_rt_user', ['user_num_id']),
    ],
  },
  {
    $id: 'kv_store',
    name: 'kv_store',
    rowSecurity: true,
    columns: [
      str('kv_key', 128, { required: true }),
      text('kv_value', { required: true }),
      int('updated_at', { required: true }),
    ],
    indexes: [
      idx('uq_kv_key', ['kv_key'], 'unique'),
    ],
  },
  {
    $id: 'app_releases',
    name: 'app_releases',
    rowSecurity: true,
    columns: [
      str('version', 32, { required: true }),
      text('notes'),
      str('channel', 32, { default: 'stable' }),
      str('pub_date', 64),
      text('platforms'),
      bool('published', { default: true }),
      int('created_at', { required: true }),
    ],
    indexes: [
      idx('uq_release_version', ['version'], 'unique'),
    ],
  },
]

/** Storage Bucket 定义 */
export const BUCKETS = [
  {
    $id: 'avatars',
    name: 'avatars',
    permissions: ['read("any")', 'create("users")'],
    fileSecurity: false,
    maximumFileSize: 2 * 1024 * 1024,
    allowedFileExtensions: ['jpg', 'jpeg', 'png', 'webp'],
  },
  {
    $id: 'releases',
    name: 'releases',
    permissions: ['read("any")'],
    fileSecurity: false,
    maximumFileSize: 300000000,
    allowedFileExtensions: [],
  },
]
