// 桌面端 Appwrite 原生 OAuth 登录模块
// 流程：本地 127.0.0.1 随机端口监听 → 打开浏览器走 Appwrite 原生 OAuth2 Token 授权
// → 回调拿到 tokenId + secret → 调用后端 /auth/oauth-exchange 换取业务 Token → 落盘并返回前端。
// 全程单次 invoke await 完成，无后台轮询与跨进程事件状态机。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

use crate::api::CalendarApi;
use crate::auth::oauth::OAuthService;
use crate::auth::token::{TokenInfo, TokenStore};
use crate::db::connection::DatabaseConnection;

/// Appwrite API Endpoint（与线上项目一致）
pub const DEFAULT_APPWRITE_ENDPOINT: &str = "https://app.menghuan.life/v1";
/// Appwrite 项目 ID
pub const DEFAULT_APPWRITE_PROJECT_ID: &str = "6b32593800118b039205";
/// OAuth 整体超时（5 分钟）
pub const OAUTH_TIMEOUT_SECS: u64 = 5 * 60;
/// 单次连接请求头读取超时，防止浏览器预连接挂住监听
const CONN_READ_TIMEOUT_SECS: u64 = 15;
/// 单次 HTTP 请求最大读取字节数
const MAX_REQUEST_BYTES: usize = 64 * 1024;

/// 全局防重入标志
static OAUTH_IN_PROGRESS: AtomicBool = AtomicBool::new(false);
/// 当前进行中的 OAuth 取消令牌
static OAUTH_CANCEL_TOKEN: Mutex<Option<CancellationToken>> = Mutex::new(None);

/// 流程退出时自动释放防重入标志并清理取消令牌（处理 panic/提前 return 之外的正常与取消路径）
struct OAuthInProgressGuard;

impl Drop for OAuthInProgressGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = OAUTH_CANCEL_TOKEN.lock() {
            *guard = None;
        }
        OAUTH_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

/// 取消正在进行的桌面 OAuth 登录
pub fn cancel_pending_oauth() -> bool {
    if let Ok(guard) = OAUTH_CANCEL_TOKEN.lock() {
        if let Some(token) = guard.as_ref() {
            token.cancel();
            return true;
        }
    }
    false
}

/// 获取 Appwrite 项目 ID（优先环境变量）
fn appwrite_project_id() -> String {
    std::env::var("APPWRITE_PROJECT_ID")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_APPWRITE_PROJECT_ID.to_string())
}

/// 构造与 Appwrite JS SDK `account.createOAuth2Token` 一致的授权 URL
pub fn build_appwrite_oauth_url(
    endpoint: &str,
    project_id: &str,
    redirect_url: &str,
    state: &str,
) -> String {
    let base = format!(
        "{}/account/tokens/oauth2/github",
        endpoint.trim_end_matches('/')
    );
    let mut url = url::Url::parse(&base).expect("Appwrite endpoint 必须是合法 URL");
    url.query_pairs_mut()
        .append_pair("project", project_id)
        .append_pair("success", redirect_url)
        .append_pair("failure", redirect_url)
        .append_pair("state", state);
    url.to_string()
}

/// 构造友好的 HTML 响应（关闭连接，浏览器展示结果）
fn html_response(status_line: &str, title: &str, detail: &str) -> Vec<u8> {
    let body = format!(
        "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>{}</title></head>\
         <body style=\"font-family:sans-serif;text-align:center;padding-top:80px\">\
         <h2>{}</h2><p>{}</p></body></html>",
        title, title, detail
    );
    format!(
        "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status_line,
        body.len(),
        body
    )
    .into_bytes()
}

/// 对纯文本做 HTML 转义，避免错误参数回显造成注入
fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// 从 HTTP 请求行解析 Appwrite OAuth 回调参数
///
/// 兼容 `tokenId` 或 `userId` 两种参数名，校验 state（回调带 state 时必须严格相等），
/// 返回 `(user_id_or_token_id, secret)`。
pub fn parse_callback_request(
    request: &str,
    expected_state: &str,
) -> Result<(String, String), String> {
    let first_line = request.lines().next().unwrap_or("");
    let path = first_line
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| "无效的 OAuth 回调请求".to_string())?;
    let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");

    let mut token_id: Option<String> = None;
    let mut secret: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;

    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "tokenId" if token_id.is_none() => token_id = Some(value.into_owned()),
            "userId" if token_id.is_none() => token_id = Some(value.into_owned()),
            "secret" if secret.is_none() => secret = Some(value.into_owned()),
            "state" => state = Some(value.into_owned()),
            "error" => error = Some(value.into_owned()),
            _ => {}
        }
    }

    if let Some(err) = error.filter(|e| !e.is_empty()) {
        return Err(format!("OAuth 授权失败: {}", err));
    }

    if let Some(cb_state) = state {
        if cb_state != expected_state {
            return Err("OAuth state 不匹配，可能遭受 CSRF 攻击".to_string());
        }
    }

    let user_id = token_id.filter(|v| !v.is_empty()).ok_or_else(|| {
        "回调缺少 tokenId/userId 参数".to_string()
    })?;
    let secret = secret.filter(|v| !v.is_empty()).ok_or_else(|| {
        "回调缺少 secret 参数".to_string()
    })?;

    Ok((user_id, secret))
}

/// 读取一次 HTTP 请求头（带超时与大小上限），返回请求文本
async fn read_request_head(stream: &mut TcpStream) -> Result<String, String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    loop {
        let read_future = tokio::time::timeout(
            Duration::from_secs(CONN_READ_TIMEOUT_SECS),
            stream.read(&mut chunk),
        );
        let n = read_future
            .await
            .map_err(|_| "读取回调请求超时".to_string())?
            .map_err(|e| format!("读取回调请求失败: {}", e))?;
        if n == 0 {
            return Ok(String::new());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.windows(2).any(|w| w == b"\n\n") {
            break;
        }
        if buf.len() > MAX_REQUEST_BYTES {
            return Err("回调请求头过大".to_string());
        }
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// 等待本地 HTTP 回调（支持取消、超时、跳过浏览器预连接）
pub async fn wait_for_callback(
    listener: TcpListener,
    expected_state: &str,
    cancel_token: &CancellationToken,
    timeout_duration: Duration,
) -> Result<(String, String), String> {
    let listen_future = async {
        loop {
            // 取消信号同时作用于 accept 与读取请求头，确保取消立即关闭 listener
            let accept_result = tokio::select! {
                _ = cancel_token.cancelled() => return Err("OAuth 登录已取消".to_string()),
                res = listener.accept() => res,
            };
            let (mut stream, _) = accept_result.map_err(|e| format!("接受回调连接失败: {}", e))?;

            let read_result = tokio::select! {
                _ = cancel_token.cancelled() => return Err("OAuth 登录已取消".to_string()),
                res = read_request_head(&mut stream) => res,
            };
            let request = match read_result {
                Ok(req) => req,
                Err(_) => continue, // 预连接/空连接/超时连接直接跳过
            };
            if request.trim().is_empty() {
                continue;
            }

            let (is_get_callback, parse_result) = {
                let first = request.lines().next().unwrap_or("");
                let is_get = first.starts_with("GET ");
                (is_get, parse_callback_request(&request, expected_state))
            };

            if !is_get_callback {
                let _ = stream.write_all(&html_response("400 Bad Request", "无效请求", "请使用浏览器完成授权")).await;
                continue;
            }

            match parse_result {
                Ok(credentials) => {
                    let html = html_response(
                        "200 OK",
                        "授权成功",
                        "请返回小河日历应用，此页面可以关闭",
                    );
                    let _ = stream.write_all(&html).await;
                    let _ = stream.flush().await;
                    return Ok(credentials);
                }
                Err(msg) => {
                    let escaped = escape_html(&msg);
                    let html = html_response("400 Bad Request", "授权失败", &escaped);
                    let _ = stream.write_all(&html).await;
                    let _ = stream.flush().await;
                    return Err(msg);
                }
            }
        }
    };

    tokio::select! {
        _ = cancel_token.cancelled() => Err("OAuth 登录已取消".to_string()),
        result = tokio::time::timeout(timeout_duration, listen_future) => {
            result.map_err(|_| "OAuth 授权超时（5 分钟未完成），请重试".to_string())?
        }
    }
}

/// 执行 Appwrite 原生 OAuth 回调流程，返回 `(user_id, secret)`
async fn perform_native_oauth_callback(
    provider: &str,
    cancel_token: &CancellationToken,
) -> Result<(String, String), String> {
    if provider != "github" {
        return Err(format!("不支持的 OAuth 提供商: {}（当前仅支持 github）", provider));
    }

    // 绑定 IPv4 回环随机端口，避免 localhost 被浏览器优先解析到 IPv6 ::1
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("启动本地 OAuth 回调监听失败: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地回调端口失败: {}", e))?
        .port();
    let redirect_url = format!("http://127.0.0.1:{}/callback", port);
    let state = OAuthService::generate_state();
    let endpoint = std::env::var("APPWRITE_ENDPOINT")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_APPWRITE_ENDPOINT.to_string());
    let auth_url = build_appwrite_oauth_url(&endpoint, &appwrite_project_id(), &redirect_url, &state);

    log::info!("[desktop_oauth] Appwrite OAuth 监听已启动: {}", redirect_url);
    open::that(&auth_url).map_err(|e| format!("打开系统浏览器失败: {}", e))?;

    wait_for_callback(listener, &state, cancel_token, Duration::from_secs(OAUTH_TIMEOUT_SECS)).await
}

/// 执行 Appwrite 原生 OAuth 登录并换取业务 Token（内存 token 由 api_client.oauth_exchange 设置）
pub async fn login_with_appwrite_oauth(
    provider: &str,
    api_client: &Arc<dyn CalendarApi>,
) -> Result<crate::api::AuthResponse, String> {
    if OAUTH_IN_PROGRESS
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有进行中的登录".to_string());
    }
    let cancel_token = CancellationToken::new();
    if let Ok(mut guard) = OAUTH_CANCEL_TOKEN.lock() {
        *guard = Some(cancel_token.clone());
    }
    let _guard = OAuthInProgressGuard;

    let (user_id, secret) = tokio::select! {
        _ = cancel_token.cancelled() => return Err("OAuth 登录已取消".to_string()),
        res = perform_native_oauth_callback(provider, &cancel_token) => res?,
    };

    // 换取业务 Token 阶段同样响应取消
    let response = tokio::select! {
        _ = cancel_token.cancelled() => return Err("OAuth 登录已取消".to_string()),
        res = api_client.oauth_exchange(&user_id, &secret) => res.map_err(|e| format!("GitHub OAuth 登录失败: {}", e))?,
    };

    Ok(response)
}

/// 持久化登录结果（保存 Token 到 SQLite、拉取 profile 并 upsert local_users）
/// 与 `auth_login` 保持一致，但保存 Token 失败或 profile 失败均明确报错并清理残留凭据。
pub async fn persist_oauth_login(
    response: &crate::api::AuthResponse,
    api_client: &Arc<dyn CalendarApi>,
    db: &Mutex<DatabaseConnection>,
) -> Result<serde_json::Value, String> {
    let token_store = TokenStore::new();
    let token_info = TokenInfo {
        access_token: response.access_token.clone(),
        refresh_token: response.refresh_token.clone(),
        expires_at: chrono::Utc::now().timestamp_millis() + response.expires_in * 1000,
        user_id: response.user_id,
    };
    {
        let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
        let conn = db_conn.get_connection();
        token_store
            .save_tokens(&conn, &token_info)
            .map_err(|e| format!("登录凭据保存失败: {}", e))?;
        log::info!("[desktop_oauth] 已保存 Token 到数据库 (user_id={})", response.user_id);
    }

    match api_client.get_profile().await {
        Ok(profile) => {
            let db_conn = db.lock().map_err(|e| format!("数据库锁获取失败: {}", e))?;
            let now = chrono::Utc::now().timestamp();
            db_conn
                .execute(|conn| {
                    conn.execute("UPDATE local_users SET is_current = 0 WHERE is_current = 1", [])
                })
                .map_err(|e| format!("更新本地用户状态失败: {}", e))?;
            db_conn
                .execute(|conn| {
                    conn.execute(
                        "INSERT OR REPLACE INTO local_users (user_id, email, display_name, is_current, created_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        rusqlite::params![profile.id, profile.email, profile.display_name, 1, now, now],
                    )
                })
                .map_err(|e| format!("保存本地用户失败: {}", e))?;
        }
        Err(e) => {
            log::error!("[desktop_oauth] 获取用户资料失败: {}, 清除已设置的 Token", e);
            clear_client_token(api_client).await;
            if let Ok(db_conn) = db.lock() {
                let _ = token_store.delete_tokens(&db_conn.get_connection(), response.user_id);
            }
            return Err(format!("登录成功但获取用户信息失败: {}", e));
        }
    }

    serde_json::to_value(response).map_err(|e| format!("序列化失败: {}", e))
}

/// 清除客户端内存中的 Token
async fn clear_client_token(api_client: &Arc<dyn CalendarApi>) {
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    /// 构造带查询参数的 GET 请求
    fn build_request(query: &str) -> String {
        format!("GET /callback?{} HTTP/1.1\r\nHost: 127.0.0.1:1234\r\n\r\n", query)
    }

    #[test]
    fn test_build_appwrite_oauth_url() {
        let url = build_appwrite_oauth_url(
            "https://app.menghuan.life/v1/",
            "proj123",
            "http://127.0.0.1:54321/callback",
            "state-abc",
        );
        assert!(url.starts_with("https://app.menghuan.life/v1/account/tokens/oauth2/github?"));
        let parsed = url::Url::parse(&url).unwrap();
        let params: std::collections::HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(params.get("project").map(String::as_str), Some("proj123"));
        assert_eq!(
            params.get("success").map(String::as_str),
            Some("http://127.0.0.1:54321/callback")
        );
        assert_eq!(
            params.get("failure").map(String::as_str),
            Some("http://127.0.0.1:54321/callback")
        );
        assert_eq!(params.get("state").map(String::as_str), Some("state-abc"));
    }

    #[test]
    fn test_parse_token_id_and_percent_encoded_secret() {
        let req = build_request("tokenId=uid-1&secret=a%2Bb%3D%3D&state=st-1");
        let (uid, secret) = parse_callback_request(&req, "st-1").unwrap();
        assert_eq!(uid, "uid-1");
        assert_eq!(secret, "a+b==");
    }

    #[test]
    fn test_parse_user_id_compatible() {
        let req = build_request("userId=uid-2&secret=sec-2&state=st-2");
        let (uid, secret) = parse_callback_request(&req, "st-2").unwrap();
        assert_eq!(uid, "uid-2");
        assert_eq!(secret, "sec-2");
    }

    #[test]
    fn test_state_mismatch_rejected() {
        let req = build_request("tokenId=uid-1&secret=sec-1&state=evil");
        let err = parse_callback_request(&req, "expected").unwrap_err();
        assert!(err.contains("state 不匹配"), "实际错误: {}", err);
    }

    #[test]
    fn test_error_param_rejected() {
        let req = build_request("error=access_denied&error_description=nope");
        let err = parse_callback_request(&req, "st").unwrap_err();
        assert!(err.contains("access_denied"));
    }

    #[test]
    fn test_missing_secret_rejected() {
        let req = build_request("tokenId=uid-1&state=st");
        assert!(parse_callback_request(&req, "st").is_err());
    }

    /// 启动测试监听器并发送一次请求，验证完整 HTTP 回调处理
    async fn run_single_http_exchange(raw_request: &str, expected_state: &str) -> (Result<(String, String), String>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let cancel = CancellationToken::new();
        let state = expected_state.to_string();
        let handle = tokio::spawn(async move {
            wait_for_callback(listener, &state, &cancel, Duration::from_secs(5)).await
        });

        let mut client = TcpStream::connect(addr).await.unwrap();
        client.write_all(raw_request.as_bytes()).await.unwrap();
        let mut resp = Vec::new();
        client.read_to_end(&mut resp).await.unwrap();
        let result = handle.await.unwrap();
        (result, String::from_utf8_lossy(&resp).into_owned())
    }

    #[tokio::test]
    async fn test_http_callback_success_returns_html() {
        let (result, resp) = run_single_http_exchange(
            &build_request("tokenId=t-99&secret=s-99&state=ok-state"),
            "ok-state",
        )
        .await;
        assert_eq!(result.unwrap(), ("t-99".to_string(), "s-99".to_string()));
        assert!(resp.contains("Content-Type: text/html; charset=utf-8"));
        assert!(resp.contains("授权成功") && resp.contains("请返回小河日历应用，此页面可以关闭"));
    }

    #[tokio::test]
    async fn test_http_callback_state_mismatch_closes_listener() {
        let (result, resp) = run_single_http_exchange(
            &build_request("tokenId=t&secret=s&state=wrong"),
            "right",
        )
        .await;
        assert!(result.is_err());
        assert!(resp.contains("400 Bad Request"));
        assert!(resp.contains("授权失败"));
    }

    #[tokio::test]
    async fn test_http_callback_cancel_immediate() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cancel = CancellationToken::new();
        let cancel_clone = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            cancel_clone.cancel();
        });
        let start = std::time::Instant::now();
        let result = wait_for_callback(listener, "st", &cancel, Duration::from_secs(60)).await;
        assert_eq!(result.unwrap_err(), "OAuth 登录已取消");
        assert!(start.elapsed() < Duration::from_millis(500));
    }

    #[test]
    fn test_html_escape() {
        assert_eq!(escape_html("<script>&\""), "&lt;script&gt;&amp;&quot;");
    }
}
