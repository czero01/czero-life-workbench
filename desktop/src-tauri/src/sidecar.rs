use crate::notifications::DesktopBridgeConfig;
use crate::slots::{self, ActiveSlotRecord};
use chrono::Utc;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const CZERO_RESTART_EXIT_CODE: i32 = 75;

#[derive(Debug)]
struct RunningChild {
    child: Child,
    port: u16,
    #[allow(dead_code)]
    slot: ActiveSlotRecord,
}

#[derive(Debug, Clone)]
pub enum SidecarMode {
    PackagedSlots {
        runtime_dir: PathBuf,
    },
    DevLiveRepo {
        repo_root: PathBuf,
        use_tsx: bool,
        forced_port: Option<u16>,
        frontend_url: Option<String>,
    },
}

#[derive(Clone)]
pub struct SidecarSupervisor {
    inner: Arc<Mutex<Option<RunningChild>>>,
    node_bin: PathBuf,
    mode: SidecarMode,
    shell_version: String,
    desktop_bridge: Option<DesktopBridgeConfig>,
}

fn read_repo_package_version(repo_root: &Path) -> String {
    std::fs::read_to_string(repo_root.join("package.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|val| val.get("version")?.as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| "dev".to_string())
}

impl SidecarSupervisor {
    pub fn new(
        node_bin: PathBuf,
        runtime_dir: PathBuf,
        shell_version: String,
        desktop_bridge: Option<DesktopBridgeConfig>,
    ) -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
            node_bin,
            mode: SidecarMode::PackagedSlots { runtime_dir },
            shell_version,
            desktop_bridge,
        }
    }

    pub fn new_dev(
        node_bin: PathBuf,
        repo_root: PathBuf,
        use_tsx: bool,
        forced_port: Option<u16>,
        frontend_url: Option<String>,
        shell_version: String,
        desktop_bridge: Option<DesktopBridgeConfig>,
    ) -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
            node_bin,
            mode: SidecarMode::DevLiveRepo {
                repo_root,
                use_tsx,
                forced_port,
                frontend_url,
            },
            shell_version,
            desktop_bridge,
        }
    }

    #[allow(dead_code)]
    pub fn is_dev_mode(&self) -> bool {
        matches!(self.mode, SidecarMode::DevLiveRepo { .. })
    }

    pub fn dev_repo_root(&self) -> Option<PathBuf> {
        match &self.mode {
            SidecarMode::DevLiveRepo { repo_root, .. } => Some(repo_root.clone()),
            SidecarMode::PackagedSlots { .. } => None,
        }
    }

    pub fn dev_frontend_url(&self) -> Option<String> {
        match &self.mode {
            SidecarMode::DevLiveRepo { frontend_url, .. } => frontend_url.clone(),
            SidecarMode::PackagedSlots { .. } => None,
        }
    }

    pub fn current_port(&self) -> Option<u16> {
        self.inner.lock().ok().and_then(|g| g.as_ref().map(|r| r.port))
    }

    pub fn browser_url(&self) -> Option<String> {
        if let Some(url) = self.dev_frontend_url() {
            return Some(url);
        }
        self.current_port()
            .map(|port| format!("http://127.0.0.1:{port}"))
    }

    #[allow(dead_code)]
    pub fn current_version(&self) -> Option<String> {
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|r| r.slot.version.clone()))
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(mut running) = guard.take() {
                let _ = running.child.kill();
                let _ = running.child.wait();
            }
        }
    }

    /// Picks the preferred port (default 4310) when available, otherwise dynamically
    /// acquires a free OS port so port conflicts never block launch.
    pub fn pick_available_port(preferred: u16) -> u16 {
        if TcpListener::bind(("0.0.0.0", preferred)).is_ok() {
            return preferred;
        }
        TcpListener::bind(("0.0.0.0", 0))
            .and_then(|listener| listener.local_addr().map(|a| a.port()))
            .unwrap_or(preferred)
    }

    /// Spawns Node 22 on the currently active slot (promoting any valid pending slot first),
    /// or directly against the local repository in Dev Shell mode, and waits for `GET /api/health`.
    pub async fn start_or_restart(
        &self,
        space_dir: &Path,
        preferred_port: u16,
        promote_pending: bool,
    ) -> Result<(u16, ActiveSlotRecord), String> {
        self.stop();

        match &self.mode {
            SidecarMode::DevLiveRepo {
                repo_root,
                use_tsx,
                forced_port,
                ..
            } => {
                self.spawn_and_probe_dev(
                    repo_root,
                    *use_tsx,
                    *forced_port,
                    space_dir,
                    preferred_port,
                )
                .await
            }
            SidecarMode::PackagedSlots { runtime_dir } => {
                let mut promoted = false;
                if promote_pending {
                    if slots::promote_pending_slot(runtime_dir, &self.shell_version)?.is_some() {
                        promoted = true;
                    }
                }

                let active = slots::read_active_slot(runtime_dir)
                    .ok_or_else(|| "缺少 active.json 激活槽位记录".to_string())?;

                match self
                    .spawn_and_probe_slot(runtime_dir, &active, space_dir, preferred_port)
                    .await
                {
                    Ok(port) => {
                        slots::prune_old_slots(runtime_dir);
                        Ok((port, active))
                    }
                    Err(first_err) => {
                        log::error!(
                            "[czero-sidecar] kernel v{} failed health probe: {}",
                            active.version,
                            first_err
                        );
                        self.stop();
                        if promoted || active.previous_slot_rel_path.is_some() {
                            if let Some(restored) =
                                slots::rollback_active_slot(runtime_dir, &first_err)?
                            {
                                log::warn!(
                                    "[czero-sidecar] automatically rolled back to previous kernel v{}",
                                    restored.version
                                );
                                let port = self
                                    .spawn_and_probe_slot(
                                        runtime_dir,
                                        &restored,
                                        space_dir,
                                        preferred_port,
                                    )
                                    .await?;
                                return Ok((port, restored));
                            }
                        }
                        Err(first_err)
                    }
                }
            }
        }
    }

    async fn spawn_and_probe_dev(
        &self,
        repo_root: &Path,
        use_tsx: bool,
        forced_port: Option<u16>,
        space_dir: &Path,
        preferred_port: u16,
    ) -> Result<(u16, ActiveSlotRecord), String> {
        if !repo_root.is_dir() {
            return Err(format!(
                "找不到本地开发仓库目录：{}（请重新运行 npm run desktop:dev:install）",
                repo_root.display()
            ));
        }

        let dist_server = repo_root
            .join("dist")
            .join("server")
            .join("core")
            .join("server")
            .join("index.js");
        let tsx_loader = repo_root
            .join("node_modules")
            .join("tsx")
            .join("dist")
            .join("loader.mjs");
        let ts_server = repo_root.join("core").join("server").join("index.ts");

        let port = forced_port.unwrap_or_else(|| Self::pick_available_port(preferred_port));
        let mut cmd = Command::new(&self.node_bin);

        if (use_tsx || !dist_server.is_file()) && tsx_loader.is_file() && ts_server.is_file() {
            let loader_url = tauri::Url::from_file_path(&tsx_loader)
                .map_err(|_| format!("无法构造 tsx loader URL: {}", tsx_loader.display()))?;
            log::info!(
                "[czero-dev-sidecar] launching single-process TypeScript server via tsx loader on port {port} (repo={})",
                repo_root.display()
            );
            cmd.arg("--import")
                .arg(loader_url.as_str())
                .arg(&ts_server);
        } else if dist_server.is_file() {
            log::info!(
                "[czero-dev-sidecar] launching built repo server on port {port} (repo={})",
                repo_root.display()
            );
            cmd.arg(&dist_server);
        } else {
            return Err(format!(
                "未找到本地仓库服务端入口（{} 或 {}），请先在仓库执行 npm install / npm run build",
                dist_server.display(),
                ts_server.display()
            ));
        }

        cmd.arg("--host")
            .arg("0.0.0.0")
            .arg("--port")
            .arg(port.to_string())
            .arg("--repo-root")
            .arg(repo_root)
            .arg("--space-dir")
            .arg(space_dir)
            .current_dir(repo_root)
            .env("CZERO_DESKTOP_SHELL", "1")
            .env("CZERO_DESKTOP_DEV_MODE", "1")
            .env("CZERO_DEV_MODE", "1")
            .env("CZERO_SUPERVISED", "1")
            .env("CZERO_SHELL_VERSION", &self.shell_version)
            .env("CZERO_ROOT", repo_root)
            .env("CZERO_NODE_BIN", &self.node_bin)
            .env("CZERO_SPACE_DIR", space_dir)
            .env_remove("CZERO_RUNTIME_DIR")
            .env_remove("CZERO_INSTALLED_ROOT")
            .env_remove("CZERO_ADDONS_DIR")
            .env_remove("CZERO_MCP_SHIM")
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());

        if let Some(bridge) = &self.desktop_bridge {
            cmd.env("CZERO_DESKTOP_BRIDGE_URL", &bridge.url)
                .env("CZERO_DESKTOP_BRIDGE_TOKEN", &bridge.token);
        }

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let repo_ver = read_repo_package_version(repo_root);
        let slot = ActiveSlotRecord {
            schema_version: "1.0.0".to_string(),
            version: format!("{repo_ver}-dev"),
            slot_rel_path: "live-repo".to_string(),
            activated_at: Utc::now().to_rfc3339(),
            previous_version: None,
            previous_slot_rel_path: None,
            sha256: None,
        };

        let child = cmd
            .spawn()
            .map_err(|e| format!("拉起本地开发 Node 服务失败 ({}): {e}", self.node_bin.display()))?;

        {
            let mut guard = self.inner.lock().map_err(|_| "Sidecar 锁异常".to_string())?;
            *guard = Some(RunningChild {
                child,
                port,
                slot: slot.clone(),
            });
        }

        self.wait_for_health(port, Duration::from_secs(20)).await?;
        Ok((port, slot))
    }

    async fn spawn_and_probe_slot(
        &self,
        runtime_dir: &Path,
        slot: &ActiveSlotRecord,
        space_dir: &Path,
        preferred_port: u16,
    ) -> Result<u16, String> {
        let slot_dir = slots::resolve_slot_dir(runtime_dir, &slot.slot_rel_path)?;
        let server_entry = slot_dir
            .join("dist")
            .join("server")
            .join("core")
            .join("server")
            .join("index.js");
        if !server_entry.is_file() {
            return Err(format!("内核入口缺失: {}", server_entry.display()));
        }

        let port = Self::pick_available_port(preferred_port);
        let installed_root = runtime_dir.join("installed");
        let addons_dir = runtime_dir.join("addons");
        let mcp_shim = runtime_dir.join("mcp-entry.mjs");

        let mut cmd = Command::new(&self.node_bin);
        cmd.arg(&server_entry)
            .arg("--host")
            .arg("0.0.0.0")
            .arg("--port")
            .arg(port.to_string())
            .arg("--repo-root")
            .arg(&slot_dir)
            .arg("--space-dir")
            .arg(space_dir)
            .current_dir(&slot_dir)
            .env("CZERO_DESKTOP_SHELL", "1")
            .env("CZERO_SUPERVISED", "1")
            .env("CZERO_SHELL_VERSION", &self.shell_version)
            .env("CZERO_ROOT", &slot_dir)
            .env("CZERO_RUNTIME_DIR", runtime_dir)
            .env("CZERO_INSTALLED_ROOT", &installed_root)
            .env("CZERO_ADDONS_DIR", &addons_dir)
            .env("CZERO_NODE_BIN", &self.node_bin)
            .env("CZERO_MCP_SHIM", &mcp_shim)
            .env("CZERO_SPACE_DIR", space_dir)
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());

        if let Some(bridge) = &self.desktop_bridge {
            cmd.env("CZERO_DESKTOP_BRIDGE_URL", &bridge.url)
                .env("CZERO_DESKTOP_BRIDGE_TOKEN", &bridge.token);
        }

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("拉起内置 Node 22 服务失败 ({}): {e}", self.node_bin.display()))?;

        {
            let mut guard = self.inner.lock().map_err(|_| "Sidecar 锁异常".to_string())?;
            *guard = Some(RunningChild {
                child,
                port,
                slot: slot.clone(),
            });
        }

        self.wait_for_health(port, Duration::from_secs(15)).await?;
        Ok(port)
    }

    async fn wait_for_health(&self, port: u16, timeout: Duration) -> Result<(), String> {
        // Always disable system/env proxy for loopback 127.0.0.1 probes so local VPNs never intercept health checks.
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(1200))
            .build()
            .map_err(|e| format!("创建健康检查 HTTP 客户端失败: {e}"))?;
        let health_url = format!("http://127.0.0.1:{port}/api/health");
        let deadline = Instant::now() + timeout;

        while Instant::now() < deadline {
            // Check whether child exited prematurely
            if let Ok(mut guard) = self.inner.lock() {
                if let Some(running) = guard.as_mut() {
                    if let Ok(Some(status)) = running.child.try_wait() {
                        return Err(format!("Node 内核进程启动后提前退出（exit: {status}）"));
                    }
                }
            }

            if let Ok(res) = client.get(&health_url).send().await {
                if res.status().is_success() {
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }

        Err(format!(
            "等待本地服务健康检查超时（{}s，端口 {port}）",
            timeout.as_secs()
        ))
    }

    /// Checks whether the Node child exited with `CZERO_RESTART_EXIT_CODE` (75) after an
    /// interactive update, or crashed unexpectedly and needs supervision recovery.
    pub fn poll_child_exit(&self) -> Option<i32> {
        let mut guard = self.inner.lock().ok()?;
        let running = guard.as_mut()?;
        match running.child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code().unwrap_or(-1);
                *guard = None;
                Some(code)
            }
            _ => None,
        }
    }
}

/// Resolves the bundled Node 22 Sidecar binary next to the Tauri executable.
pub fn resolve_bundled_node_binary() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("定位主程序路径失败: {e}"))?;
    let exe_dir = exe
        .parent()
        .ok_or_else(|| "无法解析主程序所在目录".to_string())?;

    let bin_name = if cfg!(target_os = "windows") {
        "czero-node.exe"
    } else {
        "czero-node"
    };
    let direct = exe_dir.join(bin_name);
    if direct.is_file() {
        return Ok(direct);
    }

    // Development fallback: allow `CZERO_DEV_NODE_BIN` or system `node` when running `tauri dev`
    if let Ok(override_bin) = std::env::var("CZERO_DEV_NODE_BIN") {
        let p = PathBuf::from(override_bin);
        if p.is_file() {
            return Ok(p);
        }
    }
    if cfg!(debug_assertions) {
        return Ok(PathBuf::from("node"));
    }

    Err(format!(
        "未找到内置 Node 22 运行时二进制：{}",
        direct.display()
    ))
}
