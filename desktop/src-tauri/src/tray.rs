use crate::config::{save_config, DesktopConfig, DesktopPaths};
use crate::notifications::{send_native_notification, DesktopNotificationRequest};
use crate::sidecar::SidecarSupervisor;
use crate::updater_loop::{check_and_predownload_shell_update, ShellUpdateStore};
use std::sync::{Arc, Mutex};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

pub const TRAY_ID_OPEN: &str = "tray_open";
pub const TRAY_ID_BROWSER: &str = "tray_open_browser";
pub const TRAY_ID_CHECK_UPDATE: &str = "tray_check_update";
pub const TRAY_ID_AUTOSTART: &str = "tray_autostart";
pub const TRAY_ID_QUIT: &str = "tray_quit";

pub fn show_and_focus_main_window(app: &AppHandle) {
    crate::notifications::activate_app();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn build_tray(
    app: &AppHandle,
    paths: DesktopPaths,
    config: Arc<Mutex<DesktopConfig>>,
    sidecar: SidecarSupervisor,
    shell_store: Arc<Mutex<ShellUpdateStore>>,
) -> Result<(), String> {
    let autostart_checked = config
        .lock()
        .map(|c| c.autostart_enabled)
        .unwrap_or(true);

    let open_item = MenuItem::with_id(app, TRAY_ID_OPEN, "打开 C-Zero 工作台", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let browser_item = MenuItem::with_id(
        app,
        TRAY_ID_BROWSER,
        "在默认浏览器打开（含手机局域网）",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let check_update_item = MenuItem::with_id(
        app,
        TRAY_ID_CHECK_UPDATE,
        "检查客户端与内核更新",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        TRAY_ID_AUTOSTART,
        "开机自动启动",
        true,
        autostart_checked,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit_item = MenuItem::with_id(app, TRAY_ID_QUIT, "完全退出 C-Zero", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &browser_item,
            &check_update_item,
            &autostart_item,
            &sep,
            &quit_item,
        ],
    )
    .map_err(|e| e.to_string())?;

    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| "缺少托盘默认图标".to_string())?;

    let mut builder = TrayIconBuilder::with_id("czero-tray")
        .icon(icon)
        .tooltip("C-Zero LifeOS 正在后台运行")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        });

    let paths_clone = paths.clone();
    let config_clone = config.clone();
    let sidecar_clone = sidecar.clone();
    let store_clone = shell_store.clone();
    builder = builder.on_menu_event(move |app, event| match event.id.as_ref() {
        TRAY_ID_OPEN => {
            show_and_focus_main_window(app);
        }
        TRAY_ID_BROWSER => {
            if let Some(port) = sidecar_clone.current_port() {
                let _ = app
                    .opener()
                    .open_url(format!("http://127.0.0.1:{port}"), None::<&str>);
            }
        }
        TRAY_ID_CHECK_UPDATE => {
            let app_h = app.clone();
            let store_h = store_clone.clone();
            show_and_focus_main_window(app);
            tauri::async_runtime::spawn(async move {
                let _ = check_and_predownload_shell_update(&app_h, &store_h).await;
            });
        }
        TRAY_ID_AUTOSTART => {
            let next_val = {
                let mut cfg = config_clone.lock().unwrap();
                cfg.autostart_enabled = !cfg.autostart_enabled;
                let _ = save_config(&paths_clone, &cfg);
                cfg.autostart_enabled
            };
            let autolaunch = app.autolaunch();
            if next_val {
                let _ = autolaunch.enable();
            } else {
                let _ = autolaunch.disable();
            }
        }
        TRAY_ID_QUIT => {
            sidecar_clone.stop();
            app.exit(0);
        }
        _ => {}
    });

    builder.build(app).map_err(|e| format!("创建系统托盘失败: {e}"))?;
    Ok(())
}

/// Handles main window close events: hides to tray by default so background sync,
/// scheduled reminders, mobile LAN access, and silent hot-updates never stop.
pub fn handle_main_window_close_request(
    app: &AppHandle,
    paths: &DesktopPaths,
    config: &Arc<Mutex<DesktopConfig>>,
    sidecar: &SidecarSupervisor,
) -> bool {
    let (close_to_tray, should_notify) = {
        let mut cfg = config.lock().unwrap();
        let notify = cfg.close_to_tray && !cfg.tray_notice_shown;
        if notify {
            cfg.tray_notice_shown = true;
            let _ = save_config(paths, &cfg);
        }
        (cfg.close_to_tray, notify)
    };

    if close_to_tray {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
        if should_notify {
            let app_h = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = send_native_notification(
                    &app_h,
                    DesktopNotificationRequest {
                        title: "C-Zero LifeOS 已在后台继续运行".to_string(),
                        subtitle: Some("C-Zero LifeOS · 后台常驻".to_string()),
                        body: "定时提醒、手机局域网访问与无感热更新保持在线；点击此通知或托盘图标可随时唤出窗口。".to_string(),
                        level: Some("info".to_string()),
                        category: Some("system".to_string()),
                        sound: false,
                        url: Some("#desk".to_string()),
                    },
                )
                .await;
            });
        }
        true // prevent close
    } else {
        sidecar.stop();
        false // allow close & exit
    }
}
