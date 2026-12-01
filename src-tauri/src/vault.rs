use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager, WebviewWindow};
use walkdir::WalkDir;

const MAX_FILES: usize = 4000;
const MAX_BYTES: u64 = 4 * 1024 * 1024;

fn ensure_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("这个操作只允许主窗口调用".into())
    }
}

/// 同一进程内串行写盘，避免两个命令同时 rename 同一路径。
static WRITE_LOCK: Mutex<()> = Mutex::new(());
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Clone)]
pub struct VaultFile {
    pub path: String,
    pub content: String,
    pub modified: i64,
    pub size: u64,
}

#[derive(Serialize)]
pub struct VaultInfo {
    pub root: String,
    pub files: usize,
}

fn settings_vault_path(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法定位设置目录: {e}"))?;
    let file = dir.join("settings.json");
    if !file.exists() {
        return Ok(None);
    }
    let txt = fs::read_to_string(&file).map_err(|e| format!("读取设置失败: {e}"))?;
    let v: serde_json::Value =
        serde_json::from_str(&txt).map_err(|e| format!("设置文件损坏，已停止写入以避免串库: {e}"))?;
    Ok(v.get("vaultPath")
        .and_then(|x| x.as_str())
        .filter(|p| !p.trim().is_empty())
        .map(PathBuf::from))
}

/// 从 root 开始逐段检查，拒绝路径中的符号链接（包括 assets/ 被替换成链接）。
fn reject_symlinks(root: &Path, rel: &str) -> Result<(), String> {
    let mut cur = root.to_path_buf();
    for part in rel.replace('\\', "/").split('/') {
        if part.is_empty() || part == ".." {
            return Err("非法路径".into());
        }
        cur.push(part);
        if let Ok(meta) = fs::symlink_metadata(&cur) {
            if meta.file_type().is_symlink() {
                return Err("不允许通过符号链接访问 vault 外部".into());
            }
        }
    }
    Ok(())
}

pub fn read_content(app: &AppHandle, path: &str) -> Result<String, String> {
    let root = vault_root(app)?;
    let full = safe_join(&root, path)?;
    fs::read_to_string(full).map_err(|e| format!("读取失败: {e}"))
}

pub fn vault_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = settings_vault_path(app)?.unwrap_or_else(|| {
        dirs::document_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Inkspire")
    });
    fs::create_dir_all(&root).map_err(|e| format!("无法创建 vault 目录: {e}"))?;
    Ok(root)
}

fn safe_asset_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.replace('\\', "/");
    if !rel.starts_with("assets/") {
        return Err("资源必须放在 assets/ 目录".into());
    }
    let p = Path::new(&rel);
    if p.is_absolute() {
        return Err("只允许 vault 内的相对路径".into());
    }
    for part in rel.split('/') {
        if part == ".." || part.is_empty() {
            return Err("非法路径".into());
        }
    }
    reject_symlinks(root, &rel)?;
    Ok(root.join(p))
}

#[tauri::command]
pub async fn vault_asset_write(window: WebviewWindow, app: AppHandle, path: String, data: Vec<u8>) -> Result<String, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let full = safe_asset_join(&root, &path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建资源目录失败: {e}"))?;
    }
    fs::write(&full, data).map_err(|e| format!("写入资源失败: {e}"))?;
    Ok(path)
}

#[tauri::command]
pub async fn vault_asset_read(window: WebviewWindow, app: AppHandle, path: String) -> Result<Vec<u8>, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let full = safe_asset_join(&root, &path)?;
    fs::read(&full).map_err(|e| format!("读取资源失败: {e}"))
}

fn safe_join_dir(root: &Path, rel: &str) -> Result<PathBuf, String> {    let rel = rel.replace('\\', "/");
    let p = Path::new(&rel);
    if p.is_absolute() {
        return Err("只允许 vault 内的相对路径".into());
    }
    for part in rel.split('/') {
        if part == ".." || part.is_empty() {
            return Err("非法路径".into());
        }
    }
    reject_symlinks(root, &rel)?;
    Ok(root.join(p))
}

fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {    let rel = rel.replace('\\', "/");
    let p = Path::new(&rel);
    if p.is_absolute() {
        return Err("只允许 vault 内的相对路径".into());
    }
    for part in rel.split('/') {
        if part == ".." || part.is_empty() {
            return Err("非法路径".into());
        }
    }
    if !rel.to_lowercase().ends_with(".md") {
        return Err("只支持 .md 文件".into());
    }
    reject_symlinks(root, &rel)?;
    Ok(root.join(p))
}

fn safe_dir(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.replace('\\', "/");
    let rel = rel.trim_matches('/');
    let mut out = root.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() {
            continue;
        }
        if part == ".." || part.starts_with('.') {
            return Err("非法目录".into());
        }
        out.push(part);
    }
    let rel = rel.trim_matches('/');
    reject_symlinks(root, rel)?;
    Ok(out)
}

#[tauri::command]
pub async fn vault_dirs(app: AppHandle) -> Result<Vec<String>, String> {
    let root = vault_root(&app)?;
    let mut out: Vec<String> = WalkDir::new(&root)
        .min_depth(1)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.file_type().is_dir() && (name.starts_with('.') || name == "node_modules" || name == "target"))
        })
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_dir())
        .map(|e| to_posix(&root, e.path()))
        .collect();
    out.sort();
    Ok(out)
}

#[tauri::command]
pub async fn vault_mkdir(window: WebviewWindow, app: AppHandle, path: String) -> Result<String, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let full = safe_dir(&root, &path)?;
    fs::create_dir_all(&full).map_err(|e| format!("创建文件夹失败: {e}"))?;
    Ok(to_posix(&root, &full))
}

fn to_posix(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn modified_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn vault_root_info(app: AppHandle) -> Result<VaultInfo, String> {
    let root = vault_root(&app)?;
    let files = WalkDir::new(&root)
        .max_depth(8)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter(|e| e.path().extension().map(|x| x == "md").unwrap_or(false))
        .count();
    Ok(VaultInfo {
        root: root.to_string_lossy().to_string(),
        files,
    })
}

#[derive(Serialize)]
pub struct VaultSignature {
    pub files: usize,
    pub modified: i64,
    pub bytes: u64,
    pub hash: String,
}

#[tauri::command]
pub async fn vault_signature(app: AppHandle) -> Result<VaultSignature, String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::time::UNIX_EPOCH;

    let root = vault_root(&app)?;
    let mut files = 0usize;
    let mut modified = 0i64;
    let mut bytes = 0u64;
    let mut hasher = DefaultHasher::new();
    for entry in WalkDir::new(&root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.file_type().is_dir()
                && (name.starts_with('.') || name == "node_modules" || name == "target"))
        })
        .filter_map(|e| e.ok())
    {
        if files >= MAX_FILES {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().map(|x| x != "md").unwrap_or(true) {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let rel = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        files += 1;
        bytes = bytes.saturating_add(meta.len());
        modified = modified.max(mtime);
        rel.hash(&mut hasher);
        mtime.hash(&mut hasher);
        meta.len().hash(&mut hasher);
    }
    Ok(VaultSignature {
        files,
        modified,
        bytes,
        hash: format!("{:x}", hasher.finish()),
    })
}

#[derive(Serialize)]
pub struct VaultSkipped {
    pub path: String,
    pub reason: String,
}

#[derive(Serialize)]
pub struct VaultListResult {
    pub files: Vec<VaultFile>,
    pub skipped: Vec<VaultSkipped>,
}

#[tauri::command]
pub async fn vault_list(app: AppHandle) -> Result<VaultListResult, String> {
    let root = vault_root(&app)?;
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    for entry in WalkDir::new(&root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.file_type().is_dir()
                && (name.starts_with('.') || name == "node_modules" || name == "target"))
        })
        .filter_map(|e| e.ok())
    {
        if files.len() >= MAX_FILES {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if path.extension().map(|x| x != "md").unwrap_or(true) {
            continue;
        }
        let rel = to_posix(&root, path);
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(e) => {
                // 不再静默丢文件：读不出来的都要让用户看见。
                skipped.push(VaultSkipped {
                    path: rel,
                    reason: format!("读取失败：{e}"),
                });
                continue;
            }
        };
        if meta.len() > MAX_BYTES {
            skipped.push(VaultSkipped {
                path: rel,
                reason: "文件超过 4MB，未加载".into(),
            });
            continue;
        }
        match fs::read_to_string(path) {
            Ok(content) => files.push(VaultFile {
                path: rel,
                content,
                modified: modified_ms(&meta),
                size: meta.len(),
            }),
            Err(e) => skipped.push(VaultSkipped {
                path: rel,
                reason: format!("读取失败：{e}"),
            }),
        }
    }
    files.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(VaultListResult { files, skipped })
}

#[tauri::command]
pub async fn vault_read(window: WebviewWindow, app: AppHandle, path: String) -> Result<String, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let full = safe_join(&root, &path)?;
    fs::read_to_string(full).map_err(|e| format!("读取失败: {e}"))
}

#[derive(Serialize)]
pub struct WriteResult {
    pub path: String,
    pub modified: i64,
    pub size: u64,
}

#[tauri::command]
pub async fn vault_write(window: WebviewWindow, app: AppHandle, path: String, content: String) -> Result<WriteResult, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let full = safe_join(&root, &path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    // 原子写：唯一临时名 + 进程内串行，避免并发保存互相覆盖 tmp。
    // 索引写入必须放在这段临界区之外：写盘锁不该陪着等 SQLite。
    let (modified, size) = {
        let _guard = WRITE_LOCK.lock().map_err(|_| "写盘锁已损坏".to_string())?;
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = full.with_extension(format!("md.{stamp}.{seq}.tmp"));
        // create_new 拒绝已存在的路径，避免临时名被预先替换成符号链接。
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        file.write_all(content.as_bytes())
            .map_err(|e| format!("写入失败: {e}"))?;
        file.sync_all().map_err(|e| format!("刷盘失败: {e}"))?;
        drop(file);
        fs::rename(&tmp, &full).map_err(|e| format!("保存失败: {e}"))?;
        let meta = fs::metadata(&full).map_err(|e| e.to_string())?;
        (modified_ms(&meta), meta.len())
    };
    // 同步全文索引（失败不影响写盘，但必须留日志，不能静默落后）
    if let Err(e) = crate::index::upsert_doc(&app, &path, &content, modified) {
        eprintln!("[index] upsert failed for {path}: {e}");
    }
    Ok(WriteResult {
        path,
        modified,
        size,
    })
}

/// 用系统 date 取本地时间，避免为一个时间戳引入时区依赖。
fn local_stamp() -> String {
    if let Ok(out) = std::process::Command::new("date").arg("+%Y%m%d-%H%M%S").output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if s.len() == 15 && s.chars().all(|c| c.is_ascii_digit() || c == '-') {
                return s;
            }
        }
    }
    // 兜底：date 不可用时退回 UTC，归档不能因为取时间失败而失败。
    let secs = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (y, mo, d) = civil_from_days(days);
    format!(
        "{y:04}{mo:02}{d:02}-{:02}{:02}{:02}",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Howard Hinnant 的 civil_from_days：Unix 天数 → (年, 月, 日)。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 归档到 <root>/.trash/docs/<时间戳>/<原相对路径>，保留目录结构。
fn archive_doc(root: &Path, rel: &str, src: &Path) -> Result<PathBuf, String> {
    let rel = rel.replace('\\', "/");
    if rel.is_empty() || Path::new(&rel).is_absolute() || rel.split('/').any(|p| p.is_empty() || p == "..") {
        return Err("非法路径".into());
    }
    let base = root.join(".trash").join("docs");
    // 同一秒内删多篇时加序号，避免互相覆盖。
    let mut stamp = local_stamp();
    let mut n = 2;
    while base.join(&stamp).exists() {
        stamp = format!("{}-{}", local_stamp(), n);
        n += 1;
    }
    let target = base.join(stamp).join(Path::new(&rel));
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建归档目录失败: {e}"))?;
    }
    // 同一文件系统内 rename 是原子的；跨设备的 vault 退化成 copy + remove。
    match fs::rename(src, &target) {
        Ok(()) => Ok(target),
        Err(_) => {
            fs::copy(src, &target).map_err(|e| format!("归档复制失败: {e}"))?;
            fs::remove_file(src).map_err(|e| format!("归档后删除原文件失败: {e}"))?;
            Ok(target)
        }
    }
}

#[tauri::command]
pub async fn vault_delete(window: WebviewWindow, app: AppHandle, path: String) -> Result<(), String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    // safe_join 会校验相对路径、.md 后缀，并逐段拒绝符号链接
    let full = safe_join(&root, &path)?;
    // 删除改成归档：用户误删还能从 .trash/docs 找回。.trash 是隐藏目录，vault_list 直接跳过。
    let archived = archive_doc(&root, &path, &full);
    if let Err(e) = &archived {
        eprintln!("[vault] archive failed for {path}: {e}");
    }
    // 归档成败都要清索引和内存态，不能留下搜得到但打不开的条目。
    if let Err(e) = crate::index::remove_doc(&app, &path) {
        eprintln!("[index] remove failed for {path}: {e}");
    }
    crate::doc::forget(&path);
    archived.map(|_| ())
}

#[tauri::command]
pub async fn vault_rename(window: WebviewWindow, app: AppHandle, from: String, to: String) -> Result<(), String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let src = safe_join(&root, &from)?;
    let dst = safe_join(&root, &to)?;
    if dst.exists() {
        return Err("目标文档已存在".into());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    fs::rename(&src, &dst).map_err(|e| format!("重命名失败: {e}"))?;
    if let Err(e) = crate::index::remove_doc(&app, &from) {
        eprintln!("[index] remove failed for {from}: {e}");
    }
    crate::doc::forget(&from);
    if let Ok(content) = fs::read_to_string(&dst) {
        let modified = fs::metadata(&dst).map(|m| modified_ms(&m)).unwrap_or(0);
        if let Err(e) = crate::index::upsert_doc(&app, &to, &content, modified) {
            eprintln!("[index] upsert failed for {to}: {e}");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn vault_delete_dir(window: WebviewWindow, app: AppHandle, path: String) -> Result<(), String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let rel = path.trim_matches('/').replace('\\', "/");
    if rel.is_empty() || rel.split('/').any(|p| p.is_empty() || p == ".." || p.starts_with('.')) {
        return Err("非法文件夹路径".into());
    }
    let src = safe_dir(&root, &rel)?;
    if !src.exists() {
        return Ok(());
    }
    // 删除文件夹采用归档，不直接 remove_dir_all：用户误删时还能从 .trash 找回。
    let name = src.file_name().and_then(|x| x.to_str()).unwrap_or("folder");
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let archive_root = root.join(".trash").join("folders");
    fs::create_dir_all(&archive_root).map_err(|e| format!("创建归档目录失败: {e}"))?;
    let archive = archive_root.join(format!("{stamp}-{name}"));
    fs::rename(&src, &archive).map_err(|e| format!("归档文件夹失败: {e}"))?;
    if let Err(e) = crate::index::remove_prefix(&app, &rel) {
        eprintln!("[index] remove_prefix failed for {rel}: {e}");
    }
    crate::doc::forget_prefix(&rel);
    Ok(())
}

#[tauri::command]
pub async fn vault_rename_dir(window: WebviewWindow, app: AppHandle, from: String, to: String) -> Result<(), String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let src = safe_join_dir(&root, &from)?;
    let dst = safe_join_dir(&root, &to)?;
    if !src.is_dir() {
        return Err("要重命名的文件夹不存在".into());
    }
    if dst.exists() {
        return Err("目标文件夹已存在".into());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    fs::rename(&src, &dst).map_err(|e| format!("重命名文件夹失败: {e}"))?;
    crate::index::remove_prefix(&app, &from)?;
    crate::index::index_rebuild(app.clone()).await?;
    Ok(())
}

#[tauri::command]
pub async fn vault_reveal(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(root)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
/* ------------------------------- 回收站 ------------------------------- */

/// 回收站条目。key 是 .trash 内的相对路径：
/// docs 下是 <删除时间戳>/<原相对路径>，folders 下是 <毫秒>-<目录名>。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub key: String,
    pub original: String,
    pub name: String,
    pub deleted_at: u64,
    pub size: u64,
}

/// 本机当前 UTC 偏移（秒）。回收站目录名里的时间是本地时间，
/// 用 date +%z 换算，避免为了一个时间戳引入时区依赖。
fn local_utc_offset_secs() -> i64 {
    if let Ok(out) = std::process::Command::new("date").arg("+%z").output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let b = s.as_bytes();
            if b.len() == 5 && (b[0] == b'+' || b[0] == b'-') {
                if let (Ok(h), Ok(m)) = (s[1..3].parse::<i64>(), s[3..5].parse::<i64>()) {
                    let v = h * 3_600 + m * 60;
                    return if b[0] == b'-' { -v } else { v };
                }
            }
        }
    }
    0
}

/// Howard Hinnant 的 days_from_civil：(年, 月, 日) → Unix 天数。
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// 归档目录名 yyyyMMdd-HHmmss（同一秒删多篇时带 -2/-3 后缀）→ 毫秒时间戳。
fn stamp_millis(stamp: &str, offset_secs: i64) -> Option<u64> {
    let head = stamp.get(0..15)?;
    if !head.is_ascii() || head.as_bytes()[8] != b'-' {
        return None;
    }
    let num = |s: &str| -> Option<i64> {
        if s.bytes().all(|b| b.is_ascii_digit()) {
            s.parse::<i64>().ok()
        } else {
            None
        }
    };
    let y = num(&head[0..4])?;
    let mo = num(&head[4..6])?;
    let d = num(&head[6..8])?;
    let hh = num(&head[9..11])?;
    let mi = num(&head[11..13])?;
    let ss = num(&head[13..15])?;
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || hh > 23 || mi > 59 || ss > 59 {
        return None;
    }
    if !(1970..=9999).contains(&y) {
        return None;
    }
    let days = days_from_civil(y, mo as u32, d as u32);
    let secs = days * 86_400 + hh * 3_600 + mi * 60 + ss - offset_secs;
    if secs < 0 {
        return None;
    }
    Some((secs as u64) * 1000)
}

/// folders 归档名的毫秒前缀（<毫秒>-<目录名>）。
fn millis_prefix(key: &str) -> Option<u64> {
    let digits = key.bytes().take_while(|b| b.is_ascii_digit()).count();
    if !(10..=16).contains(&digits) || key.as_bytes().get(digits) != Some(&b'-') {
        return None;
    }
    key[..digits].parse::<u64>().ok()
}

/// 去掉 <毫秒>- 前缀，还原归档前的目录名。
fn strip_deleted_prefix(key: &str) -> &str {
    let digits = key.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits > 0 && key.as_bytes().get(digits) == Some(&b'-') {
        let rest = &key[digits + 1..];
        if !rest.is_empty() {
            return rest;
        }
    }
    key
}

fn rel_file_name(rel: &str) -> String {
    rel.rsplit('/').next().unwrap_or(rel).to_string()
}

/// 早期种子文档迁移留下的 .trash/legacy-<毫秒>-<文件名>。
/// 这类文件不在 docs/folders 里，但同样是「删了还想找回」的内容，一并列出来。
fn legacy_trash_parts(key: &str) -> Option<(u64, &str)> {
    let rest = key.strip_prefix("legacy-")?;
    let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 || digits > 16 || rest.as_bytes().get(digits) != Some(&b'-') {
        return None;
    }
    let ms = rest[..digits].parse::<u64>().ok()?;
    let original = &rest[digits + 1..];
    if original.is_empty() {
        return None;
    }
    Some((ms, original))
}

/// 归档目录占用的字节数（递归累加文件大小，读不出来的按 0 算）。
fn dir_size(dir: &Path) -> u64 {
    WalkDir::new(dir)
        .max_depth(16)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .fold(0u64, |acc, m| acc.saturating_add(m.len()))
}

/// 扫一遍回收站：docs 下逐个文件列出，folders 下一个归档目录算一条。
fn scan_trash(trash: &Path) -> Result<Vec<TrashEntry>, String> {
    let mut out: Vec<TrashEntry> = Vec::new();
    let offset = local_utc_offset_secs();
    let docs = trash.join("docs");
    if docs.is_dir() {
        for entry in WalkDir::new(&docs)
            .min_depth(2)
            .max_depth(12)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let rel = to_posix(&docs, entry.path());
            let mut parts = rel.split('/');
            let stamp = match parts.next() {
                Some(s) => s.to_string(),
                None => continue,
            };
            let original = parts.collect::<Vec<_>>().join("/");
            if original.is_empty() || original.split('/').any(|p| p.is_empty() || p == "..") {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            // 目录名决定删除时间；名字被改坏时退回文件 mtime，至少还能排上序
            let deleted_at = stamp_millis(&stamp, offset)
                .unwrap_or_else(|| modified_ms(&meta).max(0) as u64);
            out.push(TrashEntry {
                key: rel,
                name: rel_file_name(&original),
                original,
                deleted_at,
                size: meta.len(),
            });
        }
    }
    let folders = trash.join("folders");
    if folders.is_dir() {
        let rd = fs::read_dir(&folders).map_err(|e| format!("读取回收站失败: {e}"))?;
        for d in rd.filter_map(|e| e.ok()) {
            let key = d.file_name().to_string_lossy().to_string();
            if key.is_empty() || key.starts_with('.') {
                continue;
            }
            let path = d.path();
            let meta = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let original = strip_deleted_prefix(&key).to_string();
            let deleted_at = millis_prefix(&key)
                .unwrap_or_else(|| modified_ms(&meta).max(0) as u64);
            let size = if meta.is_dir() { dir_size(&path) } else { meta.len() };
            out.push(TrashEntry {
                name: rel_file_name(&original),
                key,
                original,
                deleted_at,
                size,
            });
        }
    }
    if trash.is_dir() {
        let rd = fs::read_dir(trash).map_err(|e| format!("读取回收站失败: {e}"))?;
        for d in rd.filter_map(|e| e.ok()) {
            let key = d.file_name().to_string_lossy().to_string();
            let (ms, original) = match legacy_trash_parts(&key) {
                Some((ms, original)) => (ms, original.to_string()),
                None => continue,
            };
            let path = d.path();
            let meta = match fs::symlink_metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.file_type().is_symlink() || meta.is_dir() {
                continue;
            }
            out.push(TrashEntry {
                name: rel_file_name(&original),
                key,
                original,
                deleted_at: ms,
                size: meta.len(),
            });
        }
    }
    out.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at).then_with(|| a.key.cmp(&b.key)));
    Ok(out)
}

#[tauri::command]
pub async fn vault_trash_list(app: AppHandle) -> Result<Vec<TrashEntry>, String> {
    let root = vault_root(&app)?;
    scan_trash(&root.join(".trash"))
}

/// 把 key 解析成回收站里的真实路径 + 恢复后的原相对路径。
fn locate_trash_entry(trash: &Path, key: &str) -> Result<(PathBuf, String), String> {
    let rel = key.replace('\\', "/");
    let rel = rel.trim_matches('/').to_string();
    if rel.is_empty() || Path::new(&rel).is_absolute() || rel.split('/').any(|p| p.is_empty() || p == "..") {
        return Err("非法回收站条目".into());
    }
    let doc_src = trash.join("docs").join(&rel);
    let folder_src = trash.join("folders").join(&rel);
    let (src, original) = if doc_src.exists() {
        // docs 下第一段是删除时间戳目录，其余才是原相对路径
        let mut parts = rel.split('/');
        parts.next();
        let original = parts.collect::<Vec<_>>().join("/");
        (doc_src, original)
    } else if rel.contains('/') {
        return Err("回收站里已经没有这条记录了".into());
    } else if folder_src.exists() {
        (folder_src, strip_deleted_prefix(&rel).to_string())
    } else if let Some((_ms, original)) = legacy_trash_parts(&rel) {
        let src = trash.join(&rel);
        if !src.is_file() {
            return Err("回收站里已经没有这条记录了".into());
        }
        (src, original.to_string())
    } else {
        return Err("回收站里已经没有这条记录了".into());
    };
    if original.is_empty() || original.split('/').any(|p| p.is_empty() || p == "..") {
        return Err("回收站条目路径异常".into());
    }
    ensure_in_trash(trash, &src)?;
    Ok((src, original))
}

/// 解析出的路径必须在 .trash 内，挡住符号链接之类的越界。
fn ensure_in_trash(trash: &Path, path: &Path) -> Result<(), String> {
    let base = fs::canonicalize(trash).map_err(|e| format!("回收站不可用: {e}"))?;
    let real = fs::canonicalize(path).map_err(|e| format!("回收站条目不可读: {e}"))?;
    if real == base || !real.starts_with(&base) {
        return Err("非法回收站路径".into());
    }
    Ok(())
}

/// 恢复时目标已存在就加 " 2"、" 3" 后缀，绝不覆盖现有文档。
fn unique_restore_path(root: &Path, original: &str, is_dir: bool) -> Result<PathBuf, String> {
    let p = Path::new(original);
    let name = p.file_name().and_then(|x| x.to_str()).unwrap_or("恢复");
    let (stem, ext) = if is_dir {
        (name.to_string(), String::new())
    } else {
        match name.rsplit_once('.') {
            Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
            _ => (name.to_string(), String::new()),
        }
    };
    let parent = p.parent().filter(|d| !d.as_os_str().is_empty());
    let mut n = 2;
    while n <= 999 {
        let candidate = PathBuf::from(format!("{stem} {n}{ext}"));
        let full = match parent {
            Some(parent) => root.join(parent).join(&candidate),
            None => root.join(&candidate),
        };
        if !full.exists() {
            return Ok(full);
        }
        n += 1;
    }
    Err("同名文档太多，请先整理一下目录再恢复".into())
}

/// 跨设备时 rename 会失败，退回 copy + 删源。
fn copy_dir(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败: {e}"))?;
    for entry in fs::read_dir(src).map_err(|e| format!("读取归档目录失败: {e}"))? {
        let entry = entry.map_err(|e| format!("读取归档目录失败: {e}"))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            copy_dir(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| format!("复制文件失败: {e}"))?;
        }
    }
    Ok(())
}

fn move_out_of_trash(src: &Path, dst: &Path) -> Result<(), String> {
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            if src.is_dir() {
                copy_dir(src, dst)?;
                fs::remove_dir_all(src).map_err(|e| format!("恢复后清理回收站失败: {e}"))
            } else {
                fs::copy(src, dst).map_err(|e| format!("恢复文件失败: {e}"))?;
                fs::remove_file(src).map_err(|e| format!("恢复后清理回收站失败: {e}"))
            }
        }
    }
}

/// 恢复后把空的归档目录顺手删掉，回收站里不留空壳。
fn prune_trash_dirs(trash: &Path, mut dir: Option<&Path>) {
    while let Some(d) = dir {
        if d == trash || !d.starts_with(trash) {
            break;
        }
        let empty = fs::read_dir(d)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);
        if !empty || fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
}

/// 恢复核心：只碰文件系统（索引与窗口校验留给命令层，便于单元测试）。
fn restore_entry(root: &Path, trash: &Path, key: &str) -> Result<(String, bool), String> {
    let (src, original) = locate_trash_entry(trash, key)?;
    let is_dir = src.is_dir();
    let final_rel = {
        let _guard = WRITE_LOCK.lock().map_err(|_| "写盘锁已损坏".to_string())?;
        let dst = if root.join(&original).exists() {
            unique_restore_path(root, &original, is_dir)?
        } else {
            root.join(&original)
        };
        // 目标路径逐段拒绝符号链接：恢复不能把文件顺着链接送出 vault
        reject_symlinks(root, &original)?;
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        move_out_of_trash(&src, &dst)?;
        to_posix(root, &dst)
    };
    prune_trash_dirs(trash, src.parent());
    Ok((final_rel, is_dir))
}

/// 永久删除核心，同样只碰文件系统。
fn purge_entry(trash: &Path, key: &str) -> Result<(), String> {
    let (src, _original) = locate_trash_entry(trash, key)?;
    let is_dir = src.is_dir();
    {
        let _guard = WRITE_LOCK.lock().map_err(|_| "写盘锁已损坏".to_string())?;
        if is_dir {
            fs::remove_dir_all(&src).map_err(|e| format!("永久删除失败: {e}"))?;
        } else {
            fs::remove_file(&src).map_err(|e| format!("永久删除失败: {e}"))?;
        }
    }
    prune_trash_dirs(trash, src.parent());
    Ok(())
}

#[tauri::command]
pub async fn vault_trash_restore(
    window: WebviewWindow,
    app: AppHandle,
    key: String,
) -> Result<String, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let (final_rel, is_dir) = restore_entry(&root, &root.join(".trash"), &key)?;
    // 索引补写放在锁外：单篇恢复只补这一篇，失败只留日志，不能影响恢复结果。
    if !is_dir && final_rel.to_lowercase().ends_with(".md") {
        let full = root.join(&final_rel);
        if let Ok(content) = fs::read_to_string(&full) {
            if content.len() as u64 <= MAX_BYTES {
                let modified = fs::metadata(&full).map(|m| modified_ms(&m)).unwrap_or(0);
                if let Err(e) = crate::index::upsert_doc(&app, &final_rel, &content, modified) {
                    eprintln!("[index] upsert failed for {final_rel}: {e}");
                }
            }
        }
    }
    Ok(final_rel)
}

#[tauri::command]
pub async fn vault_trash_purge(
    window: WebviewWindow,
    app: AppHandle,
    key: String,
) -> Result<(), String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    purge_entry(&root.join(".trash"), &key)
}

#[tauri::command]
pub async fn vault_trash_empty(window: WebviewWindow, app: AppHandle) -> Result<usize, String> {
    ensure_main(&window)?;
    let root = vault_root(&app)?;
    let trash = root.join(".trash");
    // 先把条目数数出来，删完就统计不到了
    let count = scan_trash(&trash)?.len();
    {
        let _guard = WRITE_LOCK.lock().map_err(|_| "写盘锁已损坏".to_string())?;
        if let Ok(meta) = fs::symlink_metadata(&trash) {
            if meta.file_type().is_symlink() {
                return Err("回收站目录异常（是符号链接），已停止清空".into());
            }
            if meta.is_dir() {
                fs::remove_dir_all(&trash).map_err(|e| format!("清空回收站失败: {e}"))?;
            } else {
                fs::remove_file(&trash).map_err(|e| format!("清空回收站失败: {e}"))?;
            }
        }
        // 目录留着：后续删除还是要往里归档
        fs::create_dir_all(&trash).map_err(|e| format!("重建回收站目录失败: {e}"))?;
    }
    Ok(count)
}
#[cfg(test)]
mod trash_tests {
    use super::*;

    /// 临时目录：测试结束自己删，不碰真实 vault。
    fn tmp_root(tag: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let p = std::env::temp_dir().join(format!("inkspire-trash-test-{tag}-{stamp}"));
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn civil_days_round_trip() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 3, 1), 11_017);
        assert_eq!(civil_from_days(days_from_civil(2026, 12, 1)), (2026, 12, 1));
    }

    #[test]
    fn stamp_parses_local_time() {
        // 2026-12-01 13:00:00 +08:00 == 2026-12-01 05:00:00 UTC
        let expect = (days_from_civil(2026, 12, 1) * 86_400 + 5 * 3_600) as u64 * 1000;
        assert_eq!(stamp_millis("20261201-130000", 8 * 3_600), Some(expect));
        // 同一秒删多篇会带 -2 后缀，仍按前 15 位解析
        assert_eq!(stamp_millis("20261201-130000-2", 8 * 3_600), Some(expect));
        assert_eq!(stamp_millis("20261301-130000", 8 * 3_600), None);
        assert_eq!(stamp_millis("随便起的名字", 8 * 3_600), None);
        assert_eq!(stamp_millis("2026120", 8 * 3_600), None);
    }

    #[test]
    fn folder_prefix_is_stripped() {
        assert_eq!(strip_deleted_prefix("1764600000000-周会"), "周会");
        assert_eq!(strip_deleted_prefix("周会"), "周会");
        assert_eq!(strip_deleted_prefix("1764600000000-"), "1764600000000-");
        assert_eq!(millis_prefix("1764600000000-周会"), Some(1_764_600_000_000));
        assert_eq!(millis_prefix("周会"), None);
        assert_eq!(millis_prefix("123-周会"), None);
    }

    #[test]
    fn scan_lists_docs_files_and_folder_entries() {
        let root = tmp_root("scan");
        let trash = root.join(".trash");
        let doc = trash.join("docs").join("20261201-130000").join("sub").join("周会.md");
        fs::create_dir_all(doc.parent().unwrap()).unwrap();
        fs::write(&doc, "hello").unwrap();
        let folder = trash.join("folders").join("1764600000000-资料");
        fs::create_dir_all(folder.join("inner")).unwrap();
        fs::write(folder.join("a.md"), "abc").unwrap();

        let list = scan_trash(&trash).unwrap();
        assert_eq!(list.len(), 2, "docs 文件 + folders 目录各一条");
        // 2026-12-01 的删除排在 2025 年的目录归档前面
        assert_eq!(list[0].key, "20261201-130000/sub/周会.md");
        assert_eq!(list[0].original, "sub/周会.md");
        assert_eq!(list[0].name, "周会.md");
        assert_eq!(list[0].size, 5);
        assert_eq!(list[1].key, "1764600000000-资料");
        assert_eq!(list[1].original, "资料");
        assert_eq!(list[1].name, "资料");
        assert!(list[1].size >= 3, "目录大小要递归累加子文件");
        assert!(list[0].deleted_at > list[1].deleted_at);

        // key → 实际路径 + 原相对路径
        let (src, original) = locate_trash_entry(&trash, "20261201-130000/sub/周会.md").unwrap();
        assert_eq!(original, "sub/周会.md");
        assert!(src.is_file());
        let (src, original) = locate_trash_entry(&trash, "1764600000000-资料").unwrap();
        assert_eq!(original, "资料");
        assert!(src.is_dir());
        // 越界 key 一律拒绝
        assert!(locate_trash_entry(&trash, "../escape.md").is_err());
        assert!(locate_trash_entry(&trash, "/etc/passwd").is_err());
        assert!(locate_trash_entry(&trash, "20261201-130000/不存在.md").is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn restore_suffix_never_overwrites() {
        let root = tmp_root("unique");
        fs::write(root.join("周会.md"), "old").unwrap();
        fs::create_dir_all(root.join("资料")).unwrap();
        fs::create_dir_all(root.join("a")).unwrap();
        fs::write(root.join("a").join("b.md"), "old").unwrap();

        assert_eq!(unique_restore_path(&root, "周会.md", false).unwrap(), root.join("周会 2.md"));
        assert_eq!(unique_restore_path(&root, "资料", true).unwrap(), root.join("资料 2"));
        assert_eq!(unique_restore_path(&root, "a/b.md", false).unwrap(), root.join("a").join("b 2.md"));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn restore_puts_file_back_and_renames_on_conflict() {
        let root = tmp_root("restore");
        let trash = root.join(".trash");
        let archived = trash.join("docs").join("20261201-130000").join("sub").join("周会.md");
        fs::create_dir_all(archived.parent().unwrap()).unwrap();
        fs::write(&archived, "hello").unwrap();

        // 目标不存在：回到原路径，归档目录空了要回收
        let (rel, is_dir) = restore_entry(&root, &trash, "20261201-130000/sub/周会.md").unwrap();
        assert_eq!(rel, "sub/周会.md");
        assert!(!is_dir);
        assert_eq!(fs::read_to_string(root.join("sub").join("周会.md")).unwrap(), "hello");
        assert!(!trash.join("docs").join("20261201-130000").exists());

        // 同名已存在：加 " 2"，不覆盖现有文档
        let archived2 = trash.join("docs").join("20261202-090000").join("sub").join("周会.md");
        fs::create_dir_all(archived2.parent().unwrap()).unwrap();
        fs::write(&archived2, "second").unwrap();
        let (rel, _) = restore_entry(&root, &trash, "20261202-090000/sub/周会.md").unwrap();
        assert_eq!(rel, "sub/周会 2.md");
        assert_eq!(fs::read_to_string(root.join("sub").join("周会.md")).unwrap(), "hello");
        assert_eq!(fs::read_to_string(root.join("sub").join("周会 2.md")).unwrap(), "second");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn restore_and_purge_folder_entries() {
        let root = tmp_root("folder");
        let trash = root.join(".trash");
        let folder = trash.join("folders").join("1764600000000-资料");
        fs::create_dir_all(folder.join("inner")).unwrap();
        fs::write(folder.join("inner").join("a.md"), "abc").unwrap();

        let (rel, is_dir) = restore_entry(&root, &trash, "1764600000000-资料").unwrap();
        assert!(is_dir);
        assert_eq!(rel, "资料");
        assert!(root.join("资料").join("inner").join("a.md").is_file());
        assert!(!trash.join("folders").join("1764600000000-资料").exists());

        // 再归档一次，这次用彻底删除清掉
        let again = trash.join("folders").join("1764600000001-资料2");
        fs::create_dir_all(again.join("inner")).unwrap();
        purge_entry(&trash, "1764600000001-资料2").unwrap();
        assert!(!again.exists());

        // 不存在的 key 要报错，不能悄悄成功
        assert!(restore_entry(&root, &trash, "nope").is_err());
        assert!(purge_entry(&trash, "nope").is_err());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn legacy_archive_files_are_listed_and_restorable() {
        let root = tmp_root("legacy");
        let trash = root.join(".trash");
        fs::create_dir_all(&trash).unwrap();
        // 旧版种子文档迁移留下的归档（见前端 migrateLegacyDocs）
        let legacy = trash.join("legacy-1764600000000-开始使用 Inkspire.md");
        fs::write(&legacy, "# 开始使用 Inkspire").unwrap();
        // 不带 legacy- 前缀的杂物不参与列表
        fs::write(trash.join("说明.txt"), "x").unwrap();

        let list = scan_trash(&trash).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].key, "legacy-1764600000000-开始使用 Inkspire.md");
        assert_eq!(list[0].original, "开始使用 Inkspire.md");
        assert_eq!(list[0].name, "开始使用 Inkspire.md");
        assert_eq!(list[0].deleted_at, 1_764_600_000_000);

        let (rel, is_dir) =
            restore_entry(&root, &trash, "legacy-1764600000000-开始使用 Inkspire.md").unwrap();
        assert_eq!(rel, "开始使用 Inkspire.md");
        assert!(!is_dir);
        assert_eq!(
            fs::read_to_string(root.join("开始使用 Inkspire.md")).unwrap(),
            "# 开始使用 Inkspire"
        );
        assert!(!legacy.exists());
        assert!(trash.join("说明.txt").is_file(), "不认识的杂物不能被顺手删掉");

        fs::remove_dir_all(&root).ok();
    }
}

