mod config;
mod notifications;
mod sidecar;
mod slots;
mod tray;
mod updater_loop;

use config::{
    import_legacy_space_dir, load_or_init_config, save_config, DesktopConfig, DesktopPaths,
};
use serde::{Deserialize, Serialize};
use sidecar::{resolve_bundled_node_binary, SidecarSupervisor};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, Submenu};
use tauri::{AppHandle, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use updater_loop::{
    check_and_predownload_shell_update, navigate_main_window_to_port, notify_webview_event,
    spawn_background_supervisors, ShellUpdateStore,
};

struct DesktopAppState {
    paths: DesktopPaths,
    config: Arc<Mutex<DesktopConfig>>,
    sidecar: SidecarSupervisor,
    shell_store: Arc<Mutex<ShellUpdateStore>>,
    shell_version: String,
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
    let active_kernel = slots::read_active_slot(&state.paths.runtime_dir).map(|s| s.version);
    let pending_kernel = slots::read_pending_slot(&state.paths.runtime_dir).map(|s| s.version);

    DesktopStatusPayload {
        shell_version: state.shell_version.clone(),
        update_ready: shell_snap.update_ready,
        downloading: shell_snap.downloading,
        pending_version: shell_snap.pending_version,
        pending_notes: shell_snap.pending_notes,
        autostart_enabled: cfg.autostart_enabled,
        close_to_tray: cfg.close_to_tray,
        space_dir: cfg.space_dir.to_string_lossy().to_string(),
        runtime_dir: state.paths.runtime_dir.to_string_lossy().to_string(),
        active_kernel_version: active_kernel,
        pending_kernel_version: pending_kernel,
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
    let _ = check_and_predownload_shell_update(&app, &state.shell_store).await;
    Ok(build_status_payload(&state))
}

#[tauri::command]
async fn install_shell_update(
    app: AppHandle,
    state: State<'_, DesktopAppState>,
) -> Result<(), String> {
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
        .start_or_restart(&space_dir, preferred_port, true)
        .await?;
    navigate_main_window_to_port(&app, port);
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
    navigate_main_window_to_port(&app, port);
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

#[cfg(target_os = "macos")]
fn install_macos_edit_menu(app: &AppHandle) -> Result<(), String> {
    // WKWebView requires standard Edit menu roles so Cmd+C / Cmd+V / Cmd+A / Cmd+Z work properly.
    let app_menu = Submenu::with_items(
        app,
        "C-Zero LifeOS",
        true,
        &[
            &tauri::menu::PredefinedMenuItem::about(app, Some("关于 C-Zero LifeOS"), None)
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::hide(app, Some("隐藏 C-Zero LifeOS"))
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::hide_others(app, Some("隐藏其他"))
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::show_all(app, Some("全部显示"))
                .map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?,
            &tauri::menu::PredefinedMenuItem::quit(app, Some("完全退出 C-Zero LifeOS"))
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

    let menu = Menu::with_items(app, &[&app_menu, &edit_menu]).map_err(|e| e.to_string())?;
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
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    builder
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

            // Initialize native OS notification delegates early so click-to-open works even on cold launch
            notifications::init(&handle);
            let desktop_bridge = notifications::start_desktop_bridge(handle.clone())?;

            #[cfg(target_os = "macos")]
            let _ = install_macos_edit_menu(&handle);

            let paths = DesktopPaths::resolve()?;
            let cfg = load_or_init_config(&paths);
            let config = Arc::new(Mutex::new(cfg.clone()));

            // Sync autostart preference on first launch
            if cfg.autostart_enabled {
                let _ = handle.autolaunch().enable();
            }

            // Initialize Layer 1 A/B kernel slot from bundled seed (never downgrading hot-updated slots)
            let resource_dir = handle
                .path()
                .resource_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let seed_archive = resource_dir.join("resources").join("seed-kernel.tar.gz");
            let seed_meta = resource_dir.join("resources").join("seed-meta.json");
            slots::ensure_seed_or_active_slot(&paths.runtime_dir, &seed_archive, &seed_meta)?;

            let node_bin = resolve_bundled_node_binary()?;
            let sidecar = SidecarSupervisor::new(
                node_bin,
                paths.runtime_dir.clone(),
                shell_version.clone(),
                Some(desktop_bridge),
            );
            let shell_store = Arc::new(Mutex::new(ShellUpdateStore::default()));

            // Build tray / menu bar icon
            tray::build_tray(
                &handle,
                paths.clone(),
                config.clone(),
                sidecar.clone(),
                shell_store.clone(),
            )?;

            app.manage(DesktopAppState {
                paths: paths.clone(),
                config: config.clone(),
                sidecar: sidecar.clone(),
                shell_store: shell_store.clone(),
                shell_version: shell_version.clone(),
            });

            // Intercept close button -> minimize to tray by default
            if let Some(window) = handle.get_webview_window("main") {
                let app_close = handle.clone();
                let paths_close = paths.clone();
                let config_close = config.clone();
                let sidecar_close = sidecar.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let prevent = tray::handle_main_window_close_request(
                            &app_close,
                            &paths_close,
                            &config_close,
                            &sidecar_close,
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
                    .start_or_restart(&space_dir, preferred_port, true)
                    .await
                {
                    Ok((port, slot)) => {
                        log::info!(
                            "[czero-desktop] booted kernel v{} on http://127.0.0.1:{port}",
                            slot.version
                        );
                        navigate_main_window_to_port(&boot_app, port);
                        spawn_background_supervisors(
                            boot_app,
                            boot_paths,
                            boot_config,
                            boot_sidecar,
                            boot_store,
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
