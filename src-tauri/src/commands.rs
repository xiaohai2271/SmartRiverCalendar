use log::{info, error, warn};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};
use base64::Engine;

use crate::caldav;
use crate::crypto;
use crate::db::connection::DatabaseConnection;
use crate::db::errors::DatabaseError;
use crate::db::repositories::account::{
    AccountRepository, Account as DbAccount, CreateAccountParams, UpdateAccountParams,
};
use crate::db::repositories::calendar::{
    CalendarRepository, Calendar as DbCalendar, CreateCalendarRequest, UpdateCalendarRequest,
};
use crate::db::repositories::event::{
    EventRepository, Event as DbEvent, CreateEvent, UpdateEvent,
};
use crate::db::repositories::todo::{
    TodoRepository, Todo as DbTodo, CreateTodoInput, UpdateTodoInput,
};
use crate::db::repositories::sync_state::{
    SyncStateRepository, SyncState, NewSyncState,
};
use crate::db::repositories::settings::{
    SettingEntry, SettingsRepository, UserHoliday, UserHolidaysRepository,
};
use crate::ews;

#[derive(Serialize)]
pub struct AppInfo {
    pub name: String,
    pub version: String,
}

#[derive(Default)]
pub struct AppState {
    pub always_on_top: bool,
    pub auto_hide: bool,
}

/// 账号类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum AccountType {
    Exchange,
    CalDav,
}

/// 账号信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountInfo {
    /// 账号唯一标识符
    pub id: String,
    /// 账号类型
    pub account_type: AccountType,
    /// 服务器地址
    pub server_url: String,
    /// 用户名
    pub username: String,
    /// 加密后的密码
    pub encrypted_password: String,
    /// 密钥派生盐值（base64 编码）
    pub key_salt: String,
    /// 显示名称
    pub display_name: String,
    /// 是否启用
    pub enabled: bool,
    /// 最后同步时间（Unix 时间戳）
    pub last_sync: Option<i64>,
}

/// 日历信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarInfo {
    /// 日历唯一标识符
    pub id: String,
    /// 日历显示名称
    pub name: String,
    /// 日历颜色
    pub color: Option<String>,
    /// 日历 URL（用于 CalDAV 创建事件）
    pub url: Option<String>,
    /// 所属账号 ID
    pub account_id: String,
    /// 是否启用同步
    pub enabled: bool,
    /// 是否为只读日历
    pub read_only: bool,
}

/// CalDAV/Exchange 连接结果，包含账号信息和日历列表
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectResult {
    /// 是否成功
    pub success: bool,
    /// 错误信息
    pub error: Option<String>,
    /// 账号信息
    pub account: Option<AccountInfo>,
    /// 日历列表
    pub calendars: Option<Vec<CalDavCalendarInfo>>,
}

/// CalDAV 日历信息（用于连接结果）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalDavCalendarInfo {
    /// 日历唯一标识符
    pub id: String,
    /// 日历显示名称
    pub name: String,
    /// 日历颜色
    pub color: Option<String>,
    /// 日历 URL
    pub url: String,
    /// 是否只读
    pub read_only: bool,
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "小河日历".to_string(),
        version: "0.1.1".to_string(),
    }
}

#[tauri::command]
pub fn minimize_to_tray(window: tauri::Window) {
    let _ = window.hide();
}

#[tauri::command]
pub fn toggle_always_on_top(
    window: tauri::WebviewWindow,
    state: State<'_, Mutex<AppState>>,
) -> bool {
    let mut app_state = state.lock().unwrap();
    app_state.always_on_top = !app_state.always_on_top;
    let _ = window.set_always_on_top(app_state.always_on_top);
    app_state.always_on_top
}

#[tauri::command]
pub fn get_always_on_top(state: State<'_, Mutex<AppState>>) -> bool {
    let app_state = state.lock().unwrap();
    app_state.always_on_top
}

#[tauri::command]
pub fn toggle_auto_hide(state: State<'_, Mutex<AppState>>) -> bool {
    let mut app_state = state.lock().unwrap();
    app_state.auto_hide = !app_state.auto_hide;
    app_state.auto_hide
}

#[tauri::command]
pub fn get_auto_hide(state: State<'_, Mutex<AppState>>) -> bool {
    let app_state = state.lock().unwrap();
    app_state.auto_hide
}

#[tauri::command]
pub fn show_main_window(window: tauri::Window) {
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
pub fn hide_main_window(window: tauri::Window) {
    let _ = window.hide();
}

#[tauri::command]
pub fn is_window_visible(window: tauri::Window) -> bool {
    window.is_visible().unwrap_or(false)
}

/// 连接 Exchange 服务器
///
/// 使用 Autodiscover 自动发现 EWS 服务器地址
#[tauri::command]
pub async fn connect_exchange(
    server_url: Option<String>,
    username: String,
    password: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ConnectResult, String> {
    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    // 加密密码
    let salt = crypto::generate_salt();
    let salt_b64 = base64::engine::general_purpose::STANDARD.encode(salt);
    let encrypted_password = crypto::encrypt_password(&password, user_id, &salt)
        .map_err(|e| format!("密码加密失败: {}", e))?;

    // 创建 EWS 客户端
    let client = if let Some(url) = server_url {
        // 如果提供了服务器地址，直接使用
        ews::EwsClient::new(url, username.clone(), password)
    } else {
        // 否则使用 Autodiscover 自动发现
        ews::EwsClient::discover(username.clone(), password).await
            .map_err(|e| format!("Autodiscover 失败: {}", e))?
    };

    // 验证连接
    client.connect().await?;

    // 生成账号 ID
    let account_id = format!("exchange_{}", uuid::Uuid::new_v4());

    Ok(ConnectResult {
        success: true,
        error: None,
        account: Some(AccountInfo {
            id: account_id,
            account_type: AccountType::Exchange,
            server_url: username.clone(), // 存储邮箱地址，服务器地址由 Autodiscover 动态获取
            username: username.clone(),
            encrypted_password,
            key_salt: salt_b64,
            display_name: username,
            enabled: true,
            last_sync: None,
        }),
        calendars: None,
    })
}

/// 连接 CalDAV 服务器
#[tauri::command]
pub async fn connect_caldav(
    server_url: String,
    username: String,
    password: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ConnectResult, String> {
    info!("[CalDAV] 开始连接, server_url: {}, username: {}", server_url, username);

    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    // 加密密码
    let salt = crypto::generate_salt();
    let salt_b64 = base64::engine::general_purpose::STANDARD.encode(salt);
    let encrypted_password = crypto::encrypt_password(&password, user_id, &salt)
        .map_err(|e| {
            error!("[CalDAV] 密码加密失败: {}", e);
            format!("密码加密失败: {}", e)
        })?;

    // 创建 CalDAV 客户端并获取日历列表
    let client = caldav::CalDavClient::new(server_url.clone(), username.clone(), password.clone());

    // 获取日历列表（list_calendars 内部会自动尝试标准发现和用户路径发现）
    let calendars = match client.list_calendars().await {
        Ok(cals) => {
            info!("[CalDAV] 获取到 {} 个日历", cals.len());
            cals
        }
        Err(e) => {
            error!("[CalDAV] 获取日历列表失败: {}", e);
            return Err(format!("获取日历列表失败: {}", e));
        }
    };

    // 转换为 CalDavCalendarInfo
    let cal_dav_calendars: Vec<CalDavCalendarInfo> = calendars.into_iter().map(|c| {
        CalDavCalendarInfo {
            id: c.id,
            name: c.name,
            color: c.color,
            url: c.url,
            read_only: c.read_only,
        }
    }).collect();

    // 生成账号 ID
    let account_id = format!("caldav_{}", uuid::Uuid::new_v4());

    let account = AccountInfo {
        id: account_id,
        account_type: AccountType::CalDav,
        server_url,
        username: username.clone(),
        encrypted_password,
        key_salt: salt_b64,
        display_name: username,
        enabled: true,
        last_sync: None,
    };

    Ok(ConnectResult {
        success: true,
        error: None,
        account: Some(account),
        calendars: Some(cal_dav_calendars),
    })
}

/// 获取外部日历列表
#[tauri::command]
pub async fn get_external_calendars(
    account_id: String,
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<CalendarInfo>, String> {
    info!("[get_external_calendars] accountId: {}, accountType: {}, serverUrl: {}", account_id, account_type, server_url);

    if account_id.is_empty() {
        return Err("账号 ID 不能为空".to_string());
    }

    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    // 解密密码
    let salt = base64::engine::general_purpose::STANDARD
        .decode(&key_salt)
        .map_err(|e| format!("盐值解码失败: {}", e))?;
    if salt.len() < 16 {
        return Err(format!("盐值长度不足: {} < 16", salt.len()));
    }
    let password = crypto::decrypt_password(&encrypted_password, user_id, &salt)
        .map_err(|e| format!("密码解密失败: {}", e))?;

    // 根据账号类型获取日历列表
    let account_type_lower = account_type.to_lowercase();
    let calendars = match account_type_lower.as_str() {
        "exchange" => {
            let client = ews::EwsClient::new(server_url, username, password);
            let ews_calendars = client.list_calendars().await
                .map_err(|e| format!("获取 Exchange 日历列表失败: {}", e))?;

            // 转换为 CalendarInfo
            ews_calendars
                .into_iter()
                .map(|cal| CalendarInfo {
                    id: cal.id,
                    name: cal.name,
                    color: cal.color,
                    url: None, // Exchange 不需要 URL
                    account_id: account_id.clone(),
                    enabled: true,
                    read_only: false,
                })
                .collect()
        }
        "caldav" => {
            let client = caldav::CalDavClient::new(server_url, username, password);
            let caldav_calendars = client.list_calendars().await
                .map_err(|e| format!("获取 CalDAV 日历列表失败: {}", e))?;

            // 转换为 CalendarInfo
            caldav_calendars
                .into_iter()
                .map(|cal| CalendarInfo {
                    id: cal.id,
                    name: cal.name,
                    color: cal.color,
                    url: Some(cal.url),
                    account_id: account_id.clone(),
                    enabled: true,
                    read_only: cal.read_only,
                })
                .collect()
        }
        _ => return Err(format!("不支持的账号类型: {}", account_type)),
    };

    Ok(calendars)
}

/// 外部日历创建事件
#[tauri::command]
pub async fn create_external_event(
    account_id: String,
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    calendar_url: String,
    event: ExternalEventInput,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ExternalEventResult, String> {
    info!("[create_external_event] 账号: {}, 日历: {}, 类型: {}", account_id, calendar_url, account_type);

    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    // 解密密码
    let salt = base64::engine::general_purpose::STANDARD
        .decode(&key_salt)
        .map_err(|e| format!("盐值解码失败: {}", e))?;
    if salt.len() < 16 {
        return Err(format!("盐值长度不足: {} < 16", salt.len()));
    }
    let password = crypto::decrypt_password(&encrypted_password, user_id, &salt)
        .map_err(|e| format!("密码解密失败: {}", e))?;

    let account_type_lower = account_type.to_lowercase();

    match account_type_lower.as_str() {
        "caldav" => {
            let client = caldav::CalDavClient::new(
                server_url,
                username,
                password
            );

            // 为 CalDAV 事件生成全新的 UUID，避免使用前端内部 ID 导致冲突
            let caldav_uid = uuid::Uuid::new_v4().to_string();
            info!("[create_external_event] 生成 CalDAV UID: {}", caldav_uid);

            let event_info = caldav::EventInfo {
                id: caldav_uid,
                title: event.title,
                description: event.description,
                start_time: event.start_time / 1000, // 毫秒转秒
                end_time: event.end_time / 1000,
                all_day: event.all_day,
                location: event.location,
            };

            // create_event 内部会发送 PUT 请求，不需要先验证服务器连接
            let event_url = client.create_event(&calendar_url, &event_info).await?;

            info!("[create_external_event] CalDAV 事件创建成功: {}", event_url);

            Ok(ExternalEventResult {
                success: true,
                external_id: event_url,
                error: None,
            })
        }
        "exchange" => {
            let client = ews::EwsClient::from_server_or_email(&server_url, &username, &password).await?;
            let folder_id = resolve_exchange_folder_id(Some(&calendar_url));

            let event_info = ews::EventInfo {
                id: event.id.clone(),
                title: event.title,
                description: event.description,
                start_time: event.start_time / 1000, // 毫秒转秒
                end_time: event.end_time / 1000,
                all_day: event.all_day,
                location: event.location,
            };

            let item_id = client.create_event(&folder_id, &event_info).await?;
            info!("[create_external_event] Exchange 事件创建成功: {}", item_id);

            Ok(ExternalEventResult {
                success: true,
                external_id: item_id,
                error: None,
            })
        }
        _ => Err(format!("不支持的账号类型: {}", account_type))
    }
}

/// 解析 Exchange 日历 FolderId：优先显式传入的 calendar_url（非空时），否则使用默认日历 distinguished ID "calendar"
fn resolve_exchange_folder_id(calendar_url: Option<&str>) -> String {
    calendar_url
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != "null")
        .unwrap_or("calendar")
        .to_string()
}

/// 获取外部日历事件
#[tauri::command]
pub async fn get_external_events(
    account_id: String,
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    calendar_url: String,
    calendar_id: String,
    start_time: i64,
    end_time: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<ExternalEventOutput>, String> {
    info!("[get_external_events] 获取外部事件: 账号 {}, 日历 {}", account_id, calendar_url);

    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    let salt = base64::engine::general_purpose::STANDARD
        .decode(&key_salt)
        .map_err(|e| format!("盐值解码失败: {}", e))?;
    if salt.len() < 16 {
        return Err(format!("盐值长度不足: {} < 16", salt.len()));
    }
    let password = crypto::decrypt_password(&encrypted_password, user_id, &salt)
        .map_err(|e| format!("密码解密失败: {}", e))?;

    let account_type_lower = account_type.to_lowercase();

    match account_type_lower.as_str() {
        "caldav" => {
            let client = caldav::CalDavClient::new(server_url, username, password);
            // fetch_events 内部会直接使用 calendar_url 发送 REPORT 请求
            // 不需要先调用 connect() 验证服务器根地址
            // 因为 calendar_url 已经是完整的日历路径
            let events = client.fetch_events(&calendar_url, start_time / 1000, end_time / 1000).await?;
            
            let output_events = events.into_iter().map(|e| ExternalEventOutput {
                id: e.id.clone(),
                title: e.title,
                description: e.description,
                start_time: e.start_time * 1000, // 转换回毫秒
                end_time: e.end_time * 1000,
                all_day: e.all_day,
                calendar_id: calendar_id.clone(),
                location: e.location,
                account_id: account_id.clone(),
                external_id: e.id,
            }).collect();

            Ok(output_events)
        }
        "exchange" => {
            error!("[get_external_events] Exchange 暂不支持事件获取");
            Err("Exchange 暂不支持事件获取".to_string())
        }
        _ => Err(format!("不支持的账号类型: {}", account_type))
    }
}

/// 外部日历更新事件
#[tauri::command]
pub async fn update_external_event(
    account_id: String,
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    _calendar_url: String,
    event: ExternalEventInput,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ExternalEventResult, String> {
    info!("[update_external_event] 更新事件: 账号 {}, 事件 {}", account_id, event.id);

    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    let salt = base64::engine::general_purpose::STANDARD
        .decode(&key_salt)
        .map_err(|e| format!("盐值解码失败: {}", e))?;
    if salt.len() < 16 {
        return Err(format!("盐值长度不足: {} < 16", salt.len()));
    }
    let password = crypto::decrypt_password(&encrypted_password, user_id, &salt)
        .map_err(|e| format!("密码解密失败: {}", e))?;

    let account_type_lower = account_type.to_lowercase();

    match account_type_lower.as_str() {
        "caldav" => {
            let client = caldav::CalDavClient::new(server_url, username, password);

            let event_info = caldav::EventInfo {
                id: event.id.clone(),
                title: event.title,
                description: event.description,
                start_time: event.start_time / 1000, // 毫秒转秒
                end_time: event.end_time / 1000,
                all_day: event.all_day,
                location: event.location,
            };

            // event.id 现在存储的是完整的事件 URL，直接使用
            // 不需要再拼接 calendar_url
            client.update_event(&event.id, &event_info).await?;

            Ok(ExternalEventResult {
                success: true,
                external_id: event.id,
                error: None,
            })
        }
        "exchange" => {
            let client = ews::EwsClient::from_server_or_email(&server_url, &username, &password).await?;
            let event_info = ews::EventInfo {
                id: event.id.clone(),
                title: event.title,
                description: event.description,
                start_time: event.start_time / 1000,
                end_time: event.end_time / 1000,
                all_day: event.all_day,
                location: event.location,
            };
            client.update_event(&event.id, &event_info).await?;
            Ok(ExternalEventResult {
                success: true,
                external_id: event.id,
                error: None,
            })
        }
        _ => Err(format!("不支持的账号类型: {}", account_type))
    }
}

/// 外部日历删除事件
#[tauri::command]
pub async fn delete_external_event(
    account_id: String,
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    _calendar_url: String,
    event_id: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ExternalEventResult, String> {
    info!("[delete_external_event] 删除事件: 账号 {}, 事件 {}", account_id, event_id);

    // 获取当前用户 ID 用于密钥派生
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let uid = get_current_user_id(&db_conn.get_connection()).ok_or_else(|| {
            "无法获取当前用户 ID，请先登录".to_string()
        })?;
        uid
    };

    let salt = base64::engine::general_purpose::STANDARD
        .decode(&key_salt)
        .map_err(|e| format!("盐值解码失败: {}", e))?;
    if salt.len() < 16 {
        return Err(format!("盐值长度不足: {} < 16", salt.len()));
    }
    let password = crypto::decrypt_password(&encrypted_password, user_id, &salt)
        .map_err(|e| format!("密码解密失败: {}", e))?;

    let account_type_lower = account_type.to_lowercase();

    match account_type_lower.as_str() {
        "caldav" => {
            let client = caldav::CalDavClient::new(server_url, username, password);

            // event_id 现在存储的是完整的事件 URL，直接使用
            // 不需要再拼接 calendar_url
            client.delete_event(&event_id).await?;

            Ok(ExternalEventResult {
                success: true,
                external_id: event_id,
                error: None,
            })
        }
        "exchange" => {
            let client = ews::EwsClient::from_server_or_email(&server_url, &username, &password).await?;
            client.delete_event(&event_id).await?;
            Ok(ExternalEventResult {
                success: true,
                external_id: event_id,
                error: None,
            })
        }
        _ => Err(format!("不支持的账号类型: {}", account_type))
    }
}

/// 外部事件输入
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEventInput {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub start_time: i64,
    pub end_time: i64,
    pub all_day: bool,
    pub location: Option<String>,
}

/// 外部事件输出与前台的 CalendarEvent 一致
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEventOutput {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub start_time: i64,
    pub end_time: i64,
    pub all_day: bool,
    pub calendar_id: String,
    pub location: Option<String>,
    pub account_id: String,
    pub external_id: String,
}

/// 外部事件结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalEventResult {
    pub success: bool,
    pub external_id: String,
    pub error: Option<String>,
}

/// 获取当前登录用户的 ID
/// 从 local_users 表查询 is_current = 1 的记录
fn get_current_user_id(conn: &rusqlite::Connection) -> Option<i64> {
    conn.query_row(
        "SELECT user_id FROM local_users WHERE is_current = 1 LIMIT 1",
        [],
        |row| row.get(0),
    )
    .ok()
}

// ============================================================
// 日历命令
// ============================================================

/// 获取所有本地日历
#[tauri::command]
pub fn get_calendars(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbCalendar>, DatabaseError> {
    info!("[get_calendars] 获取所有日历");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = CalendarRepository::new(&db);
    repo.get_all()
}

/// 创建本地日历
#[tauri::command]
pub fn create_calendar(
    name: String,
    color: String,
    calendar_type: String,
    account_id: Option<i64>,
    visible: Option<bool>,
    sync_enabled: Option<bool>,
    read_only: Option<bool>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbCalendar, DatabaseError> {
    info!("[create_calendar] 创建日历: {}", name);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = CalendarRepository::new(&db);
    let req = CreateCalendarRequest {
        name,
        color,
        type_: calendar_type,
        account_id,
        visible: visible.unwrap_or(true),
        sync_enabled: sync_enabled.unwrap_or(false),
        read_only: read_only.unwrap_or(false),
        user_id: None,
        timezone: None,
    };
    let created = repo.create(&req)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::to_string(&created).unwrap_or_default();
    if let Err(e) = tracker.track_change(user_id, "calendar", created.id, "create", &payload) {
        log::warn!("[create_calendar] 记录变更日志失败: {}", e);
    }

    Ok(created)
}

/// 更新本地日历
#[tauri::command]
pub fn update_calendar(
    id: i64,
    name: Option<String>,
    color: Option<String>,
    visible: Option<bool>,
    sync_enabled: Option<bool>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbCalendar, DatabaseError> {
    info!("[update_calendar] 更新日历: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = CalendarRepository::new(&db);
    let req = UpdateCalendarRequest {
        id,
        name,
        color,
        visible,
        sync_enabled,
    };
    let updated = repo.update(&req)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::to_string(&updated).unwrap_or_default();
    if let Err(e) = tracker.track_change(user_id, "calendar", updated.id, "update", &payload) {
        log::warn!("[update_calendar] 记录变更日志失败: {}", e);
    }

    Ok(updated)
}

/// 删除本地日历
#[tauri::command]
pub fn delete_calendar(
    id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), DatabaseError> {
    info!("[delete_calendar] 删除日历: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = CalendarRepository::new(&db);
    repo.delete(id)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::json!({"id": id}).to_string();
    if let Err(e) = tracker.track_change(user_id, "calendar", id, "delete", &payload) {
        log::warn!("[delete_calendar] 记录变更日志失败: {}", e);
    }

    Ok(())
}

// ============================================================
// 本地事件命令
// ============================================================

/// 获取所有本地事件
#[tauri::command]
pub fn get_events(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbEvent>, DatabaseError> {
    info!("[get_events] 获取所有事件");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db);
    repo.get_all()
}

/// 根据日历 ID 获取事件
#[tauri::command]
pub fn get_events_by_calendar(
    calendar_id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbEvent>, DatabaseError> {
    info!("[get_events_by_calendar] 获取日历 {} 的事件", calendar_id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db);
    repo.get_by_calendar_id(calendar_id)
}

/// 根据时间范围获取事件
#[tauri::command]
pub fn get_events_by_time_range(
    start_time: i64,
    end_time: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbEvent>, DatabaseError> {
    info!("[get_events_by_time_range] 获取时间范围内的事件: {} - {}", start_time, end_time);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db);
    repo.get_by_time_range(start_time, end_time)
}

/// 创建本地事件
#[tauri::command]
pub fn create_event(
    title: String,
    description: Option<String>,
    start_time: i64,
    end_time: i64,
    all_day: bool,
    calendar_id: i64,
    color: Option<String>,
    reminder: Option<i32>,
    repeat_rule: Option<String>,
    location: Option<String>,
    external_id: Option<String>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbEvent, DatabaseError> {
    info!("[create_event] 创建事件: {}", title);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db);
    let event = CreateEvent {
        title,
        description,
        start_time,
        end_time,
        all_day,
        calendar_id,
        color,
        reminder,
        repeat_rule,
        location,
        external_id,
        user_id: None,
        timezone: None,
    };
    let created = repo.create(&event)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::to_string(&created).unwrap_or_default();
    if let Err(e) = tracker.track_change(user_id, "event", created.id, "create", &payload) {
        log::warn!("[create_event] 记录变更日志失败: {}", e);
    }

    Ok(created)
}

/// 更新本地事件
#[tauri::command]
pub fn update_event(
    id: i64,
    title: String,
    description: Option<String>,
    start_time: i64,
    end_time: i64,
    all_day: bool,
    calendar_id: i64,
    color: Option<String>,
    reminder: Option<i32>,
    repeat_rule: Option<String>,
    location: Option<String>,
    external_id: Option<String>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbEvent, DatabaseError> {
    info!("[update_event] 更新事件: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db);
    let event = UpdateEvent {
        id,
        title,
        description,
        start_time,
        end_time,
        all_day,
        calendar_id,
        color,
        reminder,
        repeat_rule,
        location,
        external_id,
    };
    let updated = repo.update(&event)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::to_string(&updated).unwrap_or_default();
    if let Err(e) = tracker.track_change(user_id, "event", updated.id, "update", &payload) {
        log::warn!("[update_event] 记录变更日志失败: {}", e);
    }

    Ok(updated)
}

/// 删除本地事件
#[tauri::command]
pub fn delete_event(
    id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<bool, DatabaseError> {
    info!("[delete_event] 删除事件: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db);
    let result = repo.delete(id)?;

    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::json!({"id": id}).to_string();
    if let Err(e) = tracker.track_change(user_id, "event", id, "delete", &payload) {
        log::warn!("[delete_event] 记录变更日志失败: {}", e);
    }

    Ok(result)
}

// ============================================================
// 带同步语义的事件命令
// ============================================================

/// 带同步语义的事件创建
///
/// 内部完成 calendar type 路由：
/// - exchange/caldav：只读检查 → 调外部 API → 写本地 + externalId
/// - local：直接写本地
/// - online：写本地 + 记录 sync_log
#[tauri::command]
pub async fn create_event_with_sync(
    title: String,
    description: Option<String>,
    start_time: i64,
    end_time: i64,
    all_day: bool,
    calendar_id: i64,
    color: Option<String>,
    reminder: Option<i32>,
    repeat_rule: Option<String>,
    location: Option<String>,
    external_id: Option<String>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbEvent, String> {
    info!("[create_event_with_sync] 创建事件（带同步）: calendar_id={}", calendar_id);

    // 步骤1：获取锁 → 查询 calendar type + 关联 account → 释放锁
    let calendar_info = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let cal_repo = CalendarRepository::new(&db_conn);
        let calendar = cal_repo.get_by_id(calendar_id)
            .map_err(|e| format!("日历不存在: {}", e))?;

        let account_info = if calendar.type_ == "exchange" || calendar.type_ == "caldav" {
            if calendar.read_only {
                return Err("该日历为只读模式，不支持写入事件".to_string());
            }
            if let Some(acc_id) = calendar.account_id {
                let acc_repo = AccountRepository::new(&db_conn);
                let account = acc_repo.get_by_id(acc_id)
                    .map_err(|e| format!("查询关联账户失败: {}", e))?
                    .ok_or_else(|| "关联账户不存在".to_string())?;
                Some((account, calendar.type_.clone()))
            } else {
                return Err("外部日历缺少关联账户信息".to_string());
            }
        } else {
            None
        };

        (calendar.type_.clone(), account_info)
    };

    let (cal_type, account_info) = calendar_info;

    // 查询日历远端 external_id（Exchange FolderId 或默认日历 ID）
    let calendar_remote_id = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        conn.query_row(
            "SELECT external_id FROM calendars WHERE id = ?1",
            rusqlite::params![calendar_id],
            |row| row.get::<_, Option<String>>(0),
        ).ok().flatten()
    };

    // 步骤2：exchange/caldav → 调外部 API（无锁）
    let mut resolved_external_id = external_id.clone();
    if let Some((account, acc_type)) = &account_info {
        let user_id = {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let uid = get_current_user_id(&*db_conn.get_connection())
                .ok_or_else(|| "无法获取当前用户 ID".to_string())?;
            uid
        };

        let salt = base64::engine::general_purpose::STANDARD
            .decode(&account.key_salt.clone().unwrap_or_default())
            .map_err(|e| format!("盐值解码失败: {}", e))?;
        if salt.len() < 16 {
            return Err(format!("盐值长度不足: {} < 16", salt.len()));
        }
        let password = crypto::decrypt_password(&account.encrypted_password, user_id, &salt)
            .map_err(|e| format!("密码解密失败: {}", e))?;

        let account_type_lower = acc_type.to_lowercase();
        match account_type_lower.as_str() {
            "caldav" => {
                // 需要获取 calendar_url：查询 calendars 表的 account_id 关联的日历 URL
                let calendar_url = {
                    let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
                    let conn = db_conn.get_connection();
                    conn.query_row(
                        "SELECT calendar_url FROM external_calendar_urls WHERE calendar_id = ?1",
                        rusqlite::params![calendar_id],
                        |row| row.get::<_, String>(0),
                    ).unwrap_or_default()
                };

                let client = caldav::CalDavClient::new(
                    account.server_url.clone(),
                    account.username.clone(),
                    password,
                );
                let caldav_uid = uuid::Uuid::new_v4().to_string();
                let event_info = caldav::EventInfo {
                    id: caldav_uid,
                    title: title.clone(),
                    description: description.clone(),
                    start_time: start_time / 1000,
                    end_time: end_time / 1000,
                    all_day,
                    location: location.clone(),
                };
                let event_url = client.create_event(&calendar_url, &event_info).await?;
                resolved_external_id = Some(event_url);
            }
            "exchange" => {
                let client = ews::EwsClient::from_server_or_email(
                    &account.server_url,
                    &account.username,
                    &password,
                ).await?;
                let folder_id = resolve_exchange_folder_id(calendar_remote_id.as_deref());
                let event_info = ews::EventInfo {
                    id: String::new(),
                    title: title.clone(),
                    description: description.clone(),
                    start_time: start_time / 1000, // 毫秒转秒
                    end_time: end_time / 1000,
                    all_day,
                    location: location.clone(),
                };
                let item_id = client.create_event(&folder_id, &event_info).await?;
                info!("[create_event_with_sync] Exchange 事件创建成功: {}", item_id);
                resolved_external_id = Some(item_id);
            }
            _ => return Err(format!("不支持的账号类型: {}", acc_type)),
        }
    }

    // 步骤3：获取锁 → 写本地 DB → 释放锁
    let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
    let repo = EventRepository::new(&db_conn);
    let event = CreateEvent {
        title,
        description,
        start_time,
        end_time,
        all_day,
        calendar_id,
        color,
        reminder,
        repeat_rule,
        location,
        external_id: resolved_external_id,
        user_id: None,
        timezone: None,
    };
    let created = repo.create(&event)
        .map_err(|e| format!("创建事件失败: {}", e))?;

    // online 类型记录 sync_log
    if cal_type == "online" {
        let user_id = get_current_user_id(&*db_conn.get_connection());
        let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db_conn);
        let payload = serde_json::to_string(&created).unwrap_or_default();
        if let Err(e) = tracker.track_change(user_id, "event", created.id, "create", &payload) {
            warn!("[create_event_with_sync] 记录变更日志失败: {}", e);
        }
    }

    Ok(created)
}

/// 带同步语义的事件更新
#[tauri::command]
pub async fn update_event_with_sync(
    id: i64,
    title: String,
    description: Option<String>,
    start_time: i64,
    end_time: i64,
    all_day: bool,
    calendar_id: i64,
    color: Option<String>,
    reminder: Option<i32>,
    repeat_rule: Option<String>,
    location: Option<String>,
    external_id: Option<String>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbEvent, String> {
    info!("[update_event_with_sync] 更新事件（带同步）: id={}", id);

    // 步骤1：获取锁 → 查询 event 的 calendar type + external_id → 释放锁
    let calendar_info = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let event_repo = EventRepository::new(&db_conn);
        let existing_event = event_repo.get_by_id(id)
            .map_err(|e| format!("事件不存在: {}", e))?;

        let cal_repo = CalendarRepository::new(&db_conn);
        let calendar = cal_repo.get_by_id(calendar_id)
            .map_err(|e| format!("日历不存在: {}", e))?;

        let account_info = if calendar.type_ == "exchange" || calendar.type_ == "caldav" {
            if calendar.read_only {
                return Err("该日历为只读模式，不支持更新事件".to_string());
            }
            if let Some(acc_id) = calendar.account_id {
                let acc_repo = AccountRepository::new(&db_conn);
                let account = acc_repo.get_by_id(acc_id)
                    .map_err(|e| format!("查询关联账户失败: {}", e))?
                    .ok_or_else(|| "关联账户不存在".to_string())?;
                Some(account)
            } else {
                return Err("外部日历缺少关联账户信息".to_string());
            }
        } else {
            None
        };

        (calendar.type_.clone(), account_info, existing_event.external_id.clone())
    };

    let (cal_type, account_info, existing_external_id) = calendar_info;

    // 步骤2：exchange/caldav → 调外部 API（无锁）
    let mut resolved_external_id = external_id.clone();
    if let Some(account) = &account_info {
        let user_id = {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let uid = get_current_user_id(&*db_conn.get_connection())
                .ok_or_else(|| "无法获取当前用户 ID".to_string())?;
            uid
        };

        let salt = base64::engine::general_purpose::STANDARD
            .decode(&account.key_salt.clone().unwrap_or_default())
            .map_err(|e| format!("盐值解码失败: {}", e))?;
        if salt.len() < 16 {
            return Err(format!("盐值长度不足: {} < 16", salt.len()));
        }
        let password = crypto::decrypt_password(&account.encrypted_password, user_id, &salt)
            .map_err(|e| format!("密码解密失败: {}", e))?;

        let cal_type_lower = cal_type.to_lowercase();
        match cal_type_lower.as_str() {
            "caldav" => {
                let client = caldav::CalDavClient::new(
                    account.server_url.clone(),
                    account.username.clone(),
                    password,
                );
                let ext_id = existing_external_id.as_deref().unwrap_or("");
                let event_info = caldav::EventInfo {
                    id: ext_id.to_string(),
                    title: title.clone(),
                    description: description.clone(),
                    start_time: start_time / 1000,
                    end_time: end_time / 1000,
                    all_day,
                    location: location.clone(),
                };
                client.update_event(ext_id, &event_info).await?;
                resolved_external_id = Some(ext_id.to_string());
            }
            "exchange" => {
                let ext_id = existing_external_id
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "Exchange 事件缺少远端 external_id，无法更新".to_string())?;
                let client = ews::EwsClient::from_server_or_email(
                    &account.server_url,
                    &account.username,
                    &password,
                ).await?;
                let event_info = ews::EventInfo {
                    id: ext_id.to_string(),
                    title: title.clone(),
                    description: description.clone(),
                    start_time: start_time / 1000,
                    end_time: end_time / 1000,
                    all_day,
                    location: location.clone(),
                };
                client.update_event(ext_id, &event_info).await?;
                resolved_external_id = Some(ext_id.to_string());
            }
            _ => return Err(format!("不支持的账号类型: {}", cal_type)),
        }
    }

    // 步骤3：获取锁 → 写本地 DB → 释放锁
    let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
    let repo = EventRepository::new(&db_conn);
    let event = UpdateEvent {
        id,
        title,
        description,
        start_time,
        end_time,
        all_day,
        calendar_id,
        color,
        reminder,
        repeat_rule,
        location,
        external_id: resolved_external_id,
    };
    let updated = repo.update(&event)
        .map_err(|e| format!("更新事件失败: {}", e))?;

    if cal_type == "online" {
        let user_id = get_current_user_id(&*db_conn.get_connection());
        let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db_conn);
        let payload = serde_json::to_string(&updated).unwrap_or_default();
        if let Err(e) = tracker.track_change(user_id, "event", updated.id, "update", &payload) {
            warn!("[update_event_with_sync] 记录变更日志失败: {}", e);
        }
    }

    Ok(updated)
}

/// 带同步语义的事件删除
#[tauri::command]
pub async fn delete_event_with_sync(
    id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), String> {
    info!("[delete_event_with_sync] 删除事件（带同步）: id={}", id);

    // 步骤1：获取锁 → 查询 calendar type + external_id → 释放锁
    let calendar_info = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let event_repo = EventRepository::new(&db_conn);
        let existing_event = event_repo.get_by_id(id)
            .map_err(|e| format!("事件不存在: {}", e))?;

        let cal_repo = CalendarRepository::new(&db_conn);
        let calendar = cal_repo.get_by_id(existing_event.calendar_id)
            .map_err(|e| format!("日历不存在: {}", e))?;

        let account_info = if calendar.type_ == "exchange" || calendar.type_ == "caldav" {
            if calendar.read_only {
                return Err("该日历为只读模式，不支持删除事件".to_string());
            }
            if let Some(acc_id) = calendar.account_id {
                let acc_repo = AccountRepository::new(&db_conn);
                let account = acc_repo.get_by_id(acc_id)
                    .map_err(|e| format!("查询关联账户失败: {}", e))?
                    .ok_or_else(|| "关联账户不存在".to_string())?;
                Some(account)
            } else {
                return Err("外部日历缺少关联账户信息".to_string());
            }
        } else {
            None
        };

        (calendar.type_.clone(), account_info, existing_event.external_id.clone())
    };

    let (cal_type, account_info, existing_external_id) = calendar_info;

    // 步骤2：exchange/caldav → 调外部 API（无锁）
    if let Some(account) = &account_info {
        let user_id = {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let uid = get_current_user_id(&*db_conn.get_connection())
                .ok_or_else(|| "无法获取当前用户 ID".to_string())?;
            uid
        };

        let salt = base64::engine::general_purpose::STANDARD
            .decode(&account.key_salt.clone().unwrap_or_default())
            .map_err(|e| format!("盐值解码失败: {}", e))?;
        if salt.len() < 16 {
            return Err(format!("盐值长度不足: {} < 16", salt.len()));
        }
        let password = crypto::decrypt_password(&account.encrypted_password, user_id, &salt)
            .map_err(|e| format!("密码解密失败: {}", e))?;

        let cal_type_lower = cal_type.to_lowercase();
        match cal_type_lower.as_str() {
            "caldav" => {
                let client = caldav::CalDavClient::new(
                    account.server_url.clone(),
                    account.username.clone(),
                    password,
                );
                let ext_id = existing_external_id.as_deref().unwrap_or("");
                client.delete_event(ext_id).await?;
            }
            "exchange" => {
                if let Some(ext_id) = existing_external_id.as_deref().filter(|s| !s.is_empty()) {
                    let client = ews::EwsClient::from_server_or_email(
                        &account.server_url,
                        &account.username,
                        &password,
                    ).await?;
                    client.delete_event(ext_id).await?;
                } else {
                    warn!("[delete_event_with_sync] Exchange 事件缺少 external_id，仅删除本地记录");
                }
            }
            _ => return Err(format!("不支持的账号类型: {}", cal_type)),
        }
    }

    // 步骤3：获取锁 → 删本地 DB → 释放锁
    let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
    let repo = EventRepository::new(&db_conn);
    repo.delete(id)
        .map_err(|e| format!("删除事件失败: {}", e))?;

    if cal_type == "online" {
        let user_id = get_current_user_id(&*db_conn.get_connection());
        let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db_conn);
        let payload = serde_json::json!({"id": id}).to_string();
        if let Err(e) = tracker.track_change(user_id, "event", id, "delete", &payload) {
            warn!("[delete_event_with_sync] 记录变更日志失败: {}", e);
        }
    }

    Ok(())
}

/// 按日历 ID 和时间范围批量软删除事件
#[tauri::command]
pub fn delete_events_by_calendar_and_time_range(
    calendar_id: i64,
    start_time: i64,
    end_time: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<usize, DatabaseError> {
    info!(
        "[delete_events_by_calendar_and_time_range] calendar_id={}, start_time={}, end_time={}",
        calendar_id, start_time, end_time
    );
    let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db_conn);
    let count = repo.delete_by_calendar_and_time_range(calendar_id, start_time, end_time)?;
    info!("[delete_events_by_calendar_and_time_range] 已软删除 {} 条事件", count);
    Ok(count)
}

/// 按时间范围和日历 ID 获取事件
#[tauri::command]
pub fn get_events_by_time_range_and_calendars(
    start_time: i64,
    end_time: i64,
    calendar_ids: Vec<i64>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbEvent>, DatabaseError> {
    info!(
        "[get_events_by_time_range_and_calendars] start_time={}, end_time={}, calendar_count={}",
        start_time, end_time, calendar_ids.len()
    );
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let uid = get_current_user_id(&*db_conn.get_connection()).unwrap_or(0);
        uid
    };
    let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db_conn);
    repo.get_by_time_range_and_calendars(start_time, end_time, &calendar_ids, user_id)
}

/// 获取事件数量
#[tauri::command]
pub fn get_event_count(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<i64, DatabaseError> {
    info!("[get_event_count] 获取事件数量");
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let uid = get_current_user_id(&*db_conn.get_connection()).unwrap_or(0);
        uid
    };
    let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db_conn);
    repo.get_count(user_id)
}

/// 获取即将到来的事件
#[tauri::command]
pub fn get_upcoming_events(
    limit: i64,
    calendar_ids: Vec<i64>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbEvent>, DatabaseError> {
    info!("[get_upcoming_events] limit={}, calendar_count={}", limit, calendar_ids.len());
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let uid = get_current_user_id(&*db_conn.get_connection()).unwrap_or(0);
        uid
    };
    let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db_conn);
    repo.get_upcoming(limit, user_id, &calendar_ids)
}

/// 搜索事件
#[tauri::command]
pub fn search_events(
    query: String,
    limit: i64,
    calendar_ids: Vec<i64>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbEvent>, DatabaseError> {
    info!("[search_events] query={}, limit={}, calendar_count={}", query, limit, calendar_ids.len());
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let uid = get_current_user_id(&*db_conn.get_connection()).unwrap_or(0);
        uid
    };
    let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = EventRepository::new(&db_conn);
    repo.search(&query, limit, user_id, &calendar_ids)
}

// ============================================================
// 待办事项命令
// ============================================================

/// 获取所有待办事项
#[tauri::command]
pub fn get_todos(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbTodo>, DatabaseError> {
    info!("[get_todos] 获取所有待办事项");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = TodoRepository::new(&db);
    repo.get_all()
}

/// 根据日历 ID 获取待办事项
#[tauri::command]
pub fn get_todos_by_calendar(
    calendar_id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbTodo>, DatabaseError> {
    info!("[get_todos_by_calendar] 获取日历 {} 的待办事项", calendar_id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = TodoRepository::new(&db);
    repo.get_by_calendar_id(calendar_id)
}

/// 创建待办事项
#[tauri::command]
pub fn create_todo(
    title: String,
    description: Option<String>,
    due_date: Option<i64>,
    completed: Option<bool>,
    priority: Option<String>,
    calendar_id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbTodo, DatabaseError> {
    info!("[create_todo] 创建待办: {}", title);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = TodoRepository::new(&db);
    let input = CreateTodoInput {
        title,
        description,
        due_date,
        completed,
        priority,
        calendar_id,
        external_id: None,
        user_id: None,
        timezone: None,
    };
    let created = repo.create(&input)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::to_string(&created).unwrap_or_default();
    if let Err(e) = tracker.track_change(user_id, "todo", created.id, "create", &payload) {
        log::warn!("[create_todo] 记录变更日志失败: {}", e);
    }

    Ok(created)
}

/// 更新待办事项
#[tauri::command]
pub fn update_todo(
    id: i64,
    title: Option<String>,
    description: Option<String>,
    due_date: Option<i64>,
    completed: Option<bool>,
    priority: Option<String>,
    calendar_id: Option<i64>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbTodo, DatabaseError> {
    info!("[update_todo] 更新待办: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = TodoRepository::new(&db);
    let input = UpdateTodoInput {
        id,
        title,
        description,
        due_date,
        completed,
        priority,
        calendar_id,
        external_id: None,
    };
    let updated = repo.update(&input)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::to_string(&updated).unwrap_or_default();
    if let Err(e) = tracker.track_change(user_id, "todo", updated.id, "update", &payload) {
        log::warn!("[update_todo] 记录变更日志失败: {}", e);
    }

    Ok(updated)
}

/// 删除待办事项
#[tauri::command]
pub fn delete_todo(
    id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<bool, DatabaseError> {
    info!("[delete_todo] 删除待办: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = TodoRepository::new(&db);
    let result = repo.delete(id)?;

    // 记录变更到 sync_log
    let user_id = get_current_user_id(&*db.get_connection());
    let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db);
    let payload = serde_json::json!({"id": id}).to_string();
    if let Err(e) = tracker.track_change(user_id, "todo", id, "delete", &payload) {
        log::warn!("[delete_todo] 记录变更日志失败: {}", e);
    }

    Ok(result)
}

// ============================================================
// 账号命令
// ============================================================

/// 获取所有账号（数据库版本）
#[tauri::command]
pub fn get_all_db_accounts(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DbAccount>, DatabaseError> {
    info!("[get_all_db_accounts] 获取所有账号");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = AccountRepository::new(&db);
    repo.get_all()
}

/// 根据 ID 获取账号
#[tauri::command]
pub fn get_account_by_id(
    id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Option<DbAccount>, DatabaseError> {
    info!("[get_account_by_id] 获取账号: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = AccountRepository::new(&db);
    repo.get_by_id(id)
}

/// 创建账号
#[tauri::command]
pub fn create_account(
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    display_name: Option<String>,
    enabled: Option<bool>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbAccount, DatabaseError> {
    info!("[create_account] 创建账号: {} ({})", username, account_type);
    if key_salt.is_empty() {
        warn!("[create_account] key_salt 为空，加密密码将无法解密");
    }
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = AccountRepository::new(&db);
    let params = CreateAccountParams {
        type_: account_type,
        server_url,
        username,
        encrypted_password,
        key_salt: if key_salt.is_empty() { None } else { Some(key_salt) },
        display_name,
        enabled: enabled.unwrap_or(true),
    };
    repo.create(params)
}

/// 更新账号
#[tauri::command]
pub fn update_account(
    id: i64,
    account_type: String,
    server_url: String,
    username: String,
    encrypted_password: String,
    key_salt: String,
    display_name: Option<String>,
    enabled: bool,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbAccount, DatabaseError> {
    info!("[update_account] 更新账号: id={}", id);
    if key_salt.is_empty() {
        warn!("[update_account] key_salt 为空，加密密码将无法解密");
    }
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = AccountRepository::new(&db);
    let params = UpdateAccountParams {
        id,
        type_: account_type,
        server_url,
        username,
        encrypted_password,
        key_salt: if key_salt.is_empty() { None } else { Some(key_salt) },
        display_name,
        enabled,
    };
    repo.update(params)
}

/// 删除账号（数据库版本）
#[tauri::command]
pub fn delete_db_account(
    id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<usize, DatabaseError> {
    info!("[delete_db_account] 删除账号: id={}", id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = AccountRepository::new(&db);
    repo.delete(id)
}

// ============================================================
// 同步状态命令
// ============================================================

/// 获取同步状态
#[tauri::command]
pub fn get_sync_state(
    account_id: i64,
    calendar_id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Option<SyncState>, DatabaseError> {
    info!("[get_sync_state] 获取同步状态: account={}, calendar={}", account_id, calendar_id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    SyncStateRepository::get(&conn, account_id, calendar_id).map_err(|e| e.into())
}

/// 插入或更新同步状态
#[tauri::command]
pub fn upsert_sync_state(
    account_id: i64,
    calendar_id: i64,
    sync_token: Option<String>,
    last_sync_at: Option<i64>,
    sync_window_start: Option<i64>,
    sync_window_end: Option<i64>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), DatabaseError> {
    info!("[upsert_sync_state] 更新同步状态: account={}, calendar={}", account_id, calendar_id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let new_state = NewSyncState {
        account_id,
        calendar_id,
        sync_token,
        last_sync_at,
        sync_window_start,
        sync_window_end,
    };
    let conn = db.get_connection();
    SyncStateRepository::upsert(&conn, &new_state).map_err(|e| e.into())
}

/// 删除同步状态
#[tauri::command]
pub fn delete_sync_state(
    account_id: i64,
    calendar_id: i64,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<usize, DatabaseError> {
    info!("[delete_sync_state] 删除同步状态: account={}, calendar={}", account_id, calendar_id);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    SyncStateRepository::delete(&conn, account_id, calendar_id).map_err(|e| e.into())
}

// ============================================================
// 远程认证命令
// ============================================================

/// 检查是否已登录（Token 是否存在且未过期）
///
/// 启动时调用，从 SQLite 加载加密 Token 注入到 HTTP 客户端内存，
/// 然后调用 get_profile 验证 token 是否有效。
/// 认证成功后会将刷新后的 Token 回写到 SQLite，
/// 确保下次启动时仍能恢复登录状态。
#[tauri::command]
pub async fn auth_check_status(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<bool, String> {
    info!("[auth_check_status] 检查认证状态");
    let token_store = crate::auth::token::TokenStore::new();

    // 检查本地数据库中是否有当前用户
    let user_id: Option<i64> = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        conn.query_row(
            "SELECT user_id FROM local_users WHERE is_current = 1 LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok()
    };

    if let Some(uid) = user_id {
        // 从 SQLite 加载加密 Token，解密后注入到 HTTP 客户端
        let tokens = {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let conn = db_conn.get_connection();
            match token_store.load_tokens(&conn, uid) {
                Ok(Some(t)) => t,
                Ok(None) => {
                    info!("[auth_check_status] 数据库中无 Token (user_id={})", uid);
                    return Ok(false);
                }
                Err(e) => {
                    error!("[auth_check_status] 加载 Token 失败: {}", e);
                    return Err(format!("TOKEN_LOAD_ERROR:{}", e));
                }
            }
        };

        // 计算 expires_in（可能已过期，HttpClient 会自动刷新）
        let now = chrono::Utc::now().timestamp_millis();
        let expires_in = ((tokens.expires_at - now) / 1000).max(0);

        // 通过 downcast 注入 token 到 HTTP 客户端
        if let Some(proxy) = api_client
            .as_ref()
            .as_any()
            .downcast_ref::<crate::api::ProxyApiClient>()
        {
            proxy
                .set_inner_token(
                    tokens.access_token.clone(),
                    tokens.refresh_token.clone(),
                    expires_in,
                )
                .await;
            info!("[auth_check_status] 已通过 ProxyApiClient 恢复 Token");
        } else if let Some(real_client) = api_client
            .as_ref()
            .as_any()
            .downcast_ref::<crate::api::RealApiClient>()
        {
            real_client
                .set_auth_token(
                    tokens.access_token.clone(),
                    tokens.refresh_token.clone(),
                    expires_in,
                )
                .await;
            info!("[auth_check_status] 已通过 RealApiClient 恢复 Token");
        } else {
            info!("[auth_check_status] 无法 downcast API 客户端，跳过 Token 恢复");
        }

        // 尝试调用 get_profile 验证 Token 是否有效
        match api_client.get_profile().await {
            Ok(_profile) => {
                info!("[auth_check_status] 认证有效 (user_id={})", uid);

                // 认证成功后，将可能已刷新的 Token 回写到 SQLite
                if let Some(proxy) = api_client
                    .as_ref()
                    .as_any()
                    .downcast_ref::<crate::api::ProxyApiClient>()
                {
                    if let Some(current_token) = proxy.get_inner_token().await {
                        let new_token_info = crate::auth::token::TokenInfo {
                            access_token: current_token.access_token,
                            refresh_token: current_token.refresh_token,
                            expires_at: current_token.expires_at,
                            user_id: uid,
                        };
                        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
                        let conn = db_conn.get_connection();
                        if let Err(e) = token_store.save_tokens(&conn, &new_token_info) {
                            warn!("[auth_check_status] 回写 Token 到数据库失败: {}", e);
                        } else {
                            info!("[auth_check_status] 已将刷新后的 Token 回写到数据库");
                        }
                    }
                } else if let Some(real_client) = api_client
                    .as_ref()
                    .as_any()
                    .downcast_ref::<crate::api::RealApiClient>()
                {
                    if let Some(current_token) = real_client.get_auth_token().await {
                        let new_token_info = crate::auth::token::TokenInfo {
                            access_token: current_token.access_token,
                            refresh_token: current_token.refresh_token,
                            expires_at: current_token.expires_at,
                            user_id: uid,
                        };
                        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
                        let conn = db_conn.get_connection();
                        if let Err(e) = token_store.save_tokens(&conn, &new_token_info) {
                            warn!("[auth_check_status] 回写 Token 到数据库失败: {}", e);
                        } else {
                            info!("[auth_check_status] 已将刷新后的 Token 回写到数据库");
                        }
                    }
                }

                Ok(true)
            }
            Err(e) => {
                info!("[auth_check_status] 认证无效: {}", e);
                Ok(false)
            }
        }
    } else {
        info!("[auth_check_status] 本地无登录用户");
        Ok(false)
    }
}

/// 邮箱密码登录
#[tauri::command]
pub async fn auth_login(
    email: String,
    password: String,
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<serde_json::Value, String> {
    info!("[auth_login] 邮箱密码登录: {}", email);
    let token_store = crate::auth::token::TokenStore::new();
    let request = crate::api::LoginRequest { email, password };
    let response = api_client
        .login(request)
        .await
        .map_err(|e| format!("登录失败: {}", e))?;

    // 保存 Token 到 SQLite 加密存储（应用重启时用于恢复登录状态）
    {
        let token_info = crate::auth::token::TokenInfo {
            access_token: response.access_token.clone(),
            refresh_token: response.refresh_token.clone(),
            expires_at: chrono::Utc::now().timestamp_millis() + response.expires_in * 1000,
            user_id: response.user_id,
        };
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        if let Err(e) = token_store.save_tokens(&conn, &token_info) {
            error!("[auth_login] 保存 Token 到数据库失败: {}", e);
        } else {
            info!("[auth_login] 已保存 Token 到数据库 (user_id={})", response.user_id);
        }
    }

    // 获取用户资料并保存到本地数据库
    match api_client.get_profile().await {
        Ok(profile) => {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let now = chrono::Utc::now().timestamp();
            // 先将其他用户的 is_current 设为 0
            let _ = db_conn.execute(|conn| {
                conn.execute("UPDATE local_users SET is_current = 0 WHERE is_current = 1", [])
            });
            // 插入或替换当前用户
            let _ = db_conn.execute(|conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO local_users (user_id, email, display_name, is_current, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![profile.id, profile.email, profile.display_name, 1, now, now],
                )
            });
        }
        Err(e) => {
            error!("[auth_login] 获取用户资料失败: {}, 清除已设置的 Token", e);
            // 清除已设置的 Token，避免 isAuthenticated=true 但 user=null 的不一致状态
            if let Some(proxy) = api_client
                .as_ref()
                .as_any()
                .downcast_ref::<crate::api::ProxyApiClient>()
            {
                proxy.clear_inner_token().await;
            } else if let Some(real_client) = api_client
                .as_ref()
                .as_any()
                .downcast_ref::<crate::api::RealApiClient>()
            {
                real_client.clear_auth_token().await;
            }
            return Err(format!("登录成功但获取用户信息失败: {}", e));
        }
    }

    serde_json::to_value(&response).map_err(|e| format!("序列化失败: {}", e))
}

/// 邮箱密码注册
#[tauri::command]
pub async fn auth_register(
    email: String,
    password: String,
    display_name: String,
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<serde_json::Value, String> {
    info!("[auth_register] 邮箱注册: {}", email);
    let token_store = crate::auth::token::TokenStore::new();
    let request = crate::api::RegisterRequest {
        email,
        password,
        display_name,
    };
    let response = api_client
        .register(request)
        .await
        .map_err(|e| format!("注册失败: {}", e))?;

    // 保存 Token 到 SQLite 加密存储（应用重启时用于恢复登录状态）
    {
        let token_info = crate::auth::token::TokenInfo {
            access_token: response.access_token.clone(),
            refresh_token: response.refresh_token.clone(),
            expires_at: chrono::Utc::now().timestamp_millis() + response.expires_in * 1000,
            user_id: response.user_id,
        };
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        if let Err(e) = token_store.save_tokens(&conn, &token_info) {
            error!("[auth_register] 保存 Token 到数据库失败: {}", e);
        } else {
            info!("[auth_register] 已保存 Token 到数据库 (user_id={})", response.user_id);
        }
    }

    // 获取用户资料并保存到本地数据库
    match api_client.get_profile().await {
        Ok(profile) => {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let now = chrono::Utc::now().timestamp();
            let _ = db_conn.execute(|conn| {
                conn.execute("UPDATE local_users SET is_current = 0 WHERE is_current = 1", [])
            });
            let _ = db_conn.execute(|conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO local_users (user_id, email, display_name, is_current, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![profile.id, profile.email, profile.display_name, 1, now, now],
                )
            });
        }
        Err(e) => {
            error!("[auth_register] 获取用户资料失败: {}, 清除已设置的 Token", e);
            // 清除已设置的 Token，避免不一致状态
            if let Some(proxy) = api_client
                .as_ref()
                .as_any()
                .downcast_ref::<crate::api::ProxyApiClient>()
            {
                proxy.clear_inner_token().await;
            } else if let Some(real_client) = api_client
                .as_ref()
                .as_any()
                .downcast_ref::<crate::api::RealApiClient>()
            {
                real_client.clear_auth_token().await;
            }
            return Err(format!("注册成功但获取用户信息失败: {}", e));
        }
    }

    serde_json::to_value(&response).map_err(|e| format!("序列化失败: {}", e))
}

/// 桌面端 Appwrite 原生 OAuth 登录（GitHub）
///
/// 单次调用完成：本地临时 HTTP 监听 → 打开 Appwrite 原生 OAuth2 Token 授权页
/// → 接收回调 tokenId/secret → 换取业务 Token 并落盘 → 返回认证结果。
#[tauri::command]
pub async fn auth_oauth_start(
    provider: Option<String>,
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<serde_json::Value, String> {
    let provider = provider.unwrap_or_else(|| "github".to_string());
    info!("[auth_oauth_start] 启动桌面端 Appwrite OAuth 登录, provider: {}", provider);
    let api_arc = api_client.inner().clone();
    let response = crate::auth::desktop_oauth::login_with_appwrite_oauth(&provider, &api_arc).await?;
    crate::auth::desktop_oauth::persist_oauth_login(&response, &api_arc, db.inner()).await
}

/// 取消正在进行的桌面端 OAuth 登录
#[tauri::command]
pub fn auth_oauth_cancel() -> serde_json::Value {
    info!("[auth_oauth_cancel] 用户请求取消 OAuth 登录");
    let cancelled = crate::auth::desktop_oauth::cancel_pending_oauth();
    serde_json::json!({ "success": cancelled })
}
/// 退出登录
#[tauri::command]
pub async fn auth_logout(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), String> {
    info!("[auth_logout] 退出登录");
    let token_store = crate::auth::token::TokenStore::new();

    // 先取消可能正在进行的 OAuth 登录轮询
    crate::auth::desktop_oauth::cancel_pending_oauth();

    // 从本地数据库读取当前用户 ID 与加密 Token（用于通知服务端吊销 refresh token）
    let (user_id, stored_tokens): (Option<i64>, Option<crate::auth::token::TokenInfo>) = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        let uid: Option<i64> = conn.query_row(
            "SELECT user_id FROM local_users WHERE is_current = 1 LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok();
        let tokens = uid.and_then(|id| token_store.load_tokens(&conn, id).ok().flatten());
        (uid, tokens)
    };

    // 尽力通知后端吊销 Refresh Token（离线或 token 过期时忽略失败，本地登出照常完成）
    if let Some(tokens) = &stored_tokens {
        let base_url = if let Some(proxy) = api_client
            .as_ref()
            .as_any()
            .downcast_ref::<crate::api::ProxyApiClient>()
        {
            proxy.get_base_url()
        } else if let Some(real_client) = api_client
            .as_ref()
            .as_any()
            .downcast_ref::<crate::api::RealApiClient>()
        {
            real_client.base_url().to_string()
        } else {
            String::new()
        };
        if !base_url.is_empty() {
            let _ = reqwest::Client::new()
                .post(format!("{}/auth/logout", base_url.trim_end_matches('/')))
                .json(&serde_json::json!({ "refresh_token": tokens.refresh_token }))
                .send()
                .await;
        }
    }

    // 清除数据库中的加密 Token
    if let Some(uid) = user_id {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        if let Err(e) = token_store.delete_tokens(&conn, uid) {
            info!("[auth_logout] 删除 Token 失败 (可忽略): {}", e);
        } else {
            info!("[auth_logout] 已删除 Token (user_id={})", uid);
        }
    }

    // 清除 API 客户端 Token
    // 优先检查 ProxyApiClient（运行时切换模式），fallback 到 RealApiClient（直接模式）
    if let Some(proxy) = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::ProxyApiClient>()
    {
        proxy.clear_inner_token().await;
    } else if let Some(real_client) = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::RealApiClient>()
    {
        real_client.clear_auth_token().await;
    }

    // 清除本地数据库中的用户信息
    let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
    let _ = db_conn.execute(|conn| {
        conn.execute("UPDATE local_users SET is_current = 0 WHERE is_current = 1", [])
    });

    info!("[auth_logout] 退出登录成功");
    Ok(())
}

/// 获取用户资料
#[tauri::command]
pub async fn auth_get_profile(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
) -> Result<serde_json::Value, String> {
    info!("[auth_get_profile] 获取用户资料");
    
    let profile = api_client
        .get_profile()
        .await
        .map_err(|e| {
            error!("[auth_get_profile] 获取用户资料失败: {}", e);
            format!("获取用户资料失败: {}", e)
        })?;
    serde_json::to_value(&profile).map_err(|e| format!("序列化失败: {}", e))
}

/// 刷新 Token
#[tauri::command]
pub async fn auth_refresh_token(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<bool, String> {
    info!("[auth_refresh_token] 刷新 Token");

    // 取出当前 refresh_token（优先内存，其次 SQLite）
    let mem_token = if let Some(proxy) = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::ProxyApiClient>()
    {
        proxy.get_inner_token().await
    } else if let Some(real_client) = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::RealApiClient>()
    {
        real_client.get_auth_token().await
    } else {
        None
    };

    let refresh_token_str = match mem_token {
        Some(ref t) if !t.refresh_token.is_empty() => t.refresh_token.clone(),
        _ => {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let conn = db_conn.get_connection();
            let uid: Option<i64> = get_current_user_id(&conn);
            match uid {
                Some(uid) => crate::auth::token::TokenStore::new()
                    .load_tokens(&conn, uid)
                    .ok()
                    .flatten()
                    .map(|t| t.refresh_token)
                    .unwrap_or_default(),
                None => String::new(),
            }
        }
    };

    if refresh_token_str.is_empty() {
        warn!("[auth_refresh_token] 无可用 refresh_token");
        return Ok(false);
    }

    // 走带锁刷新路径，刷新成功后由持久化回调自动写回 SQLite
    match api_client.refresh_token(&refresh_token_str).await {
        Ok(resp) => {
            info!("[auth_refresh_token] Token 刷新成功");
            // 兜底回写一次内存中的最新 Token（持久化回调已正常执行时此处为幂等写）
            let latest = if let Some(proxy) = api_client
                .as_ref()
                .as_any()
                .downcast_ref::<crate::api::ProxyApiClient>()
            {
                proxy.get_inner_token().await
            } else if let Some(real_client) = api_client
                .as_ref()
                .as_any()
                .downcast_ref::<crate::api::RealApiClient>()
            {
                real_client.get_auth_token().await
            } else {
                None
            };
            if let Some(t) = latest {
                let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
                let conn = db_conn.get_connection();
                let uid = get_current_user_id(&conn).unwrap_or(resp.user_id);
                let _ = crate::auth::token::TokenStore::new().save_tokens(
                    &conn,
                    &crate::auth::token::TokenInfo {
                        access_token: t.access_token,
                        refresh_token: t.refresh_token,
                        expires_at: t.expires_at,
                        user_id: uid,
                    },
                );
            }
            Ok(true)
        }
        Err(e) => {
            error!("[auth_refresh_token] Token 已失效: {}", e);
            Ok(false)
        }
    }
}

/// 获取 RSA 公钥
#[tauri::command]
pub async fn auth_get_public_key(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
) -> Result<serde_json::Value, String> {
    info!("[auth_get_public_key] 获取 RSA 公钥");
    // 获取 API 接口地址
    let base_url = if let Some(proxy) = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::ProxyApiClient>()
    {
        proxy.get_base_url()
    } else if let Some(real_client) = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::RealApiClient>()
    {
        real_client.base_url().to_string()
    } else {
        return Err("无法获取 API 接口地址".to_string());
    };

    let response = reqwest::get(&format!("{}/auth/public-key", base_url))
        .await
        .map_err(|e| format!("获取公钥失败: {}", e))?;
    let json: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("解析公钥响应失败: {}", e))?;
    Ok(json)
}

// ============================================================
// 云同步命令
// ============================================================

/// 启动同步
///
/// 执行完整的同步流程：
/// 1. 从 sync_log 获取未同步的本地变更
/// 2. 构建上传请求并调用 API（上传本地变更 + 拉取远端变更）
/// 3. 将远端变更应用到本地 SQLite（使用事务）
/// 4. 标记已同步的本地变更
/// 5. 更新同步时间和 sync_token
#[tauri::command]
pub async fn cloud_sync_trigger(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<serde_json::Value, String> {
    info!("[cloud_sync_trigger] 触发同步");

    // 获取当前用户 ID
    let user_id: i64 = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        conn.query_row(
            "SELECT user_id FROM local_users WHERE is_current = 1 LIMIT 1",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "未找到当前登录用户，请先登录".to_string())?
    };
    info!("[cloud_sync_trigger] 当前用户: {}", user_id);

    // 获取最后同步时间
    let last_sync_at: Option<i64> = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'last_cloud_sync_at' LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|v| v.parse().ok())
    };

    // 步骤 1：从 sync_log 获取未同步的本地变更（同步块，不跨 await）
    let (local_changes, upload_request) = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let executor = crate::sync_engine::sync::SyncExecutor::new(&db_conn, (*api_client).clone());

        // 获取未同步变更
        let local_changes = match executor.get_unsynced_changes(user_id) {
            Ok(changes) => changes,
            Err(e) => {
                log::error!("获取未同步变更失败: {}", e);
                return Ok(serde_json::json!({
                    "success": false,
                    "errors": [format!("获取未同步变更失败: {}", e)],
                }));
            }
        };

        log::info!("[cloud_sync_trigger] 本地未同步变更数量: {}", local_changes.len());

        // 构建上传请求
        let upload_request = executor.build_upload_request(local_changes.as_slice(), last_sync_at);

        // 收集本地变更 ID（用于后续标记已同步）
        let local_ids: Vec<i64> = local_changes.iter().map(|c| c.id).collect();

        (local_ids, upload_request)
    };
    // db_conn 在此释放

    // 步骤 2：调用 API 上传变更并拉取远端变更（async，不持有锁）
    let download_response = match api_client.sync_upload(upload_request).await {
        Ok(response) => response,
        Err(e) => {
            log::error!("[cloud_sync_trigger] 上传变更失败: {}", e);
            return Ok(serde_json::json!({
                "success": false,
                "errors": [format!("上传变更失败: {}", e)],
            }));
        }
    };

    let downloaded_count = download_response.server_changes.calendars.created.len()
        + download_response.server_changes.calendars.updated.len()
        + download_response.server_changes.calendars.deleted.len()
        + download_response.server_changes.events.created.len()
        + download_response.server_changes.events.updated.len()
        + download_response.server_changes.events.deleted.len()
        + download_response.server_changes.todos.created.len()
        + download_response.server_changes.todos.updated.len()
        + download_response.server_changes.todos.deleted.len();

    log::info!(
        "[cloud_sync_trigger] 上传成功，远端返回 {} 条变更，服务端时间: {}",
        downloaded_count,
        download_response.server_time
    );

    // 步骤 3：应用远端变更到本地 + 步骤 4：仅在全部成功时标记已同步（同步块）
    let (apply_conflicts, upload_errors) = {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let executor = crate::sync_engine::sync::SyncExecutor::new(&db_conn, (*api_client).clone());

        // 应用远端变更
        let apply_result = executor.apply_server_changes(user_id, &download_response.server_changes);
        let upload_errors: Vec<String> = download_response
            .failed
            .iter()
            .map(|f| {
                format!(
                    "部分条目上传失败: type={:?}, id={:?}, client_id={:?}, reason={}",
                    f.r#type,
                    f.id,
                    f.client_id,
                    f.reason.as_deref().unwrap_or("未知原因")
                )
            })
            .collect();

        if apply_result.is_ok() && upload_errors.is_empty() {
            // 只有全部上传成功且远端变更落库成功，才标记已同步并清理
            if !local_changes.is_empty() {
                if let Err(e) = executor.mark_synced_batch(&local_changes) {
                    log::error!("[cloud_sync_trigger] 标记已同步失败: {}", e);
                }
            }
            if let Err(e) = executor.cleanup_synced(user_id) {
                log::warn!("[cloud_sync_trigger] 清理已同步日志失败: {}", e);
            }
        } else {
            log::warn!(
                "[cloud_sync_trigger] 存在 {} 条上传失败或落库失败，保留本地 sync_log 不推进同步时间",
                upload_errors.len()
            );
        }

        (apply_result, upload_errors)
    };

    // 全部成功时才推进 last_cloud_sync_at 与 sync_token
    let sync_succeeded = apply_conflicts.is_ok() && upload_errors.is_empty();
    if sync_succeeded {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let _ = db_conn.execute(|conn| {
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('last_cloud_sync_at', ?1)",
                [download_response.server_time.to_string()],
            )
        });

        if !download_response.sync_token.is_empty() {
            let _ = db_conn.execute(|conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO settings (key, value) VALUES ('cloud_sync_token', ?1)",
                    [download_response.sync_token.clone()],
                )
            });
        }
    }

    // 组装结果
    if sync_succeeded {
        let conflicts = apply_conflicts.unwrap_or(0);
        log::info!(
            "[cloud_sync_trigger] 同步完成: 上传={}, 下载={}, 冲突={}, 服务端时间={}",
            local_changes.len(),
            downloaded_count,
            conflicts,
            download_response.server_time
        );
        Ok(serde_json::json!({
            "success": true,
            "uploaded": local_changes.len(),
            "downloaded": downloaded_count,
            "conflicts": conflicts,
            "serverTime": download_response.server_time,
            "errors": Vec::<String>::new(),
        }))
    } else {
        let mut errors = upload_errors;
        if let Err(e) = apply_conflicts {
            log::error!("[cloud_sync_trigger] 应用远端变更失败: {}", e);
            errors.push(format!("应用远端变更失败: {}", e));
        }
        Ok(serde_json::json!({
            "success": false,
            "uploaded": 0,
            "downloaded": downloaded_count,
            "errors": errors,
        }))
    }
}

/// 获取同步状态
///
/// 从 sync_log 表获取真实的待同步变更数量
#[tauri::command]
pub async fn cloud_sync_get_status(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<serde_json::Value, String> {
    info!("[cloud_sync_get_status] 获取同步状态");

    let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
    let conn = db_conn.get_connection();

    let last_sync_at: Option<i64> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'last_cloud_sync_at' LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|v| v.parse().ok());

    // 获取当前用户 ID（用于查询该用户的待同步变更数）
    let user_id: Option<i64> = conn
        .query_row(
            "SELECT user_id FROM local_users WHERE is_current = 1 LIMIT 1",
            [],
            |row| row.get(0),
        )
        .ok();

    // 从 sync_log 获取待同步变更数量
    let pending_changes: i64 = if let Some(uid) = user_id {
        let tracker = crate::sync_engine::tracker::ChangeTracker::new(&db_conn);
        tracker
            .get_unsynced_by_user(uid)
            .map(|entries| entries.len() as i64)
            .unwrap_or(0)
    } else {
        0
    };

    Ok(serde_json::json!({
        "status": "idle",
        "lastSyncAt": last_sync_at,
        "pendingChanges": pending_changes
    }))
}

// ============================================================
// API 配置命令
// ============================================================

/// 获取当前 API 配置
#[tauri::command]
pub async fn get_api_config(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
) -> Result<serde_json::Value, String> {
    info!("[get_api_config] 获取 API 配置");

    let proxy = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::ProxyApiClient>()
        .ok_or("API 客户端不支持运行时配置查询")?;

    let config = proxy.get_config();
    serde_json::to_value(config).map_err(|e| format!("序列化失败: {}", e))
}

/// 切换 API 配置
///
/// 切换时会：
/// 1. 清除旧客户端的认证 Token
/// 2. 清除本地登录状态
/// 3. 创建新客户端并替换
/// 4. 持久化新配置到数据库
#[tauri::command]
pub async fn switch_api_config(
    api_url: String,
    platform_url: String,
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<serde_json::Value, String> {
    info!("[switch_api_config] 切换 API 配置: api_url={}, platform_url={}", api_url, platform_url);

    // 获取代理客户端
    let proxy = api_client
        .as_ref()
        .as_any()
        .downcast_ref::<crate::api::ProxyApiClient>()
        .ok_or("API 客户端不支持运行时切换")?;

    // 构建新配置（自动规范化末尾斜杠并迁移已下线的旧生产地址）
    let new_config = crate::api::ApiConfig {
        api_url: crate::api::config::normalize_api_url(&api_url),
        platform_url: crate::api::config::normalize_platform_url(&platform_url),
        github_client_id: crate::api::ApiConfig::from_env().github_client_id,
    };

    // 切换客户端（内部会清理旧 Token）
    proxy.switch(new_config.clone()).await;

    // 清除本地登录状态并持久化新配置
    {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let _ = db_conn.execute(|conn| {
            conn.execute("UPDATE local_users SET is_current = 0 WHERE is_current = 1", [])
        });
        // 持久化新配置到数据库
        let conn = db_conn.get_connection();
        let _ = new_config.save_to_db(&conn);
    }

    info!("[switch_api_config] API 配置切换完成: api_url={}", api_url);

    serde_json::to_value(serde_json::json!({
        "success": true,
        "apiUrl": new_config.api_url,
        "platformUrl": new_config.platform_url,
    }))
    .map_err(|e| format!("序列化失败: {}", e))
}

// ============================================================
// 日志级别命令
// ============================================================

/// 获取当前日志级别
#[tauri::command]
pub fn get_log_level() -> Result<String, String> {
    let level = crate::log_buffer::get_log_level();
    Ok(format!("{:?}", level).to_lowercase())
}

/// 设置日志级别
///
/// 支持的级别: error, warn, info, debug, trace
#[tauri::command]
pub fn set_log_level(level: String) -> Result<String, String> {
    let level_filter = match level.to_lowercase().as_str() {
        "error" => log::LevelFilter::Error,
        "warn" => log::LevelFilter::Warn,
        "info" => log::LevelFilter::Info,
        "debug" => log::LevelFilter::Debug,
        "trace" => log::LevelFilter::Trace,
        "off" => log::LevelFilter::Off,
        _ => return Err(format!("无效的日志级别: {}，支持: error/warn/info/debug/trace/off", level)),
    };
    crate::log_buffer::set_log_level(level_filter);
    info!("[set_log_level] 日志级别已切换为: {:?}", level_filter);
    Ok(format!("{:?}", level_filter).to_lowercase())
}

// ==================== 时钟点击 Hook 相关命令 ====================

#[cfg(target_os = "windows")]
use crate::clock_hook::ClockHookManager;

/// 启用时钟点击检测（异步执行，不阻塞 Tauri 主线程；返回结构化状态）
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn enable_clock_hook(
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<ClockHookManager>>,
) -> Result<crate::clock_hook::ClockHookStatus, String> {
    let _ = app;
    let mut manager = state.lock().map_err(|e| e.to_string())?;
    manager.enable(app.clone())
}

/// 禁用时钟点击检测（立即恢复系统原生日历，无需重启）
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn disable_clock_hook(
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<ClockHookManager>>,
) -> Result<(), String> {
    {
        let mut manager = state.lock().map_err(|e| e.to_string())?;
        manager.disable()?;
    }
    crate::clock_hook::popup_controller::hide_popup_immediate(&app);
    Ok(())
}

/// 统一主开关命令：开启替换系统时钟日历，关闭立即还原（异步、无重启）
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn set_clock_hook_enabled(
    enabled: bool,
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<ClockHookManager>>,
) -> Result<crate::clock_hook::ClockHookStatus, String> {
    let status = {
        let mut manager = state.lock().map_err(|e| e.to_string())?;
        if enabled {
            manager.enable(app.clone())?;
        } else {
            manager.disable()?;
        }
        manager.get_status()
    };
    if !enabled {
        crate::clock_hook::popup_controller::hide_popup_immediate(&app);
        let _ = app.emit(
            "clock-hook-detection-changed",
            serde_json::json!({ "method": "", "clockCount": 0, "available": false }),
        );
    }
    Ok(status)
}

/// 设置是否阻止系统日历弹窗（替换开启时强制拦截，此接口仅作兼容保留）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn set_clock_hook_block_popup(
    block: bool,
    state: State<'_, Mutex<ClockHookManager>>,
) -> Result<(), String> {
    let manager = state.lock().map_err(|e| e.to_string())?;
    manager.set_block_system_popup(block);
    Ok(())
}

/// 获取时钟点击检测方式名称字符串（空表示未启用/未定位）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn get_clock_hook_status(
    state: State<'_, Mutex<ClockHookManager>>,
) -> String {
    let manager = state.lock().unwrap_or_else(|e| e.into_inner());
    let method = manager.get_detection_method();
    if method.is_empty() {
        "未启用".to_string()
    } else {
        method
    }
}

/// 获取时钟替换结构化状态（enabled / available / method / clockCount）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn get_clock_hook_status_info(
    state: State<'_, Mutex<ClockHookManager>>,
) -> crate::clock_hook::ClockHookStatus {
    let manager = state.lock().unwrap_or_else(|e| e.into_inner());
    manager.get_status()
}

/// 检查当前是否已定位到可拦截的系统时钟精确区域
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn is_clock_hook_available(
    state: State<'_, Mutex<ClockHookManager>>,
) -> bool {
    let manager = state.lock().unwrap_or_else(|e| e.into_inner());
    manager.is_available()
}

/// 同步前端当前弹出窗口逻辑尺寸档位（供 Rust 物理像素定位换算）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn sync_popup_logical_size(width: i32, height: i32) {
    crate::clock_hook::popup_controller::set_logical_size(width, height);
}

/// 查询当前是否允许因失焦自动隐藏小面板（手动切换保护期内返回 false）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn should_hide_popup_on_blur() -> bool {
    crate::clock_hook::popup_controller::should_hide_on_blur()
}

/// 通过 Rust 状态机直接切换小面板（用于托盘右键菜单等入口，无时钟点击时定位到光标所在屏幕时钟附近）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn toggle_calendar_popup_native(app: tauri::AppHandle) {
    crate::clock_hook::popup_controller::toggle_near_cursor_monitor(&app);
}

/// 失焦自动隐藏请求（同步命令在主线程串行执行，与点击时钟显隐同队列，作为唯一写入者消除双写竞态）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn request_blur_hide_popup(app: tauri::AppHandle) -> bool {
    crate::clock_hook::popup_controller::request_blur_hide_on_main_thread(&app)
}

/// 弹出窗口区域结构（保留兼容字段）
#[cfg(target_os = "windows")]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PopupRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// 设置弹出窗口区域跟踪（兼容保留的空实现：新版钩子直接通过 Win32 WindowFromPoint 实时判断自家小面板，消除 UAF 风险）
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn set_popup_window_rect(_rect: Option<PopupRect>) -> Result<(), String> {
    Ok(())
}

// 非 Windows 平台的 stub 函数

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn enable_clock_hook() -> Result<String, String> {
    Err("此功能仅在 Windows 平台可用".to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn disable_clock_hook() -> Result<(), String> {
    Err("此功能仅在 Windows 平台可用".to_string())
}

#[cfg(not(target_os = "windows"))]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockHookStatusStub {
    pub enabled: bool,
    pub available: bool,
    pub method: String,
    pub clock_count: usize,
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub async fn set_clock_hook_enabled(enabled: bool) -> Result<ClockHookStatusStub, String> {
    let _ = enabled;
    Err("此功能仅在 Windows 平台可用".to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn set_clock_hook_block_popup(block: bool) -> Result<(), String> {
    let _ = block;
    Err("此功能仅在 Windows 平台可用".to_string())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn get_clock_hook_status() -> String {
    "不支持".to_string()
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn get_clock_hook_status_info() -> ClockHookStatusStub {
    ClockHookStatusStub { enabled: false, available: false, method: String::new(), clock_count: 0 }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn is_clock_hook_available() -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn sync_popup_logical_size(width: i32, height: i32) {
    let _ = (width, height);
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn should_hide_popup_on_blur() -> bool {
    true
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn toggle_calendar_popup_native() {}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn request_blur_hide_popup() -> bool {
    false
}

/// 弹出窗口区域结构（非 Windows 平台占位）
#[cfg(not(target_os = "windows"))]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PopupRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn set_popup_window_rect(rect: Option<PopupRect>) -> Result<(), String> {
    let _ = rect;
    Err("此功能仅在 Windows 平台可用".to_string())
}

// ============================================================
// 应用设置命令
// ============================================================

/// 获取应用设置
#[tauri::command]
pub fn get_setting(
    key: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Option<String>, DatabaseError> {
    info!("[get_setting] 获取设置: key={}", key);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = SettingsRepository::new(&conn);
    repo.get(&key)
}

/// 设置应用设置
#[tauri::command]
pub fn set_setting(
    key: String,
    value: String,
    description: Option<String>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), DatabaseError> {
    info!("[set_setting] 设置: key={}, value={}", key, value);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = SettingsRepository::new(&conn);
    repo.set(&key, &value, description.as_deref())
}

/// 按前缀获取所有设置
#[tauri::command]
pub fn get_all_settings(
    prefix: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<(String, String)>, DatabaseError> {
    info!("[get_all_settings] 获取前缀为 {} 的所有设置", prefix);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = SettingsRepository::new(&conn);
    repo.get_by_prefix(&prefix)
}

/// 获取完整设置条目（含描述和时间戳）
#[tauri::command]
pub fn get_setting_entry(
    key: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Option<SettingEntry>, DatabaseError> {
    info!("[get_setting_entry] 获取设置条目: key={}", key);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = SettingsRepository::new(&conn);
    repo.get_entry(&key)
}

/// 按前缀获取所有设置条目（含描述和时间戳）
#[tauri::command]
pub fn get_all_setting_entries(
    prefix: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<SettingEntry>, DatabaseError> {
    info!("[get_all_setting_entries] 获取前缀为 {} 的所有设置条目", prefix);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = SettingsRepository::new(&conn);
    repo.get_entries_by_prefix(&prefix)
}

// ============================================================
// 用户节假日命令
// ============================================================

/// 添加用户节假日
#[tauri::command]
pub fn add_user_holiday(
    date: String,
    name: String,
    category: String,
    source: Option<String>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), DatabaseError> {
    info!("[add_user_holiday] 添加节假日: date={}, name={}, category={}", date, name, category);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = UserHolidaysRepository::new(&conn);
    repo.add(&date, &name, &category, source.as_deref())
}

/// 删除用户节假日
#[tauri::command]
pub fn remove_user_holiday(
    date: String,
    category: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<bool, DatabaseError> {
    info!("[remove_user_holiday] 删除节假日: date={}, category={}", date, category);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = UserHolidaysRepository::new(&conn);
    repo.remove(&date, &category)
}

/// 获取所有用户节假日
#[tauri::command]
pub fn get_all_user_holidays(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<UserHoliday>, DatabaseError> {
    info!("[get_all_user_holidays] 获取所有用户节假日");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = UserHolidaysRepository::new(&conn);
    repo.get_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_get_app_info() {
        let info = get_app_info();
        assert_eq!(info.name, "小河日历");
        assert_eq!(info.version, "0.1.1");
    }

    #[test]
    fn test_app_info_serialization() {
        let info = AppInfo {
            name: "测试应用".to_string(),
            version: "1.0.0".to_string(),
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("测试应用"));
        assert!(json.contains("1.0.0"));
    }

    #[test]
    fn test_app_state_default() {
        let state = AppState::default();
        assert!(!state.always_on_top);
        assert!(!state.auto_hide);
    }

    #[test]
    fn test_account_info_serialization() {
        let account = AccountInfo {
            id: "test-123".to_string(),
            account_type: AccountType::Exchange,
            server_url: "https://mail.example.com/EWS/Exchange.asmx".to_string(),
            username: "user@example.com".to_string(),
            encrypted_password: "encrypted_password_123".to_string(),
            key_salt: "dGVzdHNhbHQ=".to_string(),
            display_name: "测试用户".to_string(),
            enabled: true,
            last_sync: Some(1700000000),
        };

        let json = serde_json::to_string(&account).unwrap();
        assert!(json.contains("test-123"));
        assert!(json.contains("Exchange"));
        assert!(json.contains("测试用户"));
    }

    #[test]
    fn test_calendar_info_serialization() {
        let calendar = CalendarInfo {
            id: "cal-456".to_string(),
            name: "工作日历".to_string(),
            color: Some("#FF5733".to_string()),
            account_id: "account-123".to_string(),
            enabled: true,
            url: Some("https://caldav.example.com/calendars/user/work/".to_string()),
            read_only: false,
        };

        let json = serde_json::to_string(&calendar).unwrap();
        assert!(json.contains("cal-456"));
        assert!(json.contains("工作日历"));
        assert!(json.contains("#FF5733"));
    }

    #[test]
    fn test_account_type_equality() {
        assert_eq!(AccountType::Exchange, AccountType::Exchange);
        assert_eq!(AccountType::CalDav, AccountType::CalDav);
        assert_ne!(AccountType::Exchange, AccountType::CalDav);
    }

    #[test]
    fn test_resolve_exchange_folder_id() {
        assert_eq!(resolve_exchange_folder_id(None), "calendar");
        assert_eq!(resolve_exchange_folder_id(Some("")), "calendar");
        assert_eq!(resolve_exchange_folder_id(Some("  AQMkADNk  ")), "AQMkADNk");
    }
}

// ============================================================
// 网络代理命令
// ============================================================

/// 代理配置信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyConfig {
    /// 代理模式：none(不走代理) | system(系统代理) | custom(自定义代理)
    pub proxy_mode: String,
    /// 自定义代理主机地址
    pub proxy_host: String,
    /// 自定义代理端口
    pub proxy_port: u16,
    /// 代理认证用户名
    pub proxy_username: String,
    /// 代理认证密码
    pub proxy_password: String,
}

/// 获取代理配置
#[tauri::command]
pub fn get_proxy_config(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ProxyConfig, DatabaseError> {
    info!("[get_proxy_config] 获取代理配置");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    let repo = SettingsRepository::new(&conn);
    
    let proxy_mode = repo.get("app.proxyMode").ok().flatten()
        .and_then(|v| serde_json::from_str::<String>(&v).ok())
        .unwrap_or_else(|| "none".to_string());
    let proxy_host = repo.get("app.proxyHost").ok().flatten()
        .and_then(|v| serde_json::from_str::<String>(&v).ok())
        .unwrap_or_default();
    let proxy_port = repo.get("app.proxyPort").ok().flatten()
        .and_then(|v| serde_json::from_str::<u16>(&v).ok())
        .unwrap_or(0);
    let proxy_username = repo.get("app.proxyUsername").ok().flatten()
        .and_then(|v| serde_json::from_str::<String>(&v).ok())
        .unwrap_or_default();
    let proxy_password = repo.get("app.proxyPassword").ok().flatten()
        .and_then(|v| serde_json::from_str::<String>(&v).ok())
        .unwrap_or_default();
    
    Ok(ProxyConfig {
        proxy_mode,
        proxy_host,
        proxy_port,
        proxy_username,
        proxy_password,
    })
}

/// 应用代理配置到 reqwest 客户端
/// 返回配置好的 reqwest::Client，供 CalDAV、sync 等模块后续使用
pub fn create_proxied_client(
    db: &Mutex<DatabaseConnection>,
) -> Result<reqwest::Client, String> {
    let db_lock = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
    let conn = db_lock.get_connection();
    let repo = SettingsRepository::new(&conn);
    
    let proxy_mode = repo.get("app.proxyMode").ok().flatten()
        .and_then(|v| serde_json::from_str::<String>(&v).ok())
        .unwrap_or_else(|| "none".to_string());
    
    let mut client_builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30));
    
    match proxy_mode.as_str() {
        "system" => {
            // 使用系统代理（reqwest 默认从环境变量 HTTP_PROXY/HTTPS_PROXY 读取）
            // 无需额外配置，保持默认行为即可
            info!("[create_proxied_client] 使用系统代理");
        }
        "custom" => {
            let proxy_host = repo.get("app.proxyHost").ok().flatten()
                .and_then(|v| serde_json::from_str::<String>(&v).ok())
                .unwrap_or_default();
            let proxy_port = repo.get("app.proxyPort").ok().flatten()
                .and_then(|v| serde_json::from_str::<u16>(&v).ok())
                .unwrap_or(0);
            let proxy_username = repo.get("app.proxyUsername").ok().flatten()
                .and_then(|v| serde_json::from_str::<String>(&v).ok())
                .unwrap_or_default();
            let proxy_password = repo.get("app.proxyPassword").ok().flatten()
                .and_then(|v| serde_json::from_str::<String>(&v).ok())
                .unwrap_or_default();
            
            if !proxy_host.is_empty() && proxy_port > 0 {
                let proxy_url = if !proxy_username.is_empty() {
                    format!("http://{}:{}@{}:{}", proxy_username, proxy_password, proxy_host, proxy_port)
                } else {
                    format!("http://{}:{}", proxy_host, proxy_port)
                };
                match reqwest::Proxy::all(&proxy_url) {
                    Ok(proxy) => {
                        client_builder = client_builder.proxy(proxy);
                        info!("[create_proxied_client] 使用自定义代理: {}:{}", proxy_host, proxy_port);
                    }
                    Err(e) => {
                        error!("[create_proxied_client] 代理配置无效: {}", e);
                        return Err(format!("代理配置无效: {}", e));
                    }
                }
            } else {
                error!("[create_proxied_client] 自定义代理配置不完整");
                return Err("自定义代理配置不完整，请填写代理地址和端口".to_string());
            }
        }
        _ => {
            // none - 不使用代理，显式禁用系统代理（阻止读取环境变量）
            client_builder = client_builder.no_proxy();
            info!("[create_proxied_client] 不使用代理");
        }
    }
    
    client_builder.build().map_err(|e| format!("创建HTTP客户端失败: {}", e))
}

/// 代理连接测试结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyTestResult {
    /// 是否成功
    pub success: bool,
    /// 结果描述
    pub message: String,
    /// 响应耗时（毫秒）
    pub elapsed_ms: u64,
}

/// 测试代理连接
/// 使用当前代理配置对指定地址发起 HTTP 请求，验证代理是否可用
#[tauri::command]
pub async fn test_proxy_connection(
    test_url: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<ProxyTestResult, String> {
    info!("[test_proxy_connection] 开始测试代理连接, 目标地址: {}", test_url);

    // 校验 URL 格式
    if test_url.is_empty() || !test_url.starts_with("http") {
        return Err("测试地址格式无效，请以 http:// 或 https:// 开头".to_string());
    }
    
    // 先获取当前代理模式
    let proxy_mode = {
        let db_lock = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_lock.get_connection();
        let repo = SettingsRepository::new(&conn);
        repo.get("app.proxyMode").ok().flatten()
            .and_then(|v| serde_json::from_str::<String>(&v).ok())
            .unwrap_or_else(|| "none".to_string())
    };
    
    // 创建带代理配置的 HTTP 客户端
    let client = create_proxied_client(&db)?;
    
    let start = std::time::Instant::now();
    
    match client.get(&test_url).send().await {
        Ok(response) => {
            let elapsed_ms = start.elapsed().as_millis() as u64;
            if response.status().is_success() {
                info!("[test_proxy_connection] 测试成功, 耗时: {}ms, 状态码: {}", elapsed_ms, response.status());
                Ok(ProxyTestResult {
                    success: true,
                    message: format!("连接成功（{}模式，耗时 {}ms，状态码 {}）", proxy_mode, elapsed_ms, response.status()),
                    elapsed_ms,
                })
            } else {
                let status = response.status();
                error!("[test_proxy_connection] 服务器返回错误: {}", status);
                Ok(ProxyTestResult {
                    success: false,
                    message: format!("服务器返回错误: {}（耗时 {}ms）", status, elapsed_ms),
                    elapsed_ms,
                })
            }
        }
        Err(e) => {
            let elapsed_ms = start.elapsed().as_millis() as u64;
            error!("[test_proxy_connection] 连接失败: {}", e);
            Ok(ProxyTestResult {
                success: false,
                message: format!("连接失败: {}（耗时 {}ms）", e, elapsed_ms),
                elapsed_ms,
            })
        }
    }
}

// ============================================================
// 调试命令
// ============================================================

/// 数据库表列信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugColumnInfo {
    pub name: String,
    #[serde(rename = "type")]
    pub type_: String,
    pub pk: bool,
    pub notnull: bool,
}

/// 数据库表结构信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DebugTableSchema {
    pub name: String,
    pub columns: Vec<DebugColumnInfo>,
}

/// 获取数据库所有表的结构
#[tauri::command]
pub fn debug_get_table_schema(
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<DebugTableSchema>, DatabaseError> {
    info!("[debug_get_table_schema] 获取数据库表结构");
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    
    // 获取所有表名
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .and_then(|mut stmt| {
            let rows = stmt.query_map([], |row| row.get(0))?;
            rows.collect::<Result<Vec<_>, _>>()
        })
        .map_err(|e| DatabaseError::QueryError { message: e.to_string() })?;
    
    let mut result = Vec::new();
    
    for table_name in tables {
        // 获取表的列信息
        let columns: Vec<DebugColumnInfo> = conn
            .prepare(&format!("PRAGMA table_info({})", table_name))
            .and_then(|mut stmt| {
                let rows = stmt.query_map([], |row| {
                    Ok(DebugColumnInfo {
                        name: row.get(1)?,
                        type_: row.get(2)?,
                        pk: row.get::<_, i32>(5)? == 1,
                        notnull: row.get::<_, i32>(3)? == 1,
                    })
                })?;
                rows.collect::<Result<Vec<_>, _>>()
            })
            .map_err(|e| DatabaseError::QueryError { message: e.to_string() })?;
        
        result.push(DebugTableSchema {
            name: table_name,
            columns,
        });
    }
    
    Ok(result)
}

/// 获取指定表的数据
#[tauri::command]
pub fn debug_get_table_data(
    table_name: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<Vec<serde_json::Value>, DatabaseError> {
    info!("[debug_get_table_data] 获取表数据: {}", table_name);
    
    // 安全检查：只允许查询特定表
    let allowed_tables = ["calendars", "events", "todos", "accounts", "sync_state", "app_settings", "user_holidays"];
    if !allowed_tables.contains(&table_name.as_str()) {
        return Err(DatabaseError::QueryError {
            message: format!("不允许查询表: {}", table_name),
        });
    }
    
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let conn = db.get_connection();
    
    // 查询表数据（限制最多 1000 条）
    let data: Vec<serde_json::Value> = conn
        .prepare(&format!("SELECT * FROM {} LIMIT 1000", table_name))
        .and_then(|mut stmt| {
            let column_names: Vec<String> = stmt
                .column_names()
                .into_iter()
                .map(|s| s.to_string())
                .collect();
            
            let rows = stmt.query_map([], |row| {
                let mut obj = serde_json::Map::new();
                for (i, name) in column_names.iter().enumerate() {
                    let value: rusqlite::types::Value = row.get(i)?;
                    let json_value = rusqlite_value_to_json(value);
                    obj.insert(name.clone(), json_value);
                }
                Ok(serde_json::Value::Object(obj))
            })?;
            rows.collect::<Result<Vec<_>, _>>()
        })
        .map_err(|e| DatabaseError::QueryError { message: e.to_string() })?;
    
    Ok(data)
}

/// 将 rusqlite::Value 转换为 serde_json::Value
fn rusqlite_value_to_json(value: rusqlite::types::Value) -> serde_json::Value {
    use rusqlite::types::Value;
    match value {
        Value::Null => serde_json::Value::Null,
        Value::Integer(i) => serde_json::Value::Number(i.into()),
        Value::Real(f) => {
            if let Some(n) = serde_json::Number::from_f64(f) {
                serde_json::Value::Number(n)
            } else {
                serde_json::Value::Null
            }
        }
        Value::Text(s) => serde_json::Value::String(s),
        Value::Blob(b) => serde_json::Value::String(format!("[BLOB: {} bytes]", b.len())),
    }
}

/// 打开开发者工具
#[tauri::command]
pub fn debug_open_devtools(window: tauri::WebviewWindow) -> Result<(), String> {
    info!("[debug_open_devtools] 打开开发者工具");
    
    #[cfg(debug_assertions)]
    {
        window.open_devtools();
        Ok(())
    }
    
    #[cfg(not(debug_assertions))]
    {
        let _ = window;
        Err("开发者工具仅在开发模式下可用".to_string())
    }
}

// ==================== 日志命令 ====================

/// 日志条目（用于前端显示）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub timestamp: String,
    pub level: String,
    pub target: String,
    pub message: String,
}

/// 获取后端日志
#[tauri::command]
pub fn debug_get_logs() -> Vec<LogEntry> {
    let logs = crate::log_buffer::get_logs();
    logs.into_iter().map(|l| LogEntry {
        timestamp: l.timestamp,
        level: l.level,
        target: l.target,
        message: l.message,
    }).collect()
}

/// 清空后端日志
#[tauri::command]
pub fn debug_clear_logs() {
    crate::log_buffer::clear_logs();
    info!("[debug_clear_logs] 日志已清空");
}

// ==================== 日历同步命令 ====================

/// 从服务端同步日历到本地
///
/// 调用 GET /calendars API 获取服务端日历列表，
/// 然后使用 INSERT OR IGNORE 策略同步到本地 SQLite。
///
/// # 返回
/// 成功返回 true，失败返回错误信息
#[tauri::command]
pub async fn sync_calendars_from_server(
    db: State<'_, Mutex<DatabaseConnection>>,
    api: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
) -> Result<bool, String> {
    info!("开始从服务端同步日历");

    // 1. 调用 API 获取服务端日历（在获取 DB 锁之前）
    let server_calendars = api.get_calendars().await
        .map_err(|e| {
            error!("获取服务端日历失败: {}", e);
            format!("获取服务端日历失败: {}", e)
        })?;

    info!("获取到 {} 个服务端日历", server_calendars.len());

    // 2. 获取 DB 锁并同步日历
    let db_conn = db.lock().map_err(|e| format!("获取数据库锁失败: {}", e))?;
    let calendar_repo = CalendarRepository::new(&db_conn);

    let mut synced_count = 0;
    for server_cal in server_calendars {
        let req = CreateCalendarRequest {
            name: server_cal.name.clone(),
            color: server_cal.color.clone(),
            type_: server_cal.r#type.clone(),
            account_id: server_cal.account_id,
            visible: server_cal.visible,
            sync_enabled: server_cal.sync_enabled,
            read_only: server_cal.read_only,
            user_id: server_cal.user_id,
            timezone: None,
        };

        // 使用 INSERT OR IGNORE 避免覆盖本地日历
        match calendar_repo.insert_with_id(server_cal.id, &req) {
            Ok(_) => {
                synced_count += 1;
                info!("同步日历成功: id={}, name={}", server_cal.id, server_cal.name);
            }
            Err(e) => {
                error!("同步日历失败: id={}, error={}", server_cal.id, e);
                // 继续同步其他日历，不中断
            }
        }
    }

    info!("日历同步完成: 共同步 {} 个日历", synced_count);
    Ok(true)
}

// ============================================================
// 日历账户身份切换命令
// ============================================================

/// 更新日历类型（登录/退出身份切换）
///
/// 将日历 type 从 'local' 切换为 'online'，或反向切换。
/// 同时更新 sync_enabled 和 updated_at 字段。
#[tauri::command]
pub fn update_calendar_type(
    id: i64,
    cal_type: String,
    sync_enabled: bool,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<DbCalendar, DatabaseError> {
    info!("[update_calendar_type] 更新日历类型: id={}, type={}, sync_enabled={}", id, cal_type, sync_enabled);
    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;
    let repo = CalendarRepository::new(&db);
    repo.update_calendar_type(id, &cal_type, sync_enabled)
}

/// 同步推送结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncPushResult {
    /// 推送的记录数
    pub pushed: usize,
    /// 成功推送的记录数
    pub succeeded: usize,
    /// 失败的记录数
    pub failed: usize,
    /// 错误信息列表
    pub errors: Vec<String>,
}

/// 记录待同步的本地变更
///
/// 将本地数据变更记录到 sync_log 表，用于后续增量同步。
#[tauri::command]
pub fn sync_record_pending(
    action: String,
    entity_type: String,
    entity_id: String,
    payload: String,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<(), DatabaseError> {
    info!(
        "[sync_record_pending] 记录变更: action={}, entity_type={}, entity_id={}",
        action, entity_type, entity_id
    );

    // 解析 entity_id 为 i64
    let entity_id: i64 = entity_id
        .parse()
        .map_err(|e| DatabaseError::QueryError {
            message: format!("entity_id 解析失败: {}", e),
        })?;

    let db = db.lock().map_err(|_| DatabaseError::ConnectionError {
        message: "数据库连接锁获取失败".to_string(),
    })?;

    // 获取当前用户 ID
    let user_id = get_current_user_id(&*db.get_connection());

    // 创建同步日志
    let repo = crate::db::repositories::sync_log::SyncLogRepository::new(&db);
    let params = crate::db::repositories::sync_log::CreateSyncLogParams {
        user_id,
        entity_type,
        entity_id,
        action,
        payload,
    };

    repo.create(&params)?;

    info!("[sync_record_pending] 变更记录成功");
    Ok(())
}

/// 推送待同步的本地变更到远端
///
/// 从 sync_log 表获取未同步的记录，调用远端 API 上传变更并拉取远端变更。
/// 复用 SyncExecutor 的核心同步逻辑，与 cloud_sync_trigger 一致。
#[tauri::command]
pub async fn sync_push_pending(
    api_client: State<'_, std::sync::Arc<dyn crate::api::CalendarApi>>,
    db: State<'_, Mutex<DatabaseConnection>>,
) -> Result<SyncPushResult, DatabaseError> {
    info!("[sync_push_pending] 开始推送待同步变更");

    // 获取当前用户 ID
    let user_id: Option<i64> = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let user_id = get_current_user_id(&*db_conn.get_connection());
        user_id
    };

    let Some(uid) = user_id else {
        info!("[sync_push_pending] 无当前登录用户，跳过推送");
        return Ok(SyncPushResult {
            pushed: 0,
            succeeded: 0,
            failed: 0,
            errors: vec!["无当前登录用户".to_string()],
        });
    };

    // 获取最后同步时间
    let last_sync_at: Option<i64> = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let conn = db_conn.get_connection();
        conn.query_row(
            "SELECT value FROM settings WHERE key = 'last_cloud_sync_at' LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|v| v.parse().ok())
    };

    // 步骤 1：从 sync_log 获取未同步的本地变更（同步块，不跨 await）
    let (local_ids, upload_request) = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let executor = crate::sync_engine::sync::SyncExecutor::new(&db_conn, (*api_client).clone());

        let local_changes = executor.get_unsynced_changes(uid)?;

        if local_changes.is_empty() {
            info!("[sync_push_pending] 无待同步变更");
            return Ok(SyncPushResult {
                pushed: 0,
                succeeded: 0,
                failed: 0,
                errors: vec![],
            });
        }

        info!("[sync_push_pending] 发现 {} 条待同步变更", local_changes.len());

        let upload_request = executor.build_upload_request(local_changes.as_slice(), last_sync_at);
        let local_ids: Vec<i64> = local_changes.iter().map(|c| c.id).collect();

        (local_ids, upload_request)
    };

    let pushed_count = local_ids.len();

    // 步骤 2：调用 API 上传变更并拉取远端变更（async，不持有锁）
    let download_response = match api_client.sync_upload(upload_request).await {
        Ok(response) => response,
        Err(e) => {
            log::error!("[sync_push_pending] 上传变更失败: {}", e);
            return Ok(SyncPushResult {
                pushed: pushed_count,
                succeeded: 0,
                failed: pushed_count,
                errors: vec![format!("上传变更失败: {}", e)],
            });
        }
    };

    // 步骤 3：应用远端变更 + 仅在全部成功时标记已同步（同步块）
    let (succeeded, errors) = {
        let db_conn = db.lock().map_err(|_| DatabaseError::ConnectionError {
            message: "数据库连接锁获取失败".to_string(),
        })?;
        let executor = crate::sync_engine::sync::SyncExecutor::new(&db_conn, (*api_client).clone());

        // 应用远端变更
        let apply_result = executor.apply_server_changes(uid, &download_response.server_changes);
        let mut errors: Vec<String> = download_response
            .failed
            .iter()
            .map(|f| {
                format!(
                    "部分条目上传失败: type={:?}, id={:?}, client_id={:?}, reason={}",
                    f.r#type,
                    f.id,
                    f.client_id,
                    f.reason.as_deref().unwrap_or("未知原因")
                )
            })
            .collect();
        if let Err(ref e) = apply_result {
            log::error!("[sync_push_pending] 应用远端变更失败: {}", e);
            errors.push(format!("应用远端变更失败: {}", e));
        }

        if apply_result.is_ok() && errors.is_empty() {
            // 全部成功才标记已同步、清理并推进同步时间
            let succeeded = executor.mark_synced_batch(&local_ids).unwrap_or(0);

            if let Err(e) = executor.cleanup_synced(uid) {
                log::warn!("[sync_push_pending] 清理已同步日志失败: {}", e);
            }

            let _ = db_conn.execute(|conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO settings (key, value) VALUES ('last_cloud_sync_at', ?1)",
                    [download_response.server_time.to_string()],
                )
            });

            if !download_response.sync_token.is_empty() {
                let _ = db_conn.execute(|conn| {
                    conn.execute(
                        "INSERT OR REPLACE INTO settings (key, value) VALUES ('cloud_sync_token', ?1)",
                        [download_response.sync_token.clone()],
                    )
                });
            }

            (succeeded, errors)
        } else {
            // 部分失败或落库失败：保留所有 pending 记录，下次幂等重试
            (0, errors)
        }
    };

    info!(
        "[sync_push_pending] 推送完成: 推送={}, 成功={}",
        pushed_count, succeeded
    );

    Ok(SyncPushResult {
        pushed: pushed_count,
        succeeded,
        failed: pushed_count - succeeded,
        errors,
    })
}

// ============================================================
// 外部日历同步命令
// ============================================================

/// 启动外部日历定时同步
///
/// 创建 SyncEngine 实例并启动 SyncTimer，
/// 定时同步所有外部日历（Exchange/CalDAV）。
/// 同步完成后通过 `external-sync-complete` 事件通知前端。
#[tauri::command]
pub async fn external_sync_start(
    interval_minutes: Option<u64>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let minutes = interval_minutes.unwrap_or(15);
    info!("[external_sync_start] 启动外部日历同步，间隔 {} 分钟", minutes);

    // 启动前先停止并取出旧 timer，避免覆盖 app.manage 导致旧定时器残留
    let old_timer: Option<crate::sync::SyncTimer> = {
        if let Some(timer_mutex) = app.try_state::<std::sync::Mutex<Option<crate::sync::SyncTimer>>>() {
            let mut guard = timer_mutex.lock().map_err(|e| format!("锁获取失败: {}", e))?;
            guard.take()
        } else {
            None
        }
    };
    if let Some(old) = old_timer {
        old.stop_timer().await;
    }

    let engine = crate::sync::SyncEngine::new(app.clone());
    let timer = crate::sync::SyncTimer::new(std::sync::Arc::new(engine));
    timer.start_timer(minutes).await;

    if let Some(timer_mutex) = app.try_state::<std::sync::Mutex<Option<crate::sync::SyncTimer>>>() {
        let mut guard = timer_mutex.lock().map_err(|e| format!("锁获取失败: {}", e))?;
        *guard = Some(timer);
    } else {
        let _ = app.manage(std::sync::Mutex::new(Some(timer)));
    }

    Ok(())
}

/// 手动触发一次外部日历同步
///
/// 立即触发同步所有外部日历账号。
/// 同步完成后通过 `external-sync-complete` 事件通知前端。
#[tauri::command]
pub async fn external_sync_trigger(
    app: tauri::AppHandle,
) -> Result<serde_json::Value, String> {
    info!("[external_sync_trigger] 手动触发外部日历同步");

    let engine = crate::sync::SyncEngine::new(app.clone());
    let results = engine.sync_all_accounts().await;

    let summary: Vec<serde_json::Value> = results.iter().map(|r| {
        serde_json::json!({
            "accountId": r.account_id,
            "success": r.success,
            "added": r.added,
            "updated": r.updated,
            "deleted": r.deleted,
            "errors": r.errors,
        })
    }).collect();

    Ok(serde_json::json!({ "results": summary }))
}

/// 停止外部日历定时同步
#[tauri::command]
pub async fn external_sync_stop(
    app: tauri::AppHandle,
) -> Result<(), String> {
    info!("[external_sync_stop] 停止外部日历同步");

    // 先取出 timer，再在锁外调用 stop_timer
    let timer: Option<crate::sync::SyncTimer> = {
        let timer_state = app.try_state::<std::sync::Mutex<Option<crate::sync::SyncTimer>>>();
        if let Some(timer_mutex) = timer_state {
            let mut guard = timer_mutex.lock().map_err(|e| format!("锁获取失败: {}", e))?;
            guard.take()
        } else {
            None
        }
    };

    if let Some(t) = timer {
        t.stop_timer().await;
    }

    Ok(())
}
