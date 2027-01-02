use chrono::Utc;
use flate2::read::GzDecoder;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use tar::Archive;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSlotRecord {
    pub schema_version: String,
    pub version: String,
    pub slot_rel_path: String,
    pub activated_at: String,
    #[serde(default)]
    pub previous_version: Option<String>,
    #[serde(default)]
    pub previous_slot_rel_path: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSlotRecord {
    pub schema_version: String,
    pub version: String,
    pub slot_rel_path: String,
    pub staged_at: String,
    pub sha256: String,
    #[serde(default)]
    pub min_shell_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BadVersionsRecord {
    pub schema_version: String,
    #[serde(default)]
    pub versions: HashMap<String, BadVersionEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BadVersionEntry {
    pub failed_at: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedMeta {
    pub version: String,
    #[serde(default)]
    pub sha256: Option<String>,
}

fn parse_semver(raw: &str) -> Option<Version> {
    Version::parse(raw.trim().trim_start_matches('v')).ok()
}

pub fn should_prefer_seed_over_active(
    seed_version: &str,
    seed_sha256: Option<&str>,
    active_version: Option<&str>,
    active_sha256: Option<&str>,
) -> bool {
    let Some(active) = active_version else {
        return true;
    };
    match (parse_semver(seed_version), parse_semver(active)) {
        (Some(s), Some(a)) if s > a => true,
        (Some(s), Some(a)) if s == a => match (seed_sha256, active_sha256) {
            (Some(seed_hash), Some(active_hash)) => !seed_hash.is_empty() && seed_hash != active_hash,
            (Some(seed_hash), None) => !seed_hash.is_empty(),
            _ => false,
        },
        _ => false,
    }
}

pub fn ensure_runtime_layout(runtime_dir: &Path) -> Result<(), String> {
    let subdirs = [
        runtime_dir.join("releases"),
        runtime_dir.join("installed").join("plugins"),
        runtime_dir.join("installed").join("themes"),
        runtime_dir.join("installed").join("connectors"),
        runtime_dir.join("installed").join("packs"),
        runtime_dir.join("addons"),
    ];
    for dir in subdirs {
        fs::create_dir_all(&dir).map_err(|e| format!("创建运行时目录失败 ({}): {e}", dir.display()))?;
    }
    write_stable_mcp_entry_shim(runtime_dir)?;
    Ok(())
}

pub fn read_active_slot(runtime_dir: &Path) -> Option<ActiveSlotRecord> {
    let raw = fs::read_to_string(runtime_dir.join("active.json")).ok()?;
    serde_json::from_str::<ActiveSlotRecord>(&raw).ok()
}

pub fn write_active_slot(runtime_dir: &Path, rec: &ActiveSlotRecord) -> Result<(), String> {
    write_json_atomic(&runtime_dir.join("active.json"), rec)
}

pub fn read_pending_slot(runtime_dir: &Path) -> Option<PendingSlotRecord> {
    let raw = fs::read_to_string(runtime_dir.join("pending.json")).ok()?;
    serde_json::from_str::<PendingSlotRecord>(&raw).ok()
}

pub fn clear_pending_slot(runtime_dir: &Path) {
    let _ = fs::remove_file(runtime_dir.join("pending.json"));
}

pub fn read_bad_versions(runtime_dir: &Path) -> BadVersionsRecord {
    fs::read_to_string(runtime_dir.join("bad-versions.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<BadVersionsRecord>(&raw).ok())
        .unwrap_or_else(|| BadVersionsRecord {
            schema_version: "1.0.0".to_string(),
            versions: HashMap::new(),
        })
}

pub fn mark_bad_version(runtime_dir: &Path, version: &str, reason: &str) -> Result<(), String> {
    let mut rec = read_bad_versions(runtime_dir);
    rec.schema_version = "1.0.0".to_string();
    rec.versions.insert(
        version.trim().trim_start_matches('v').to_string(),
        BadVersionEntry {
            failed_at: Utc::now().to_rfc3339(),
            reason: reason.chars().take(400).collect(),
        },
    );
    write_json_atomic(&runtime_dir.join("bad-versions.json"), &rec)
}

pub fn resolve_slot_dir(runtime_dir: &Path, slot_rel_path: &str) -> Result<PathBuf, String> {
    let rel = Path::new(slot_rel_path);
    for comp in rel.components() {
        if !matches!(comp, Component::Normal(_)) {
            return Err(format!("非法槽位路径: {slot_rel_path}"));
        }
    }
    Ok(runtime_dir.join(rel))
}

fn slot_has_valid_entry(slot_dir: &Path) -> bool {
    slot_dir
        .join("dist")
        .join("server")
        .join("core")
        .join("server")
        .join("index.js")
        .is_file()
}

/// Ensures Layer 1 (`runtime/`) has a valid active kernel slot, extracting the bundled
/// `seed-kernel.tar.gz` on first run or after a shell upgrade carrying a newer kernel,
/// while NEVER downgrading a newer hot-updated kernel already active in `active.json`.
pub fn ensure_seed_or_active_slot(
    runtime_dir: &Path,
    seed_archive_path: &Path,
    seed_meta_path: &Path,
) -> Result<ActiveSlotRecord, String> {
    ensure_runtime_layout(runtime_dir)?;

    let existing = read_active_slot(runtime_dir).filter(|rec| {
        resolve_slot_dir(runtime_dir, &rec.slot_rel_path)
            .map(|p| slot_has_valid_entry(&p))
            .unwrap_or(false)
    });

    if let Ok(meta_raw) = fs::read_to_string(seed_meta_path) {
        if let Ok(meta) = serde_json::from_str::<SeedMeta>(&meta_raw) {
            let active_ver = existing.as_ref().map(|r| r.version.as_str());
            let active_sha = existing.as_ref().and_then(|r| r.sha256.as_deref());
            if should_prefer_seed_over_active(
                &meta.version,
                meta.sha256.as_deref(),
                active_ver,
                active_sha,
            ) && seed_archive_path.is_file()
            {
                let clean_ver = meta.version.trim().trim_start_matches('v').to_string();
                let slot_rel = format!("releases/v{clean_ver}");
                let target_dir = resolve_slot_dir(runtime_dir, &slot_rel)?;
                let tmp_dir = runtime_dir
                    .join("releases")
                    .join(format!(".tmp-seed-v{clean_ver}-{}", std::process::id()));
                let _ = fs::remove_dir_all(&tmp_dir);
                extract_tar_gz_safe(seed_archive_path, &tmp_dir)?;
                if !slot_has_valid_entry(&tmp_dir) {
                    let _ = fs::remove_dir_all(&tmp_dir);
                    return Err("内置内核种子包缺少服务端入口文件".to_string());
                }
                if target_dir.exists() {
                    let _ = fs::remove_dir_all(&target_dir);
                }
                fs::rename(&tmp_dir, &target_dir)
                    .map_err(|e| format!("初始化内置内核槽位失败: {e}"))?;

                let next = ActiveSlotRecord {
                    schema_version: "1.0.0".to_string(),
                    version: clean_ver,
                    slot_rel_path: slot_rel,
                    activated_at: Utc::now().to_rfc3339(),
                    previous_version: existing.as_ref().map(|r| r.version.clone()),
                    previous_slot_rel_path: existing.as_ref().map(|r| r.slot_rel_path.clone()),
                    sha256: meta.sha256,
                };
                write_active_slot(runtime_dir, &next)?;
                write_stable_mcp_entry_shim(runtime_dir)?;
                prune_old_slots(runtime_dir);
                return Ok(next);
            }
        }
    }

    existing.ok_or_else(|| "未找到可用内核槽位且无法解压内置种子包".to_string())
}

/// Promotes `pending.json` to `active.json` atomically before spawning Node.
/// Returns `Ok(Some(next_active))` when a pending slot was promoted.
pub fn promote_pending_slot(
    runtime_dir: &Path,
    current_shell_version: &str,
) -> Result<Option<ActiveSlotRecord>, String> {
    let Some(pending) = read_pending_slot(runtime_dir) else {
        return Ok(None);
    };

    if let Some(min_shell) = pending.min_shell_version.as_deref() {
        if let (Some(cur), Some(req)) = (parse_semver(current_shell_version), parse_semver(min_shell)) {
            if cur < req {
                log::warn!(
                    "[czero-slots] skipping pending kernel v{}: requires shell >= v{}, current v{}",
                    pending.version,
                    min_shell,
                    current_shell_version
                );
                clear_pending_slot(runtime_dir);
                return Ok(None);
            }
        }
    }

    let bad = read_bad_versions(runtime_dir);
    if bad.versions.contains_key(pending.version.trim().trim_start_matches('v')) {
        log::warn!("[czero-slots] skipping blacklisted kernel v{}", pending.version);
        clear_pending_slot(runtime_dir);
        return Ok(None);
    }

    let pending_abs = resolve_slot_dir(runtime_dir, &pending.slot_rel_path)?;
    if !slot_has_valid_entry(&pending_abs) {
        clear_pending_slot(runtime_dir);
        return Ok(None);
    }

    let current = read_active_slot(runtime_dir);
    let next = ActiveSlotRecord {
        schema_version: "1.0.0".to_string(),
        version: pending.version.clone(),
        slot_rel_path: pending.slot_rel_path.clone(),
        activated_at: Utc::now().to_rfc3339(),
        previous_version: current
            .as_ref()
            .filter(|c| c.version != pending.version)
            .map(|c| c.version.clone())
            .or_else(|| current.as_ref().and_then(|c| c.previous_version.clone())),
        previous_slot_rel_path: current
            .as_ref()
            .filter(|c| c.slot_rel_path != pending.slot_rel_path)
            .map(|c| c.slot_rel_path.clone())
            .or_else(|| current.as_ref().and_then(|c| c.previous_slot_rel_path.clone())),
        sha256: Some(pending.sha256),
    };

    write_active_slot(runtime_dir, &next)?;
    clear_pending_slot(runtime_dir);
    write_stable_mcp_entry_shim(runtime_dir)?;
    Ok(Some(next))
}

/// Automatic anti-brick rollback: restores `previous_slot_rel_path` when a newly
/// promoted kernel fails health probes within 15s and blacklists the failing version.
pub fn rollback_active_slot(
    runtime_dir: &Path,
    reason: &str,
) -> Result<Option<ActiveSlotRecord>, String> {
    let Some(current) = read_active_slot(runtime_dir) else {
        return Ok(None);
    };
    let (Some(prev_ver), Some(prev_rel)) = (current.previous_version, current.previous_slot_rel_path) else {
        return Ok(None);
    };
    let prev_abs = resolve_slot_dir(runtime_dir, &prev_rel)?;
    if !slot_has_valid_entry(&prev_abs) {
        return Ok(None);
    }

    let _ = mark_bad_version(runtime_dir, &current.version, reason);
    let restored = ActiveSlotRecord {
        schema_version: "1.0.0".to_string(),
        version: prev_ver,
        slot_rel_path: prev_rel,
        activated_at: Utc::now().to_rfc3339(),
        previous_version: None,
        previous_slot_rel_path: None,
        sha256: None,
    };
    write_active_slot(runtime_dir, &restored)?;
    clear_pending_slot(runtime_dir);
    write_stable_mcp_entry_shim(runtime_dir)?;
    Ok(Some(restored))
}

pub fn prune_old_slots(runtime_dir: &Path) {
    let releases_dir = runtime_dir.join("releases");
    let mut keep = HashSet::new();
    if let Some(active) = read_active_slot(runtime_dir) {
        if let Ok(p) = resolve_slot_dir(runtime_dir, &active.slot_rel_path) {
            keep.insert(p);
        }
        if let Some(prev) = active.previous_slot_rel_path {
            if let Ok(p) = resolve_slot_dir(runtime_dir, &prev) {
                keep.insert(p);
            }
        }
    }
    if let Some(pending) = read_pending_slot(runtime_dir) {
        if let Ok(p) = resolve_slot_dir(runtime_dir, &pending.slot_rel_path) {
            keep.insert(p);
        }
    }

    if let Ok(entries) = fs::read_dir(&releases_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && !keep.contains(&path) {
                let _ = fs::remove_dir_all(&path);
            }
        }
    }
}

pub fn write_stable_mcp_entry_shim(runtime_dir: &Path) -> Result<PathBuf, String> {
    let shim_path = runtime_dir.join("mcp-entry.mjs");
    let shim_code = r#"#!/usr/bin/env node
// Auto-generated by C-Zero LifeOS Desktop Shell.
// Always resolves the active A/B kernel slot so external AI Agent MCP links stay valid across hot updates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runtimeDir = path.dirname(fileURLToPath(import.meta.url));
const activePath = path.join(runtimeDir, 'active.json');
if (!fs.existsSync(activePath)) {
  console.error('[czero-mcp-shim] Missing active.json; please open C-Zero LifeOS desktop app first.');
  process.exit(1);
}
const active = JSON.parse(fs.readFileSync(activePath, 'utf-8'));
const slotDir = path.resolve(runtimeDir, active.slotRelPath);
const mcpEntry = path.join(slotDir, 'dist', 'server', 'core', 'mcp-server', 'index.js');
if (!fs.existsSync(mcpEntry)) {
  console.error('[czero-mcp-shim] Active MCP entry missing:', mcpEntry);
  process.exit(1);
}
process.env.CZERO_ROOT = slotDir;
process.env.CZERO_RUNTIME_DIR = runtimeDir;
if (!process.env.CZERO_INSTALLED_ROOT) {
  process.env.CZERO_INSTALLED_ROOT = path.join(runtimeDir, 'installed');
}
if (!process.env.CZERO_ADDONS_DIR) {
  process.env.CZERO_ADDONS_DIR = path.join(runtimeDir, 'addons');
}
const mod = await import(pathToFileURL(mcpEntry).href);
if (typeof mod.startMcpStdioServer === 'function') {
  await mod.startMcpStdioServer();
}
"#;
    let tmp = shim_path.with_extension("mjs.tmp");
    fs::write(&tmp, shim_code).map_err(|e| format!("写入 MCP 垫片失败: {e}"))?;
    fs::rename(&tmp, &shim_path).map_err(|e| format!("替换 MCP 垫片失败: {e}"))?;
    Ok(shim_path)
}

fn write_json_atomic<T: Serialize>(target: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(value).map_err(|e| format!("JSON 序列化失败: {e}"))?;
    let tmp = target.with_extension("json.tmp");
    fs::write(&tmp, format!("{json}\n")).map_err(|e| format!("写入临时文件失败: {e}"))?;
    fs::rename(&tmp, target).map_err(|e| format!("原子替换文件失败: {e}"))?;
    Ok(())
}

fn extract_tar_gz_safe(archive_path: &Path, dest_dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dest_dir).map_err(|e| format!("创建解压目录失败: {e}"))?;
    let file = fs::File::open(archive_path).map_err(|e| format!("打开种子包失败: {e}"))?;
    let gz = GzDecoder::new(file);
    let mut archive = Archive::new(gz);
    for entry_res in archive
        .entries()
        .map_err(|e| format!("读取 tar.gz 条目失败: {e}"))?
    {
        let mut entry = entry_res.map_err(|e| format!("解析 tar 条目失败: {e}"))?;
        let rel_path = entry
            .path()
            .map_err(|e| format!("读取归档路径失败: {e}"))?
            .into_owned();
        if rel_path.is_absolute()
            || rel_path
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
        {
            return Err(format!("拒绝非法归档路径: {}", rel_path.display()));
        }
        let target = dest_dir.join(&rel_path);
        if entry.header().entry_type().is_dir() {
            fs::create_dir_all(&target).map_err(|e| format!("创建归档子目录失败: {e}"))?;
        } else if entry.header().entry_type().is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {e}"))?;
            }
            entry
                .unpack(&target)
                .map_err(|e| format!("解压文件失败 ({}): {e}", rel_path.display()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_seed_when_missing_newer_or_same_version_with_new_hash() {
        assert!(should_prefer_seed_over_active("0.1.2", Some("aaa"), None, None));
        assert!(should_prefer_seed_over_active(
            "0.1.3",
            Some("bbb"),
            Some("0.1.2"),
            Some("aaa")
        ));
        assert!(!should_prefer_seed_over_active(
            "0.1.2",
            Some("aaa"),
            Some("0.1.3"),
            Some("bbb")
        ));
        assert!(should_prefer_seed_over_active(
            "0.1.2",
            Some("new-hash"),
            Some("0.1.2"),
            Some("old-hash")
        ));
        assert!(!should_prefer_seed_over_active(
            "0.1.2",
            Some("same-hash"),
            Some("0.1.2"),
            Some("same-hash")
        ));
    }
}
