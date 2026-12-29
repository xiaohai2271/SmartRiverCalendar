// HTTP 客户端模块
// 封装 reqwest::Client，提供 Token 管理、401 自动刷新等功能

use crate::api::errors::{ApiError, ApiResult};
use crate::api::types::RefreshTokenResponse;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Mutex, RwLock};

/// Token 持久化回调（刷新成功后同步落盘，只做快速 DB 写，不可回调 HttpClient 方法）
pub type TokenPersistCallback = Arc<dyn Fn(&TokenInfo) -> Result<(), String> + Send + Sync>;

/// Token 信息 (用于 HTTP 客户端内部存储)
#[derive(Debug, Clone)]
pub struct TokenInfo {
    /// 访问令牌
    pub access_token: String,
    /// 刷新令牌
    pub refresh_token: String,
    /// 过期时间 (Unix 时间戳，毫秒)
    pub expires_at: i64,
}

/// HTTP 客户端 — 封装 reqwest，支持 Token 管理
///
/// 功能:
/// - 自动添加 Authorization 头
/// - 401 响应时自动刷新 Token
/// - 防止并发刷新 (使用 Mutex 锁)
/// - 超时控制
pub struct HttpClient {
    /// reqwest 客户端
    client: reqwest::Client,
    /// API 基础 URL
    base_url: String,
    /// Token 存储 (Arc<RwLock> 支持并发读取)
    token_store: Arc<RwLock<Option<TokenInfo>>>,
    /// 刷新锁 (防止并发刷新)
    refresh_lock: Arc<Mutex<()>>,
    /// 刷新成功后的持久化回调
    persist_callback: std::sync::RwLock<Option<TokenPersistCallback>>,
}

impl HttpClient {
    /// 创建新的 HTTP 客户端
    ///
    /// # 参数
    /// - `base_url`: API 基础 URL
    pub fn new(base_url: String) -> Self {
        let base_url = base_url.trim_end_matches('/').to_string();
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_else(|e| {
                log::error!("创建 HTTP 客户端失败: {}", e);
                panic!("创建 HTTP 客户端失败: {}", e)
            });

        Self {
            client,
            base_url,
            token_store: Arc::new(RwLock::new(None)),
            refresh_lock: Arc::new(Mutex::new(())),
            persist_callback: std::sync::RwLock::new(None),
        }
    }

    /// 设置 Token 刷新成功后的持久化回调
    pub fn set_token_persist_callback<F>(&self, callback: F)
    where
        F: Fn(&TokenInfo) -> Result<(), String> + Send + Sync + 'static,
    {
        let mut guard = self.persist_callback.write().unwrap_or_else(|e| e.into_inner());
        *guard = Some(Arc::new(callback));
    }

    /// 设置 Token
    pub async fn set_token(&self, token: TokenInfo) {
        let mut store = self.token_store.write().await;
        *store = Some(token);
    }

    /// 获取当前 Token
    pub async fn get_token(&self) -> Option<TokenInfo> {
        self.token_store.read().await.clone()
    }

    /// 清除 Token
    pub async fn clear_token(&self) {
        let mut store = self.token_store.write().await;
        *store = None;
    }

    /// 获取 API 基础 URL
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// 检查 Token 是否过期 (提前5分钟视为过期)
    pub fn is_token_expired(&self, token: &TokenInfo) -> bool {
        let now = chrono::Utc::now().timestamp_millis();
        now >= token.expires_at - 300_000
    }

    /// GET 请求 (带认证)
    pub async fn get<T: serde::de::DeserializeOwned>(&self, path: &str) -> ApiResult<T> {
        self.request_with_auth("GET", |client, url| client.get(url), path).await
    }

    /// POST 请求 (带认证)
    pub async fn post<T: serde::de::DeserializeOwned, B: serde::Serialize>(
        &self,
        path: &str,
        body: &B,
    ) -> ApiResult<T> {
        self.request_with_auth_body("POST", |client, url| client.post(url), path, body).await
    }

    /// PUT 请求 (带认证)
    pub async fn put<T: serde::de::DeserializeOwned, B: serde::Serialize>(
        &self,
        path: &str,
        body: &B,
    ) -> ApiResult<T> {
        self.request_with_auth_body("PUT", |client, url| client.put(url), path, body).await
    }

    /// DELETE 请求 (带认证)
    pub async fn delete<T: serde::de::DeserializeOwned>(&self, path: &str) -> ApiResult<T> {
        self.request_with_auth("DELETE", |client, url| client.delete(url), path).await
    }

    /// POST 请求 (不带认证，用于登录/注册)
    pub async fn post_no_auth<T: serde::de::DeserializeOwned, B: serde::Serialize>(
        &self,
        path: &str,
        body: &B,
    ) -> ApiResult<T> {
        let url = format!("{}{}", self.base_url, path);
        log::debug!("[HTTP] POST {} (无认证)", url);
        log::debug!("[HTTP] 请求参数: {}", serde_json::to_string(body).unwrap_or_else(|_| "<序列化失败>".to_string()));
        let response = self
            .client
            .post(&url)
            .json(body)
            .send()
            .await?;

        log::debug!("[HTTP] 响应状态: {}", response.status());
        self.handle_response(response).await
    }

    /// 带认证的请求 (GET/DELETE)
    async fn request_with_auth<T: serde::de::DeserializeOwned, F>(
        &self,
        method: &str,
        request_fn: F,
        path: &str,
    ) -> ApiResult<T>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let token = self.get_valid_token().await?;

        let url = format!("{}{}", self.base_url, path);
        log::info!("[HTTP] {} {} (认证)", method, url);
        // 调试日志：输出 token 前缀用于排查认证问题
        log::info!("[HTTP] Token 前缀: {}...", &token.access_token[..token.access_token.len().min(20)]);
        log::info!("[HTTP] Token 过期时间: {} (当前: {})", token.expires_at, chrono::Utc::now().timestamp_millis());
        let response = request_fn(&self.client, &url)
            .bearer_auth(&token.access_token)
            .send()
            .await?;

        let status = response.status();
        log::info!("[HTTP] 响应状态: {}", status);
        // 非 2xx 时输出响应体用于排查
        if !status.is_success() {
            // 先消费 response 获取 body，需要重新构造
            let status_code = status.as_u16();
            let body_text = response.text().await.unwrap_or_else(|_| "<读取失败>".to_string());
            log::error!("[HTTP] 请求失败: {} {} → 状态码: {}, 响应体: {}", method, url, status_code, body_text);
            // 重新解析响应
            if status_code == 401 {
                log::info!("[HTTP] 收到 401，尝试刷新 Token");
                let new_token = self.refresh_token_internal(Some(&token.refresh_token)).await?;
                log::info!("[HTTP] 使用新 Token 重试: {} {}", method, url);
                let retry_response = request_fn(&self.client, &url)
                    .bearer_auth(&new_token.access_token)
                    .send()
                    .await?;
                log::info!("[HTTP] 重试响应状态: {}", retry_response.status());
                if retry_response.status() == reqwest::StatusCode::UNAUTHORIZED {
                    // 重试后仍 401：直接返回认证错误，不再次刷新也不清空刚刷新的 Token
                    return Err(ApiError::AuthError("刷新 Token 后请求仍返回 401 未授权".to_string()));
                }
                return self.handle_response(retry_response).await;
            }
            // 构造错误返回
            if status.is_client_error() {
                return Err(ApiError::Other(format!("客户端错误 {}: {}", status_code, body_text)));
            } else {
                return Err(ApiError::ServerError(format!("服务器错误 {}: {}", status_code, body_text)));
            }
        }

        self.handle_response(response).await
    }

    /// 带认证和 Body 的请求 (POST/PUT)
    async fn request_with_auth_body<T: serde::de::DeserializeOwned, B: serde::Serialize, F>(
        &self,
        method: &str,
        request_fn: F,
        path: &str,
        body: &B,
    ) -> ApiResult<T>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let token = self.get_valid_token().await?;

        let url = format!("{}{}", self.base_url, path);
        log::debug!("[HTTP] {} {} (认证)", method, url);
        log::debug!("[HTTP] 请求参数: {}", serde_json::to_string(body).unwrap_or_else(|_| "<序列化失败>".to_string()));
        let response = request_fn(&self.client, &url)
            .bearer_auth(&token.access_token)
            .json(body)
            .send()
            .await?;

        log::debug!("[HTTP] 响应状态: {}", response.status());

        // 检查是否为 401
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            log::debug!("[HTTP] 收到 401，尝试刷新 Token");
            // 尝试刷新 Token
            let new_token = self.refresh_token_internal(Some(&token.refresh_token)).await?;

            // 使用新 Token 重试
            log::debug!("[HTTP] 使用新 Token 重试: {} {}", method, url);
            let retry_response = request_fn(&self.client, &url)
                .bearer_auth(&new_token.access_token)
                .json(body)
                .send()
                .await?;

            log::debug!("[HTTP] 重试响应状态: {}", retry_response.status());
            if retry_response.status() == reqwest::StatusCode::UNAUTHORIZED {
                // 重试后仍 401：直接返回认证错误，不再次无锁刷新也不清空新 Token
                return Err(ApiError::AuthError("刷新 Token 后请求仍返回 401 未授权".to_string()));
            }
            return self.handle_response(retry_response).await;
        }

        self.handle_response(response).await
    }

    /// 获取有效 Token (自动刷新过期 Token)
    async fn get_valid_token(&self) -> ApiResult<TokenInfo> {
        let token = self.get_token().await;

        match token {
            Some(t) if !self.is_token_expired(&t) => Ok(t),
            Some(_t) => {
                // Token 过期，刷新
                let new_token = self.refresh_token_internal(None).await?;
                Ok(new_token)
            },
            None => Err(ApiError::AuthError("未认证".to_string())),
        }
    }

    /// 内部刷新 Token (使用 refresh_lock 防止并发刷新)
    ///
    /// - `expected_refresh_token` 为 Some 时（401 被动刷新）：若当前内存中的 refresh_token 已与它不同，
    ///   说明其他请求已完成轮换，直接复用当前 Token，绝不拿旧 refresh_token 重放刷新。
    /// - 为 None 时（主动过期刷新）：若当前 Token 未过期，直接复用。
    async fn refresh_token_internal(&self, expected_refresh_token: Option<&str>) -> ApiResult<TokenInfo> {
        // 获取刷新锁
        let _lock = self.refresh_lock.lock().await;

        // 再次检查 Token (可能在等待锁时已被其他请求刷新)
        let current_token = self.get_token().await;
        match expected_refresh_token {
            Some(expected) => {
                if let Some(ref t) = current_token {
                    if t.refresh_token != expected {
                        log::info!("[HTTP] Token 已被并发请求轮换，直接复用当前 Token");
                        return Ok(t.clone());
                    }
                }
            }
            None => {
                if let Some(ref t) = current_token {
                    if !self.is_token_expired(t) {
                        return Ok(t.clone());
                    }
                }
            }
        }

        let refresh_token = current_token
            .as_ref()
            .map(|t| t.refresh_token.clone())
            .ok_or(ApiError::AuthError("无 refresh_token".to_string()))?;

        let new_token = self.do_refresh_request(&refresh_token).await?;
        log::info!("Token 刷新成功");
        Ok(new_token)
    }

    /// 显式使用指定 refresh_token 刷新（走加锁路径，供 CalendarApi::refresh_token 委托调用）
    pub async fn refresh_token_explicit(&self, refresh_token: &str) -> ApiResult<RefreshTokenResponse> {
        let _lock = self.refresh_lock.lock().await;
        if let Some(current) = self.get_token().await {
            if current.refresh_token != refresh_token {
                // 已被其他线程轮换，直接返回当前 Token 对应的响应
                return Ok(self.build_refresh_response(&current));
            }
        }
        let (token_info, resp) = self.do_refresh_request_raw(refresh_token).await?;
        self.set_token(token_info.clone()).await;
        self.persist_token(&token_info);
        Ok(resp)
    }

    fn build_refresh_response(&self, token: &TokenInfo) -> RefreshTokenResponse {
        let now = chrono::Utc::now().timestamp_millis();
        RefreshTokenResponse {
            user_id: 0,
            access_token: token.access_token.clone(),
            refresh_token: token.refresh_token.clone(),
            expires_in: ((token.expires_at - now) / 1000).max(0),
        }
    }

    fn persist_token(&self, token: &TokenInfo) {
        let cb = self.persist_callback
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if let Some(cb) = cb {
            if let Err(e) = cb(token) {
                log::error!("[HTTP] 刷新后持久化 Token 失败: {}", e);
            }
        }
    }

    async fn do_refresh_request(&self, refresh_token: &str) -> ApiResult<TokenInfo> {
        let (token_info, _) = self.do_refresh_request_raw(refresh_token).await?;
        self.set_token(token_info.clone()).await;
        self.persist_token(&token_info);
        Ok(token_info)
    }

    async fn do_refresh_request_raw(&self, refresh_token: &str) -> ApiResult<(TokenInfo, RefreshTokenResponse)> {
        let url = format!("{}{}", self.base_url, "/auth/refresh");
        log::debug!("[HTTP] POST {} (刷新 Token)", url);
        let response = self
            .client
            .post(&url)
            .json(&serde_json::json!({ "refresh_token": refresh_token }))
            .send()
            .await?;

        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            // 请求发出期间 Token 若已被更新，绝不误清空新 Token
            let latest = self.get_token().await;
            if let Some(ref latest_t) = latest {
                if latest_t.refresh_token != refresh_token {
                    log::warn!("[HTTP] 刷新返回 401，但 Token 已更新，复用最新 Token");
                    return Ok((latest_t.clone(), self.build_refresh_response(latest_t)));
                }
            }
            // refresh_token 也过期，需要重新登录
            self.clear_token().await;
            return Err(ApiError::TokenExpired);
        }

        let refresh_response: RefreshTokenResponse = self.handle_response(response).await?;
        let new_token = TokenInfo {
            access_token: refresh_response.access_token.clone(),
            refresh_token: refresh_response.refresh_token.clone(),
            expires_at: chrono::Utc::now().timestamp_millis() + refresh_response.expires_in * 1000,
        };
        Ok((new_token, refresh_response))
    }

    /// 处理响应
    ///
    /// 后端统一响应格式: `{ "code": 0, "message": "success", "data": { ... } }`
    /// 成功时提取 `data` 字段反序列化为目标类型
    async fn handle_response<T: serde::de::DeserializeOwned>(
        &self,
        response: reqwest::Response,
    ) -> ApiResult<T> {
        let status = response.status();

        if status.is_success() {
            let body = response.text().await?;
            log::debug!("[HTTP] 响应体: {}", if body.len() > 500 { &body[..500] } else { &body });

            // 先尝试解析为统一响应格式
            let api_response: serde_json::Value = serde_json::from_str(&body)?;
            let code = api_response.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);

            if code == 0 {
                // 成功：提取 data 字段
                if let Some(data) = api_response.get("data") {
                    let result: T = serde_json::from_value(data.clone())?;
                    Ok(result)
                } else {
                    // data 为 null，尝试直接反序列化整个响应体（兼容无包装格式）
                    let result: T = serde_json::from_str(&body)?;
                    Ok(result)
                }
            } else {
                // 业务错误
                let message = api_response.get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("未知错误")
                    .to_string();
                log::warn!("[HTTP] 业务错误 code={}, message={}", code, message);
                Err(ApiError::Other(format!("业务错误 ({}): {}", code, message)))
            }
        } else if status.is_client_error() {
            let body = response.text().await?;
            log::debug!("[HTTP] 客户端错误 {}: {}", status, body);
            Err(ApiError::Other(format!("客户端错误 {}: {}", status, body)))
        } else {
            let body = response.text().await?;
            log::debug!("[HTTP] 服务器错误 {}: {}", status, body);
            Err(ApiError::ServerError(format!("服务器错误 {}: {}", status, body)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试 HttpClient 创建
    #[test]
    fn test_http_client_creation() {
        let client = HttpClient::new("http://localhost:3000/api".to_string());
        assert_eq!(client.base_url, "http://localhost:3000/api");
    }

    /// 测试 TokenInfo 创建
    #[test]
    fn test_token_info_creation() {
        let token = TokenInfo {
            access_token: "at_123".to_string(),
            refresh_token: "rt_456".to_string(),
            expires_at: chrono::Utc::now().timestamp_millis() + 3600 * 1000,
        };
        assert_eq!(token.access_token, "at_123");
    }

    /// 测试 Token 过期检查 — 未过期
    #[tokio::test]
    async fn test_token_not_expired() {
        let client = HttpClient::new("http://localhost:3000/api".to_string());
        let token = TokenInfo {
            access_token: "test".to_string(),
            refresh_token: "test".to_string(),
            expires_at: chrono::Utc::now().timestamp_millis() + 3600 * 1000, // 1小时后
        };

        assert!(!client.is_token_expired(&token));
    }

    /// 测试 Token 过期检查 — 已过期
    #[tokio::test]
    async fn test_token_expired() {
        let client = HttpClient::new("http://localhost:3000/api".to_string());
        let token = TokenInfo {
            access_token: "test".to_string(),
            refresh_token: "test".to_string(),
            expires_at: chrono::Utc::now().timestamp_millis() - 3600 * 1000, // 1小时前
        };

        assert!(client.is_token_expired(&token));
    }

    /// 测试 Token 存储
    #[tokio::test]
    async fn test_token_store() {
        let client = HttpClient::new("http://localhost:3000/api".to_string());

        // 初始为空
        assert!(client.get_token().await.is_none());

        // 设置 Token
        let token = TokenInfo {
            access_token: "at".to_string(),
            refresh_token: "rt".to_string(),
            expires_at: chrono::Utc::now().timestamp_millis() + 3600 * 1000,
        };
        client.set_token(token.clone()).await;

        // 获取 Token
        let stored = client.get_token().await;
        assert!(stored.is_some());
        assert_eq!(stored.unwrap().access_token, "at");

        // 清除 Token
        client.clear_token().await;
        assert!(client.get_token().await.is_none());
    }

    /// 启动一个极简 mock HTTP 服务器：统计 /auth/refresh 调用次数并校验是否用了过期 refresh_token 重放
    async fn spawn_mock_server(
        valid_refresh: &'static str,
        new_refresh: &'static str,
        access_status: std::sync::Arc<std::sync::atomic::AtomicU16>,
        refresh_delay_ms: u64,
    ) -> (String, std::sync::Arc<std::sync::atomic::AtomicUsize>, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let refresh_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls_clone = refresh_calls.clone();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { break };
                let calls = calls_clone.clone();
                let access_status = access_status.clone();
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let mut buf = vec![0u8; 8192];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let first_line = req.lines().next().unwrap_or("").to_string();
                    let (status, body) = if first_line.starts_with("POST /auth/refresh") {
                        calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(refresh_delay_ms)).await;
                        if req.contains(valid_refresh) {
                            (200, format!("{{\"code\":0,\"message\":\"ok\",\"data\":{{\"user_id\":1,\"access_token\":\"new_at\",\"refresh_token\":\"{}\",\"expires_in\":3600}}}}", new_refresh))
                        } else {
                            (401, "{\"code\":401,\"message\":\"invalid refresh_token\"}".to_string())
                        }
                    } else {
                        // 新 Token（new_at）可通过认证；旧 Token 按预设状态返回（用于模拟 401 后刷新重试成功）
                        let st = if req.contains("Bearer new_at") {
                            200
                        } else {
                            access_status.load(std::sync::atomic::Ordering::SeqCst)
                        };
                        if st == 401 {
                            (401, "{\"code\":401,\"message\":\"unauthorized\"}".to_string())
                        } else {
                            (200, "{\"code\":0,\"message\":\"ok\",\"data\":{\"ok\":true}}".to_string())
                        }
                    };
                    let resp = format!(
                        "HTTP/1.1 {} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        status, body.len(), body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });
        (format!("http://{}", addr), refresh_calls, handle)
    }

    /// 测试：401 并发请求只触发一次刷新，且持久化回调被调用、旧 refresh_token 不被重放
    #[tokio::test]
    async fn test_concurrent_401_refresh_once_and_persist() {
        let access_status = std::sync::Arc::new(std::sync::atomic::AtomicU16::new(401));
        let (base_url, calls, handle) = spawn_mock_server("rt_old", "rt_new", access_status, 100).await;

        let client = std::sync::Arc::new(HttpClient::new(base_url));
        let saved = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let saved_clone = saved.clone();
        client.set_token_persist_callback(move |t| {
            saved_clone.lock().unwrap().push(t.refresh_token.clone());
            Ok(())
        });
        client.set_token(TokenInfo {
            access_token: "old_at".to_string(),
            refresh_token: "rt_old".to_string(),
            expires_at: chrono::Utc::now().timestamp_millis() + 3600_000, // 未过期，但服务端返回 401
        }).await;

        let mut tasks = Vec::new();
        for _ in 0..8 {
            let c = client.clone();
            tasks.push(tokio::spawn(async move {
                let r: ApiResult<serde_json::Value> = c.get("/protected").await;
                r.is_ok()
            }));
        }
        let mut ok_count = 0;
        for t in tasks {
            if t.await.unwrap() {
                ok_count += 1;
            }
        }
        handle.abort();

        assert_eq!(ok_count, 8, "所有并发请求在轮换后应复用新 Token 成功");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1, "8 个并发 401 只能触发 1 次刷新");
        let persisted = saved.lock().unwrap();
        assert_eq!(persisted.as_slice(), &["rt_new".to_string()], "持久化回调必须被调用并写入新 refresh_token");
        let current = client.get_token().await.unwrap();
        assert_eq!(current.refresh_token, "rt_new");
    }

    /// 测试：过期 Token 主动刷新也会触发持久化回调
    #[tokio::test]
    async fn test_expired_token_refresh_persists() {
        let access_status = std::sync::Arc::new(std::sync::atomic::AtomicU16::new(200));
        let (base_url, _calls, handle) = spawn_mock_server("rt_old", "rt_new2", access_status, 10).await;
        let client = HttpClient::new(base_url);
        let saved = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let saved_clone = saved.clone();
        client.set_token_persist_callback(move |t| {
            saved_clone.lock().unwrap().push(t.access_token.clone());
            Ok(())
        });
        client.set_token(TokenInfo {
            access_token: "old_at".to_string(),
            refresh_token: "rt_old".to_string(),
            expires_at: chrono::Utc::now().timestamp_millis() - 1000, // 已过期
        }).await;

        let _: serde_json::Value = client.get("/data").await.unwrap();
        handle.abort();
        assert_eq!(saved.lock().unwrap().as_slice(), &["new_at".to_string()]);
    }
}