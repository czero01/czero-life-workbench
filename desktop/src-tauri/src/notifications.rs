use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use uuid::Uuid;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024;
const BRIDGE_IO_TIMEOUT: Duration = Duration::from_secs(5);

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static PENDING_DEEP_LINK_HASH: OnceLock<Mutex<Option<String>>> = OnceLock::new();

#[derive(Debug, Clone)]
pub struct DesktopBridgeConfig {
    pub url: String,
    pub token: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationRequest {
    pub title: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    pub body: String,
    #[serde(default)]
    pub level: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default = "default_true")]
    pub sound: bool,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotificationResponse {
    pub ok: bool,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_hint: Option<String>,
}

#[cfg(target_os = "macos")]
mod macos_ffi {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_int};

    #[repr(C)]
    pub struct CZeroMacNotifyResult {
        pub code: c_int,
        pub error_message: *mut c_char,
    }

    type ClickCallback = extern "C" fn(*const c_char);

    unsafe extern "C" {
        fn czero_macos_activate_app();
        fn czero_macos_notifications_available() -> bool;
        fn czero_macos_notifications_init(callback: ClickCallback) -> bool;
        fn czero_macos_send_notification(
            title_utf8: *const c_char,
            subtitle_utf8: *const c_char,
            body_utf8: *const c_char,
            category_utf8: *const c_char,
            level_utf8: *const c_char,
            url_utf8: *const c_char,
            play_sound: bool,
        ) -> CZeroMacNotifyResult;
        fn czero_macos_free_string(ptr: *mut c_char);
    }

    extern "C" fn on_notification_clicked(url_ptr: *const c_char) {
        let url = if url_ptr.is_null() {
            None
        } else {
            unsafe { CStr::from_ptr(url_ptr) }
                .to_str()
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        super::handle_notification_click(url.as_deref());
    }

    pub fn activate_app() {
        unsafe { czero_macos_activate_app() };
    }

    pub fn is_available() -> bool {
        unsafe { czero_macos_notifications_available() }
    }

    pub fn init() -> bool {
        unsafe { czero_macos_notifications_init(on_notification_clicked) }
    }

    pub enum MacSendOutcome {
        Ok,
        Unavailable,
        PermissionDenied(String),
        Error(String),
    }

    pub fn send(
        title: &str,
        subtitle: &str,
        body: &str,
        category: &str,
        level: &str,
        url: &str,
        sound: bool,
    ) -> MacSendOutcome {
        let to_c = |s: &str| {
            let cleaned = s.replace('\0', " ");
            CString::new(cleaned).unwrap_or_else(|_| CString::new("").unwrap())
        };
        let c_title = to_c(title);
        let c_subtitle = to_c(subtitle);
        let c_body = to_c(body);
        let c_category = to_c(category);
        let c_level = to_c(level);
        let c_url = to_c(url);

        let res = unsafe {
            czero_macos_send_notification(
                c_title.as_ptr(),
                c_subtitle.as_ptr(),
                c_body.as_ptr(),
                c_category.as_ptr(),
                c_level.as_ptr(),
                c_url.as_ptr(),
                sound,
            )
        };

        let message = if res.error_message.is_null() {
            String::new()
        } else {
            let s = unsafe { CStr::from_ptr(res.error_message) }
                .to_string_lossy()
                .into_owned();
            unsafe { czero_macos_free_string(res.error_message) };
            s
        };

        match res.code {
            0 => MacSendOutcome::Ok,
            1 => MacSendOutcome::Unavailable,
            2 => MacSendOutcome::PermissionDenied(if message.is_empty() {
                "macOS 系统未授予 C-Zero LifeOS 通知权限".to_string()
            } else {
                message
            }),
            _ => MacSendOutcome::Error(if message.is_empty() {
                "发送 macOS 原生通知失败".to_string()
            } else {
                message
            }),
        }
    }
}

pub fn activate_app() {
    #[cfg(target_os = "macos")]
    macos_ffi::activate_app();
}

/// Initializes native notification delegates and click-to-open handlers.
/// Must be called early inside Tauri `setup()` so even cold-launch clicks are captured.
pub fn init(app: &AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
    let _ = PENDING_DEEP_LINK_HASH.set(Mutex::new(None));

    // Register cross-platform tauri-plugin-notification click listener (Windows, Linux, and macOS dev fallback).
    let _ = app.notification().on_action(|performed| {
        let url = performed
            .notification()
            .and_then(|n| n.extra().get("url"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        handle_notification_click(url.as_deref());
    });

    #[cfg(target_os = "macos")]
    {
        if macos_ffi::init() {
            log::info!("[czero-notifications] initialized native macOS UNUserNotificationCenter delegate");
        } else {
            log::info!("[czero-notifications] unbundled macOS runtime detected; using tauri-plugin-notification fallback");
        }
    }
}

/// Extracts a safe in-app hash route (e.g. `#pack/core-subscriptions/renewal-calendar` or `#notifications`)
/// from a notification URL so clicking a notification lands right on the relevant board inside the app.
pub fn extract_local_hash(raw_url: &str) -> Option<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return None;
    }

    let hash_part = if trimmed.starts_with('#') {
        trimmed
    } else if let Ok(parsed) = tauri::Url::parse(trimmed) {
        let frag = parsed.fragment()?;
        // Reconstruct with leading '#'
        let candidate = format!("#{frag}");
        return normalize_allowed_hash(&candidate);
    } else {
        return None;
    };

    normalize_allowed_hash(hash_part)
}

fn normalize_allowed_hash(candidate: &str) -> Option<String> {
    let raw = candidate.trim();
    if !raw.starts_with('#') || raw.len() > 512 {
        return None;
    }
    if raw.chars().any(|c| c.is_control()) {
        return None;
    }
    let body = raw.trim_start_matches('#').trim_start_matches('/');
    if body.is_empty() {
        return None;
    }
    let allowed = body == "desk"
        || body == "knowledge"
        || body == "connectors"
        || body == "vault"
        || body.starts_with("vault/")
        || body == "ledger"
        || body == "autopilot"
        || body == "settings"
        || body.starts_with("settings/")
        || body == "feishu-sync"
        || body == "notifications"
        || body == "plugins"
        || body.starts_with("plugins/")
        || body.starts_with("plugin/")
        || body.starts_with("pack/")
        || body == "jarvis"
        || body.starts_with("jarvis?")
        || body == "tour"
        || body == "onboarding";
    if allowed {
        Some(format!("#{body}"))
    } else {
        None
    }
}

pub fn take_pending_deep_link_hash() -> Option<String> {
    PENDING_DEEP_LINK_HASH
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|mut guard| guard.take())
}

fn store_pending_deep_link_hash(hash: String) {
    if let Some(lock) = PENDING_DEEP_LINK_HASH.get() {
        if let Ok(mut guard) = lock.lock() {
            *guard = Some(hash);
        }
    }
}

pub fn handle_notification_click(target_url: Option<&str>) {
    log::info!(
        "[czero-notifications] notification clicked (target_url={:?})",
        target_url
    );
    let Some(app) = APP_HANDLE.get().cloned() else {
        return;
    };
    let hash = target_url.and_then(extract_local_hash);

    let app_for_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        crate::tray::show_and_focus_main_window(&app_for_main);

        if let Some(target_hash) = hash {
            if let Some(window) = app_for_main.get_webview_window("main") {
                let loaded_local_workbench = window
                    .url()
                    .ok()
                    .map(|u| {
                        matches!(u.scheme(), "http" | "https")
                            && matches!(u.host_str(), Some("127.0.0.1") | Some("localhost"))
                    })
                    .unwrap_or(false);

                if loaded_local_workbench {
                    if let Ok(json_hash) = serde_json::to_string(&target_hash) {
                        let js = format!("window.location.hash = {json_hash};");
                        let _ = window.eval(&js);
                    }
                } else {
                    store_pending_deep_link_hash(target_hash);
                }
            } else {
                store_pending_deep_link_hash(target_hash);
            }
        }
    });
}

/// Sends a native OS notification carrying the C-Zero LifeOS app identity & icon,
/// and brings C-Zero LifeOS to the foreground when clicked.
pub async fn send_native_notification(
    app: &AppHandle,
    req: DesktopNotificationRequest,
) -> DesktopNotificationResponse {
    #[cfg(target_os = "macos")]
    {
        if macos_ffi::is_available() {
            let title = req.title.clone();
            let subtitle = req.subtitle.clone().unwrap_or_default();
            let body = req.body.clone();
            let category = req.category.clone().unwrap_or_else(|| "general".to_string());
            let level = req.level.clone().unwrap_or_else(|| "info".to_string());
            let url = req.url.clone().unwrap_or_default();
            let sound = req.sound;

            let outcome = tokio::task::spawn_blocking(move || {
                macos_ffi::send(&title, &subtitle, &body, &category, &level, &url, sound)
            })
            .await;

            match outcome {
                Ok(macos_ffi::MacSendOutcome::Ok) => {
                    return DesktopNotificationResponse {
                        ok: true,
                        mode: "desktop-shell-macos".to_string(),
                        summary: Some("已发送 C-Zero LifeOS 桌面原生通知".to_string()),
                        error: None,
                        error_hint: None,
                    };
                }
                Ok(macos_ffi::MacSendOutcome::PermissionDenied(err)) => {
                    return DesktopNotificationResponse {
                        ok: false,
                        mode: "desktop-shell-macos".to_string(),
                        summary: None,
                        error: Some(err),
                        error_hint: Some(
                            "请前往「系统设置 → 通知 → C-Zero LifeOS」开启「允许通知」并选择「横幅」或「提醒」样式。"
                                .to_string(),
                        ),
                    };
                }
                Ok(macos_ffi::MacSendOutcome::Error(err)) => {
                    return DesktopNotificationResponse {
                        ok: false,
                        mode: "desktop-shell-macos".to_string(),
                        summary: None,
                        error: Some(format!("发送 macOS 原生通知失败：{err}")),
                        error_hint: Some(
                            "请检查「系统设置 → 通知 → C-Zero LifeOS」权限，并确认未开启勿扰/专注模式。"
                                .to_string(),
                        ),
                    };
                }
                Ok(macos_ffi::MacSendOutcome::Unavailable) => {
                    // Fall through to tauri-plugin-notification for unbundled `tauri dev` runs
                }
                Err(join_err) => {
                    return DesktopNotificationResponse {
                        ok: false,
                        mode: "desktop-shell-macos".to_string(),
                        summary: None,
                        error: Some(format!("macOS 通知任务异常：{join_err}")),
                        error_hint: None,
                    };
                }
            }
        }
    }

    // Cross-platform Tauri notification plugin path (Windows, Linux, and unbundled macOS dev)
    let mut builder = app
        .notification()
        .builder()
        .title(&req.title)
        .body(&req.body);

    if req.sound {
        #[cfg(target_os = "macos")]
        {
            builder = builder.sound("NSUserNotificationDefaultSoundName");
        }
        #[cfg(not(target_os = "macos"))]
        {
            builder = builder.sound("default");
        }
    }

    if let Some(url) = req.url.as_deref().filter(|s| !s.trim().is_empty()) {
        builder = builder.extra("url", url);
    }

    let mode = if cfg!(target_os = "windows") {
        "desktop-shell-windows"
    } else if cfg!(target_os = "macos") {
        "desktop-shell-macos-dev"
    } else {
        "desktop-shell-linux"
    };

    match builder.show() {
        Ok(()) => DesktopNotificationResponse {
            ok: true,
            mode: mode.to_string(),
            summary: Some("已发送 C-Zero LifeOS 桌面原生通知".to_string()),
            error: None,
            error_hint: None,
        },
        Err(err) => DesktopNotificationResponse {
            ok: false,
            mode: mode.to_string(),
            summary: None,
            error: Some(format!("发送桌面原生通知失败：{err}")),
            error_hint: Some("请检查系统通知权限及免打扰/专注模式设置。".to_string()),
        },
    }
}

/// Starts a lightweight loopback-only authenticated HTTP bridge (`127.0.0.1:<ephemeral>`)
/// so the Node 22 sidecar can deliver OS notifications through the native Tauri app shell
/// (preserving C-Zero LifeOS app icon and click-to-open behavior).
pub fn start_desktop_bridge(app: AppHandle) -> Result<DesktopBridgeConfig, String> {
    let std_listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("绑定桌面通知回环桥接端口失败: {e}"))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|e| format!("设置桌面通知桥接非阻塞模式失败: {e}"))?;
    let port = std_listener
        .local_addr()
        .map_err(|e| format!("读取桌面通知桥接端口失败: {e}"))?
        .port();

    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let url = format!("http://127.0.0.1:{port}");

    let bridge_token = token.clone();
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::from_std(std_listener) {
            Ok(l) => l,
            Err(err) => {
                log::error!("[czero-desktop-bridge] failed to initialize tokio listener: {err}");
                return;
            }
        };
        log::info!("[czero-desktop-bridge] listening on http://127.0.0.1:{port}");

        loop {
            match listener.accept().await {
                Ok((stream, _peer)) => {
                    let app_h = app.clone();
                    let tok = bridge_token.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = handle_bridge_connection(stream, &app_h, &tok).await;
                    });
                }
                Err(err) => {
                    log::warn!("[czero-desktop-bridge] accept error: {err}");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
    });

    Ok(DesktopBridgeConfig { url, token })
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    authorization: Option<String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, (u16, &'static str)> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let header_end: usize;

    loop {
        let n = tokio::time::timeout(BRIDGE_IO_TIMEOUT, stream.read(&mut tmp))
            .await
            .map_err(|_| (408, "request timeout"))?
            .map_err(|_| (400, "read error"))?;
        if n == 0 {
            return Err((400, "unexpected eof"));
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > MAX_HEADER_BYTES {
            return Err((431, "headers too large"));
        }
    }

    let header_str = std::str::from_utf8(&buf[..header_end]).map_err(|_| (400, "invalid utf-8 headers"))?;
    let mut lines = header_str.split("\r\n");
    let request_line = lines.next().ok_or((400, "missing request line"))?;
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts.next().ok_or((400, "missing method"))?.to_string();
    let path = req_parts.next().ok_or((400, "missing path"))?.to_string();

    let mut content_length: usize = 0;
    let mut authorization: Option<String> = None;

    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-length" {
                content_length = val.parse::<usize>().map_err(|_| (400, "invalid content-length"))?;
                if content_length > MAX_BODY_BYTES {
                    return Err((413, "payload too large"));
                }
            } else if key == "authorization" {
                authorization = Some(val.to_string());
            }
        }
    }

    let mut body = buf[header_end..].to_vec();
    while body.len() < content_length {
        let remaining = content_length - body.len();
        let chunk_len = remaining.min(tmp.len());
        let n = tokio::time::timeout(BRIDGE_IO_TIMEOUT, stream.read(&mut tmp[..chunk_len]))
            .await
            .map_err(|_| (408, "body timeout"))?
            .map_err(|_| (400, "body read error"))?;
        if n == 0 {
            return Err((400, "truncated body"));
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(content_length);

    Ok(ParsedHttpRequest {
        method,
        path,
        authorization,
        body,
    })
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

async fn write_json_response(
    stream: &mut TcpStream,
    status_code: u16,
    reason: &str,
    body_json: &str,
) -> std::io::Result<()> {
    let raw = format!(
        "HTTP/1.1 {status_code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_json}",
        body_json.len()
    );
    stream.write_all(raw.as_bytes()).await?;
    stream.flush().await
}

async fn handle_bridge_connection(
    mut stream: TcpStream,
    app: &AppHandle,
    expected_token: &str,
) -> std::io::Result<()> {
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err((code, msg)) => {
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            return write_json_response(&mut stream, code, "Error", &body).await;
        }
    };

    let expected_auth = format!("Bearer {expected_token}");
    if req.authorization.as_deref() != Some(expected_auth.as_str()) {
        let body = serde_json::json!({ "ok": false, "error": "unauthorized" }).to_string();
        return write_json_response(&mut stream, 401, "Unauthorized", &body).await;
    }

    if req.method == "GET" && req.path == "/health" {
        return write_json_response(&mut stream, 200, "OK", r#"{"ok":true}"#).await;
    }

    if req.method != "POST" || req.path != "/notify" {
        let body = serde_json::json!({ "ok": false, "error": "not found" }).to_string();
        return write_json_response(&mut stream, 404, "Not Found", &body).await;
    }

    let payload = match serde_json::from_slice::<DesktopNotificationRequest>(&req.body) {
        Ok(p) => p,
        Err(err) => {
            let body = serde_json::json!({
                "ok": false,
                "error": format!("invalid notification payload: {err}")
            })
            .to_string();
            return write_json_response(&mut stream, 400, "Bad Request", &body).await;
        }
    };

    let outcome = send_native_notification(app, payload).await;
    let body = serde_json::to_string(&outcome)
        .unwrap_or_else(|_| r#"{"ok":false,"error":"serialization error"}"#.to_string());
    write_json_response(&mut stream, 200, "OK", &body).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_local_hash_accepts_known_workbench_routes() {
        assert_eq!(
            extract_local_hash("http://127.0.0.1:51454/#pack/core-subscriptions/renewal-calendar"),
            Some("#pack/core-subscriptions/renewal-calendar".to_string())
        );
        assert_eq!(
            extract_local_hash("http://localhost:4310/#notifications"),
            Some("#notifications".to_string())
        );
        assert_eq!(
            extract_local_hash("https://my.example.com/#pack/core-memo/memo-list"),
            Some("#pack/core-memo/memo-list".to_string())
        );
        assert_eq!(
            extract_local_hash("#settings/system"),
            Some("#settings/system".to_string())
        );
    }

    #[test]
    fn extract_local_hash_rejects_unknown_or_empty_fragments() {
        assert_eq!(extract_local_hash(""), None);
        assert_eq!(extract_local_hash("http://127.0.0.1:4310"), None);
        assert_eq!(extract_local_hash("http://127.0.0.1:4310/#unknown-anchor"), None);
        assert_eq!(extract_local_hash("#javascript:alert(1)"), None);
        assert_eq!(extract_local_hash("#notifications\nEvil"), None);
    }
}
