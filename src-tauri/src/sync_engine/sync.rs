// 同步执行器
// 负责上传本地变更、拉取远端变更、冲突解决

use std::sync::Arc;

use crate::api::{BatchChanges, CalendarApi, CalendarSyncItem, EntityChanges, EventSyncItem, SyncUploadRequest, TodoSyncItem};
use crate::db::connection::DatabaseConnection;
use crate::db::errors::DatabaseResult;
use crate::sync_engine::tracker::ChangeTracker;
use crate::db::repositories::sync_log::SyncLogEntry;

/// 同步结果
#[derive(Debug, Clone)]
pub struct SyncResult {
    /// 上传的变更数量
    pub uploaded: usize,
    /// 下载的变更数量
    pub downloaded: usize,
    /// 冲突数量
    pub conflicts: usize,
    /// 服务端时间戳（毫秒）
    pub server_time: i64,
    /// 同步令牌
    pub sync_token: String,
    /// 是否成功
    pub success: bool,
    /// 错误信息
    pub errors: Vec<String>,
}

impl SyncResult {
    /// 创建成功的同步结果
    pub fn ok(server_time: i64, sync_token: String) -> Self {
        Self {
            uploaded: 0,
            downloaded: 0,
            conflicts: 0,
            server_time,
            sync_token,
            success: true,
            errors: Vec::new(),
        }
    }

    /// 创建失败的同步结果
    pub fn err(message: String) -> Self {
        Self {
            uploaded: 0,
            downloaded: 0,
            conflicts: 0,
            server_time: 0,
            sync_token: String::new(),
            success: false,
            errors: vec![message],
        }
    }
}

// ================================================================
// JSON 值提取辅助函数
// 将 serde_json::Value 转换为 rusqlite 兼容的 Rust 原始类型
// ================================================================

/// 从 JSON 中提取 i64，不存在返回 None
fn json_i64(data: &serde_json::Value, key: &str) -> Option<i64> {
    data.get(key).and_then(|v| v.as_i64())
}

/// 从 JSON 中提取字符串，不存在返回 None
fn json_str<'a>(data: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    data.get(key).and_then(|v| v.as_str())
}

/// 从 JSON 中提取布尔值，不存在返回 None
fn json_bool(data: &serde_json::Value, key: &str) -> Option<bool> {
    data.get(key).and_then(|v| v.as_bool())
}

/// 将优先级统一转为服务端字符串（low/medium/high），兼容数字或字符串输入
fn normalize_priority_str(value: Option<&serde_json::Value>) -> String {
    match value {
        Some(serde_json::Value::String(s)) if ["low", "medium", "high"].contains(&s.as_str()) => s.clone(),
        Some(serde_json::Value::Number(n)) => match n.as_i64().unwrap_or(1) {
            0 => "low".to_string(),
            2 => "high".to_string(),
            _ => "medium".to_string(),
        },
        _ => "medium".to_string(),
    }
}

/// 根据远端 num_id / client_id 查找本地行主键 id（兼容本地自增 ID 与服务端 num_id 不一致）
fn find_local_id_by_remote(tx: &rusqlite::Transaction, table: &str, server_id: i64, client_id: Option<&str>) -> Option<i64> {
    let sid = server_id.to_string();
    let by_ext: Option<i64> = tx.query_row(
        &format!("SELECT id FROM {} WHERE external_id = ?1 AND deleted_at IS NULL LIMIT 1", table),
        rusqlite::params![sid],
        |row| row.get(0),
    ).ok();
    if by_ext.is_some() {
        return by_ext;
    }
    if let Some(cid) = client_id {
        if let Ok(n) = cid.parse::<i64>() {
            let by_cid: Option<i64> = tx.query_row(
                &format!("SELECT id FROM {} WHERE id = ?1 AND deleted_at IS NULL LIMIT 1", table),
                rusqlite::params![n],
                |row| row.get(0),
            ).ok();
            if by_cid.is_some() {
                return by_cid;
            }
        }
    }
    tx.query_row(
        &format!("SELECT id FROM {} WHERE id = ?1 AND deleted_at IS NULL LIMIT 1", table),
        rusqlite::params![server_id],
        |row| row.get(0),
    ).ok()
}

/// 查询本地记录的 external_id（远端服务端 num_id）
fn lookup_remote_num_id(db: &DatabaseConnection, table: &str, local_id: i64) -> Option<i64> {
    db.execute(|conn| {
        conn.query_row(
            &format!("SELECT external_id FROM {} WHERE id = ?1", table),
            rusqlite::params![local_id],
            |row| row.get::<_, Option<String>>(0),
        )
    })
    .ok()
    .flatten()
    .and_then(|s| s.parse::<i64>().ok())
}

/// 查询本地记录的 external_id 原始字符串（用于上传时透传远端标识）
fn lookup_external_id_str(db: &DatabaseConnection, table: &str, local_id: i64) -> Option<String> {
    db.execute(|conn| {
        conn.query_row(
            &format!("SELECT external_id FROM {} WHERE id = ?1", table),
            rusqlite::params![local_id],
            |row| row.get::<_, Option<String>>(0),
        )
    })
    .ok()
    .flatten()
    .filter(|s| !s.is_empty())
}

/// 将本地 calendar_id 映射为服务端日历 num_id（本地日历若已同步过则取其 external_id）
fn resolve_remote_calendar_id(db: &DatabaseConnection, local_cal_id: i64) -> i64 {
    lookup_remote_num_id(db, "calendars", local_cal_id).unwrap_or(local_cal_id)
}

/// 根据未同步变更列表构建批量上传内容（供 build_upload_request 与 batch_sync 共用）
fn build_batch_changes_from_entries(
    db: &DatabaseConnection,
    local_changes: &[SyncLogEntry],
) -> (BatchChanges, Vec<i64>) {
    let mut calendar_created: Vec<CalendarSyncItem> = vec![];
    let mut calendar_updated: Vec<CalendarSyncItem> = vec![];
    let mut calendar_deleted: Vec<i64> = vec![];
    let mut event_created: Vec<EventSyncItem> = vec![];
    let mut event_updated: Vec<EventSyncItem> = vec![];
    let mut event_deleted: Vec<i64> = vec![];
    let mut todo_created: Vec<TodoSyncItem> = vec![];
    let mut todo_updated: Vec<TodoSyncItem> = vec![];
    let mut todo_deleted: Vec<i64> = vec![];

    for entry in local_changes {
        let payload: serde_json::Value =
            serde_json::from_str(&entry.payload).unwrap_or(serde_json::Value::Null);

        match entry.entity_type.as_str() {
            "calendar" => {
                let local_id = if entry.entity_id > 0 { entry.entity_id } else { json_i64(&payload, "id").unwrap_or(0) };
                let remote_cal_id = lookup_remote_num_id(db, "calendars", local_id);
                let ext_id_str = lookup_external_id_str(db, "calendars", local_id)
                    .or_else(|| json_str(&payload, "external_id").map(|s| s.to_string()));
                let item = CalendarSyncItem {
                    id: remote_cal_id.unwrap_or(local_id),
                    name: json_str(&payload, "name").unwrap_or("").to_string(),
                    color: json_str(&payload, "color").unwrap_or("#000000").to_string(),
                    r#type: json_str(&payload, "type").unwrap_or("local").to_string(),
                    account_id: json_i64(&payload, "account_id"),
                    visible: json_bool(&payload, "visible").unwrap_or(true),
                    sync_enabled: json_bool(&payload, "sync_enabled").unwrap_or(false),
                    updated_at: entry.created_at,
                    client_id: Some(local_id.to_string()),
                    external_id: ext_id_str,
                };
                match entry.action.as_str() {
                    "create" => calendar_created.push(item),
                    "update" => calendar_updated.push(item),
                    "delete" => {
                        if let Some(rid) = remote_cal_id {
                            calendar_deleted.push(rid);
                        }
                    }
                    _ => {}
                }
            }
            "event" => {
                let local_id = if entry.entity_id > 0 { entry.entity_id } else { json_i64(&payload, "id").unwrap_or(0) };
                let remote_id = lookup_remote_num_id(db, "events", local_id);
                let item = EventSyncItem {
                    id: remote_id.unwrap_or(local_id),
                    title: json_str(&payload, "title").unwrap_or("").to_string(),
                    description: json_str(&payload, "description").map(|s| s.to_string()),
                    start_time: json_i64(&payload, "start_time").unwrap_or(0),
                    end_time: json_i64(&payload, "end_time").unwrap_or(0),
                    all_day: json_bool(&payload, "all_day").unwrap_or(false),
                    calendar_id: resolve_remote_calendar_id(db, json_i64(&payload, "calendar_id").unwrap_or(0)),
                    timezone: json_str(&payload, "timezone").unwrap_or("Asia/Shanghai").to_string(),
                    color: json_str(&payload, "color").map(|s| s.to_string()),
                    reminder: json_i64(&payload, "reminder").map(|v| v as i32),
                    location: json_str(&payload, "location").map(|s| s.to_string()),
                    updated_at: entry.created_at,
                    client_id: Some(local_id.to_string()),
                    repeat_rule: json_str(&payload, "repeat_rule").map(|s| s.to_string()),
                    external_id: lookup_external_id_str(db, "events", local_id)
                        .or_else(|| json_str(&payload, "external_id").map(|s| s.to_string())),
                };
                match entry.action.as_str() {
                    "create" => event_created.push(item),
                    "update" => event_updated.push(item),
                    "delete" => {
                        if let Some(rid) = remote_id {
                            event_deleted.push(rid);
                        }
                    }
                    _ => {}
                }
            }
            "todo" => {
                let local_id = if entry.entity_id > 0 { entry.entity_id } else { json_i64(&payload, "id").unwrap_or(0) };
                let remote_id = lookup_remote_num_id(db, "todos", local_id);
                let item = TodoSyncItem {
                    id: remote_id.unwrap_or(local_id),
                    title: json_str(&payload, "title").unwrap_or("").to_string(),
                    description: json_str(&payload, "description").map(|s| s.to_string()),
                    due_date: json_i64(&payload, "due_date"),
                    completed: json_bool(&payload, "completed").unwrap_or(false),
                    priority: normalize_priority_str(payload.get("priority")),
                    calendar_id: resolve_remote_calendar_id(db, json_i64(&payload, "calendar_id").unwrap_or(0)),
                    updated_at: entry.created_at,
                    client_id: Some(local_id.to_string()),
                    external_id: lookup_external_id_str(db, "todos", local_id)
                        .or_else(|| json_str(&payload, "external_id").map(|s| s.to_string())),
                };
                match entry.action.as_str() {
                    "create" => todo_created.push(item),
                    "update" => todo_updated.push(item),
                    "delete" => {
                        if let Some(rid) = remote_id {
                            todo_deleted.push(rid);
                        }
                    }
                    _ => {}
                }
            }
            _ => {
                log::warn!("未知实体类型: {}", entry.entity_type);
            }
        }
    }

    let changes = BatchChanges {
        calendars: EntityChanges {
            created: calendar_created,
            updated: calendar_updated,
            deleted: calendar_deleted,
        },
        events: EntityChanges {
            created: event_created,
            updated: event_updated,
            deleted: event_deleted,
        },
        todos: EntityChanges {
            created: todo_created,
            updated: todo_updated,
            deleted: todo_deleted,
        },
    };
    let ids: Vec<i64> = local_changes.iter().map(|c| c.id).collect();
    (changes, ids)
}

/// 同步执行器
///
/// 负责执行完整的同步流程：
/// 1. 从 sync_log 获取未同步的本地变更
/// 2. 上传本地变更到远端
/// 3. 拉取远端变更
/// 4. 将远端变更应用到本地 SQLite（使用事务）
/// 5. 冲突解决（Last-Wins：比较 updated_at）
/// 6. 标记已同步的本地变更
pub struct SyncExecutor<'a> {
    /// 数据库连接
    db: &'a DatabaseConnection,
    /// API 客户端
    api: Arc<dyn CalendarApi>,
    /// 变更追踪器
    tracker: ChangeTracker<'a>,
}

impl<'a> SyncExecutor<'a> {
    /// 创建同步执行器实例
    ///
    /// # 参数
    /// - `db`: 数据库连接引用
    /// - `api`: CalendarApi 实现的 Arc 引用
    pub fn new(db: &'a DatabaseConnection, api: Arc<dyn CalendarApi>) -> Self {
        let tracker = ChangeTracker::new(db);
        Self { db, api, tracker }
    }

    /// 获取指定用户的未同步变更列表
    ///
    /// 从 sync_log 表查询未同步的本地变更记录。
    /// 此方法为同步方法，可在持有 MutexGuard 时调用。
    ///
    /// # 参数
    /// - `user_id`: 用户 ID
    pub fn get_unsynced_changes(&self, user_id: i64) -> DatabaseResult<Vec<SyncLogEntry>> {
        self.tracker.get_unsynced_by_user(user_id)
    }

    /// 根据未同步变更构建上传请求
    ///
    /// 将 sync_log 中的变更记录转换为 BatchChanges 格式，
    /// 按实体类型（calendar/event/todo）和操作类型（create/update/delete）分组。
    ///
    /// # 参数
    /// - `local_changes`: 未同步的变更列表
    /// - `last_sync_at`: 上次同步时间戳（毫秒），首次为 None
    pub fn build_upload_request(
        &self,
        local_changes: &[SyncLogEntry],
        last_sync_at: Option<i64>,
    ) -> SyncUploadRequest {
        let (changes, _) = build_batch_changes_from_entries(self.db, local_changes);
        SyncUploadRequest {
            last_sync_at,
            changes,
        }
    }

    /// 批量标记变更为已同步
    ///
    /// # 参数
    /// - `ids`: sync_log 记录 ID 列表
    pub fn mark_synced_batch(&self, ids: &[i64]) -> DatabaseResult<usize> {
        self.tracker.mark_synced_batch(ids)
    }

    /// 清理指定用户已同步的日志
    ///
    /// # 参数
    /// - `user_id`: 用户 ID
    pub fn cleanup_synced(&self, user_id: i64) -> DatabaseResult<usize> {
        self.tracker.cleanup_synced(user_id)
    }

    /// 执行批量同步
    ///
    /// 完整流程：上传本地变更 → 拉取远端变更 → 应用远端变更 → 标记已同步
    ///
    /// # 参数
    /// - `user_id`: 当前用户 ID
    /// - `last_sync_at`: 上次同步时间戳（毫秒），首次为 None
    ///
    /// # 返回
    /// 同步结果
    pub async fn batch_sync(&self, user_id: i64, last_sync_at: Option<i64>) -> SyncResult {
        log::info!(
            "开始批量同步: user_id={}, last_sync_at={:?}",
            user_id,
            last_sync_at
        );

        // 1. 获取未同步的本地变更
        let local_changes = match self.tracker.get_unsynced_by_user(user_id) {
            Ok(changes) => changes,
            Err(e) => {
                log::error!("获取未同步变更失败: {}", e);
                return SyncResult::err(format!("获取未同步变更失败: {}", e));
            }
        };

        log::info!("本地未同步变更数量: {}", local_changes.len());

        // 2. 将本地变更转换为 BatchChanges 格式并上传
        let (batch_changes, local_ids) = build_batch_changes_from_entries(self.db, &local_changes);
        // 3. 上传本地变更并拉取远端变更
        let upload_request = SyncUploadRequest {
            last_sync_at,
            changes: batch_changes,
        };

        let download_response = match self.api.sync_upload(upload_request).await {
            Ok(response) => response,
            Err(e) => {
                log::error!("上传变更失败: {}", e);
                return SyncResult::err(format!("上传变更失败: {}", e));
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
            "上传成功，远端返回 {} 条变更，服务端时间: {}",
            downloaded_count,
            download_response.server_time
        );

        // 4. 应用远端变更到本地
        let apply_result = self.apply_server_changes(user_id, &download_response.server_changes);

        // 5. 组装结果（部分失败或落库失败时保守不清理 sync_log、不推进同步水位）
        let mut result = SyncResult::ok(download_response.server_time, download_response.sync_token);
        result.uploaded = local_ids.len();
        result.downloaded = downloaded_count;

        let apply_ok = match apply_result {
            Ok(conflicts) => {
                result.conflicts = conflicts;
                true
            }
            Err(e) => {
                result.success = false;
                result.errors.push(format!("应用远端变更失败: {}", e));
                false
            }
        };

        if !download_response.failed.is_empty() {
            result.success = false;
            for f in &download_response.failed {
                result.errors.push(format!(
                    "部分条目上传失败: type={:?}, id={:?}, client_id={:?}, reason={}",
                    f.r#type,
                    f.id,
                    f.client_id,
                    f.reason.as_deref().unwrap_or("未知原因")
                ));
            }
        }

        if result.success && apply_ok {
            if !local_ids.is_empty() {
                if let Err(e) = self.tracker.mark_synced_batch(&local_ids) {
                    result.success = false;
                    result.errors.push(format!("标记已同步失败: {}", e));
                }
            }
        } else {
            result.uploaded = 0;
            log::warn!(
                "批量同步存在失败或落库错误，保留 {} 条本地待同步变更待下次重试",
                local_ids.len()
            );
        }

        log::info!(
            "同步完成: 上传={}, 下载={}, 冲突={}, 成功={}",
            result.uploaded,
            result.downloaded,
            result.conflicts,
            result.success
        );

        result
    }

    /// 仅拉取远端变更
    ///
    /// # 参数
    /// - `last_sync_at`: 上次同步时间戳（毫秒），首次为 None
    ///
    /// # 返回
    /// 同步结果
    pub async fn pull_only(&self, user_id: i64, last_sync_at: Option<i64>) -> SyncResult {
        log::info!("开始拉取远端变更: user_id={}, last_sync_at={:?}", user_id, last_sync_at);

        let download_response = match self.api.sync_download(last_sync_at).await {
            Ok(response) => response,
            Err(e) => {
                log::error!("拉取远端变更失败: {}", e);
                return SyncResult::err(format!("拉取远端变更失败: {}", e));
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

        let apply_result = self.apply_server_changes(user_id, &download_response.server_changes);

        let mut result = SyncResult::ok(download_response.server_time, download_response.sync_token);
        result.downloaded = downloaded_count;

        match apply_result {
            Ok(conflicts) => {
                result.conflicts = conflicts;
            }
            Err(e) => {
                result.success = false;
                result.errors.push(format!("应用远端变更失败: {}", e));
            }
        }

        result
    }

    /// 将远端变更应用到本地 SQLite（使用事务）
    ///
    /// # 参数
    /// - `changes`: 远端批量变更
    ///
    /// # 返回
    /// 冲突数量
    pub fn apply_server_changes(&self, user_id: i64, changes: &BatchChanges) -> DatabaseResult<usize> {
        let total = changes.calendars.created.len()
            + changes.calendars.updated.len()
            + changes.calendars.deleted.len()
            + changes.events.created.len()
            + changes.events.updated.len()
            + changes.events.deleted.len()
            + changes.todos.created.len()
            + changes.todos.updated.len()
            + changes.todos.deleted.len();

        if total == 0 {
            return Ok(0);
        }

        let mut conflict_count = 0;

        self.db.execute_in_transaction(|tx| {
            // 应用日历变更（真实写入错误直接返回 Err，使事务回滚）
            for item in &changes.calendars.created {
                self.apply_calendar_create(tx, Some(user_id), item).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
            }
            for item in &changes.calendars.updated {
                let has_conflict = self.apply_calendar_update(tx, Some(user_id), item).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
                if has_conflict {
                    conflict_count += 1;
                }
            }
            for id in &changes.calendars.deleted {
                self.apply_calendar_delete(tx, *id).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
            }

            // 应用事件变更
            for item in &changes.events.created {
                self.apply_event_create(tx, Some(user_id), item).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
            }
            for item in &changes.events.updated {
                let has_conflict = self.apply_event_update(tx, item).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
                if has_conflict {
                    conflict_count += 1;
                }
            }
            for id in &changes.events.deleted {
                self.apply_event_delete(tx, *id).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
            }

            // 应用待办变更
            for item in &changes.todos.created {
                self.apply_todo_create(tx, Some(user_id), item).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
            }
            for item in &changes.todos.updated {
                let has_conflict = self.apply_todo_update(tx, item).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
                if has_conflict {
                    conflict_count += 1;
                }
            }
            for id in &changes.todos.deleted {
                self.apply_todo_delete(tx, *id).map_err(|e| { log::error!("apply_server_changes 写入失败: {}", e); rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT), Some(e.to_string())) })?;
            }

            Ok(())
        })?;

        Ok(conflict_count)
    }

    /// 应用事件创建变更
    ///
    /// 去重逻辑与 apply_todo_create 相同：
    /// 1. client_id 匹配 → 更新 + 设置 external_id
    /// 2. external_id 匹配 → 更新
    /// 3. 都无匹配 → INSERT ON CONFLICT(id)
    fn apply_event_create(
        &self,
        tx: &rusqlite::Transaction,
        user_id: Option<i64>,
        item: &EventSyncItem,
    ) -> DatabaseResult<bool> {
        let now = chrono::Utc::now().timestamp_millis();
        let server_id_str = item.id.to_string();

        // 步骤 1: 通过 client_id 匹配本地记录
        if let Some(ref client_id) = item.client_id {
            let local_id: Option<i64> = tx.query_row(
                "SELECT id FROM events WHERE id = ?1 AND deleted_at IS NULL",
                rusqlite::params![client_id.parse::<i64>().unwrap_or(0)],
                |row| row.get(0),
            ).ok();

            if let Some(local_id) = local_id {
                // 找到本地记录 → 更新并设置 external_id
                log::info!(
                    "事件去重: 通过 client_id={} 匹配到本地记录 id={}, 设置 external_id={}",
                    client_id, local_id, server_id_str
                );
                tx.execute(
                    "UPDATE events SET title=?1, description=?2, start_time=?3, end_time=?4, all_day=?5, 
                        calendar_id=COALESCE((SELECT id FROM calendars WHERE external_id = ?15 OR id = ?6 LIMIT 1), ?6), color=?7, reminder=?8, location=?9, external_id=?10,
                        user_id=?11, timezone=?12, updated_at=?13, deleted_at=NULL 
                     WHERE id=?14",
                    rusqlite::params![
                        item.title, item.description, item.start_time, item.end_time,
                        item.all_day, item.calendar_id, item.color, item.reminder, item.location,
                        server_id_str, user_id, item.timezone, item.updated_at, local_id,
                    ],
                )?;
                return Ok(false);
            }
        }

        // 步骤 2: 通过 external_id 匹配
        let existing_by_external: Option<i64> = tx.query_row(
            "SELECT id FROM events WHERE external_id = ?1 AND deleted_at IS NULL",
            rusqlite::params![server_id_str],
            |row| row.get(0),
        ).ok();

        if let Some(local_id) = existing_by_external {
            log::info!(
                "事件去重: 通过 external_id={} 匹配到本地记录 id={}",
                server_id_str, local_id
            );
            tx.execute(
                "UPDATE events SET title=?1, description=?2, start_time=?3, end_time=?4, all_day=?5, 
                    calendar_id=?6, color=?7, reminder=?8, location=?9,
                    user_id=?10, timezone=?11, updated_at=?12, deleted_at=NULL 
                 WHERE id=?13",
                rusqlite::params![
                    item.title, item.description, item.start_time, item.end_time,
                    item.all_day, item.calendar_id, item.color, item.reminder, item.location,
                    user_id, item.timezone, item.updated_at, local_id,
                ],
            )?;
            return Ok(false);
        }

        // 步骤 3: 无匹配，插入新记录
        tx.execute(
            "INSERT INTO events (id, title, description, start_time, end_time, all_day, calendar_id, color, reminder, location, external_id, user_id, timezone, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, description=excluded.description, start_time=excluded.start_time,
                end_time=excluded.end_time, all_day=excluded.all_day, calendar_id=excluded.calendar_id,
                color=excluded.color, reminder=excluded.reminder, location=excluded.location,
                external_id=excluded.external_id, user_id=excluded.user_id, timezone=excluded.timezone, updated_at=excluded.updated_at,
                deleted_at=NULL",
            rusqlite::params![
                item.id, item.title, item.description, item.start_time, item.end_time,
                item.all_day, item.calendar_id, item.color, item.reminder, item.location,
                server_id_str, user_id, item.timezone, now, item.updated_at,
            ],
        )?;
        Ok(false)
    }

    /// 应用事件更新变更
    fn apply_event_update(
        &self,
        tx: &rusqlite::Transaction,
        item: &EventSyncItem,
    ) -> DatabaseResult<bool> {
        let target_id = find_local_id_by_remote(tx, "events", item.id, item.client_id.as_deref()).unwrap_or(item.id);
        let has_conflict = Self::check_conflict_by_updated_at(tx, "events", target_id, item.updated_at)?;
        let now = chrono::Utc::now().timestamp_millis();
        let server_id_str = item.id.to_string();
        let calendar_id = find_local_id_by_remote(tx, "calendars", item.calendar_id, None).unwrap_or(item.calendar_id);
        tx.execute(
            "UPDATE events SET title=?1, description=?2, start_time=?3, end_time=?4, all_day=?5, calendar_id=?6, color=?7, reminder=?8, location=?9, external_id=?10, repeat_rule=COALESCE(?11, repeat_rule), updated_at=?12 WHERE id=?13",
            rusqlite::params![
                item.title, item.description, item.start_time, item.end_time,
                item.all_day, calendar_id, item.color, item.reminder, item.location,
                server_id_str, item.repeat_rule, now, target_id,
            ],
        )?;
        Ok(has_conflict)
    }


    /// 应用事件删除变更
    fn apply_event_delete(
        &self,
        tx: &rusqlite::Transaction,
        id: i64,
    ) -> DatabaseResult<bool> {
        let now = chrono::Utc::now().timestamp_millis();
        let target_id = find_local_id_by_remote(tx, "events", id, None).unwrap_or(id);
        tx.execute(
            "UPDATE events SET deleted_at=?1, updated_at=?2 WHERE id=?3",
            rusqlite::params![now, now, target_id],
        )?;
        Ok(false)
    }


    /// 应用待办创建变更
    ///
    /// 去重逻辑：
    /// 1. 如果 client_id 非空，查找本地 id = client_id 的记录
    /// 2. 找到 → 更新该记录，设置 external_id = 远端 id
    /// 3. 未找到 → 尝试通过 external_id 匹配
    /// 4. 都没匹配 → 插入新记录
    fn apply_todo_create(
        &self,
        tx: &rusqlite::Transaction,
        user_id: Option<i64>,
        item: &TodoSyncItem,
    ) -> DatabaseResult<bool> {
        let now = chrono::Utc::now().timestamp_millis();
        let timezone = "Asia/Shanghai";
        let server_id_str = item.id.to_string();

        // 步骤 1: 尝试通过 client_id 匹配本地记录
        if let Some(ref client_id) = item.client_id {
            // 查找本地 id = client_id 的记录
            let local_id: Option<i64> = tx.query_row(
                "SELECT id FROM todos WHERE id = ?1 AND deleted_at IS NULL",
                rusqlite::params![client_id.parse::<i64>().unwrap_or(0)],
                |row| row.get(0),
            ).ok();

            if let Some(local_id) = local_id {
                // 找到本地记录 → 更新并设置 external_id
                log::info!(
                    "待办去重: 通过 client_id={} 匹配到本地记录 id={}, 设置 external_id={}",
                    client_id, local_id, server_id_str
                );
                tx.execute(
                    "UPDATE todos SET title=?1, description=?2, due_date=?3, completed=?4, priority=?5, 
                        calendar_id=?6, external_id=?7, user_id=?8, timezone=?9, updated_at=?10, deleted_at=NULL 
                     WHERE id=?11",
                    rusqlite::params![
                        item.title, item.description, item.due_date, item.completed,
                        item.priority, item.calendar_id, server_id_str, user_id, timezone,
                        item.updated_at, local_id,
                    ],
                )?;
                return Ok(false);
            }
        }

        // 步骤 2: 尝试通过 external_id 匹配
        let existing_by_external: Option<i64> = tx.query_row(
            "SELECT id FROM todos WHERE external_id = ?1 AND deleted_at IS NULL",
            rusqlite::params![server_id_str],
            |row| row.get(0),
        ).ok();

        if let Some(local_id) = existing_by_external {
            log::info!(
                "待办去重: 通过 external_id={} 匹配到本地记录 id={}",
                server_id_str, local_id
            );
            tx.execute(
                "UPDATE todos SET title=?1, description=?2, due_date=?3, completed=?4, priority=?5, 
                    calendar_id=?6, user_id=?7, timezone=?8, updated_at=?9, deleted_at=NULL 
                 WHERE id=?10",
                rusqlite::params![
                    item.title, item.description, item.due_date, item.completed,
                    item.priority, item.calendar_id, user_id, timezone,
                    item.updated_at, local_id,
                ],
            )?;
            return Ok(false);
        }

        // 步骤 3: 无匹配，插入新记录
        tx.execute(
            "INSERT INTO todos (id, title, description, due_date, completed, priority, calendar_id, external_id, user_id, timezone, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, description=excluded.description, due_date=excluded.due_date,
                completed=excluded.completed, priority=excluded.priority, calendar_id=excluded.calendar_id,
                external_id=excluded.external_id, user_id=excluded.user_id, timezone=excluded.timezone, updated_at=excluded.updated_at,
                deleted_at=NULL",
            rusqlite::params![
                item.id, item.title, item.description, item.due_date, item.completed,
                item.priority, item.calendar_id, server_id_str, user_id, timezone, now, item.updated_at,
            ],
        )?;
        Ok(false)
    }

    /// 应用待办更新变更
    fn apply_todo_update(
        &self,
        tx: &rusqlite::Transaction,
        item: &TodoSyncItem,
    ) -> DatabaseResult<bool> {
        let target_id = find_local_id_by_remote(tx, "todos", item.id, item.client_id.as_deref()).unwrap_or(item.id);
        let has_conflict = Self::check_conflict_by_updated_at(tx, "todos", target_id, item.updated_at)?;
        let now = chrono::Utc::now().timestamp_millis();
        let server_id_str = item.id.to_string();
        let calendar_id = find_local_id_by_remote(tx, "calendars", item.calendar_id, None).unwrap_or(item.calendar_id);
        tx.execute(
            "UPDATE todos SET title=?1, description=?2, due_date=?3, completed=?4, priority=?5, calendar_id=?6, external_id=?7, updated_at=?8 WHERE id=?9",
            rusqlite::params![
                item.title, item.description, item.due_date, item.completed,
                item.priority, calendar_id, server_id_str, now, target_id,
            ],
        )?;
        Ok(has_conflict)
    }


    /// 应用待办删除变更
    fn apply_todo_delete(
        &self,
        tx: &rusqlite::Transaction,
        id: i64,
    ) -> DatabaseResult<bool> {
        let now = chrono::Utc::now().timestamp_millis();
        let target_id = find_local_id_by_remote(tx, "todos", id, None).unwrap_or(id);
        tx.execute(
            "UPDATE todos SET deleted_at=?1, updated_at=?2 WHERE id=?3",
            rusqlite::params![now, now, target_id],
        )?;
        Ok(false)
    }


    /// 应用日历创建变更
    fn apply_calendar_create(
        &self,
        tx: &rusqlite::Transaction,
        user_id: Option<i64>,
        item: &CalendarSyncItem,
    ) -> DatabaseResult<bool> {
        let now = chrono::Utc::now().timestamp_millis();
        let timezone = "Asia/Shanghai";

        // 在线日历/本地默认日历不应存入外部 accounts 外键，防止因找不到账号引发外键约束失效
        let db_account_id = if item.r#type == "local" || item.r#type == "online" {
            None
        } else {
            item.account_id
        };

        let external_id_str = item.external_id.clone().unwrap_or_else(|| item.id.to_string());
        tx.execute(
            "INSERT INTO calendars (id, name, color, type, account_id, visible, sync_enabled, external_id, user_id, timezone, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
                name=excluded.name, color=excluded.color, type=excluded.type,
                account_id=excluded.account_id, visible=excluded.visible,
                sync_enabled=excluded.sync_enabled, external_id=excluded.external_id, user_id=excluded.user_id,
                timezone=excluded.timezone, updated_at=excluded.updated_at,
                deleted_at=NULL",
            rusqlite::params![
                item.id, item.name, item.color, item.r#type, db_account_id, item.visible, item.sync_enabled,
                external_id_str, user_id, timezone, now, item.updated_at,
            ],
        )?;
        Ok(false)
    }

    /// 应用日历更新变更
    fn apply_calendar_update(
        &self,
        tx: &rusqlite::Transaction,
        user_id: Option<i64>,
        item: &CalendarSyncItem,
    ) -> DatabaseResult<bool> {
        let target_id = find_local_id_by_remote(tx, "calendars", item.id, item.client_id.as_deref()).unwrap_or(item.id);
        let has_conflict = Self::check_conflict_by_updated_at(tx, "calendars", target_id, item.updated_at)?;
        let now = chrono::Utc::now().timestamp_millis();
        let db_account_id = if item.r#type == "local" || item.r#type == "online" {
            None
        } else {
            item.account_id
        };
        let server_id_str = item.external_id.clone().unwrap_or_else(|| item.id.to_string());
        tx.execute(
            "UPDATE calendars SET name=?1, color=?2, type=?3, account_id=?4, visible=?5, sync_enabled=?6, user_id=?7, external_id=?8, updated_at=?9 WHERE id=?10",
            rusqlite::params![
                item.name, item.color, item.r#type, db_account_id, item.visible, item.sync_enabled,
                user_id, server_id_str, now, target_id,
            ],
        )?;
        Ok(has_conflict)
    }


    /// 应用日历删除变更
    fn apply_calendar_delete(
        &self,
        tx: &rusqlite::Transaction,
        id: i64,
    ) -> DatabaseResult<bool> {
        let now = chrono::Utc::now().timestamp_millis();
        let target_id = find_local_id_by_remote(tx, "calendars", id, None).unwrap_or(id);
        tx.execute(
            "UPDATE calendars SET deleted_at=?1, updated_at=?2 WHERE id=?3",
            rusqlite::params![now, now, target_id],
        )?;
        Ok(false)
    }


    /// 冲突检测（Last-Wins 策略）
    ///
    /// 比较本地记录的 updated_at 与远端条目的 updated_at，
    /// 如果本地更新时间晚于远端变更时间，则认为发生冲突。
    /// Last-Wins 策略下，仍应用远端变更（因为远端时间戳更大才应该赢），
    /// 但记录冲突数量供上层决策。
    fn check_conflict_by_updated_at(
        tx: &rusqlite::Transaction,
        table: &str,
        entity_id: i64,
        remote_updated_at: i64,
    ) -> DatabaseResult<bool> {
        let local_updated_at: i64 = tx
            .query_row(
                &format!("SELECT updated_at FROM {} WHERE id = ?1", table),
                rusqlite::params![entity_id],
                |row| row.get(0),
            )
            .unwrap_or(0);

        // 如果本地记录存在且本地更新时间晚于远端变更时间，视为冲突
        let has_conflict = local_updated_at > 0 && local_updated_at > remote_updated_at;

        if has_conflict {
            log::info!(
                "检测到冲突: table={}, id={}, local_updated_at={}, remote_updated_at={}",
                table,
                entity_id,
                local_updated_at,
                remote_updated_at
            );
        }

        Ok(has_conflict)
    }

    /// 显式的冲突解决方法
    ///
    /// Last-Wins 策略：比较本地 updated_at 和远端 timestamp，
    /// 时间戳更大的一方获胜。
    ///
    /// # 参数
    /// - `local_updated_at`: 本地记录的 updated_at
    /// - `remote_timestamp`: 远端变更的时间戳
    ///
    /// # 返回
    /// true 表示远端获胜（应使用远端数据），false 表示本地获胜
    pub fn resolve_conflict(local_updated_at: i64, remote_timestamp: i64) -> bool {
        // Last-Wins: 时间戳更大的获胜
        remote_timestamp >= local_updated_at
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::mock::MockApiClient;
    use crate::db::schema::create_tables;
    use rusqlite::params;

    /// 创建测试用的内存数据库
    fn setup_test_db() -> DatabaseConnection {
        let db = DatabaseConnection::in_memory().expect("创建内存数据库失败");
        db.execute(|conn| {
            create_tables(conn).map_err(|e| {
                rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                    std::io::ErrorKind::Other,
                    e.to_string(),
                )))
            })
        })
        .expect("创建表失败");
        db
    }

    /// 创建测试用的本地用户
    fn create_test_user(db: &DatabaseConnection) -> i64 {
        let now = chrono::Utc::now().timestamp_millis();
        db.execute_in_transaction(|tx| {
            tx.execute(
                "INSERT INTO local_users (user_id, email, display_name, is_current, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![1i64, "test@example.com", "测试用户", 1i64, now, now],
            )?;
            Ok(tx.last_insert_rowid())
        })
        .expect("创建测试用户失败")
    }

    /// 创建测试用的日历
    fn create_test_calendar(db: &DatabaseConnection) -> i64 {
        let now = chrono::Utc::now().timestamp_millis();
        db.execute_in_transaction(|tx| {
            tx.execute(
                "INSERT INTO calendars (name, color, type, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params!["测试日历", "#FF0000", "local", now, now],
            )?;
            Ok(tx.last_insert_rowid())
        })
        .expect("创建测试日历失败")
    }

    /// 测试冲突解决 - 远端获胜
    #[test]
    fn test_resolve_conflict_remote_wins() {
        assert!(SyncExecutor::resolve_conflict(1000, 2000));
        assert!(SyncExecutor::resolve_conflict(1000, 1000));
    }

    /// 测试冲突解决 - 本地获胜
    #[test]
    fn test_resolve_conflict_local_wins() {
        assert!(!SyncExecutor::resolve_conflict(2000, 1000));
    }

    /// 测试应用远端事件 create 变更
    #[test]
    fn test_apply_event_create() {
        let db = setup_test_db();
        let _calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges {
                created: vec![EventSyncItem {
                    id: 100,
                    title: "远端事件".to_string(),
                    description: None,
                    start_time: 1700000000000,
                    end_time: 1700003600000,
                    all_day: false,
                    calendar_id: 1,
                    timezone: "Asia/Shanghai".to_string(),
                    color: None,
                    reminder: None,
                    location: None,
                    updated_at: 1700000000000,
                    client_id: None,
                    repeat_rule: None,
                    external_id: None,
                }],
                updated: vec![],
                deleted: vec![],
            },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());

        let count: i64 = db
            .execute(|conn| {
                conn.query_row("SELECT COUNT(*) FROM events WHERE id = 100", [], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert_eq!(count, 1);
    }

    /// 测试应用远端事件 update 变更
    #[test]
    fn test_apply_event_update() {
        let db = setup_test_db();
        let calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let now = chrono::Utc::now().timestamp_millis();
        db.execute_in_transaction(|tx| {
            tx.execute(
                "INSERT INTO events (id, title, start_time, end_time, all_day, calendar_id, timezone, created_at, updated_at) VALUES (100, '原始标题', ?1, ?2, 0, ?3, 'Asia/Shanghai', ?4, ?4)",
                rusqlite::params![now, now + 3600000, calendar_id, now],
            )?;
            Ok(())
        })
        .unwrap();

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges {
                created: vec![],
                updated: vec![EventSyncItem {
                    id: 100,
                    title: "更新标题".to_string(),
                    description: None,
                    start_time: now,
                    end_time: now + 3600000,
                    all_day: false,
                    calendar_id,
                    timezone: "Asia/Shanghai".to_string(),
                    color: None,
                    reminder: None,
                    location: None,
                    updated_at: now + 1000,
                    client_id: None,
                    repeat_rule: None,
                    external_id: None,
                }],
                deleted: vec![],
            },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());

        let title: String = db
            .execute(|conn| {
                conn.query_row("SELECT title FROM events WHERE id = 100", [], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert_eq!(title, "更新标题");
    }

    /// 测试应用远端事件 delete 变更（软删除）
    #[test]
    fn test_apply_event_delete() {
        let db = setup_test_db();
        let calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let now = chrono::Utc::now().timestamp_millis();
        db.execute_in_transaction(|tx| {
            tx.execute(
                "INSERT INTO events (id, title, start_time, end_time, all_day, calendar_id, timezone, created_at, updated_at) VALUES (200, '待删除', ?1, ?2, 0, ?3, 'Asia/Shanghai', ?4, ?4)",
                rusqlite::params![now, now + 3600000, calendar_id, now],
            )?;
            Ok(())
        })
        .unwrap();

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges {
                created: vec![],
                updated: vec![],
                deleted: vec![200],
            },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());

        let deleted_at: Option<i64> = db
            .execute(|conn| {
                conn.query_row("SELECT deleted_at FROM events WHERE id = 200", [], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert!(deleted_at.is_some());
    }

    /// 测试应用远端日历变更
    #[test]
    fn test_apply_calendar_create() {
        let db = setup_test_db();
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let changes = BatchChanges {
            calendars: EntityChanges {
                created: vec![CalendarSyncItem {
                    id: 500,
                    name: "远端日历".to_string(),
                    color: "#00FF00".to_string(),
                    r#type: "local".to_string(),
                    account_id: None,
                    visible: true,
                    sync_enabled: false,
                    updated_at: 1700000000000,
                    client_id: None,
                    external_id: None,
                }],
                updated: vec![],
                deleted: vec![],
            },
            events: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());

        let name: String = db
            .execute(|conn| {
                conn.query_row("SELECT name FROM calendars WHERE id = 500", [], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert_eq!(name, "远端日历");
    }

    /// 测试应用远端待办变更
    #[test]
    fn test_apply_todo_create() {
        let db = setup_test_db();
        let calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            todos: EntityChanges {
                created: vec![TodoSyncItem {
                    id: 300,
                    title: "远端待办".to_string(),
                    description: None,
                    due_date: None,
                    completed: false,
                    priority: "high".to_string(),
                    calendar_id,
                    updated_at: 1700000000000,
                    client_id: None,
                    external_id: None,
                }],
                updated: vec![],
                deleted: vec![],
            },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());

        let title: String = db
            .execute(|conn| {
                conn.query_row("SELECT title FROM todos WHERE id = 300", [], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert_eq!(title, "远端待办");
    }

    /// 测试冲突检测
    #[test]
    fn test_conflict_detection() {
        let db = setup_test_db();
        let calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let now = chrono::Utc::now().timestamp_millis();
        let local_updated_at = now + 5000;
        db.execute_in_transaction(|tx| {
            tx.execute(
                "INSERT INTO events (id, title, start_time, end_time, all_day, calendar_id, timezone, created_at, updated_at) VALUES (100, '本地标题', ?1, ?2, 0, ?3, 'Asia/Shanghai', ?4, ?5)",
                rusqlite::params![now, now + 3600000, calendar_id, now, local_updated_at],
            )?;
            Ok(())
        })
        .unwrap();

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges {
                created: vec![],
                updated: vec![EventSyncItem {
                    id: 100,
                    title: "远端标题".to_string(),
                    description: None,
                    start_time: now,
                    end_time: now + 3600000,
                    all_day: false,
                    calendar_id,
                    timezone: "Asia/Shanghai".to_string(),
                    color: None,
                    reminder: None,
                    location: None,
                    updated_at: now,
                    client_id: None,
                    repeat_rule: None,
                    external_id: None,
                }],
                deleted: vec![],
            },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let conflicts = executor.apply_server_changes(1, &changes).unwrap();
        assert_eq!(conflicts, 1);
    }

    /// 测试无冲突情况
    #[test]
    fn test_no_conflict_when_remote_newer() {
        let db = setup_test_db();
        let calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api.clone());

        let now = chrono::Utc::now().timestamp_millis();
        let local_updated_at = now - 5000;
        db.execute_in_transaction(|tx| {
            tx.execute(
                "INSERT INTO events (id, title, start_time, end_time, all_day, calendar_id, timezone, created_at, updated_at) VALUES (100, '本地标题', ?1, ?2, 0, ?3, 'Asia/Shanghai', ?4, ?5)",
                rusqlite::params![now, now + 3600000, calendar_id, now, local_updated_at],
            )?;
            Ok(())
        })
        .unwrap();

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges {
                created: vec![],
                updated: vec![EventSyncItem {
                    id: 100,
                    title: "远端标题".to_string(),
                    description: None,
                    start_time: now,
                    end_time: now + 3600000,
                    all_day: false,
                    calendar_id,
                    timezone: "Asia/Shanghai".to_string(),
                    color: None,
                    reminder: None,
                    location: None,
                    updated_at: now,
                    client_id: None,
                    repeat_rule: None,
                    external_id: None,
                }],
                deleted: vec![],
            },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let conflicts = executor.apply_server_changes(1, &changes).unwrap();
        assert_eq!(conflicts, 0);
    }

    /// 测试空变更列表
    #[test]
    fn test_apply_empty_changes() {
        let db = setup_test_db();
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api);

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());
        assert_eq!(result.unwrap(), 0);
    }

    /// 测试 SyncResult 构建
    #[test]
    fn test_sync_result_ok() {
        let result = SyncResult::ok(42, "token_123".to_string());
        assert!(result.success);
        assert_eq!(result.server_time, 42);
        assert_eq!(result.sync_token, "token_123");
        assert_eq!(result.uploaded, 0);
        assert_eq!(result.downloaded, 0);
        assert!(result.errors.is_empty());
    }

    /// 测试 SyncResult 错误
    #[test]
    fn test_sync_result_err() {
        let result = SyncResult::err("同步失败".to_string());
        assert!(!result.success);
        assert_eq!(result.errors.len(), 1);
        assert_eq!(result.errors[0], "同步失败");
    }

    /// Mock API 包装器：返回指定 failed 列表或构造特定远端变更，用于验证部分失败保护
    struct FailingUploadApi {
        response: crate::api::SyncDownloadResponse,
    }

    #[async_trait::async_trait]
    impl crate::api::CalendarApi for FailingUploadApi {
        fn as_any(&self) -> &dyn std::any::Any { self }
        async fn login(&self, _: crate::api::LoginRequest) -> crate::api::ApiResult<crate::api::AuthResponse> { unimplemented!() }
        async fn register(&self, _: crate::api::RegisterRequest) -> crate::api::ApiResult<crate::api::AuthResponse> { unimplemented!() }
        async fn github_oauth(&self, _: &str, _: &str) -> crate::api::ApiResult<crate::api::AuthResponse> { unimplemented!() }
        async fn refresh_token(&self, _: &str) -> crate::api::ApiResult<crate::api::RefreshTokenResponse> { unimplemented!() }
        async fn get_profile(&self) -> crate::api::ApiResult<crate::api::UserProfile> { unimplemented!() }
        async fn sync_upload(&self, _: SyncUploadRequest) -> crate::api::ApiResult<crate::api::SyncDownloadResponse> {
            Ok(self.response.clone())
        }
        async fn sync_download(&self, _: Option<i64>) -> crate::api::ApiResult<crate::api::SyncDownloadResponse> {
            Ok(self.response.clone())
        }
        async fn get_calendars(&self) -> crate::api::ApiResult<Vec<crate::api::CalendarDTO>> { unimplemented!() }
        async fn create_calendar(&self, _: crate::api::CalendarDTO) -> crate::api::ApiResult<crate::api::CalendarDTO> { unimplemented!() }
        async fn update_calendar(&self, _: crate::api::CalendarDTO) -> crate::api::ApiResult<crate::api::CalendarDTO> { unimplemented!() }
        async fn delete_calendar(&self, _: i64) -> crate::api::ApiResult<()> { unimplemented!() }
        async fn get_events(&self, _: i64) -> crate::api::ApiResult<Vec<crate::api::EventDTO>> { unimplemented!() }
        async fn create_event(&self, _: crate::api::EventDTO) -> crate::api::ApiResult<crate::api::EventDTO> { unimplemented!() }
        async fn update_event(&self, _: crate::api::EventDTO) -> crate::api::ApiResult<crate::api::EventDTO> { unimplemented!() }
        async fn delete_event(&self, _: i64) -> crate::api::ApiResult<()> { unimplemented!() }
        async fn get_todos(&self, _: i64) -> crate::api::ApiResult<Vec<crate::api::TodoDTO>> { unimplemented!() }
        async fn create_todo(&self, _: crate::api::TodoDTO) -> crate::api::ApiResult<crate::api::TodoDTO> { unimplemented!() }
        async fn update_todo(&self, _: crate::api::TodoDTO) -> crate::api::ApiResult<crate::api::TodoDTO> { unimplemented!() }
        async fn delete_todo(&self, _: i64) -> crate::api::ApiResult<()> { unimplemented!() }
    }

    /// 测试：响应 failed 非空时不标记已同步、不清理 sync_log
    #[tokio::test]
    async fn test_batch_sync_partial_failure_keeps_sync_log() {
        let db = setup_test_db();
        let _uid = create_test_user(&db);
        let _cal = create_test_calendar(&db);
        let tracker = ChangeTracker::new(&db);
        tracker.track_change(Some(1), "todo", 10, "create", r#"{"id":10,"title":"t"}"#).unwrap();
        tracker.track_change(Some(1), "todo", 11, "create", r#"{"id":11,"title":"t2"}"#).unwrap();

        let api = Arc::new(FailingUploadApi {
            response: crate::api::SyncDownloadResponse {
                server_changes: BatchChanges::default(),
                sync_token: "tok".to_string(),
                server_time: 9999,
                failed: vec![crate::api::BatchSyncFailure {
                    id: Some("11".to_string()),
                    client_id: Some("11".to_string()),
                    r#type: Some("todo".to_string()),
                    reason: Some("quota exceeded".to_string()),
                }],
            },
        });
        let executor = SyncExecutor::new(&db, api);
        let result = executor.batch_sync(1, Some(100)).await;
        assert!(!result.success);
        assert!(!result.errors.is_empty());
        let unsynced = executor.get_unsynced_changes(1).unwrap();
        assert_eq!(unsynced.len(), 2, "部分失败时本地 sync_log 必须全部保留");
    }

    /// 测试：apply_server_changes 中任意一行写入失败时整个事务回滚
    #[test]
    fn test_apply_server_changes_rolls_back_on_error() {
        let db = setup_test_db();
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api);

        // 第一个日历正常（local 无 account 外键），第二个日历 type=caldav 且 account_id 不存在触发外键约束失败
        let item1 = CalendarSyncItem {
            id: 9001, name: "正常日历".to_string(), color: "#fff".to_string(), r#type: "local".to_string(),
            account_id: None, visible: true, sync_enabled: false, updated_at: 1, client_id: None, external_id: None,
        };
        let item2 = CalendarSyncItem {
            id: 9002, name: "外键失败日历".to_string(), color: "#fff".to_string(), r#type: "caldav".to_string(),
            account_id: Some(999999), visible: true, sync_enabled: false, updated_at: 1, client_id: None, external_id: None,
        };
        let mut changes = BatchChanges::default();
        changes.calendars.created = vec![item1, item2];

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_err(), "单行写入失败必须返回 Err");
        let count: i64 = db.execute(|conn| {
            conn.query_row("SELECT COUNT(*) FROM calendars WHERE id = 9001", [], |r| r.get(0))
        }).unwrap();
        assert_eq!(count, 0, "事务回滚后第一条已执行的插入也不应落库");
    }

    /// 测试批量变更应用（事务性）
    #[test]
    fn test_apply_multiple_changes_transactional() {
        let db = setup_test_db();
        let _calendar_id = create_test_calendar(&db);
        let api = Arc::new(MockApiClient::new());
        let executor = SyncExecutor::new(&db, api);

        let changes = BatchChanges {
            calendars: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
            events: EntityChanges {
                created: vec![
                    EventSyncItem {
                        id: 101,
                        title: "事件1".to_string(),
                        description: None,
                        start_time: 1700000000000,
                        end_time: 1700003600000,
                        all_day: false,
                        calendar_id: 1,
                        timezone: "Asia/Shanghai".to_string(),
                        color: None,
                        reminder: None,
                        location: None,
                        updated_at: 1700000000000,
                        client_id: None,
                        repeat_rule: None,
                        external_id: None,
                    },
                    EventSyncItem {
                        id: 102,
                        title: "事件2".to_string(),
                        description: None,
                        start_time: 1700000000000,
                        end_time: 1700003600000,
                        all_day: false,
                        calendar_id: 1,
                        timezone: "Asia/Shanghai".to_string(),
                        color: None,
                        reminder: None,
                        location: None,
                        updated_at: 1700000000000,
                        client_id: None,
                        repeat_rule: None,
                        external_id: None,
                    },
                ],
                updated: vec![],
                deleted: vec![],
            },
            todos: EntityChanges { created: vec![], updated: vec![], deleted: vec![] },
        };

        let result = executor.apply_server_changes(1, &changes);
        assert!(result.is_ok());

        let count: i64 = db
            .execute(|conn| conn.query_row("SELECT COUNT(*) FROM events WHERE id IN (101, 102)", [], |row| row.get(0)))
            .unwrap();
        assert_eq!(count, 2);
    }

    /// 测试 JSON 辅助提取函数
    #[test]
    fn test_json_helper_functions() {
        let data = serde_json::json!({
            "id": 42,
            "name": "测试",
            "active": true,
            "missing_field": null,
        });

        assert_eq!(json_i64(&data, "id"), Some(42));
        assert_eq!(json_i64(&data, "missing_field"), None);
        assert_eq!(json_i64(&data, "not_exist"), None);

        assert_eq!(json_str(&data, "name"), Some("测试"));
        assert_eq!(json_str(&data, "not_exist"), None);

        assert_eq!(json_bool(&data, "active"), Some(true));
        assert_eq!(json_bool(&data, "not_exist"), None);
    }
}

