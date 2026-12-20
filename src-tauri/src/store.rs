//! Settings, recents, remembered edits and the cache folder.
//!
//! settings.json lives in the app config dir, recents.json and edits/ in the app data dir,
//! and generated files (thumbnails, preview copies, extracted audio) in the cache dir,
//! which the user can move somewhere else.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime};

#[derive(Default)]
pub struct Store {
    cache_dir: Mutex<Option<PathBuf>>,
}

const MAX_EDITS: usize = 300;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn config_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(err)
}

fn data_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(err)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    // write next to it first so a crash mid-write can't leave a half-written file
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value).map_err(err)?).map_err(err)?;
    std::fs::rename(&tmp, path).map_err(err)
}

/// Stable id for a file that changes when the file itself changes (size or modified time).
pub fn file_key(path: &str) -> String {
    let mut h = DefaultHasher::new();
    path.hash(&mut h);
    if let Ok(m) = std::fs::metadata(path) {
        m.len().hash(&mut h);
        if let Ok(t) = m.modified() {
            t.hash(&mut h);
        }
    }
    format!("{:016x}", h.finish())
}

pub fn cache_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let custom = app.try_state::<Store>().and_then(|s| s.cache_dir.lock().unwrap().clone());
    let dir = match custom {
        Some(d) => d,
        None => app.path().app_cache_dir().map_err(err)?,
    };
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

fn apply_cache_dir<R: Runtime>(app: &AppHandle<R>, settings: &Value) {
    let dir = settings["cacheDir"].as_str().filter(|s| !s.trim().is_empty()).map(PathBuf::from);
    if let Some(store) = app.try_state::<Store>() {
        *store.cache_dir.lock().unwrap() = dir;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Paths {
    settings: String,
    data: String,
    cache: String,
    default_cache: String,
    clips: String,
}

/// Reads a saved file. One that exists but can't be read is moved aside (name.broken.json)
/// instead of being silently overwritten by the next save, and its name is noted in `broken`.
fn load_or_set_aside(path: &Path, fallback: Value, broken: &mut Vec<String>) -> Value {
    if !path.exists() {
        return fallback;
    }
    if let Some(v) = read_json(path) {
        return v;
    }
    let aside = path.with_extension("broken.json");
    if std::fs::rename(path, &aside).is_ok() {
        broken.push(aside.to_string_lossy().into());
    }
    fallback
}

#[tauri::command]
pub fn load_state(app: AppHandle) -> Result<Value, String> {
    let mut broken = Vec::new();
    let settings = load_or_set_aside(&config_dir(&app)?.join("settings.json"), json!({}), &mut broken);
    let recents = load_or_set_aside(&data_dir(&app)?.join("recents.json"), json!([]), &mut broken);
    apply_cache_dir(&app, &settings);
    let paths = Paths {
        settings: config_dir(&app)?.join("settings.json").to_string_lossy().into(),
        data: data_dir(&app)?.to_string_lossy().into(),
        cache: cache_dir(&app)?.to_string_lossy().into(),
        default_cache: app.path().app_cache_dir().map_err(err)?.to_string_lossy().into(),
        clips: clips_dir(&app)?.to_string_lossy().into(),
    };
    Ok(json!({ "settings": settings, "recents": recents, "paths": paths, "broken": broken }))
}

/// Saves settings and returns the cache folder now in use.
#[tauri::command]
pub fn save_settings(app: AppHandle, settings: Value) -> Result<String, String> {
    write_json(&config_dir(&app)?.join("settings.json"), &settings)?;
    apply_cache_dir(&app, &settings);
    Ok(cache_dir(&app)?.to_string_lossy().into())
}

#[tauri::command]
pub fn save_recents(app: AppHandle, recents: Value) -> Result<(), String> {
    write_json(&data_dir(&app)?.join("recents.json"), &recents)
}

#[tauri::command]
pub fn load_edit(app: AppHandle, path: String) -> Result<Option<Value>, String> {
    Ok(read_json(&data_dir(&app)?.join("edits").join(format!("{}.json", file_key(&path)))))
}

#[tauri::command]
pub fn save_edit(app: AppHandle, path: String, edit: Option<Value>) -> Result<(), String> {
    let dir = data_dir(&app)?.join("edits");
    let file = dir.join(format!("{}.json", file_key(&path)));
    let Some(edit) = edit else {
        let _ = std::fs::remove_file(file);
        return Ok(());
    };
    write_json(&file, &edit)?;
    prune_oldest(&dir, MAX_EDITS);
    Ok(())
}

#[tauri::command]
pub fn forget_edits(app: AppHandle) -> Result<(), String> {
    let _ = std::fs::remove_dir_all(data_dir(&app)?.join("edits"));
    Ok(())
}

// ---- image library: png + editable doc per image, and one index.json for names and categories

fn images_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("images");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

/// Ids end up in file names, so keep them to plain characters.
fn clean_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(id)
    } else {
        Err("bad image id".into())
    }
}

#[tauri::command]
pub fn images_load(app: AppHandle) -> Result<Value, String> {
    let dir = images_dir(&app)?;
    let index = read_json(&dir.join("index.json")).unwrap_or_else(|| json!({}));
    Ok(json!({ "dir": dir.to_string_lossy(), "index": index }))
}

#[tauri::command]
pub fn images_save_index(app: AppHandle, index: Value) -> Result<(), String> {
    write_json(&images_dir(&app)?.join("index.json"), &index)
}

/// Writes the png bytes sent as the raw request body; the id comes in the x-id header.
#[tauri::command]
pub fn image_write(app: AppHandle, request: tauri::ipc::Request) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let id = request.headers().get("x-id").and_then(|v| v.to_str().ok()).ok_or("missing id")?;
    let file = images_dir(&app)?.join(format!("{}.png", clean_id(id)?));
    std::fs::write(&file, data).map_err(err)?;
    Ok(file.to_string_lossy().into())
}

#[tauri::command]
pub fn image_doc_read(app: AppHandle, id: String) -> Result<Option<Value>, String> {
    Ok(read_json(&images_dir(&app)?.join(format!("{}.json", clean_id(&id)?))))
}

#[tauri::command]
pub fn image_doc_write(app: AppHandle, id: String, doc: Value) -> Result<(), String> {
    write_json(&images_dir(&app)?.join(format!("{}.json", clean_id(&id)?)), &doc)
}

#[tauri::command]
pub fn image_delete(app: AppHandle, id: String) -> Result<(), String> {
    let dir = images_dir(&app)?;
    let id = clean_id(&id)?;
    let _ = std::fs::remove_file(dir.join(format!("{id}.png")));
    let _ = std::fs::remove_file(dir.join(format!("{id}.json")));
    Ok(())
}

// ---- clip library: finished exports in clips/, each subfolder is a category

fn clips_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("clips");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

/// Category names become folder names, so drop what Windows won't take in one.
fn clean_category(name: &str) -> Result<String, String> {
    let n: String = name.chars().filter(|c| !r#"<>:"/\|?*"#.contains(*c) && !c.is_control()).collect();
    let n = n.trim().trim_end_matches('.').trim();
    if n.is_empty() || n == ".." {
        return Err("That name won't work as a file name".into());
    }
    Ok(n.chars().take(80).collect())
}

/// Only paths inside the library, so moving or deleting can never touch anything else.
fn in_library(root: &Path, path: &str) -> Result<PathBuf, String> {
    let p = std::fs::canonicalize(path).map_err(err)?;
    let r = std::fs::canonicalize(root).map_err(err)?;
    if p.starts_with(&r) && p != r {
        Ok(p)
    } else {
        Err("That file isn't in the library".into())
    }
}

fn unique(p: PathBuf) -> PathBuf {
    if !p.exists() {
        return p;
    }
    let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
    let stem = p.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|c| !c.exists()).unwrap_or(p)
}

#[derive(Serialize)]
pub struct LibraryClip {
    path: String,
    name: String,
    size: u64,
    modified: u64,
    category: String,
}

fn scan_clips(dir: &Path, category: &str, out: &mut Vec<LibraryClip>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !meta.is_file() || !crate::ffmpeg::VIDEO_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let modified =
            meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
        out.push(LibraryClip {
            path: p.to_string_lossy().into(),
            name: e.file_name().to_string_lossy().into(),
            size: meta.len(),
            modified,
            category: category.into(),
        });
    }
}

/// Every clip in the library, newest first, and the category folders (empty ones too).
#[tauri::command]
pub fn library_list(app: AppHandle) -> Result<Value, String> {
    let root = clips_dir(&app)?;
    let mut clips = Vec::new();
    let mut categories = Vec::new();
    scan_clips(&root, "", &mut clips);
    for e in std::fs::read_dir(&root).map_err(err)?.flatten() {
        if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            let name = e.file_name().to_string_lossy().into_owned();
            scan_clips(&e.path(), &name, &mut clips);
            categories.push(name);
        }
    }
    categories.sort_by_key(|c| c.to_lowercase());
    clips.sort_by_key(|c| std::cmp::Reverse(c.modified));
    Ok(json!({ "dir": root.to_string_lossy(), "categories": categories, "clips": clips }))
}

#[tauri::command]
pub fn library_add_category(app: AppHandle, name: String) -> Result<String, String> {
    let name = clean_category(&name)?;
    std::fs::create_dir_all(clips_dir(&app)?.join(&name)).map_err(err)?;
    Ok(name)
}

#[tauri::command]
pub fn library_rename_category(app: AppHandle, from: String, to: String) -> Result<String, String> {
    let root = clips_dir(&app)?;
    let (from, to) = (clean_category(&from)?, clean_category(&to)?);
    if from == to {
        return Ok(to);
    }
    // only a change in capitals is fine on Windows, the folder is the same one
    if root.join(&to).exists() && from.to_lowercase() != to.to_lowercase() {
        return Err(format!("There's already a category called {to}"));
    }
    std::fs::rename(root.join(&from), root.join(&to)).map_err(err)?;
    Ok(to)
}

/// Removes the category but keeps its clips: they move up to "no category".
#[tauri::command]
pub fn library_remove_category(app: AppHandle, name: String) -> Result<(), String> {
    let root = clips_dir(&app)?;
    let dir = root.join(clean_category(&name)?);
    for e in std::fs::read_dir(&dir).map_err(err)?.flatten() {
        std::fs::rename(e.path(), unique(root.join(e.file_name()))).map_err(err)?;
    }
    std::fs::remove_dir(&dir).map_err(err)
}

/// Moves a clip into a category ("" for none) and returns where it ended up.
#[tauri::command]
pub fn library_move(app: AppHandle, path: String, category: String) -> Result<String, String> {
    let root = clips_dir(&app)?;
    let from = in_library(&root, &path)?;
    let dir = if category.is_empty() { root } else { root.join(clean_category(&category)?) };
    std::fs::create_dir_all(&dir).map_err(err)?;
    if from.parent() == std::fs::canonicalize(&dir).ok().as_deref() {
        return Ok(path);
    }
    let to = unique(dir.join(from.file_name().ok_or("bad path")?));
    std::fs::rename(&from, &to).map_err(err)?;
    Ok(to.to_string_lossy().into())
}

/// Renames a clip, keeping its extension, and returns the new path.
#[tauri::command]
pub fn library_rename(app: AppHandle, path: String, name: String) -> Result<String, String> {
    let from = in_library(&clips_dir(&app)?, &path)?;
    let name = clean_category(&name)?;
    let ext = from.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let dir = Path::new(&path).parent().ok_or("bad path")?.to_path_buf();
    let target = dir.join(format!("{name}{ext}"));
    if target.file_name() == Path::new(&path).file_name() {
        return Ok(path);
    }
    let to = unique(target);
    std::fs::rename(&from, &to).map_err(err)?;
    Ok(to.to_string_lossy().into())
}

/// Sends a library clip to the recycle bin, so it can still be brought back.
#[tauri::command]
pub fn library_trash(app: AppHandle, path: String) -> Result<(), String> {
    in_library(&clips_dir(&app)?, &path)?;
    trash::delete(&path).map_err(err)
}

/// Writes the raw request body to the path in the x-path header (percent-encoded).
#[tauri::command]
pub fn file_write(request: tauri::ipc::Request) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let raw = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("missing path")?;
    let mut bytes = Vec::new();
    let b = raw.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(err)?;
            bytes.push(u8::from_str_radix(hex, 16).map_err(err)?);
            i += 3;
        } else {
            bytes.push(b[i]);
            i += 1;
        }
    }
    let path = String::from_utf8(bytes).map_err(err)?;
    std::fs::write(path, data).map_err(err)
}

#[tauri::command]
pub fn copy_file(from: String, to: String) -> Result<(), String> {
    std::fs::copy(from, to).map(|_| ()).map_err(err)
}

fn prune_oldest(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> =
        entries.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    if files.len() <= keep {
        return;
    }
    files.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, p) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(p);
    }
}

/// Only files Shears made itself: hash-named files and export temp folders.
/// The cache can point at any folder, so never touch anything else in it.
fn is_ours(name: &str) -> bool {
    name.starts_with("export-") || (name.len() > 16 && name.as_bytes()[..16].iter().all(u8::is_ascii_hexdigit))
}

fn our_entries(dir: &Path) -> Vec<std::fs::DirEntry> {
    std::fs::read_dir(dir).map(|it| it.flatten().filter(|e| is_ours(&e.file_name().to_string_lossy())).collect()).unwrap_or_default()
}

fn size_of(path: &Path) -> u64 {
    match std::fs::metadata(path) {
        Ok(m) if m.is_dir() => std::fs::read_dir(path).map(|it| it.flatten().map(|e| size_of(&e.path())).sum()).unwrap_or(0),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

#[tauri::command]
pub fn cache_size(app: AppHandle) -> Result<u64, String> {
    Ok(our_entries(&cache_dir(&app)?).iter().map(|e| size_of(&e.path())).sum())
}

#[tauri::command]
pub fn clear_cache(app: AppHandle) -> Result<(), String> {
    for e in our_entries(&cache_dir(&app)?) {
        let p = e.path();
        let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
    }
    Ok(())
}
