use crate::config::{DesktopConfig, DesktopPaths};
use crate::sidecar::{SidecarSupervisor, CZERO_RESTART_EXIT_CODE};
use crate::slots;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

const IDLE_HOT_SWAP_THRESHOLD_MS: u64 = 180_000; // 3 minutes idle when foreground window is visible
const SHELL_UPDATE_CHECK_INTERVAL_SECS: u64 = 6 * 60 * 60; // 6 hours

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellUpdatePublicState {
    pub update_ready: bool,
    pub downloading: bool,
    pub pending_version: Option<String>,
    pub pending_notes: Option<String>,
}

pub struct PreparedShellUpdate {
    pub update: Update,
    pub bytes: Vec<u8>,
    pub version: String,
    pub notes: Option<String>,
}

#[derive(Default)]
pub struct ShellUpdateStore {
    pub downloading: bool,
    pub prepared: Option<PreparedShellUpdate>,
}

impl ShellUpdateStore {
    pub fn snapshot(&self) -> ShellUpdatePublicState {
        match &self.prepared {
            Some(p) => ShellUpdatePublicState {
                update_ready: true,
                downloading: self.downloading,
                pending_version: Some(p.version.clone()),
                pending_notes: p.notes.clone(),
            },
            None => ShellUpdatePublicState {
                update_ready: false,
                downloading: self.downloading,
                pending_version: None,
                pending_notes: None,
            },
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IdleCheckResponse {
    safe_to_hot_swap: bool,
    idle_ms: u64,
    pending_slot_version: Option<String>,
}

pub fn notify_webview_event(app: &AppHandle, event_name: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let js = format!("window.dispatchEvent(new CustomEvent({event_name:?}));");
        let _ = window.eval(&js);
    }
}

pub fn navigate_main_window(app: &AppHandle, port: u16, dev_frontend_url: Option<&str>) {
    if let Some(window) = app.get_webview_window("main") {
        let base = dev_frontend_url
            .map(|u| u.trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| format!("http://127.0.0.1:{port}"));
        let target = match crate::notifications::take_pending_deep_link_hash() {
            Some(hash) => format!("{base}/{hash}"),
            None => base,
        };
        if let Ok(url) = Url::parse(&target) {
            let _ = window.navigate(url);
        }
    }
}

#[allow(dead_code)]
pub fn navigate_main_window_to_port(app: &AppHandle, port: u16) {
    navigate_main_window(app, port, None);
}

/// Checks for a newer Tauri shell installer and silently pre-downloads + verifies
/// its signed payload in the background without interrupting the user.
pub async fn check_and_predownload_shell_update(
    app: &AppHandle,
    store: &Arc<Mutex<ShellUpdateStore>>,
) -> Result<ShellUpdatePublicState, String> {
    {
        let mut guard = store.lock().map_err(|_| "更新锁异常".to_string())?;
        if guard.downloading {
            return Ok(guard.snapshot());
        }
        guard.downloading = true;
    }

    let result = async {
        let updater = app
            .updater_builder()
            .build()
            .map_err(|e| format!("初始化客户端更新器失败: {e}"))?;
        let Some(update) = updater
            .check()
            .await
            .map_err(|e| format!("检查客户端整包更新失败: {e}"))?
        else {
            return Ok(None);
        };

        let version = update.version.clone();
        let notes = update.body.clone();

        // Skip re-downloading if the exact same version is already staged in memory
        if let Ok(guard) = store.lock() {
            if let Some(existing) = &guard.prepared {
                if existing.version == version {
                    return Ok(None);
                }
            }
        }

        log::info!("[czero-shell-updater] pre-downloading verified shell update v{version}...");
        let bytes = update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| format!("后台预下载客户端整包失败: {e}"))?;

        Ok::<Option<PreparedShellUpdate>, String>(Some(PreparedShellUpdate {
            update,
            bytes,
            version,
            notes,
        }))
    }
    .await;

    let mut notify_ready = false;
    let outcome = {
        let mut guard = store.lock().map_err(|_| "更新锁异常".to_string())?;
        guard.downloading = false;
        match result {
            Ok(Some(prepared)) => {
                guard.prepared = Some(prepared);
                notify_ready = true;
                Ok(guard.snapshot())
            }
            Ok(None) => Ok(guard.snapshot()),
            Err(err) => Err(err),
        }
    };

    if notify_ready {
        notify_webview_event(app, "czero:shell-update-ready");
        notify_webview_event(app, "czero:desktop-status-changed");
    }

    outcome
}

/// Spawns three lightweight background tasks:
/// 1. Sidecar exit supervisor (handles exit code 75 hot-restart & crash recovery)
/// 2. Silent idle-safe A/B kernel hot-swap loop
/// 3. Non-disruptive Tauri shell full-package pre-download loop
pub fn spawn_background_supervisors(
    app: AppHandle,
    paths: DesktopPaths,
    config: Arc<Mutex<DesktopConfig>>,
    sidecar: SidecarSupervisor,
    shell_store: Arc<Mutex<ShellUpdateStore>>,
    is_dev: bool,
) {
    // 1. Sidecar process exit & hot-restart supervisor (every 500ms)
    {
        let app = app.clone();
        let config = config.clone();
        let sidecar = sidecar.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let Some(code) = sidecar.poll_child_exit() else {
                    continue;
                };
                let (space_dir, preferred_port) = {
                    let cfg = config.lock().unwrap();
                    (cfg.space_dir.clone(), cfg.preferred_port)
                };
                let promote = !is_dev && code == CZERO_RESTART_EXIT_CODE;
                log::info!(
                    "[czero-supervisor] Node sidecar exited (code={code}); restarting (promote_pending={promote})..."
                );
                match sidecar.start_or_restart(&space_dir, preferred_port, promote).await {
                    Ok((port, slot)) => {
                        log::info!(
                            "[czero-supervisor] kernel v{} ready on port {port}",
                            slot.version
                        );
                        navigate_main_window(&app, port, sidecar.dev_frontend_url().as_deref());
                        notify_webview_event(&app, "czero:desktop-status-changed");
                    }
                    Err(err) => {
                        log::error!("[czero-supervisor] restart failed: {err}");
                        tokio::time::sleep(Duration::from_secs(3)).await;
                    }
                }
            }
        });
    }

    // In local Dev Shell mode, never auto-swap A/B slots or download production shell installers.
    if is_dev {
        return;
    }

    // 2. Smart zero-interruption A/B kernel hot-swap watcher (every 30s)
    {
        let app = app.clone();
        let paths = paths.clone();
        let config = config.clone();
        let sidecar = sidecar.clone();
        tauri::async_runtime::spawn(async move {
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());

            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;

                if slots::read_pending_slot(&paths.runtime_dir).is_none() {
                    continue;
                }
                let Some(port) = sidecar.current_port() else {
                    continue;
                };

                let idle_url = format!("http://127.0.0.1:{port}/api/updater/idle-check");
                let Ok(resp) = client.get(&idle_url).send().await else {
                    continue;
                };
                let Ok(idle) = resp.json::<IdleCheckResponse>().await else {
                    continue;
                };
                if !idle.safe_to_hot_swap || idle.pending_slot_version.is_none() {
                    continue;
                }

                // Only perform automatic silent switch when window is minimized to tray
                // OR user has been idle for >= 3 minutes with zero busy/edit signals.
                let window_hidden = app
                    .get_webview_window("main")
                    .and_then(|w| w.is_visible().ok())
                    .map(|visible| !visible)
                    .unwrap_or(true);

                if !window_hidden && idle.idle_ms < IDLE_HOT_SWAP_THRESHOLD_MS {
                    continue;
                }

                let (space_dir, preferred_port) = {
                    let cfg = config.lock().unwrap();
                    (cfg.space_dir.clone(), cfg.preferred_port)
                };
                log::info!(
                    "[czero-hot-swap] safe idle window detected (hidden={window_hidden}, idleMs={}); switching to pending kernel...",
                    idle.idle_ms
                );
                match sidecar.start_or_restart(&space_dir, preferred_port, true).await {
                    Ok((new_port, slot)) => {
                        log::info!(
                            "[czero-hot-swap] silently switched to kernel v{} on port {new_port}",
                            slot.version
                        );
                        navigate_main_window_to_port(&app, new_port);
                        notify_webview_event(&app, "czero:desktop-status-changed");
                    }
                    Err(err) => {
                        log::error!("[czero-hot-swap] failed: {err}");
                    }
                }
            }
        });
    }

    // 3. Background Tauri shell full-package pre-download loop
    {
        let app = app.clone();
        let shell_store = shell_store.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(15)).await;
            loop {
                if let Err(err) = check_and_predownload_shell_update(&app, &shell_store).await {
                    log::debug!("[czero-shell-updater] background check skipped: {err}");
                }
                tokio::time::sleep(Duration::from_secs(SHELL_UPDATE_CHECK_INTERVAL_SECS)).await;
            }
        });
    }
}
