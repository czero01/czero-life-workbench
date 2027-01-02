use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConfig {
    pub schema_version: String,
    pub space_dir: PathBuf,
    pub close_to_tray: bool,
    pub autostart_enabled: bool,
    pub preferred_port: u16,
    pub tray_notice_shown: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevRuntimeMeta {
    pub repo_root: PathBuf,
    #[serde(default)]
    pub default_space_dir: Option<PathBuf>,
}

#[derive(Debug, Clone)]
pub struct DesktopPaths {
    pub config_dir: PathBuf,
    pub config_file: PathBuf,
    pub runtime_dir: PathBuf,
    pub default_space_dir: PathBuf,
}

impl DesktopPaths {
    #[allow(dead_code)]
    pub fn resolve() -> Result<Self, String> {
        Self::resolve_for_flavor(false)
    }

    pub fn resolve_for_flavor(is_dev: bool) -> Result<Self, String> {
        let app_name = if is_dev {
            "CZeroLifeOSDev"
        } else {
            "CZeroLifeOS"
        };
        let proj = ProjectDirs::from("site", "czero", app_name)
            .ok_or_else(|| "无法解析系统标准应用数据目录".to_string())?;

        // Layer 1 (writable A/B kernel runtime slots & addons) lives in AppLocalData
        let runtime_dir = proj.data_local_dir().join("runtime");
        // Layer 2 (user private space `my-space/`) defaults to AppData (outside Documents/iCloud/OneDrive)
        let config_dir = proj.data_dir().to_path_buf();
        let config_file = config_dir.join("desktop-config.json");
        let default_space_dir = config_dir.join("my-space");

        Ok(Self {
            config_dir,
            config_file,
            runtime_dir,
            default_space_dir,
        })
    }
}

/// Resolves the local repository root for `C-Zero LifeOS Dev.app`, preferring the
/// `CZERO_DEV_REPO_ROOT` environment variable (set by `npm run dev:app`) and falling
/// back to the bundled `resources/dev-runtime.json` metadata for standalone double-click launch.
pub fn load_dev_runtime_meta(resource_dir: &Path) -> Option<DevRuntimeMeta> {
    if let Ok(env_root) = std::env::var("CZERO_DEV_REPO_ROOT") {
        let trimmed = env_root.trim();
        if !trimmed.is_empty() {
            let repo_root = PathBuf::from(trimmed);
            let default_space_dir = std::env::var("CZERO_DEV_SPACE_DIR")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .or_else(|| Some(repo_root.join("my-space")));
            return Some(DevRuntimeMeta {
                repo_root,
                default_space_dir,
            });
        }
    }

    let candidates = [
        resource_dir.join("resources").join("dev-runtime.json"),
        resource_dir.join("dev-runtime.json"),
    ];
    for candidate in candidates {
        if let Ok(raw) = fs::read_to_string(&candidate) {
            if let Ok(mut meta) = serde_json::from_str::<DevRuntimeMeta>(&raw) {
                if meta.default_space_dir.is_none() {
                    meta.default_space_dir = Some(meta.repo_root.join("my-space"));
                }
                return Some(meta);
            }
        }
    }

    None
}

#[allow(dead_code)]
pub fn load_or_init_config(paths: &DesktopPaths) -> DesktopConfig {
    load_or_init_config_for_flavor(paths, false, None)
}

pub fn load_or_init_config_for_flavor(
    paths: &DesktopPaths,
    is_dev: bool,
    default_space_override: Option<PathBuf>,
) -> DesktopConfig {
    if let Ok(raw) = fs::read_to_string(&paths.config_file) {
        if let Ok(mut cfg) = serde_json::from_str::<DesktopConfig>(&raw) {
            if is_dev {
                if let Ok(env_space) = std::env::var("CZERO_DEV_SPACE_DIR") {
                    let trimmed = env_space.trim();
                    if !trimmed.is_empty() {
                        cfg.space_dir = PathBuf::from(trimmed);
                    }
                } else if !cfg.space_dir.exists() {
                    if let Some(fallback) = default_space_override {
                        cfg.space_dir = fallback;
                    }
                }
            }
            return cfg;
        }
    }
    let cfg = DesktopConfig {
        schema_version: "1.0.0".to_string(),
        space_dir: default_space_override.unwrap_or_else(|| paths.default_space_dir.clone()),
        close_to_tray: true,
        autostart_enabled: !is_dev,
        preferred_port: 4310,
        tray_notice_shown: false,
    };
    let _ = save_config(paths, &cfg);
    cfg
}

pub fn save_config(paths: &DesktopPaths, cfg: &DesktopConfig) -> Result<(), String> {
    fs::create_dir_all(&paths.config_dir)
        .map_err(|e| format!("创建应用配置目录失败: {e}"))?;
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("序列化桌面配置失败: {e}"))?;
    let tmp = paths.config_file.with_extension("json.tmp");
    fs::write(&tmp, format!("{json}\n"))
        .map_err(|e| format!("写入桌面配置临时文件失败: {e}"))?;
    fs::rename(&tmp, &paths.config_file)
        .map_err(|e| format!("替换桌面配置文件失败: {e}"))?;
    Ok(())
}

/// Imports an existing legacy CLI `my-space/` directory either by pointing directly
/// at it (`mode == "point"`) or recursively copying it into the desktop default space
/// directory (`mode == "copy"`, skipping `.backups/` and transient `.runtime/` sockets).
pub fn import_legacy_space_dir(
    paths: &DesktopPaths,
    cfg: &mut DesktopConfig,
    source_dir: &Path,
    mode: &str,
) -> Result<PathBuf, String> {
    let canonical_src = source_dir
        .canonicalize()
        .map_err(|e| format!("无法访问指定的个人空间目录: {e}"))?;

    let looks_like_space = canonical_src.join("profile.json").is_file()
        || canonical_src.join("layout.json").is_file()
        || canonical_src.join("data").is_dir();
    if !looks_like_space {
        return Err(
            "所选目录看起来不是有效的 C-Zero 个人空间（未发现 profile.json、layout.json 或 data/）。"
                .to_string(),
        );
    }

    if mode == "point" {
        cfg.space_dir = canonical_src.clone();
        save_config(paths, cfg)?;
        return Ok(canonical_src);
    }

    if mode != "copy" {
        return Err(format!("不支持的导入模式: {mode}"));
    }

    let dest = paths.default_space_dir.clone();
    if dest.exists() {
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        let backup = paths
            .config_dir
            .join(format!("my-space.pre-import-{stamp}"));
        fs::rename(&dest, &backup)
            .map_err(|e| format!("备份现有个人空间目录失败: {e}"))?;
    }

    copy_space_recursive(&canonical_src, &dest)?;
    cfg.space_dir = dest.clone();
    save_config(paths, cfg)?;
    Ok(dest)
}

fn copy_space_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目标目录失败: {e}"))?;
    let entries = fs::read_dir(src).map_err(|e| format!("读取源目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历目录项失败: {e}"))?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        // Skip rebuildable SQLite WAL/SHM locks & transient runtime pid files
        if name_str == ".DS_Store"
            || name_str.ends_with(".sqlite-wal")
            || name_str.ends_with(".sqlite-shm")
            || name_str == "server.json"
        {
            continue;
        }
        let file_type = entry
            .file_type()
            .map_err(|e| format!("读取文件类型失败: {e}"))?;
        if file_type.is_symlink() {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(&name);
        if file_type.is_dir() {
            copy_space_recursive(&src_path, &dst_path)?;
        } else if file_type.is_file() {
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("复制文件 {} 失败: {e}", src_path.display()))?;
        }
    }
    Ok(())
}
