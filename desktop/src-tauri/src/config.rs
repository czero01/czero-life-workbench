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

#[derive(Debug, Clone)]
pub struct DesktopPaths {
    pub config_dir: PathBuf,
    pub config_file: PathBuf,
    pub runtime_dir: PathBuf,
    pub default_space_dir: PathBuf,
}

impl DesktopPaths {
    pub fn resolve() -> Result<Self, String> {
        let proj = ProjectDirs::from("site", "czero", "CZeroLifeOS")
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

pub fn load_or_init_config(paths: &DesktopPaths) -> DesktopConfig {
    if let Ok(raw) = fs::read_to_string(&paths.config_file) {
        if let Ok(cfg) = serde_json::from_str::<DesktopConfig>(&raw) {
            return cfg;
        }
    }
    let cfg = DesktopConfig {
        schema_version: "1.0.0".to_string(),
        space_dir: paths.default_space_dir.clone(),
        close_to_tray: true,
        autostart_enabled: true,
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
