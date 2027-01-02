mod config;
mod notifications;
mod sidecar;
mod slots;
mod tray;
mod updater_loop;

use config::{
    import_legacy_space_dir, load_dev_runtime_meta, load_or_init_config_for_flavor, save_config,
    DesktopConfig, DesktopPaths,
};
use serde::{Deserialize, Serialize};
use sidecar::{resolve_bundled_node_binary, SidecarSupervisor};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItem, Submenu};
use tauri::{AppHandle, Manager, State, Url, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use updater_loop::{
    check_and_predownload_shell_update, navigate_main_window, notify_webview_event,
    spawn_background_supervisors, ShellUpdateStore,
};

const MENU_ID_DEV_RELOAD: &str = "menu_dev_reload";

struct DesktopAppState {
    paths: DesktopPaths,
    config: Arc<Mutex<DesktopConfig>>,
    sidecar: SidecarSupervisor,
    shell_store: Arc<Mutex<ShellUpdateStore>>,
    shell_version: String,
    is_dev: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopStatusPayload {
    shell_version: String,
    update_ready: bool,
    downloading: bool,
    pending_version: Option<String>,
    pending_notes: Option<String>,
    autostart_enabled: bool,
    close_to_tray: bool,
    space_dir: String,
    runtime_dir: String,
    active_kernel_version: Option<String>,
    pending_kernel_version: Option<String>,
    is_dev_shell: bool,
    dev_repo_root: Option<String>,
    dev_frontend_url: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPreferencesPatch {
    autostart_enabled: Option<bool>,
    close_to_tray: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportSpaceResponse {
    ok: bool,
    space_dir: String,
    restarting: bool,
}

fn build_status_payload(state: &DesktopAppState) -> DesktopStatusPayload {
    let cfg = state.config.lock().unwrap().clone();
    let shell_snap = state.shell_store.lock().unwrap().snapshot();
    let active_kernel = if state.is_dev {
        state.sidecar.current_version()
    } else {
        slots::read_active_slot(&state.paths.runtime_dir).map(|s| s.version)
    };
    let pending_kernel = if state.is_dev {
        None
    } else {
        slots::read_pending_slot(&state.paths.runtime_dir).map(|s| s.version)
    };

    DesktopStatusPayload {
        shell_version: state.shell_version.clone(),
        update_ready: if state.is_dev { false } else { shell_snap.update_ready },
        downloading: if state.is_dev { false } else { shell_snap.downloading },
        pending_version: if state.is_dev { None } else { shell_snap.pending_version },
        pending_notes: if state.is_dev { None } else { shell_snap.pending_notes },
        autostart_enabled: cfg.autostart_enabled,
        close_to_tray: cfg.close_to_tray,
        space_dir: cfg.space_dir.to_string_lossy().to_string(),
        runtime_dir: state.paths.runtime_dir.to_string_lossy().to_string(),
        active_kernel_version: active_kernel,
        pending_kernel_version: pending_kernel,
        is_dev_shell: state.is_dev,
        dev_repo_root: state
            .sidecar
            .dev_repo_root()
            .map(|p| p.to_string_lossy().to_string()),
        dev_frontend_url: state.sidecar.dev_frontend_url(),
    }
}

#[tauri::command]
fn get_desktop_status(state: State<'_, DesktopAppState>) -> DesktopStatusPayload {
    build_status_payload(&state)
}

#[tauri::command]
async fn check_shell_update(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<DesktopStatusPayload, String> {
    if state.is_dev {
        return Ok(build_status_payload(&state));
    }
    let _ = check_and_predownload_shell_update(&app, &state.shell_store).await;
    Ok(build_status_payload(&state))
}

#[tauri::command]
async fn install_shell_update(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<(), String> {
    if state.is_dev {
        return Err(
            "本地 DEV 开发版不执行线上整包更新；请直接 git pull / npm run build 或重新运行 npm run desktop:dev:install。"
                .to_string(),
        );
    }
    let prepared = {
        let mut guard = state.shell_store.lock().map_err(|_| "更新锁异常".to_string())?;
        guard.prepared.take()
    }
    .ok_or_else(|| "尚未预下载可用的客户端更新包".to_string())?;

    // Gracefully stop Node 22 Sidecar before replacing the application bundle
    state.sidecar.stop();
    prepared
        .update
        .install(prepared.bytes)
        .map_err(|e| format!("替换客户端安装包失败: {e}"))?;
    app.restart();
}

#[tauri::command]
async fn apply_pending_kernel(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<DesktopStatusPayload, String> {
    let (space_dir, preferred_port) = {
        let cfg = state.config.lock().unwrap();
        (cfg.space_dir.clone(), cfg.preferred_port)
    };
    let (port, _) = state
        .sidecar
        .start_or_restart(&space_dir, preferred_port, !state.is_dev)
        .await?;
    navigate_main_window(&app, port, state.sidecar.dev_frontend_url().as_deref());
    notify_webview_event(&app, "czero:desktop-status-changed");
    Ok(build_status_payload(&state))
}

#[tauri::command]
fn update_desktop_preferences(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
    patch: DesktopPreferencesPatch,
) -> Result<DesktopStatusPayload, String> {
    {
        let mut cfg = state.config.lock().unwrap();
        if let Some(v) = patch.close_to_tray {
            cfg.close_to_tray = v;
        }
        if let Some(v) = patch.autostart_enabled {
            cfg.autostart_enabled = v;
            let autolaunch = app.autolaunch();
            if v {
                let _ = autolaunch.enable();
            } else {
                let _ = autolaunch.disable();
            }
        }
        save_config(&state.paths, &cfg)?;
    }
    Ok(build_status_payload(&state))
}

#[tauri::command]
async fn pick_folder_dialog(app: AppHandle, title: Option<String>) -> Option<String> {
    let mut dialog = app.dialog().file();
    if let Some(t) = title {
        dialog = dialog.set_title(t);
    }
    dialog
        .blocking_pick_folder()
        .map(|p| p.to_string())
}

#[tauri::command]
async fn import_legacy_space(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
    source_dir: String,
    mode: String,
) -> Result<ImportSpaceResponse, String> {
    let (next_space, preferred_port) = {
        let mut cfg = state.config.lock().unwrap();
        let next = import_legacy_space_dir(&state.paths, &mut cfg, &PathBuf::from(source_dir), &mode)?;
        (next, cfg.preferred_port)
    };
    let (port, _) = state
        .sidecar
        .start_or_restart(&next_space, preferred_port, false)
        .await?;
    navigate_main_window(&app, port, state.sidecar.dev_frontend_url().as_deref());
    Ok(ImportSpaceResponse {
        ok: true,
        space_dir: next_space.to_string_lossy().to_string(),
        restarting: true,
    })
}

#[tauri::command]
fn open_space_dir(app: AppHandle, state: State<'_, DesktopAppState>) -> Result<(), String> {
    let space_dir = state.config.lock().unwrap().space_dir.clone();
    std::fs::create_dir_all(&space_dir).map_err(|e| format!("无法访问个人空间目录: {e}"))?;
    app.opener()
        .open_path(space_dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("打开文件夹失败: {e}"))
}

pub(crate) fn is_allowed_external_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto" | "tel")
}

pub(crate) fn should_intercept_navigation_externally(url: &Url) -> bool {
    matches!(url.scheme(), "mailto" | "tel")
}

fn open_external_url_detached(app: &AppHandle, url: &Url) {
    if !is_allowed_external_url(url) {
        log::debug!(
            "[czero-desktop] ignoring non-external URL scheme in new-window handler: {}",
            url.scheme()
        );
        return;
    }
    let app_handle = app.clone();
    let target = url.as_str().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(err) = app_handle.opener().open_url(&target, None::<&str>) {
            log::warn!("[czero-desktop] failed to open external URL {target}: {err}");
        }
    });
}

#[cfg(target_os = "macos")]
fn install_macos_edit_menu(app: &AppHandle, is_dev: bool) -> Result<(), String> {
    let app_name = if is_dev {
        "C-Zero LifeOS Dev"
    } else {
        "C-Zero LifeOS"
    };
    let about_label = format!("关于 {app_name}");
    let hide_label = format!("隐藏 {app_name}");
    let quit_label = format!("完全退出 {app_name}");

    // WKWebView requires standard Edit menu roles so Cmd+C / Cmd+V / Cmd+A / Cmd+Z work properly.
    let app_menu = Submenu::with_items(
        app,
        app_name,
        true,
        &[
            &tauri::menu::PredefinedMenuItem::about(app, Some(&about_label), None)
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::hide(app, Some(&hide_label))
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::hide_others(app, Some("隐藏其他"))
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::show_all(app, Some("全部显示"))
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::quit(app, Some(&quit_label))
                .map_err(|e| e.to_string())?,
        ],
    )
    .map_err(|e| e.to_string())?;

    let edit_menu = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &tauri::menu::PredefinedMenuItem::undo(app, Some("撤销")).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::redo(app, Some("重做")).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::cut(app, Some("剪切")).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::copy(app, Some("拷贝")).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::paste(app, Some("粘贴")).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::select_all(app, Some("全选"))
                .map_err(|e| e.to_string())?,
        ],
    )
    .map_err(|e| e.to_string())?;

    let menu = if is_dev {
        let reload_item = MenuItem::with_id(
            app,
            MENU_ID_DEV_RELOAD,
            "重新加载页面",
            true,
            Some("CmdOrCtrl+R"),
        )
        .map_err(|e| e.to_string())?;
        let view_menu =
            Submenu::with_items(app, "视图", true, &[&reload_item]).map_err(|e| e.to_string())?;
        Menu::with_items(app, &[&app_menu, &edit_menu, &view_menu]).map_err(|e| e.to_string())?
    } else {
        Menu::with_items(app, &[&app_menu, &edit_menu]).map_err(|e| e.to_string())?
    };

    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_and_focus_main_window(app);
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .on_menu_event(|app, event| {
            if event.id.as_ref() == MENU_ID_DEV_RELOAD {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.location.reload();");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_status,
            check_shell_update,
            install_shell_update,
            apply_pending_kernel,
            update_desktop_preferences,
            pick_folder_dialog,
            import_legacy_space,
            open_space_dir,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let shell_version = app.package_info().version.to_string();
            let is_dev = handle.config().identifier.ends_with(".dev");

            // Initialize native OS notification delegates early so click-to-open works even on cold launch
            notifications::init(&handle);
            let desktop_bridge = notifications::start_desktop_bridge(handle.clone())?;

            #[cfg(target_os = "macos")]
            let _ = install_macos_edit_menu(&handle, is_dev);

            // Build the main window programmatically (`create: false` in config) so native
            // `on_new_window` & `on_navigation` hooks route `target="_blank"`, `window.open(...)`,
            // Cmd/Ctrl+Click, and `mailto:`/`tel:` from both the main frame and any embedded plugin
            // iframe (`remote-url` / `local-bundle`) to the user's default system browser/app.
            let main_window = if let Some(existing) = handle.get_webview_window("main") {
                existing
            } else {
                let main_cfg = handle
                    .config()
                    .app
                    .windows
                    .iter()
                    .find(|w| w.label == "main")
                    .or_else(|| handle.config().app.windows.first())
                    .cloned()
                    .ok_or_else(|| "缺少 main 窗口配置".to_string())?;
                let new_window_app = handle.clone();
                let nav_app = handle.clone();
                WebviewWindowBuilder::from_config(&handle, &main_cfg)?
                    .on_new_window(move |url, _features| {
                        open_external_url_detached(&new_window_app, &url);
                        tauri::webview::NewWindowResponse::Deny
                    })
                    .on_navigation(move |url| {
                        if should_intercept_navigation_externally(url) {
                            open_external_url_detached(&nav_app, url);
                            return false;
                        }
                        true
                    })
                    .build()?
            };

            let paths = DesktopPaths::resolve_for_flavor(is_dev)?;
            let resource_dir = handle
                .path()
                .resource_dir()
                .unwrap_or_else(|_| PathBuf::from("."));

            let dev_meta = if is_dev {
                load_dev_runtime_meta(&resource_dir)
            } else {
                None
            };
            let dev_default_space = dev_meta.as_ref().and_then(|m| m.default_space_dir.clone());

            let cfg = load_or_init_config_for_flavor(&paths, is_dev, dev_default_space);
            let config = Arc::new(Mutex::new(cfg.clone()));

            // Sync autostart preference (disabled by default in Dev Shell so login items stay clean)
            if cfg.autostart_enabled {
                let _ = handle.autolaunch().enable();
            }

            let node_bin = resolve_bundled_node_binary()?;
            let sidecar = if is_dev {
                let meta = dev_meta.ok_or_else(|| {
                    "缺少本地开发仓库配置（dev-runtime.json / CZERO_DEV_REPO_ROOT），请重新运行 npm run desktop:dev:install。"
                        .to_string()
                })?;
                let use_tsx = std::env::var("CZERO_DEV_BACKEND_MODE")
                    .ok()
                    .map(|v| v.trim().eq_ignore_ascii_case("tsx"))
                    .unwrap_or(false);
                let forced_port = std::env::var("CZERO_DEV_BACKEND_PORT")
                    .ok()
                    .and_then(|v| v.trim().parse::<u16>().ok())
                    .filter(|p| *p > 0);
                let frontend_url = std::env::var("CZERO_DEV_FRONTEND_URL")
                    .ok()
                    .map(|v| v.trim().to_string())
                    .filter(|v| !v.is_empty());

                SidecarSupervisor::new_dev(
                    node_bin,
                    meta.repo_root,
                    use_tsx,
                    forced_port,
                    frontend_url,
                    shell_version.clone(),
                    Some(desktop_bridge),
                )
            } else {
                // Initialize Layer 1 A/B kernel slot from bundled seed (never downgrading hot-updated slots)
                let seed_archive = resource_dir.join("resources").join("seed-kernel.tar.gz");
                let seed_meta = resource_dir.join("resources").join("seed-meta.json");
                slots::ensure_seed_or_active_slot(&paths.runtime_dir, &seed_archive, &seed_meta)?;

                SidecarSupervisor::new(
                    node_bin,
                    paths.runtime_dir.clone(),
                    shell_version.clone(),
                    Some(desktop_bridge),
                )
            };

            let shell_store = Arc::new(Mutex::new(ShellUpdateStore::default()));

            // Build tray / menu bar icon
            tray::build_tray(
                &handle,
                paths.clone(),
                config.clone(),
                sidecar.clone(),
                shell_store.clone(),
                is_dev,
            )?;

            app.manage(DesktopAppState {
                paths: paths.clone(),
                config: config.clone(),
                sidecar: sidecar.clone(),
                shell_store: shell_store.clone(),
                shell_version: shell_version.clone(),
                is_dev,
            });

            // Intercept close button -> minimize to tray by default
            {
                let app_close = handle.clone();
                let paths_close = paths.clone();
                let config_close = config.clone();
                let sidecar_close = sidecar.clone();
                main_window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let prevent = tray::handle_main_window_close_request(
                            &app_close,
                            &paths_close,
                            &config_close,
                            &sidecar_close,
                            is_dev,
                        );
                        if prevent {
                            api.prevent_close();
                        }
                    }
                });
            }

            // Launch Node 22 Sidecar & navigate WebView once healthy
            let boot_app = handle.clone();
            let boot_paths = paths.clone();
            let boot_config = config.clone();
            let boot_sidecar = sidecar.clone();
            let boot_store = shell_store.clone();
            tauri::async_runtime::spawn(async move {
                let (space_dir, preferred_port) = {
                    let c = boot_config.lock().unwrap();
                    (c.space_dir.clone(), c.preferred_port)
                };
                match boot_sidecar
                    .start_or_restart(&space_dir, preferred_port, !is_dev)
                    .await
                {
                    Ok((port, slot)) => {
                        let dev_url = boot_sidecar.dev_frontend_url();
                        log::info!(
                            "[czero-desktop] booted kernel v{} on http://127.0.0.1:{port} (dev_shell={is_dev}, frontend={:?})",
                            slot.version,
                            dev_url
                        );
                        navigate_main_window(&boot_app, port, dev_url.as_deref());
                        spawn_background_supervisors(
                            boot_app,
                            boot_paths,
                            boot_config,
                            boot_sidecar,
                            boot_store,
                            is_dev,
                        );
                    }
                    Err(err) => {
                        log::error!("[czero-desktop] fatal sidecar boot failure: {err}");
                        if let Some(win) = boot_app.get_webview_window("main") {
                            let msg = format!(
                                "document.getElementById('status').textContent = {:?};",
                                format!("启动失败：{err}")
                            );
                            let _ = win.eval(&msg);
                        }
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building C-Zero LifeOS desktop application")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    tray::show_and_focus_main_window(app);
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(state) = app.try_state::<DesktopAppState>() {
                    state.sidecar.stop();
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_only_safe_external_url_schemes() {
        for raw in [
            "https://c-zero.site/workbench",
            "http://127.0.0.1:8770/projects",
            "mailto:hi@c-zero.site",
            "tel:+8613800138000",
        ] {
            let url = Url::parse(raw).unwrap();
            assert!(is_allowed_external_url(&url), "expected allowed: {raw}");
        }

        for raw in [
            "about:blank",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<h1>hi</h1>",
            "blob:http://127.0.0.1:4310/1234",
            "tauri://localhost/index.html",
        ] {
            let url = Url::parse(raw).unwrap();
            assert!(!is_allowed_external_url(&url), "expected blocked: {raw}");
        }
    }

    #[test]
    fn intercepts_only_non_document_schemes_in_on_navigation() {
        assert!(should_intercept_navigation_externally(
            &Url::parse("mailto:hi@c-zero.site").unwrap()
        ));
        assert!(should_intercept_navigation_externally(
            &Url::parse("tel:+8613800138000").unwrap()
        ));
        // HTTP/HTTPS must remain allowed in on_navigation so remote-url plugin iframes keep loading.
        assert!(!should_intercept_navigation_externally(
            &Url::parse("https://example.com/embed").unwrap()
        ));
        assert!(!should_intercept_navigation_externally(
            &Url::parse("http://127.0.0.1:8770/").unwrap()
        ));
    }
}
