use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::{Mutex, Notify};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const FFMPEG_WIN_URL: &str =
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
const MAX_CONCURRENT_DOWNLOADS: usize = 2;

static APP_BASE_DIR: OnceLock<PathBuf> = OnceLock::new();

#[cfg_attr(not(mobile), allow(dead_code))]
pub fn set_app_base_dir(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let _ = APP_BASE_DIR.set(dir);
}

pub(crate) fn app_base_dir() -> PathBuf {
    if let Some(dir) = APP_BASE_DIR.get() {
        return dir.clone();
    }
    #[cfg(not(mobile))]
    {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                return parent.to_path_buf();
            }
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub(crate) fn data_dir() -> PathBuf {
    let dir = app_base_dir().join(".data");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn settings_file() -> PathBuf {
    data_dir().join("settings.json")
}

fn tools_ffmpeg_dir() -> PathBuf {
    let dir = app_base_dir().join(".tools").join("ffmpeg");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn managed_ffmpeg_bin() -> PathBuf {
    let name = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    tools_ffmpeg_dir().join(name)
}

fn transcode_cache_dir() -> PathBuf {
    let dir = data_dir().join("transcode-cache");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn default_download_dir() -> PathBuf {
    app_base_dir().join("downloads")
}

fn http_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36")
            .timeout(Duration::from_secs(600))
            .build()
            .expect("failed to build ffmpeg http client")
    })
}

fn safe_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || (c as u32) < 0x20
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "未命名".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

static BYPASS_PROXY_DIRECT: AtomicBool = AtomicBool::new(true);

pub(crate) fn is_bypass_proxy_direct() -> bool {
    BYPASS_PROXY_DIRECT.load(Ordering::Relaxed)
}

pub(crate) fn media_download_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .timeout(Duration::from_secs(600))
                .build()
                .expect("failed to build direct media download client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .timeout(Duration::from_secs(600))
                .build()
                .expect("failed to build media download client")
        })
    }
}

fn default_true() -> bool {
    true
}

fn default_quality() -> String {
    "auto".to_string()
}

fn default_download_threads() -> u8 {
    4
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub ffmpeg_path: String,
    #[serde(default)]
    pub download_dir: String,
    #[serde(default)]
    pub auto_transcode_hevc: bool,
    #[serde(default = "default_quality")]
    pub download_quality: String,
    #[serde(default = "default_true")]
    pub allow_lower_quality: bool,
    #[serde(default = "default_true")]
    pub bypass_proxy_direct: bool,
    #[serde(default = "default_download_threads")]
    pub download_threads: u8,
    #[serde(default)]
    pub generate_nfo: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            ffmpeg_path: String::new(),
            download_dir: default_download_dir().to_string_lossy().to_string(),
            auto_transcode_hevc: false,
            download_quality: default_quality(),
            allow_lower_quality: true,
            bypass_proxy_direct: true,
            download_threads: default_download_threads(),
            generate_nfo: false,
        }
    }
}

pub fn load_settings() -> AppSettings {
    let path = settings_file();
    if let Ok(content) = std::fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&content) {
            if parsed.download_dir.trim().is_empty() {
                parsed.download_dir = default_download_dir().to_string_lossy().to_string();
            }
            parsed.download_threads = parsed.download_threads.clamp(1, 8);
            BYPASS_PROXY_DIRECT.store(parsed.bypass_proxy_direct, Ordering::Relaxed);
            return parsed;
        }
    }
    let def = AppSettings::default();
    BYPASS_PROXY_DIRECT.store(def.bypass_proxy_direct, Ordering::Relaxed);
    def
}

pub fn save_settings(patch: serde_json::Value) -> Result<AppSettings, String> {
    let mut current = serde_json::to_value(load_settings()).map_err(|e| e.to_string())?;
    if let (Some(dst), Some(src)) = (current.as_object_mut(), patch.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let mut next: AppSettings = serde_json::from_value(current).map_err(|e| e.to_string())?;
    next.download_threads = next.download_threads.clamp(1, 8);
    let serialized = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
    std::fs::write(settings_file(), serialized).map_err(|e| format!("保存设置失败: {e}"))?;
    BYPASS_PROXY_DIRECT.store(next.bypass_proxy_direct, Ordering::Relaxed);
    Ok(next)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FfmpegDownloadState {
    pub downloading: bool,
    pub progress: u32,
    pub status: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub source: String,
    pub path: String,
    pub version: String,
    pub custom_path: String,
    pub managed_path: String,
    pub download_state: FfmpegDownloadState,
}

fn dl_state() -> &'static Mutex<FfmpegDownloadState> {
    static STATE: OnceLock<Mutex<FfmpegDownloadState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(FfmpegDownloadState::default()))
}

fn hidden_cmd(bin: &str) -> Command {
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

async fn probe_ffmpeg_binary(bin: &str) -> Option<(String, String)> {
    let trimmed = bin.trim();
    if trimmed.is_empty() {
        return None;
    }
    let output = tokio::time::timeout(
        Duration::from_secs(4),
        hidden_cmd(trimmed)
            .arg("-version")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let first = stdout.lines().next().unwrap_or("").trim();
    let version = first
        .split_whitespace()
        .nth(2)
        .unwrap_or(first)
        .chars()
        .take(48)
        .collect::<String>();
    Some((trimmed.to_string(), version))
}

pub async fn get_ffmpeg_status() -> FfmpegStatus {
    let settings = load_settings();
    let managed = managed_ffmpeg_bin();
    let managed_str = managed.to_string_lossy().to_string();

    let mut found: Option<(String, String)> = None;
    let mut source = "none";

    if !settings.ffmpeg_path.is_empty() {
        if let Some(hit) = probe_ffmpeg_binary(&settings.ffmpeg_path).await {
            found = Some(hit);
            source = "custom";
        }
    }
    if found.is_none() && managed.exists() {
        if let Some(hit) = probe_ffmpeg_binary(&managed_str).await {
            found = Some(hit);
            source = "managed";
        }
    }
    if found.is_none() {
        let sidecar = app_base_dir().join(if cfg!(target_os = "windows") {
            "ffmpeg.exe"
        } else {
            "ffmpeg"
        });
        if sidecar.exists() {
            let sidecar_str = sidecar.to_string_lossy().to_string();
            if let Some(hit) = probe_ffmpeg_binary(&sidecar_str).await {
                found = Some(hit);
                source = "bundled";
            }
        }
    }
    if found.is_none() {
        if let Some(hit) = probe_ffmpeg_binary("ffmpeg").await {
            found = Some(hit);
            source = "system";
        }
    }

    let state = dl_state().lock().await.clone();
    FfmpegStatus {
        available: found.is_some(),
        source: source.to_string(),
        path: found.as_ref().map(|x| x.0.clone()).unwrap_or_default(),
        version: found.as_ref().map(|x| x.1.clone()).unwrap_or_default(),
        custom_path: settings.ffmpeg_path,
        managed_path: managed_str,
        download_state: state,
    }
}

pub async fn validate_and_save_ffmpeg_path(custom_path: &str) -> Result<FfmpegStatus, String> {
    let trimmed = custom_path.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        save_settings(serde_json::json!({ "ffmpegPath": "" }))?;
        return Ok(get_ffmpeg_status().await);
    }
    if probe_ffmpeg_binary(trimmed).await.is_none() {
        return Err("指定路径不是有效的 FFmpeg 可执行文件，请检查路径是否正确".to_string());
    }
    save_settings(serde_json::json!({ "ffmpegPath": trimmed }))?;
    Ok(get_ffmpeg_status().await)
}

fn find_exe_recursive(dir: &Path, target: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Some(hit) = find_exe_recursive(&p, target) {
                return Some(hit);
            }
        } else if p
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.eq_ignore_ascii_case(target))
            .unwrap_or(false)
        {
            return Some(p);
        }
    }
    None
}

pub async fn start_ffmpeg_download() -> FfmpegDownloadState {
    {
        let guard = dl_state().lock().await;
        if guard.downloading {
            return guard.clone();
        }
    }
    if !cfg!(target_os = "windows") {
        let mut guard = dl_state().lock().await;
        *guard = FfmpegDownloadState {
            downloading: false,
            progress: 0,
            status: String::new(),
            error: "当前自动下载仅支持 Windows，请手动指定本地 FFmpeg 路径".to_string(),
        };
        return guard.clone();
    }

    let initial = FfmpegDownloadState {
        downloading: true,
        progress: 0,
        status: "正在连接 FFmpeg 下载源...".to_string(),
        error: String::new(),
    };
    *dl_state().lock().await = initial.clone();

    tokio::spawn(async move {
        let tmp_zip = data_dir().join("ffmpeg-download.zip");
        let tmp_extract = data_dir().join("ffmpeg-extract");
        let result: Result<(), String> = async {
            let mut resp = http_client()
                .get(FFMPEG_WIN_URL)
                .send()
                .await
                .map_err(|e| format!("下载连接失败: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("下载失败: HTTP {}", resp.status()));
            }
            let total = resp.content_length().unwrap_or(0);
            let mut received: u64 = 0;
            let mut file = tokio::fs::File::create(&tmp_zip)
                .await
                .map_err(|e| format!("创建临时文件失败: {e}"))?;

            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|e| format!("读取下载流失败: {e}"))?
            {
                received += chunk.len() as u64;
                file.write_all(&chunk)
                    .await
                    .map_err(|e| format!("写入临时文件失败: {e}"))?;
                if total > 0 {
                    let progress = ((received * 90) / total).min(90) as u32;
                    let mut st = dl_state().lock().await;
                    st.progress = progress;
                    st.status = format!(
                        "正在下载 {:.1} / {:.1} MB",
                        received as f64 / 1_048_576.0,
                        total as f64 / 1_048_576.0
                    );
                }
            }
            file.flush().await.map_err(|e| e.to_string())?;
            drop(file);

            {
                let mut st = dl_state().lock().await;
                st.progress = 92;
                st.status = "正在解压 ffmpeg.exe...".to_string();
            }
            if tmp_extract.exists() {
                let _ = tokio::fs::remove_dir_all(&tmp_extract).await;
            }
            tokio::fs::create_dir_all(&tmp_extract)
                .await
                .map_err(|e| format!("创建临时解压目录失败: {e}"))?;
            let output = hidden_cmd("tar.exe")
                .args([
                    "-xf",
                    &tmp_zip.to_string_lossy(),
                    "-C",
                    &tmp_extract.to_string_lossy(),
                ])
                .output()
                .await
                .map_err(|e| format!("调用系统解压命令失败: {e}"))?;
            if !output.status.success() {
                return Err(format!(
                    "解压失败: {}",
                    String::from_utf8_lossy(&output.stderr)
                ));
            }
            let exe = find_exe_recursive(&tmp_extract, "ffmpeg.exe")
                .ok_or_else(|| "解压后未找到 ffmpeg.exe".to_string())?;
            let target = managed_ffmpeg_bin();
            if let Some(parent) = target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            tokio::fs::copy(&exe, &target)
                .await
                .map_err(|e| format!("复制 ffmpeg.exe 失败: {e}"))?;
            Ok(())
        }
        .await;

        let _ = tokio::fs::remove_file(&tmp_zip).await;
        let _ = tokio::fs::remove_dir_all(&tmp_extract).await;

        let mut st = dl_state().lock().await;
        match result {
            Ok(()) => {
                *st = FfmpegDownloadState {
                    downloading: false,
                    progress: 100,
                    status: "FFmpeg 下载并就绪".to_string(),
                    error: String::new(),
                };
            }
            Err(err) => {
                *st = FfmpegDownloadState {
                    downloading: false,
                    progress: 0,
                    status: String::new(),
                    error: err,
                };
            }
        }
    });

    initial
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadTask {
    pub id: String,
    pub series_id: String,
    pub series_title: String,
    pub episode_index: u32,
    pub vid: String,
    pub status: String,
    pub progress: u32,
    pub bytes: u64,
    pub total_bytes: u64,
    pub file_path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadRequestItem {
    pub series_id: String,
    pub series_title: String,
    pub episode_index: u32,
    pub vid: String,
}

struct QueueState {
    tasks: Vec<DownloadTask>,
    active: usize,
    cancels: HashMap<String, Arc<Notify>>,
    paused_ids: std::collections::HashSet<String>,
}

fn downloads_file() -> PathBuf {
    data_dir().join("downloads.json")
}

fn load_persisted_downloads() -> Vec<DownloadTask> {
    let path = downloads_file();
    let Ok(content) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(mut tasks) = serde_json::from_str::<Vec<DownloadTask>>(&content) else {
        return Vec::new();
    };
    for t in tasks.iter_mut() {
        if matches!(t.status.as_str(), "downloading" | "queued") {
            t.status = "paused".to_string();
            t.error = String::new();
        }
    }
    tasks.truncate(300);
    tasks
}

fn save_persisted_downloads(tasks: &[DownloadTask]) {
    let path = downloads_file();
    let tmp = path.with_extension("json.tmp");
    if let Ok(json) = serde_json::to_string_pretty(tasks) {
        if std::fs::write(&tmp, json).is_ok() {
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

fn queue_state() -> &'static Mutex<QueueState> {
    static Q: OnceLock<Mutex<QueueState>> = OnceLock::new();
    Q.get_or_init(|| {
        Mutex::new(QueueState {
            tasks: load_persisted_downloads(),
            active: 0,
            cancels: HashMap::new(),
            paused_ids: std::collections::HashSet::new(),
        })
    })
}

pub async fn list_downloads() -> Vec<DownloadTask> {
    queue_state().lock().await.tasks.clone()
}

pub async fn cancel_or_remove_download(id: &str) -> bool {
    let mut q = queue_state().lock().await;
    q.paused_ids.remove(id);
    if let Some(notify) = q.cancels.remove(id) {
        notify.notify_waiters();
    }
    if let Some(pos) = q.tasks.iter().position(|t| t.id == id) {
        q.tasks.remove(pos);
        save_persisted_downloads(&q.tasks);
        true
    } else {
        false
    }
}

pub async fn pause_downloads(ids: Vec<String>) -> Vec<DownloadTask> {
    let mut q = queue_state().lock().await;
    let id_set: std::collections::HashSet<String> = ids.into_iter().collect();
    let mut to_cancel = Vec::new();
    for task in q.tasks.iter_mut() {
        if !id_set.contains(&task.id) {
            continue;
        }
        if task.status == "queued" {
            task.status = "paused".to_string();
            task.error = String::new();
        } else if task.status == "downloading" {
            task.status = "paused".to_string();
            task.error = String::new();
            to_cancel.push(task.id.clone());
        }
    }
    for id in to_cancel {
        q.paused_ids.insert(id.clone());
        if let Some(notify) = q.cancels.remove(&id) {
            notify.notify_waiters();
        }
    }
    save_persisted_downloads(&q.tasks);
    q.tasks.clone()
}

pub async fn resume_downloads(ids: Vec<String>) -> Vec<DownloadTask> {
    let snapshot = {
        let mut q = queue_state().lock().await;
        let id_set: std::collections::HashSet<String> = ids.into_iter().collect();
        let mut resumed = Vec::new();
        for task in q.tasks.iter_mut() {
            if !id_set.contains(&task.id) {
                continue;
            }
            if matches!(task.status.as_str(), "paused" | "failed" | "cancelled") {
                resumed.push(task.id.clone());
                task.status = "queued".to_string();
                task.error = String::new();
            }
        }
        for id in resumed {
            q.paused_ids.remove(&id);
        }
        save_persisted_downloads(&q.tasks);
        q.tasks.clone()
    };
    drain_queue().await;
    snapshot
}

pub async fn remove_downloads(ids: Vec<String>, delete_files: bool) -> usize {
    let id_set: std::collections::HashSet<String> = ids.into_iter().collect();
    let mut files_to_delete = Vec::new();
    let removed = {
        let mut q = queue_state().lock().await;
        for id in &id_set {
            q.paused_ids.remove(id);
            if let Some(notify) = q.cancels.remove(id) {
                notify.notify_waiters();
            }
        }
        let before = q.tasks.len();
        q.tasks.retain(|t| {
            if id_set.contains(&t.id) {
                if delete_files {
                    files_to_delete.push(t.file_path.clone());
                }
                false
            } else {
                true
            }
        });
        save_persisted_downloads(&q.tasks);
        before - q.tasks.len()
    };
    if delete_files {
        for fp in files_to_delete {
            let p = Path::new(&fp);
            if p.exists() {
                let _ = std::fs::remove_file(p);
            }
            let part = PathBuf::from(format!("{fp}.part"));
            if part.exists() {
                let _ = std::fs::remove_file(part);
            }
            if let Some(parent) = p.parent() {
                if parent
                    .read_dir()
                    .map(|mut d| d.next().is_none())
                    .unwrap_or(false)
                {
                    let _ = std::fs::remove_dir(parent);
                }
            }
        }
    }
    removed
}

pub fn open_external_url(raw_url: String) -> Result<(), String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed).map_err(|_| "链接格式无效".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("仅支持打开 http/https 链接".to_string());
    }
    let url_str = parsed.as_str();
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(url_str)
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url_str)
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url_str)
            .spawn()
            .map_err(|e| format!("无法打开浏览器: {e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = url_str;
        Err("当前移动平台暂不支持直接调用系统打开".to_string())
    }
}

pub fn open_download_folder(target_path: Option<String>) -> Result<(), String> {
    let settings = load_settings();
    let base_dir = if settings.download_dir.trim().is_empty() {
        default_download_dir()
    } else {
        PathBuf::from(settings.download_dir)
    };
    let _ = std::fs::create_dir_all(&base_dir);

    let resolved = target_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| base_dir.clone());

    let (is_file, path_to_open) = if resolved.is_file() {
        (true, resolved)
    } else if resolved.is_dir() {
        (false, resolved)
    } else if let Some(parent) = resolved.parent() {
        if parent.is_dir() {
            (false, parent.to_path_buf())
        } else {
            (false, base_dir)
        }
    } else {
        (false, base_dir)
    };

    #[cfg(target_os = "windows")]
    {
        let mut cmd = std::process::Command::new("explorer");
        if is_file {
            cmd.arg(format!("/select,{}", path_to_open.to_string_lossy()));
        } else {
            cmd.arg(&path_to_open);
        }
        cmd.spawn().map_err(|e| format!("打开文件夹失败: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let _ = is_file;
        std::process::Command::new("open")
            .arg(&path_to_open)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if is_file {
            path_to_open.parent().unwrap_or(Path::new(".")).to_path_buf()
        } else {
            path_to_open
        };
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开文件夹失败: {e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (is_file, path_to_open);
        Err("当前移动平台暂不支持直接调用系统打开".to_string())
    }
}

pub async fn enqueue_downloads(items: Vec<DownloadRequestItem>) -> Vec<DownloadTask> {
    let settings = load_settings();
    let base_dir = if settings.download_dir.trim().is_empty() {
        default_download_dir()
    } else {
        PathBuf::from(settings.download_dir)
    };
    let _ = std::fs::create_dir_all(&base_dir);

    let mut added = Vec::new();
    {
        let mut q = queue_state().lock().await;
        for item in items {
            let exists = q.tasks.iter().any(|t| {
                t.series_id == item.series_id
                    && t.vid == item.vid
                    && matches!(t.status.as_str(), "queued" | "downloading" | "completed")
            });
            if exists {
                continue;
            }
            let series_dir = base_dir.join(safe_name(&item.series_title));
            let file_name = format!("第{:03}集.mp4", item.episode_index.max(1));
            let file_path = series_dir.join(file_name).to_string_lossy().to_string();
            let task = DownloadTask {
                id: uuid::Uuid::new_v4().to_string(),
                series_id: item.series_id,
                series_title: if item.series_title.trim().is_empty() {
                    "未命名短剧".to_string()
                } else {
                    item.series_title
                },
                episode_index: item.episode_index.max(1),
                vid: item.vid,
                status: "queued".to_string(),
                progress: 0,
                bytes: 0,
                total_bytes: 0,
                file_path,
                error: String::new(),
            };
            q.tasks.insert(0, task.clone());
            added.push(task);
        }
        if !added.is_empty() {
            save_persisted_downloads(&q.tasks);
        }
    }
    drain_queue().await;
    added
}

pub(crate) fn decrypted_cache_dir() -> PathBuf {
    let dir = data_dir().join("decrypted-cache");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

async fn resolve_play_raw(
    series_id: &str,
    vid: &str,
) -> Result<super::hongguo::PlayUrlResponse, String> {
    if vid.starts_with("xifan:") || series_id.starts_with("xifan:") {
        return super::multi_source::get_xifan_play_url(vid).await;
    }
    if vid.starts_with("hema:") || series_id.starts_with("hema:") {
        return super::multi_source::get_hema_play_url(vid).await;
    }
    match super::hongguo::fetch_play_url(series_id, vid).await {
        Ok(res) => Ok(res),
        Err(_) => super::app_playback::fetch_app_play_url(vid).await,
    }
}

async fn resolve_media_for_processing(
    series_id: &str,
    vid: &str,
) -> Result<(String, String, bool), String> {
    let raw = resolve_play_raw(series_id, vid).await?;
    if raw.spade_a.is_some() {
        let prepared = super::app_playback::prepare_playable_response(raw).await?;
        if let Some(lp) = prepared.local_path {
            return Ok((lp, String::new(), true));
        }
        return Ok((prepared.url, prepared.referer, false));
    }
    Ok((raw.url, raw.referer, false))
}

async fn resolve_play_raw_for_download(
    series_id: &str,
    vid: &str,
    settings: &AppSettings,
) -> Result<super::hongguo::PlayUrlResponse, String> {
    if vid.starts_with("xifan:") || series_id.starts_with("xifan:") {
        return super::multi_source::get_xifan_play_url(vid).await;
    }
    if vid.starts_with("hema:") || series_id.starts_with("hema:") {
        return super::multi_source::get_hema_play_url(vid).await;
    }
    let pref = super::app_playback::QualityPref {
        target: settings.download_quality.clone(),
        allow_lower: settings.allow_lower_quality,
    };
    let has_specific_target = super::app_playback::parse_target_quality(&pref.target).is_some();
    if has_specific_target {
        return super::app_playback::fetch_app_play_url_with_pref(vid, &pref).await;
    }
    match super::app_playback::fetch_app_play_url_with_pref(vid, &pref).await {
        Ok(res) => Ok(res),
        Err(app_err) => match super::hongguo::fetch_play_url(series_id, vid).await {
            Ok(res) => Ok(res),
            Err(_) => Err(app_err),
        },
    }
}

async fn send_media_download_request(
    media_url: &str,
    referer: &str,
    ua: &str,
) -> Result<reqwest::Response, String> {
    let ref_clean = referer.trim();
    let attempts: Vec<Option<&str>> = if ref_clean.is_empty() {
        vec![None, Some("https://novelquickapp.com/")]
    } else {
        vec![Some(ref_clean), None]
    };
    let mut last_status: Option<reqwest::StatusCode> = None;
    let mut last_err = String::new();
    for ref_opt in attempts {
        let mut req = media_download_client()
            .get(media_url)
            .header("User-Agent", ua)
            .header("Accept-Encoding", "identity");
        if let Some(r) = ref_opt {
            req = req.header("Referer", r);
        }
        match req.send().await {
            Ok(resp) => {
                if resp.status().is_success() {
                    return Ok(resp);
                }
                last_status = Some(resp.status());
                if resp.status().as_u16() != 403 {
                    return Err(format!("下载失败: HTTP {}", resp.status()));
                }
            }
            Err(e) => {
                last_err = format!("请求视频失败: {e}");
            }
        }
    }
    if let Some(st) = last_status {
        Err(format!("下载失败: HTTP {st}"))
    } else if !last_err.is_empty() {
        Err(last_err)
    } else {
        Err("下载失败: 未收到有效响应".to_string())
    }
}

fn parse_content_range_total(cr: &str) -> Option<u64> {
    let (_, total_part) = cr.split_once('/')?;
    let t = total_part.trim();
    if t == "*" || t.is_empty() {
        return None;
    }
    t.parse::<u64>().ok().filter(|&n| n > 0)
}

/// 单文件多线程 Range 分块下载（1–8 路并发）。
/// 返回 `Ok(None)` 表示上游不支持 Range 或文件大小不适合分块，调用方应平滑回退单流下载。
async fn download_media_chunked(
    media_url: &str,
    referer: &str,
    ua: &str,
    threads: u8,
    cancel: &Arc<Notify>,
    task_id: &str,
    is_encrypted: bool,
) -> Result<Option<Vec<u8>>, String> {
    let chunk_count = threads.clamp(1, 8) as usize;
    if chunk_count <= 1 {
        return Ok(None);
    }

    let ref_clean = referer.trim();
    let attempts: Vec<Option<&str>> = if ref_clean.is_empty() {
        vec![None, Some("https://novelquickapp.com/")]
    } else {
        vec![Some(ref_clean), None]
    };

    let mut probed: Option<(u64, Option<String>)> = None;
    for ref_opt in attempts {
        let mut req = media_download_client()
            .get(media_url)
            .header("User-Agent", ua)
            .header("Accept-Encoding", "identity")
            .header("Range", "bytes=0-0");
        if let Some(r) = ref_opt {
            req = req.header("Referer", r);
        }
        let Ok(resp) = req.send().await else {
            continue;
        };
        if resp.status().as_u16() == 206 {
            let cr = resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            if let Some(total) = parse_content_range_total(cr) {
                if (1_048_576..=268_435_456).contains(&total) {
                    probed = Some((total, ref_opt.map(|s| s.to_string())));
                }
                break;
            }
        }
        if resp.status().as_u16() != 403 {
            break;
        }
    }

    let Some((total, used_ref)) = probed else {
        return Ok(None);
    };
    {
        let mut q = queue_state().lock().await;
        if let Some(t) = q.tasks.iter_mut().find(|x| x.id == task_id) {
            t.total_bytes = total;
        }
    }

    let part_size = (total + chunk_count as u64 - 1) / chunk_count as u64;
    let downloaded = Arc::new(AtomicU64::new(0));
    let cancelled = Arc::new(AtomicBool::new(false));
    let progress_cap: u64 = if is_encrypted { 95 } else { 99 };

    let mut handles = Vec::with_capacity(chunk_count);
    for i in 0..chunk_count {
        let start = i as u64 * part_size;
        if start >= total {
            break;
        }
        let end = (start + part_size - 1).min(total - 1);
        let expected_len = (end - start + 1) as usize;
        let url_s = media_url.to_string();
        let ua_s = ua.to_string();
        let ref_s = used_ref.clone();
        let dl_counter = downloaded.clone();
        let cancel_flag = cancelled.clone();
        let cancel_notify = cancel.clone();
        let tid = task_id.to_string();

        handles.push(tokio::spawn(async move {
            let mut last_err = String::from("分块下载失败");
            for attempt in 0..3u32 {
                if cancel_flag.load(Ordering::Relaxed) {
                    return Err("__CANCELLED__".to_string());
                }
                let mut req = media_download_client()
                    .get(&url_s)
                    .header("User-Agent", &ua_s)
                    .header("Accept-Encoding", "identity")
                    .header("Range", format!("bytes={start}-{end}"));
                if let Some(r) = ref_s.as_deref() {
                    req = req.header("Referer", r);
                }
                let mut resp = match req.send().await {
                    Ok(r) if r.status().as_u16() == 206 => r,
                    Ok(r) => {
                        last_err = format!("分块 HTTP {}", r.status().as_u16());
                        if attempt < 2 {
                            tokio::time::sleep(Duration::from_millis(180 * (attempt + 1) as u64)).await;
                        }
                        continue;
                    }
                    Err(e) => {
                        last_err = format!("分块请求失败: {e}");
                        if attempt < 2 {
                            tokio::time::sleep(Duration::from_millis(180 * (attempt + 1) as u64)).await;
                        }
                        continue;
                    }
                };
                let mut part_buf = Vec::with_capacity(expected_len);
                let mut part_added: u64 = 0;
                let mut ok = true;
                loop {
                    tokio::select! {
                        _ = cancel_notify.notified() => {
                            cancel_flag.store(true, Ordering::Relaxed);
                            return Err("__CANCELLED__".to_string());
                        }
                        cr = resp.chunk() => {
                            match cr {
                                Ok(Some(chunk)) => {
                                    let n = chunk.len() as u64;
                                    part_buf.extend_from_slice(&chunk);
                                    part_added += n;
                                    let cur_total = dl_counter.fetch_add(n, Ordering::Relaxed) + n;
                                    if (cur_total & 0x3ffff) < n || cur_total >= total {
                                        let mut q = queue_state().lock().await;
                                        if let Some(t) = q.tasks.iter_mut().find(|x| x.id == tid) {
                                            t.bytes = cur_total.min(total);
                                            t.progress = ((t.bytes * progress_cap) / total).min(progress_cap) as u32;
                                        }
                                    }
                                }
                                Ok(None) => break,
                                Err(e) => {
                                    last_err = format!("分块读取中断: {e}");
                                    ok = false;
                                    break;
                                }
                            }
                        }
                    }
                }
                if ok && part_buf.len() == expected_len {
                    return Ok((start as usize, part_buf));
                }
                dl_counter.fetch_sub(part_added, Ordering::Relaxed);
                if attempt < 2 {
                    tokio::time::sleep(Duration::from_millis(180 * (attempt + 1) as u64)).await;
                }
            }
            Err(last_err)
        }));
    }

    let mut full = vec![0u8; total as usize];
    for h in handles {
        match h.await {
            Ok(Ok((offset, data))) => {
                full[offset..offset + data.len()].copy_from_slice(&data);
            }
            Ok(Err(e)) if e == "__CANCELLED__" => {
                return Err("__CANCELLED__".to_string());
            }
            Ok(Err(_)) | Err(_) => {
                if cancelled.load(Ordering::Relaxed) {
                    return Err("__CANCELLED__".to_string());
                }
                return Ok(None);
            }
        }
    }
    Ok(Some(full))
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn render_tvshow_nfo(title: &str, plot: &str, tags: &[String], series_id: &str) -> String {
    let mut genres = String::new();
    for tag in tags.iter().take(6) {
        let t = tag.trim();
        if !t.is_empty() {
            genres.push_str(&format!("  <genre>{}</genre>\n", xml_escape(t)));
        }
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<tvshow>\n\
  <title>{}</title>\n\
  <plot>{}</plot>\n\
{genres}  <studio>红果短剧</studio>\n\
  <uniqueid type=\"hongguo\" default=\"true\">{}</uniqueid>\n\
  <thumb aspect=\"poster\">poster.jpg</thumb>\n\
</tvshow>\n",
        xml_escape(title),
        xml_escape(plot),
        xml_escape(series_id)
    )
}

fn render_movie_nfo(title: &str, plot: &str, tags: &[String], series_id: &str) -> String {
    let mut genres = String::new();
    for tag in tags.iter().take(6) {
        let t = tag.trim();
        if !t.is_empty() {
            genres.push_str(&format!("  <genre>{}</genre>\n", xml_escape(t)));
        }
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n\
<movie>\n\
  <title>{}</title>\n\
  <plot>{}</plot>\n\
{genres}  <studio>红果短剧</studio>\n\
  <uniqueid type=\"hongguo\" default=\"true\">{}</uniqueid>\n\
  <thumb aspect=\"poster\">poster.jpg</thumb>\n\
</movie>\n",
        xml_escape(title),
        xml_escape(plot),
        xml_escape(series_id)
    )
}

async fn write_series_nfo_and_poster(
    series_id: &str,
    fallback_title: &str,
    series_dir: &Path,
    write_movie_nfo: bool,
) {
    let detail_opt = if series_id.starts_with("xifan:") || series_id.starts_with("hema:") {
        None
    } else {
        super::app_playback::fetch_app_episode_list(series_id).await.ok()
    };
    let (title, plot, tags, cover) = if let Some(d) = detail_opt {
        (
            if d.series_title.trim().is_empty() {
                fallback_title.to_string()
            } else {
                d.series_title
            },
            d.intro,
            d.tags,
            d.cover,
        )
    } else {
        (fallback_title.to_string(), String::new(), Vec::new(), String::new())
    };

    let nfo_name = if write_movie_nfo { "movie.nfo" } else { "tvshow.nfo" };
    let nfo_path = series_dir.join(nfo_name);
    if write_movie_nfo || !nfo_path.exists() {
        let xml = if write_movie_nfo {
            render_movie_nfo(&title, &plot, &tags, series_id)
        } else {
            render_tvshow_nfo(&title, &plot, &tags, series_id)
        };
        let _ = tokio::fs::write(&nfo_path, xml).await;
    }

    let poster_path = series_dir.join("poster.jpg");
    if !poster_path.exists() && !cover.trim().is_empty() {
        if let Ok(resp) = media_download_client()
            .get(cover.trim())
            .timeout(Duration::from_secs(12))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if bytes.len() > 512 {
                        let _ = tokio::fs::write(&poster_path, &bytes).await;
                    }
                }
            }
        }
    }
}

fn drain_queue() -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
    Box::pin(async move {
        loop {
            let next_task = {
                let mut q = queue_state().lock().await;
                if q.active >= MAX_CONCURRENT_DOWNLOADS {
                    None
                } else if let Some(idx) = q.tasks.iter().position(|t| t.status == "queued") {
                    q.active += 1;
                    q.tasks[idx].status = "downloading".to_string();
                    let task = q.tasks[idx].clone();
                    let cancel = Arc::new(Notify::new());
                    q.cancels.insert(task.id.clone(), cancel.clone());
                    Some((task, cancel))
                } else {
                    None
                }
            };
            let Some((task, cancel)) = next_task else {
                break;
            };

            tokio::spawn(async move {
                let part_path = format!("{}.part", task.file_path);
                let result: Result<(), String> = async {
                    let settings = load_settings();
                    if let Some(parent) = Path::new(&task.file_path).parent() {
                        tokio::fs::create_dir_all(parent)
                            .await
                            .map_err(|e| format!("创建下载目录失败: {e}"))?;
                    }

                    let mut play_info = resolve_play_raw_for_download(&task.series_id, &task.vid, &settings).await?;
                    let mut ua = super::app_search::build_app_ua(&super::app_search::current_profile(), "71332", true);
                    let is_encrypted = play_info
                        .spade_a
                        .as_deref()
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);

                    // 优先尝试单文件多线程 Range 分块下载（默认 4 路，可配 1–8 路）
                    let chunked_bytes = if settings.download_threads > 1 {
                        download_media_chunked(
                            &play_info.url,
                            &play_info.referer,
                            &ua,
                            settings.download_threads,
                            &cancel,
                            &task.id,
                            is_encrypted,
                        )
                        .await?
                    } else {
                        None
                    };

                    if let Some(raw_bytes) = chunked_bytes {
                        if raw_bytes.len() < 1024 {
                            return Err("下载到的视频数据过短或为空".to_string());
                        }
                        if let Some(spade) = play_info.spade_a.filter(|s| !s.trim().is_empty()) {
                            let key = super::mp4_decrypt::derive_key(&spade)?;
                            let decrypted = tokio::task::spawn_blocking(move || {
                                super::mp4_decrypt::decrypt_mp4_buffer(raw_bytes, &key)
                            })
                            .await
                            .map_err(|e| format!("解密任务异常: {e}"))??;
                            tokio::fs::write(&part_path, &decrypted)
                                .await
                                .map_err(|e| format!("写入解密文件失败: {e}"))?;
                        } else {
                            tokio::fs::write(&part_path, &raw_bytes)
                                .await
                                .map_err(|e| format!("写入下载文件失败: {e}"))?;
                        }
                    } else {
                        let mut resp = match send_media_download_request(&play_info.url, &play_info.referer, &ua).await {
                            Ok(r) => r,
                            Err(first_err)
                                if (first_err.contains("403") || first_err.contains("410"))
                                    && !task.vid.starts_with("xifan:")
                                    && !task.vid.starts_with("hema:") =>
                            {
                                // 链接可能过期或被单设备风控拦截，轮换设备重取一次直链
                                super::app_search::rotate_profile_and_clear_identity();
                                play_info = resolve_play_raw_for_download(&task.series_id, &task.vid, &settings).await?;
                                ua = super::app_search::build_app_ua(&super::app_search::current_profile(), "71332", true);
                                send_media_download_request(&play_info.url, &play_info.referer, &ua).await?
                            }
                            Err(e) => return Err(e),
                        };

                        let spade_a = play_info.spade_a;
                        let total = resp.content_length().unwrap_or(0);
                        {
                            let mut q = queue_state().lock().await;
                            if let Some(t) = q.tasks.iter_mut().find(|x| x.id == task.id) {
                                t.total_bytes = total;
                            }
                        }

                        if let Some(spade) = spade_a.filter(|s| !s.trim().is_empty()) {
                            let key = super::mp4_decrypt::derive_key(&spade)?;
                            let mut enc_buf: Vec<u8> = Vec::with_capacity(total as usize);
                            let mut received: u64 = 0;
                            loop {
                                tokio::select! {
                                    _ = cancel.notified() => {
                                        return Err("__CANCELLED__".to_string());
                                    }
                                    chunk_res = resp.chunk() => {
                                        match chunk_res {
                                            Ok(Some(chunk)) => {
                                                received += chunk.len() as u64;
                                                enc_buf.extend_from_slice(&chunk);
                                                let mut q = queue_state().lock().await;
                                                if let Some(t) = q.tasks.iter_mut().find(|x| x.id == task.id) {
                                                    t.bytes = received;
                                                    if total > 0 {
                                                        t.progress = ((received * 95) / total).min(95) as u32;
                                                    }
                                                }
                                            }
                                            Ok(None) => break,
                                            Err(e) => return Err(format!("下载流中断: {e}")),
                                        }
                                    }
                                }
                            }
                            if enc_buf.len() < 1024 {
                                return Err("下载到的片源数据过短或为空".to_string());
                            }
                            let decrypted = tokio::task::spawn_blocking(move || {
                                super::mp4_decrypt::decrypt_mp4_buffer(enc_buf, &key)
                            })
                            .await
                            .map_err(|e| format!("解密任务异常: {e}"))??;
                            tokio::fs::write(&part_path, &decrypted)
                                .await
                                .map_err(|e| format!("写入解密文件失败: {e}"))?;
                        } else {
                            let mut file = tokio::fs::File::create(&part_path)
                                .await
                                .map_err(|e| format!("创建下载文件失败: {e}"))?;
                            let mut received: u64 = 0;
                            loop {
                                tokio::select! {
                                    _ = cancel.notified() => {
                                        return Err("__CANCELLED__".to_string());
                                    }
                                    chunk_res = resp.chunk() => {
                                        match chunk_res {
                                            Ok(Some(chunk)) => {
                                                received += chunk.len() as u64;
                                                file.write_all(&chunk).await.map_err(|e| e.to_string())?;
                                                let mut q = queue_state().lock().await;
                                                if let Some(t) = q.tasks.iter_mut().find(|x| x.id == task.id) {
                                                    t.bytes = received;
                                                    if total > 0 {
                                                        t.progress = ((received * 99) / total).min(99) as u32;
                                                    }
                                                }
                                            }
                                            Ok(None) => break,
                                            Err(e) => return Err(format!("下载流中断: {e}")),
                                        }
                                    }
                                }
                            }
                            file.flush().await.map_err(|e| e.to_string())?;
                            drop(file);
                            if received < 1024 {
                                return Err("下载到的视频数据过短或为空".to_string());
                            }
                        }
                    }

                    if Path::new(&task.file_path).exists() {
                        let _ = tokio::fs::remove_file(&task.file_path).await;
                    }
                    tokio::fs::rename(&part_path, &task.file_path)
                        .await
                        .map_err(|e| format!("重命名文件失败: {e}"))?;
                    if settings.generate_nfo {
                        if let Some(parent) = Path::new(&task.file_path).parent() {
                            if !parent.join("tvshow.nfo").exists() {
                                let sid = task.series_id.clone();
                                let title = task.series_title.clone();
                                let dir_buf = parent.to_path_buf();
                                tokio::spawn(async move {
                                    write_series_nfo_and_poster(&sid, &title, &dir_buf, false).await;
                                });
                            }
                        }
                    }
                    Ok(())
                }
                .await;

                let mut q = queue_state().lock().await;
                q.cancels.remove(&task.id);
                let was_paused = q.paused_ids.remove(&task.id);
                q.active = q.active.saturating_sub(1);
                if let Some(t) = q.tasks.iter_mut().find(|x| x.id == task.id) {
                    match result {
                        Ok(()) => {
                            t.status = "completed".to_string();
                            t.progress = 100;
                        }
                        Err(e) if e == "__CANCELLED__" => {
                            if was_paused {
                                t.status = "paused".to_string();
                                t.error = String::new();
                            } else {
                                t.status = "cancelled".to_string();
                                t.error = "已取消".to_string();
                            }
                            let _ = std::fs::remove_file(&part_path);
                        }
                        Err(e) => {
                            t.status = "failed".to_string();
                            t.error = e;
                            let _ = std::fs::remove_file(&part_path);
                        }
                    }
                }
                save_persisted_downloads(&q.tasks);
                drop(q);
                drain_queue().await;
            });
        }
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeResponse {
    pub success: bool,
    pub output_path: String,
    pub merged_count: usize,
}

pub async fn merge_series_downloads(series_id: &str) -> Result<MergeResponse, String> {
    let status = get_ffmpeg_status().await;
    if !status.available {
        return Err("未检测到可用 FFmpeg，请先到「设置」中按需下载或指定本地路径".to_string());
    }
    let mut done: Vec<DownloadTask> = {
        let q = queue_state().lock().await;
        q.tasks
            .iter()
            .filter(|t| {
                t.series_id == series_id
                    && t.status == "completed"
                    && Path::new(&t.file_path).exists()
            })
            .cloned()
            .collect()
    };
    done.sort_by_key(|t| t.episode_index);
    if done.len() < 2 {
        return Err("至少需要 2 集已下载完成的分集才能合并".to_string());
    }

    let series_dir = Path::new(&done[0].file_path)
        .parent()
        .ok_or_else(|| "无法定位下载目录".to_string())?;
    let list_file = series_dir.join(".concat-list.txt");
    let out_file = series_dir.join(format!("{}_全集打包.mp4", safe_name(&done[0].series_title)));
    let lines: Vec<String> = done
        .iter()
        .map(|t| {
            let escaped = t.file_path.replace('\\', "/").replace('\'', "'\\''");
            format!("file '{escaped}'")
        })
        .collect();
    tokio::fs::write(&list_file, lines.join("\n"))
        .await
        .map_err(|e| format!("写入合并列表失败: {e}"))?;

    let output = hidden_cmd(&status.path)
        .args([
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            &list_file.to_string_lossy(),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            &out_file.to_string_lossy(),
        ])
        .output()
        .await;
    let _ = tokio::fs::remove_file(&list_file).await;

    let output = output.map_err(|e| format!("调用 FFmpeg 失败: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(240)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(format!("FFmpeg 合并失败: {tail}"));
    }
    if load_settings().generate_nfo {
        write_series_nfo_and_poster(series_id, &done[0].series_title, series_dir, true).await;
    }
    Ok(MergeResponse {
        success: true,
        output_path: out_file.to_string_lossy().to_string(),
        merged_count: done.len(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscodeResponse {
    pub success: bool,
    pub cached: bool,
    pub file_path: String,
    pub url: String,
    pub codec: String,
    pub source: String,
}

pub async fn transcode_to_h264(series_id: &str, vid: &str) -> Result<TranscodeResponse, String> {
    let status = get_ffmpeg_status().await;
    if !status.available {
        return Err("未检测到可用 FFmpeg，请先到「设置」中按需下载或指定本地路径".to_string());
    }
    let cache_dir = transcode_cache_dir();
    let out_path = cache_dir.join(format!("{}_h264.mp4", safe_name(vid)));
    let out_str = out_path.to_string_lossy().to_string();
    if let Ok(meta) = std::fs::metadata(&out_path) {
        if meta.len() > 10_240 {
            return Ok(TranscodeResponse {
                success: true,
                cached: true,
                file_path: out_str.clone(),
                url: local_stream_url(&out_str),
                codec: "h264".to_string(),
                source: "cache".to_string(),
            });
        }
    }

    let (media_input, referer, is_local) = resolve_media_for_processing(series_id, vid).await?;
    let tmp_path = cache_dir.join(format!("{}_h264.part.mp4", safe_name(vid)));
    let tmp_str = tmp_path.to_string_lossy().to_string();
    let mut cmd = hidden_cmd(&status.path);
    cmd.arg("-y");
    if !is_local {
        let header_line = format!(
            "Referer: {}\r\n",
            if referer.is_empty() {
                "https://novelquickapp.com/"
            } else {
                &referer
            }
        );
        cmd.args(["-headers", &header_line]);
    }
    let output = cmd
        .args([
            "-i",
            &media_input,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            &tmp_str,
        ])
        .output()
        .await
        .map_err(|e| format!("启动转码失败: {e}"))?;
    if !output.status.success() || !tmp_path.exists() {
        let _ = std::fs::remove_file(&tmp_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .chars()
            .rev()
            .take(240)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        return Err(format!("FFmpeg 转码失败: {tail}"));
    }
    tokio::fs::rename(&tmp_path, &out_path)
        .await
        .map_err(|e| format!("写入转码缓存失败: {e}"))?;
    Ok(TranscodeResponse {
        success: true,
        cached: false,
        file_path: out_str.clone(),
        url: local_stream_url(&out_str),
        codec: "h264".to_string(),
        source: "transcode".to_string(),
    })
}

pub fn local_stream_url(file_path: &str) -> String {
    let port = ensure_local_stream_server();
    let encoded: String = url::form_urlencoded::byte_serialize(file_path.as_bytes()).collect();
    format!("http://127.0.0.1:{port}/local?path={encoded}")
}

pub fn proxy_stream_url(target_url: &str, referer: &str) -> String {
    let port = ensure_local_stream_server();
    let enc_url: String = url::form_urlencoded::byte_serialize(target_url.as_bytes()).collect();
    let ref_val = if referer.trim().is_empty() {
        "https://novelquickapp.com/"
    } else {
        referer.trim()
    };
    let enc_ref: String = url::form_urlencoded::byte_serialize(ref_val.as_bytes()).collect();
    format!("http://127.0.0.1:{port}/proxy?url={enc_url}&ref={enc_ref}")
}

pub fn ensure_local_stream_server() -> u16 {
    static PORT: OnceLock<u16> = OnceLock::new();
    *PORT.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<u16>();
        std::thread::spawn(move || {
            let rt = match tokio::runtime::Builder::new_multi_thread()
                .worker_threads(4)
                .enable_all()
                .build()
            {
                Ok(r) => r,
                Err(_) => {
                    let _ = tx.send(0);
                    return;
                }
            };
            rt.block_on(async move {
                let listener = match tokio::net::TcpListener::bind("127.0.0.1:0").await {
                    Ok(l) => l,
                    Err(_) => {
                        let _ = tx.send(0);
                        return;
                    }
                };
                let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
                let _ = tx.send(port);
                loop {
                    let Ok((stream, _)) = listener.accept().await else {
                        continue;
                    };
                    tokio::spawn(async move {
                        let _ = handle_stream_client(stream).await;
                    });
                }
            });
        });
        rx.recv().unwrap_or(0)
    })
}

fn is_disallowed_proxy_host(parsed: &url::Url) -> bool {
    if !matches!(parsed.scheme(), "http" | "https") {
        return true;
    }
    let Some(host) = parsed.host() else {
        return true;
    };
    match host {
        url::Host::Ipv4(ip) => {
            ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
        }
        url::Host::Ipv6(ip) => ip.is_loopback() || ip.is_unspecified(),
        url::Host::Domain(d) => {
            let lower = d.to_ascii_lowercase();
            lower == "localhost" || lower.ends_with(".localhost") || lower.ends_with(".local")
        }
    }
}

fn parse_byte_range(range_header: Option<&str>, total: u64) -> (u64, u64, bool) {
    let Some(rh) = range_header else {
        return (0, total - 1, false);
    };
    let Some(spec) = rh.strip_prefix("bytes=") else {
        return (0, total - 1, false);
    };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((s_str, e_str)) = first.split_once('-') else {
        return (0, total - 1, false);
    };
    let s_trim = s_str.trim();
    let e_trim = e_str.trim();
    if s_trim.is_empty() && e_trim.is_empty() {
        return (0, total - 1, false);
    }
    if s_trim.is_empty() {
        let suffix = e_trim.parse::<u64>().unwrap_or(0);
        if suffix == 0 {
            return (0, total - 1, false);
        }
        let s = total.saturating_sub(suffix);
        return (s, total - 1, true);
    }
    let s = s_trim.parse::<u64>().unwrap_or(0).min(total - 1);
    let e = if e_trim.is_empty() {
        total - 1
    } else {
        e_trim.parse::<u64>().unwrap_or(total - 1).min(total - 1)
    };
    (s, e.max(s), true)
}

async fn handle_stream_client(mut stream: tokio::net::TcpStream) -> std::io::Result<()> {
    use tokio::io::{AsyncBufReadExt, BufReader};

    let mut reader = BufReader::new(&mut stream);
    let mut request_line = String::new();
    let read_res = tokio::time::timeout(Duration::from_secs(10), reader.read_line(&mut request_line)).await;
    match read_res {
        Ok(Ok(n)) if n > 0 => {}
        _ => return Ok(()),
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        let lr = tokio::time::timeout(Duration::from_secs(10), reader.read_line(&mut line)).await;
        match lr {
            Ok(Ok(n)) if n > 0 && line != "\r\n" && line != "\n" => {
                if let Some((k, v)) = line.split_once(':') {
                    if k.trim().eq_ignore_ascii_case("range") {
                        range_header = Some(v.trim().to_string());
                    }
                }
            }
            _ => break,
        }
    }

    let (route_path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
    serve_stream_route(&mut stream, &method, route_path, query, range_header.as_deref(), false).await
}

pub(crate) async fn serve_stream_route(
    stream: &mut tokio::net::TcpStream,
    method: &str,
    route_path: &str,
    query: &str,
    range_header: Option<&str>,
    dlna_headers: bool,
) -> std::io::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

    let dlna_extra = if dlna_headers {
        "transferMode.dlna.org: Streaming\r\ncontentFeatures.dlna.org: DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000\r\n"
    } else {
        ""
    };

    if method == "OPTIONS" {
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }
    if method != "GET" && method != "HEAD" {
        stream
            .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    if route_path == "/health" {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n{\"ok\":true}")
            .await?;
        return Ok(());
    }

    if route_path == "/cenc" {
        let mut token = None;
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            if k == "id" {
                token = Some(v.into_owned());
                break;
            }
        }
        let Some(id) = token else {
            stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        };
        let Some(plan) = super::cenc_stream::get_cenc_plan(&id) else {
            stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        };
        let total = plan.total_size;
        if total == 0 {
            stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }
        let (start, end, is_partial) = parse_byte_range(range_header, total);
        let content_len = end - start + 1;
        let headers = if is_partial {
            format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{total}\r\nContent-Length: {content_len}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n{dlna_extra}Connection: close\r\n\r\n"
            )
        } else {
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: {total}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\n{dlna_extra}Connection: close\r\n\r\n"
            )
        };
        stream.write_all(headers.as_bytes()).await?;
        if method == "HEAD" {
            return Ok(());
        }

        let (mut hevc_cursor, align_start) = plan.hevc_cursor(start, end + 1);
        let mut pos = align_start.min(start);
        let mut buf = vec![0u8; 128 * 1024];

        // 1. 先吐出 256 KiB 探测缓存前缀，实现零等待秒开首帧
        while pos <= end {
            let max_take = (end - pos + 1).min(buf.len() as u64);
            let Some(prefix) = plan.lookup_cached_prefix(pos, max_take) else {
                break;
            };
            let n = prefix.len();
            if n == 0 {
                break;
            }
            buf[..n].copy_from_slice(prefix);
            plan.transform_chunk(&mut buf[..n], pos);
            hevc_cursor.lower(&mut buf[..n], pos);
            let skip = if pos < start {
                ((start - pos) as usize).min(n)
            } else {
                0
            };
            pos += n as u64;
            if skip < n && stream.write_all(&buf[skip..n]).await.is_err() {
                return Ok(());
            }
        }

        // 2. 对剩余区间流式请求上游并实时解密写出，支持中途断流按断点续传（最多 3 次）
        let mut retries = 0u32;
        while pos <= end {
            let mut req_builder = media_download_client()
                .get(&plan.source_url)
                .header("User-Agent", &plan.ua)
                .header("Accept-Encoding", "identity")
                .header("Range", format!("bytes={pos}-{end}"));
            if !plan.referer.trim().is_empty() {
                req_builder = req_builder.header("Referer", plan.referer.trim());
            }
            let mut resp = match req_builder.send().await {
                Ok(r) if r.status().as_u16() == 206 || r.status().as_u16() == 200 => r,
                _ => {
                    if retries < 3 {
                        retries += 1;
                        tokio::time::sleep(Duration::from_millis(120 * retries as u64)).await;
                        continue;
                    }
                    break;
                }
            };
            let is_200 = resp.status().as_u16() == 200;
            let mut to_discard = if is_200 { pos } else { 0 };
            let mut progressed = false;
            let mut stream_err = false;
            loop {
                match resp.chunk().await {
                    Ok(Some(chunk)) => {
                        if chunk.is_empty() {
                            continue;
                        }
                        let mut slice = chunk.as_ref();
                        if to_discard > 0 {
                            let drop_n = (to_discard as usize).min(slice.len());
                            to_discard -= drop_n as u64;
                            slice = &slice[drop_n..];
                            if slice.is_empty() {
                                continue;
                            }
                        }
                        let mut rel = 0usize;
                        while rel < slice.len() && pos <= end {
                            let take = (slice.len() - rel)
                                .min(buf.len())
                                .min((end - pos + 1) as usize);
                            buf[..take].copy_from_slice(&slice[rel..rel + take]);
                            plan.transform_chunk(&mut buf[..take], pos);
                            hevc_cursor.lower(&mut buf[..take], pos);
                            let skip = if pos < start {
                                ((start - pos) as usize).min(take)
                            } else {
                                0
                            };
                            pos += take as u64;
                            rel += take;
                            progressed = true;
                            if skip < take && stream.write_all(&buf[skip..take]).await.is_err() {
                                return Ok(());
                            }
                        }
                        if pos > end {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(_) => {
                        stream_err = true;
                        break;
                    }
                }
            }
            if pos <= end && (stream_err || progressed) && retries < 3 {
                retries += 1;
                tokio::time::sleep(Duration::from_millis(120 * retries as u64)).await;
                continue;
            }
            break;
        }
        return Ok(());
    }

    if route_path == "/proxy" {
        let mut upstream_url = None;
        let mut referer = String::from("https://novelquickapp.com/");
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            if k == "url" {
                upstream_url = Some(v.into_owned());
            } else if k == "ref" {
                let r = v.into_owned();
                if !r.trim().is_empty() {
                    referer = r;
                }
            }
        }
        let Some(raw_url) = upstream_url else {
            stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        };
        let Ok(parsed) = url::Url::parse(&raw_url) else {
            stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        };
        if is_disallowed_proxy_host(&parsed) {
            stream
                .write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }

        let ua = super::app_search::build_app_ua(&super::app_search::current_profile(), "71332", true);
        let mut req_builder = if method == "HEAD" {
            media_download_client().head(parsed.clone())
        } else {
            media_download_client().get(parsed.clone())
        };
        req_builder = req_builder
            .header("User-Agent", &ua)
            .header("Accept-Encoding", "identity")
            .header("Referer", &referer);
        if let Some(rh) = range_header {
            req_builder = req_builder.header("Range", rh);
        }
        let mut resp = match req_builder.send().await {
            Ok(r) => r,
            Err(_) => {
                stream
                    .write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
                    .await?;
                return Ok(());
            }
        };

        let status = resp.status();
        let cl_val = resp
            .headers()
            .get("content-length")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok());
        // 拦截空 206 响应，防止播放内核报容器解析错误
        if method == "GET" && status.as_u16() == 206 && cl_val == Some(0) {
            stream
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }
        let reason = status.canonical_reason().unwrap_or("OK");
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("video/mp4")
            .to_string();
        let accept_ranges = resp
            .headers()
            .get("accept-ranges")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("bytes")
            .to_string();
        let cr_header = resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());
        let mut hdr = format!(
            "HTTP/1.1 {} {reason}\r\nContent-Type: {content_type}\r\nAccept-Ranges: {accept_ranges}\r\nAccess-Control-Allow-Origin: *\r\n{dlna_extra}",
            status.as_u16()
        );
        if let Some(cl) = cl_val {
            hdr.push_str(&format!("Content-Length: {cl}\r\n"));
        }
        if let Some(ref cr) = cr_header {
            hdr.push_str(&format!("Content-Range: {cr}\r\n"));
        }
        hdr.push_str("Connection: close\r\n\r\n");
        stream.write_all(hdr.as_bytes()).await?;
        if method == "HEAD" {
            return Ok(());
        }

        let (range_start, expected_end) = cr_header
            .as_deref()
            .and_then(|cr| {
                let spec = cr.strip_prefix("bytes ")?;
                let (range_part, _) = spec.split_once('/')?;
                let (s, e) = range_part.split_once('-')?;
                Some((s.trim().parse::<u64>().ok()?, e.trim().parse::<u64>().ok()?))
            })
            .map(|(s, e)| (s, Some(e)))
            .unwrap_or((0, cl_val.and_then(|c| c.checked_sub(1))));

        let mut cur_pos = range_start;
        let mut retries = 0u32;
        loop {
            let mut err_cut = false;
            loop {
                match resp.chunk().await {
                    Ok(Some(chunk)) => {
                        if stream.write_all(&chunk).await.is_err() {
                            return Ok(());
                        }
                        cur_pos += chunk.len() as u64;
                    }
                    Ok(None) => break,
                    Err(_) => {
                        err_cut = true;
                        break;
                    }
                }
            }
            let incomplete = expected_end.map(|e| cur_pos <= e).unwrap_or(err_cut);
            if !incomplete || retries >= 3 {
                break;
            }
            retries += 1;
            tokio::time::sleep(Duration::from_millis(120 * retries as u64)).await;
            let resume_range = match expected_end {
                Some(e) => format!("bytes={cur_pos}-{e}"),
                None => format!("bytes={cur_pos}-"),
            };
            match media_download_client()
                .get(parsed.clone())
                .header("User-Agent", &ua)
                .header("Accept-Encoding", "identity")
                .header("Referer", &referer)
                .header("Range", resume_range)
                .send()
                .await
            {
                Ok(r) if r.status().as_u16() == 206 => {
                    resp = r;
                }
                _ => break,
            }
        }
        return Ok(());
    }

    // 默认路由：/local?path=<encoded>
    let mut file_path = None;
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        if k == "path" {
            file_path = Some(v.into_owned());
            break;
        }
    }
    let Some(raw_path) = file_path else {
        stream
            .write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };
    let path = PathBuf::from(&raw_path);
    let canon = match std::fs::canonicalize(&path) {
        Ok(p) => p,
        Err(_) => {
            stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }
    };
    if canon
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| !s.eq_ignore_ascii_case("mp4"))
        .unwrap_or(true)
    {
        stream
            .write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    let mut file = tokio::fs::File::open(&canon).await?;
    let total = file.metadata().await?.len();
    if total == 0 {
        stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    let (start, end, is_partial) = parse_byte_range(range_header, total);
    let content_len = end - start + 1;
    let headers = if is_partial {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {start}-{end}/{total}\r\nContent-Length: {content_len}\r\nAccess-Control-Allow-Origin: *\r\n{dlna_extra}Connection: close\r\n\r\n"
        )
    } else {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nContent-Length: {total}\r\nAccess-Control-Allow-Origin: *\r\n{dlna_extra}Connection: close\r\n\r\n"
        )
    };
    stream.write_all(headers.as_bytes()).await?;
    if method == "HEAD" {
        return Ok(());
    }

    file.seek(std::io::SeekFrom::Start(start)).await?;
    let mut remaining = content_len;
    let mut buf = vec![0u8; 65_536];
    while remaining > 0 {
        let to_read = remaining.min(buf.len() as u64) as usize;
        let n = file.read(&mut buf[..to_read]).await?;
        if n == 0 {
            break;
        }
        if stream.write_all(&buf[..n]).await.is_err() {
            break;
        }
        remaining -= n as u64;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheStats {
    pub files: usize,
    pub bytes: u64,
}

pub fn get_transcode_cache_stats() -> CacheStats {
    let mut files = 0usize;
    let mut bytes = 0u64;
    for dir in [transcode_cache_dir(), decrypted_cache_dir()] {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        files += 1;
                        bytes += meta.len();
                    }
                }
            }
        }
    }
    CacheStats { files, bytes }
}

pub fn clear_transcode_cache() -> Result<CacheStats, String> {
    let before = get_transcode_cache_stats();
    for dir in [transcode_cache_dir(), decrypted_cache_dir()] {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() {
                    let _ = std::fs::remove_file(p);
                }
            }
        }
    }
    Ok(before)
}

pub fn clear_all_media_cache() -> Result<CacheStats, String> {
    clear_transcode_cache()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_nfo_xml_escape_and_render() {
        assert_eq!(xml_escape("A & B <C> \"D\" 'E'"), "A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;");
        let tags = vec!["逆袭".to_string(), "甜宠 & 喜剧".to_string()];
        let movie = render_movie_nfo("测试剧<1>", "剧情介绍", &tags, "7722839471921581080");
        assert!(movie.contains("<movie>"));
        assert!(movie.contains("<title>测试剧&lt;1&gt;</title>"));
        assert!(movie.contains("<genre>甜宠 &amp; 喜剧</genre>"));
        assert!(movie.contains("<uniqueid type=\"hongguo\" default=\"true\">7722839471921581080</uniqueid>"));
        assert!(movie.contains("<thumb aspect=\"poster\">poster.jpg</thumb>"));

        let tv = render_tvshow_nfo("测试剧", "简介", &tags, "123");
        assert!(tv.contains("<tvshow>"));
        assert!(tv.contains("</tvshow>"));
    }
}
