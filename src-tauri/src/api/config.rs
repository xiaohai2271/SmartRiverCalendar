// API 配置模块
// 管理 API 接口地址、平台地址、OAuth 配置等
// 移除 ApiMode 枚举，默认使用线上环境（自建 Appwrite）

use serde::{Deserialize, Serialize};

/// API 配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiConfig {
    /// API 接口地址（Appwrite API Function /v1）
    #[serde(rename = "apiUrl")]
    pub api_url: String,
    /// 平台地址（桌面端 OAuth 中转登录页所在控制台地址）
    #[serde(rename = "platformUrl")]
    pub platform_url: String,
    /// GitHub OAuth Client ID
    #[serde(rename = "githubClientId")]
    pub github_client_id: String,
}

/// 线上默认值（均为 Appwrite 自带域名，证书由 Appwrite 托管）
pub const DEFAULT_API_URL: &str = "https://calendar-api.functions.app.menghuan.life/v1";
pub const DEFAULT_PLATFORM_URL: &str = "https://calendar-console.sites.app.menghuan.life";

/// 将旧版本缓存的已下线生产地址迁移到当前 Appwrite 默认地址，并去掉末尾斜杠
pub fn normalize_api_url(url: &str) -> String {
    let trimmed = url.trim().trim_end_matches('/');
    let lower = trimmed.to_ascii_lowercase();
    let is_legacy_api = lower.contains("://calendar.menghuan.life")
        || lower.contains("://api.functions.app.menghuan.life");
    if is_legacy_api || trimmed.is_empty() {
        DEFAULT_API_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

/// 规范化平台地址，旧版控制台域名自动迁移到带 calendar 的 Appwrite Sites 域名
pub fn normalize_platform_url(url: &str) -> String {
    let trimmed = url.trim().trim_end_matches('/');
    let lower = trimmed.to_ascii_lowercase();
    let is_legacy_platform = lower.contains("://console.menghuan.life")
        || lower.contains("://web.calendar.menghuan.life")
        || lower.contains("://console.sites.app.menghuan.life");
    if is_legacy_platform || trimmed.is_empty() {
        DEFAULT_PLATFORM_URL.to_string()
    } else {
        trimmed.to_string()
    }
}

impl ApiConfig {
    /// 从环境变量创建配置
    ///
    /// 环境变量:
    /// - SMART_RIVER_API_URL: API 接口地址
    /// - SMART_RIVER_PLATFORM_URL: 平台地址（OAuth 跳转）
    /// - SMART_RIVER_GITHUB_CLIENT_ID: GitHub OAuth Client ID
    pub fn from_env() -> Self {
        let api_url = std::env::var("SMART_RIVER_API_URL")
            .or_else(|_| std::env::var("SMART_RIVER_API_BASE_URL")) // 兼容旧环境变量名
            .map(|v| normalize_api_url(&v))
            .unwrap_or_else(|_| DEFAULT_API_URL.to_string());

        let platform_url = std::env::var("SMART_RIVER_PLATFORM_URL")
            .map(|v| normalize_platform_url(&v))
            .unwrap_or_else(|_| DEFAULT_PLATFORM_URL.to_string());

        let github_client_id = std::env::var("SMART_RIVER_GITHUB_CLIENT_ID")
            .unwrap_or_else(|_| String::new());

        Self {
            api_url,
            platform_url,
            github_client_id,
        }
    }

    /// 从数据库设置创建配置
    ///
    /// 从 SQLite app_settings 表读取 api_url 和 api_platform_url。
    /// 如果数据库中存的是旧版 calendar.menghuan.life 地址，自动迁移为新地址并回写数据库。
    pub fn from_settings(db: &rusqlite::Connection) -> Self {
        let api_url = db.query_row(
            "SELECT value FROM app_settings WHERE key = 'api_url'",
            [],
            |row| row.get::<_, String>(0),
        ).ok();

        let platform_url = db.query_row(
            "SELECT value FROM app_settings WHERE key = 'api_platform_url'",
            [],
            |row| row.get::<_, String>(0),
        ).ok();

        // 兼容旧字段名：如果 api_url 不存在但 api_base_url 存在，使用旧值
        let raw_api_url = api_url
            .or_else(|| db.query_row(
                "SELECT value FROM app_settings WHERE key = 'api_base_url'",
                [],
                |row| row.get::<_, String>(0),
            ).ok())
            .or_else(|| std::env::var("SMART_RIVER_API_URL").ok())
            .or_else(|| std::env::var("SMART_RIVER_API_BASE_URL").ok())
            .unwrap_or_else(|| DEFAULT_API_URL.to_string());

        let final_api_url = normalize_api_url(&raw_api_url);
        let raw_platform_url = platform_url
            .or_else(|| std::env::var("SMART_RIVER_PLATFORM_URL").ok())
            .unwrap_or_else(|| DEFAULT_PLATFORM_URL.to_string());
        let final_platform_url = normalize_platform_url(&raw_platform_url);

        // 若旧值发生了迁移，立即回写 SQLite，避免后续读取继续拿到失效地址
        if raw_api_url.trim_end_matches('/') != final_api_url || raw_platform_url.trim_end_matches('/') != final_platform_url {
            let now = chrono::Utc::now().timestamp();
            let _ = db.execute(
                "INSERT OR REPLACE INTO app_settings (key, value, description, updated_at) VALUES ('api_url', ?1, 'API 接口地址', ?2)",
                rusqlite::params![final_api_url, now],
            );
            let _ = db.execute(
                "INSERT OR REPLACE INTO app_settings (key, value, description, updated_at) VALUES ('api_platform_url', ?1, '平台地址（OAuth 跳转）', ?2)",
                rusqlite::params![final_platform_url, now],
            );
            log::info!("已自动迁移旧版 API/平台地址到 Appwrite 默认地址: {} / {}", final_api_url, final_platform_url);
        }

        let github_client_id = std::env::var("SMART_RIVER_GITHUB_CLIENT_ID")
            .unwrap_or_else(|_| String::new());

        Self {
            api_url: final_api_url,
            platform_url: final_platform_url,
            github_client_id,
        }
    }

    /// 持久化配置到数据库
    pub fn save_to_db(&self, db: &rusqlite::Connection) -> Result<(), rusqlite::Error> {
        let now = chrono::Utc::now().timestamp();
        let api_url = normalize_api_url(&self.api_url);
        let platform_url = normalize_platform_url(&self.platform_url);
        db.execute(
            "INSERT OR REPLACE INTO app_settings (key, value, description, updated_at) VALUES ('api_url', ?1, 'API 接口地址', ?2)",
            rusqlite::params![api_url, now],
        )?;
        db.execute(
            "INSERT OR REPLACE INTO app_settings (key, value, description, updated_at) VALUES ('api_platform_url', ?1, '平台地址（OAuth 跳转）', ?2)",
            rusqlite::params![platform_url, now],
        )?;
        // 清除旧字段，避免回退读取
        db.execute(
            "DELETE FROM app_settings WHERE key = 'api_base_url'",
            [],
        )?;
        db.execute(
            "DELETE FROM app_settings WHERE key = 'api_mode'",
            [],
        )?;
        Ok(())
    }
}

impl Default for ApiConfig {
    fn default() -> Self {
        Self {
            api_url: DEFAULT_API_URL.to_string(),
            platform_url: DEFAULT_PLATFORM_URL.to_string(),
            github_client_id: String::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_api_config_default() {
        let config = ApiConfig::default();
        assert_eq!(config.api_url, DEFAULT_API_URL);
        assert_eq!(config.platform_url, DEFAULT_PLATFORM_URL);
        assert_eq!(config.github_client_id, "");
    }

    #[test]
    fn test_api_config_serialization() {
        let config = ApiConfig::default();
        let json = serde_json::to_string(&config).unwrap();
        let deserialized: ApiConfig = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.api_url, config.api_url);
        assert_eq!(deserialized.platform_url, config.platform_url);
    }

    #[test]
    fn test_api_config_db_roundtrip() {
        let config = ApiConfig {
            api_url: "https://test.example.com/api/".to_string(),
            platform_url: "https://test.example.com/".to_string(),
            github_client_id: "test_client_id".to_string(),
        };

        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute(
            "CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                description TEXT,
                updated_at INTEGER
            )",
            [],
        ).unwrap();

        config.save_to_db(&db).unwrap();

        let loaded = ApiConfig::from_settings(&db);
        assert_eq!(loaded.api_url, "https://test.example.com/api");
        assert_eq!(loaded.platform_url, "https://test.example.com");
    }

    #[test]
    fn test_api_config_migrates_legacy_production_urls() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute(
            "CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                description TEXT,
                updated_at INTEGER
            )",
            [],
        ).unwrap();
        db.execute(
            "INSERT INTO app_settings (key, value) VALUES ('api_url', 'https://calendar.menghuan.life/api'), ('api_platform_url', 'https://console.menghuan.life')",
            [],
        ).unwrap();

        let loaded = ApiConfig::from_settings(&db);
        assert_eq!(loaded.api_url, DEFAULT_API_URL);
        assert_eq!(loaded.platform_url, DEFAULT_PLATFORM_URL);
    }

    #[test]
    fn test_api_config_legacy_field_compat() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute(
            "CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                description TEXT,
                updated_at INTEGER
            )",
            [],
        ).unwrap();

        db.execute(
            "INSERT INTO app_settings (key, value, description, updated_at) VALUES ('api_base_url', 'https://legacy.example.com/api', '旧 API 地址', ?1)",
            rusqlite::params![1],
        ).unwrap();

        let loaded = ApiConfig::from_settings(&db);
        assert_eq!(loaded.api_url, "https://legacy.example.com/api");
    }
}
