mod ai;
mod doc;
mod index;
mod secrets;
mod settings;
mod vault;

use serde_json::json;
use tauri::{Emitter, LogicalPosition, Manager, WebviewWindow};

/// 桌宠位置存在配置目录的 pet.json：逻辑坐标，相对桌面左上角。
fn pet_pos_file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法定位配置目录: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建配置目录: {e}"))?;
    Ok(dir.join("pet.json"))
}

fn read_pet_pos(app: &tauri::AppHandle) -> Option<(f64, f64)> {
    let file = pet_pos_file(app).ok()?;
    let txt = std::fs::read_to_string(file).ok()?;
    let v: serde_json::Value = serde_json::from_str(&txt).ok()?;
    let x = v.get("x")?.as_f64()?;
    let y = v.get("y")?.as_f64()?;
    if x.is_finite() && y.is_finite() {
        Some((x, y))
    } else {
        None
    }
}

/// 保存的位置是否仍落在任一已连接显示器的范围内（拔掉外接屏后不能把人扔到屏幕外）。
fn pet_pos_visible(app: &tauri::AppHandle, x: f64, y: f64) -> bool {
    let monitors = match app.available_monitors() {
        Ok(m) => m,
        Err(_) => return false,
    };
    monitors.iter().any(|monitor| {
        // monitor 的 position/size 是物理像素，换成逻辑坐标再比较
        let scale = monitor.scale_factor();
        let pos = monitor.position();
        let size = monitor.size();
        let left = pos.x as f64 / scale;
        let top = pos.y as f64 / scale;
        let right = left + size.width as f64 / scale;
        let bottom = top + size.height as f64 / scale;
        x >= left && x < right && y >= top && y < bottom
    })
}

#[tauri::command]
fn pet_open(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("pet") {
        // 优先回到上次拖动的位置；那个点已经不在任何屏幕上时再回退
        let saved = read_pet_pos(&app).filter(|(x, y)| pet_pos_visible(&app, *x, *y));
        if let Some((x, y)) = saved {
            let _ = win.set_position(LogicalPosition::new(x, y));
        } else {
            // 跟随主窗口所在显示器，而不是系统主屏（多显示器时不会跑到别的屏中间）
            let monitor = app
                .get_webview_window("main")
                .and_then(|m| m.current_monitor().ok().flatten())
                .or_else(|| win.current_monitor().ok().flatten())
                .or_else(|| win.primary_monitor().ok().flatten());
            if let Some(monitor) = monitor {
                let scale = monitor.scale_factor();
                let size = monitor.size();
                let pos = monitor.position();
                let x = pos.x as f64 / scale + size.width as f64 / scale - 240.0 - 18.0;
                let y = pos.y as f64 / scale + size.height as f64 / scale - 300.0 - 48.0;
                let _ = win.set_position(LogicalPosition::new(x, y));
            }
        }
        win.show().map_err(|e| e.to_string())?;
        let _ = win.set_always_on_top(false);
    }
    Ok(())
}

/// 记住桌宠位置：先写临时文件再 rename，避免半截 JSON 让下次打不开。
#[tauri::command]
fn pet_save_pos(app: tauri::AppHandle, x: f64, y: f64) -> Result<(), String> {
    if !x.is_finite() || !y.is_finite() {
        return Err("桌宠位置不是有效数字".into());
    }
    let path = pet_pos_file(&app)?;
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::json!({ "x": x, "y": y });
    std::fs::write(&tmp, body.to_string()).map_err(|e| format!("写入桌宠位置失败：{e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("保存桌宠位置失败：{e}"))?;
    Ok(())
}

#[tauri::command]
fn pet_close(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("pet") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn pet_mood(app: tauri::AppHandle, mood: String, line: Option<String>) -> Result<(), String> {
    app.emit_to("pet", "inkspire:pet:state", json!({ "mood": mood, "line": line }))
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_export(window: WebviewWindow, name: String, data: Vec<u8>) -> Result<String, String> {
    if window.label() != "main" {
        return Err("导出只允许主窗口调用".into());
    }
    let dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or("找不到下载目录")?
        .join("Inkspire");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = name
        .chars()
        .map(|c| if c == '/' || c == '\\' || c == ':' { '_' } else { c })
        .collect::<String>()
        .replace("..", "__");
    let path = dir.join(if safe.trim().is_empty() { "export".into() } else { safe });
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn open_path(window: WebviewWindow, path: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("打开文件只允许主窗口调用".into());
    }
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err("文件不存在".into());
    }
    // 只允许打开 Inkspire 导出目录里的非可执行文件，避免把导出的 .command/.app 当程序执行。
    let dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or("找不到下载目录")?
        .join("Inkspire");
    let canonical_dir = std::fs::canonicalize(&dir).map_err(|e| format!("导出目录不可用: {e}"))?;
    let canonical_path = std::fs::canonicalize(p).map_err(|e| format!("文件不可读: {e}"))?;
    if !canonical_path.starts_with(&canonical_dir) {
        return Err("只能打开 Inkspire 导出目录中的文件".into());
    }
    let ext = canonical_path
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !["md", "html", "htm", "docx", "epub", "pdf", "txt", "png", "jpg", "jpeg", "webp", "svg"].contains(&ext.as_str()) {
        return Err("不允许打开这个文件类型".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&canonical_path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("只允许打开 http(s) 链接".into());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn pet_activate(app: tauri::AppHandle) -> Result<(), String> {
    app.emit_to("main", "inkspire:pet:activate", json!({}))
        .map_err(|e| e.to_string())?;
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

/// 演示模式：把窗口提升到所有空间 + 全屏辅助层，方便在全屏应用上直接看到
#[cfg(target_os = "macos")]
fn demo_float(win: &tauri::WebviewWindow) {
    if std::env::var("INKSPIRE_DEMO_FLOAT").is_err() {
        return;
    }
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    if let Ok(ptr) = win.ns_window() {
        unsafe {
            let ns = &*(ptr as *const AnyObject);
            // NSWindowCollectionBehaviorCanJoinAllSpaces | FullScreenAuxiliary
            let behavior: usize = 1 | (1 << 8);
            let _: () = msg_send![ns, setCollectionBehavior: behavior];
            // NSFloatingWindowLevel
            let _: () = msg_send![ns, setLevel: 3i64];
            let _: () = msg_send![ns, orderFrontRegardless];
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn demo_float(_win: &tauri::WebviewWindow) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            if let Some(main) = app.get_webview_window("main") {
                let h = handle.clone();
                main.on_window_event(move |event| {
                    if let tauri::WindowEvent::Destroyed = event {
                        h.exit(0);
                    }
                });
                let _ = main.show();
                let _ = main.set_focus();
                demo_float(&main);
            }
            if let Some(pet) = app.get_webview_window("pet") {
                demo_float(&pet);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault::vault_root_info,
            vault::vault_dirs,
            vault::vault_mkdir,
            vault::vault_list,
            vault::vault_read,
            vault::vault_write,
            vault::vault_delete,
            vault::vault_rename,
            vault::vault_rename_dir,
            vault::vault_delete_dir,
            vault::vault_trash_list,
            vault::vault_trash_restore,
            vault::vault_trash_purge,
            vault::vault_trash_empty,
            vault::vault_signature,
            vault::vault_asset_write,
            vault::vault_asset_read,
            vault::vault_reveal,
            settings::settings_load,
            settings::settings_save,
            ai::ai_stream,
            ai::ai_test,
            ai::ai_models,
            ai::ai_embeddings,
            ai::ai_image,
            doc::doc_open,
            doc::doc_apply,
            doc::doc_reset,
            doc::doc_blocks,
            index::index_rebuild,
            index::index_upsert,
            index::index_remove,
            index::search_docs,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            pet_open,
            pet_close,
            pet_mood,
            pet_save_pos,
            save_export,
            open_path,
            open_external,
            pet_activate
        ])
        .run(tauri::generate_context!())
        .expect("error while running Inkspire");
}
