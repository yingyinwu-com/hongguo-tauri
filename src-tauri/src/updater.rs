//! 应用版本检测与便携热更新模块。
//! 默认并行竞速检测：gcore.jsdelivr.net 首选，fastly / cdn.jsdelivr / GitHub Raw / Releases API 兜底。

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const REPO_SLUG: &str = "yingyinwu-com/hongguo-tauri";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

const UPDATE_SOURCES: [(&str, &str, bool); 5] = [
    (
        "Gcore 加速节点",
        "https://gcore.jsdelivr.net/gh/yingyinwu-com/hongguo-tauri@main/latest.json",
        false,
    ),
    (
        "Fastly 加速节点",
        "https://fastly.jsdelivr.net/gh/yingyinwu-com/hongguo-tauri@main/latest.json",
        false,
    ),
    (
        "jsDelivr 主节点",
        "https://cdn.jsdelivr.net/gh/yingyinwu-com/hongguo-tauri@main/latest.json",
        false,
    ),
    (
        "GitHub Raw",
        "https://raw.githubusercontent.com/yingyinwu-com/hongguo-tauri/main/latest.json",
        false,
    ),
    (
        "GitHub Releases API",
        "https://api.github.com/repos/yingyinwu-com/hongguo-tauri/releases/latest",
        true,
    ),
];

fn update_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent("Hongguo-Desktop-Updater/0.2")
            .timeout(Duration::from_secs(6))
            .build()
            .expect("failed to build updater http client")
    })
}

fn download_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent("Hongguo-Desktop-Updater/0.2")
            .timeout(Duration::from_secs(180))
            .build()
            .expect("failed to build updater download client")
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateMirrorResult {
    pub name: String,
    pub ok: bool,
    pub latency_ms: u64,
    pub version: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_notes: String,
    pub published_at: String,
    pub hit_source: String,
    pub latency_ms: u64,
    pub release_url: String,
    pub download_urls: Vec<String>,
    pub sha256: String,
    pub can_hot_update: bool,
    pub mirrors: Vec<UpdateMirrorResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HotUpdateState {
    pub status: String, // idle | downloading | ready | error
    pub percent: u32,
    pub received_bytes: u64,
    pub total_bytes: u64,
    pub target_version: String,
    pub staged_path: String,
    pub hit_mirror: String,
    pub message: String,
    pub error: String,
}

fn hot_state() -> &'static Mutex<HotUpdateState> {
    static STATE: OnceLock<Mutex<HotUpdateState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(HotUpdateState {
            status: "idle".to_string(),
            ..Default::default()
        })
    })
}

fn last_check() -> &'static Mutex<Option<UpdateCheckResult>> {
    static CHECK: OnceLock<Mutex<Option<UpdateCheckResult>>> = OnceLock::new();
    CHECK.get_or_init(|| Mutex::new(None))
}

fn parse_semver(raw: &str) -> (u64, u64, u64) {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    let core = cleaned.split(['-', '+']).next().unwrap_or(cleaned);
    let mut parts = core.split('.');
    let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor, patch)
}

pub fn is_newer_version(remote: &str, current: &str) -> bool {
    parse_semver(remote) > parse_semver(current)
}

fn expand_mirror_urls(raw_url: &str) -> Vec<String> {
    let clean = raw_url.trim();
    if clean.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if clean.starts_with("https://github.com/") {
        out.push(format!("https://gh-proxy.com/{clean}"));
        out.push(format!("https://ghfast.top/{clean}"));
    }
    out.push(clean.to_string());
    out
}

fn parse_manifest(val: &Value, is_github_api: bool) -> Result<(String, String, String, String, Vec<String>, String), String> {
    if is_github_api {
        let tag = val
            .get("tag_name")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "缺少版本号".to_string())?;
        let ver = tag.trim_start_matches(['v', 'V']).to_string();
        let notes = val.get("body").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let published = val.get("published_at").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let html_url = val
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or(&format!("https://github.com/{REPO_SLUG}/releases/latest"))
            .to_string();
        let mut raw_dl = String::new();
        if let Some(assets) = val.get("assets").and_then(|v| v.as_array()) {
            for asset in assets {
                let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let dl = asset.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or("");
                if name.eq_ignore_ascii_case("hongguo-tauri-win-x64.exe")
                    || (name.ends_with(".exe") && !name.to_ascii_lowercase().contains("setup"))
                {
                    raw_dl = dl.to_string();
                    break;
                }
            }
        }
        let urls = expand_mirror_urls(&raw_dl);
        return Ok((ver, notes, published, html_url, urls, String::new()));
    }

    let ver = val
        .get("version")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "manifest 缺少 version".to_string())?
        .trim_start_matches(['v', 'V'])
        .to_string();
    let notes = val.get("notes").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let published = val.get("published_at").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let release_url = val
        .get("release_url")
        .and_then(|v| v.as_str())
        .unwrap_or(&format!("https://github.com/{REPO_SLUG}/releases/latest"))
        .to_string();
    let sha256 = val
        .get("windows_sha256")
        .or_else(|| val.get("sha256"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    let mut urls: Vec<String> = Vec::new();
    if let Some(arr) = val.get("windows_mirrors").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                if !s.trim().is_empty() {
                    urls.push(s.trim().to_string());
                }
            }
        }
    }
    if let Some(win_url) = val.get("windows_url").and_then(|v| v.as_str()) {
        for u in expand_mirror_urls(win_url) {
            if !urls.contains(&u) {
                urls.push(u);
            }
        }
    }
    Ok((ver, notes, published, release_url, urls, sha256))
}

async fn probe_single_source(
    idx: usize,
    name: &'static str,
    url: &'static str,
    is_github_api: bool,
) -> (
    usize,
    UpdateMirrorResult,
    Option<(String, String, String, String, Vec<String>, String)>,
) {
    let start = Instant::now();
    let res = update_client()
        .get(url)
        .header("Accept", if is_github_api { "application/vnd.github+json" } else { "application/json" })
        .send()
        .await;
    let latency_ms = start.elapsed().as_millis() as u64;
    let resp = match res {
        Ok(r) => r,
        Err(e) => {
            return (
                idx,
                UpdateMirrorResult {
                    name: name.to_string(),
                    ok: false,
                    latency_ms,
                    version: String::new(),
                    error: format!("连接失败: {e}"),
                },
                None,
            );
        }
    };
    if !resp.status().is_success() {
        return (
            idx,
            UpdateMirrorResult {
                name: name.to_string(),
                ok: false,
                latency_ms,
                version: String::new(),
                error: format!("HTTP {}", resp.status()),
            },
            None,
        );
    }
    let val: Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            return (
                idx,
                UpdateMirrorResult {
                    name: name.to_string(),
                    ok: false,
                    latency_ms,
                    version: String::new(),
                    error: format!("解析失败: {e}"),
                },
                None,
            );
        }
    };
    match parse_manifest(&val, is_github_api) {
        Ok(parsed) => (
            idx,
            UpdateMirrorResult {
                name: name.to_string(),
                ok: true,
                latency_ms,
                version: parsed.0.clone(),
                error: String::new(),
            },
            Some(parsed),
        ),
        Err(e) => (
            idx,
            UpdateMirrorResult {
                name: name.to_string(),
                ok: false,
                latency_ms,
                version: String::new(),
                error: e,
            },
            None,
        ),
    }
}

pub async fn check_for_updates() -> UpdateCheckResult {
    let mut handles = Vec::new();
    for (idx, (name, url, is_api)) in UPDATE_SOURCES.into_iter().enumerate() {
        handles.push(tokio::spawn(probe_single_source(idx, name, url, is_api)));
    }
    let mut outcomes = Vec::new();
    for h in handles {
        if let Ok(item) = h.await {
            outcomes.push(item);
        }
    }
    outcomes.sort_by_key(|(idx, _, _)| *idx);

    let mirrors: Vec<UpdateMirrorResult> = outcomes.iter().map(|(_, m, _)| m.clone()).collect();
    // 优先选择索引靠前（gcore.jsdelivr.net 首选）且成功的节点；若都成功，优先取版本号最新者
    let best = outcomes
        .iter()
        .filter_map(|(idx, m, parsed)| parsed.as_ref().map(|p| (*idx, m, p)))
        .max_by(|(idx_a, _, pa), (idx_b, _, pb)| {
            parse_semver(&pa.0)
                .cmp(&parse_semver(&pb.0))
                .then_with(|| idx_b.cmp(idx_a))
        });

    let result = if let Some((_, mirror, (ver, notes, published, release_url, dl_urls, sha256))) = best {
        UpdateCheckResult {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: ver.clone(),
            has_update: is_newer_version(&ver, CURRENT_VERSION),
            release_notes: notes.clone(),
            published_at: published.clone(),
            hit_source: mirror.name.clone(),
            latency_ms: mirror.latency_ms,
            release_url: release_url.clone(),
            download_urls: dl_urls.clone(),
            sha256: sha256.clone(),
            can_hot_update: cfg!(target_os = "windows") && !dl_urls.is_empty(),
            mirrors,
        }
    } else {
        UpdateCheckResult {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: CURRENT_VERSION.to_string(),
            has_update: false,
            release_notes: String::new(),
            published_at: String::new(),
            hit_source: String::new(),
            latency_ms: 0,
            release_url: format!("https://github.com/{REPO_SLUG}/releases/latest"),
            download_urls: Vec::new(),
            sha256: String::new(),
            can_hot_update: false,
            mirrors,
        }
    };

    *last_check().lock().await = Some(result.clone());
    result
}

pub async fn get_hot_update_state() -> HotUpdateState {
    hot_state().lock().await.clone()
}

fn has_pe_header(path: &PathBuf) -> bool {
    use std::io::Read;
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let mut head = [0u8; 2];
    f.read_exact(&mut head).is_ok() && head == [0x4d, 0x5a]
}

pub async fn start_hot_update() -> Result<HotUpdateState, String> {
    if !cfg!(target_os = "windows") {
        return Err("当前系统暂不支持原位热更新，请使用下载链接手动更新".to_string());
    }
    {
        let st = hot_state().lock().await;
        if st.status == "downloading" {
            return Ok(st.clone());
        }
    }
    let check = match last_check().lock().await.clone() {
        Some(c) => c,
        None => check_for_updates().await,
    };
    if !check.has_update {
        return Err("当前已是最新版本".to_string());
    }
    if check.download_urls.is_empty() {
        return Err("未找到可用的更新包下载地址，请前往发布页手动下载".to_string());
    }

    let current_exe = std::env::current_exe().map_err(|e| format!("无法定位当前程序路径: {e}"))?;
    let target_dir = current_exe
        .parent()
        .ok_or_else(|| "无法读取程序所在目录".to_string())?
        .to_path_buf();
    let probe_file = target_dir.join(".hongguo-write-probe.tmp");
    std::fs::write(&probe_file, b"ok")
        .map_err(|_| "程序所在目录没有写入权限，请移动到可写目录后重试，或前往发布页手动更新".to_string())?;
    let _ = std::fs::remove_file(&probe_file);

    let target_ver = check.latest_version.clone();
    let expected_sha = check.sha256.clone();
    let urls = check.download_urls.clone();
    let initial = HotUpdateState {
        status: "downloading".to_string(),
        percent: 0,
        received_bytes: 0,
        total_bytes: 0,
        target_version: target_ver.clone(),
        staged_path: String::new(),
        hit_mirror: String::new(),
        message: "正在连接更新节点...".to_string(),
        error: String::new(),
    };
    *hot_state().lock().await = initial.clone();

    tokio::spawn(async move {
        let part_path = target_dir.join(format!(".hongguo-update-{}.part", std::process::id()));
        let ready_path = target_dir.join(format!(".hongguo-update-{}.new.exe", std::process::id()));
        let _ = std::fs::remove_file(&part_path);
        let _ = std::fs::remove_file(&ready_path);

        let mut last_err = String::from("所有更新节点均下载失败");
        for raw_url in urls {
            let mirror_label = url::Url::parse(&raw_url)
                .ok()
                .and_then(|u| u.host_str().map(String::from))
                .unwrap_or_else(|| "更新镜像".to_string());
            {
                let mut st = hot_state().lock().await;
                st.hit_mirror = mirror_label.clone();
                st.message = format!("正在通过 {mirror_label} 下载更新...");
                st.percent = 0;
                st.received_bytes = 0;
                st.total_bytes = 0;
            }
            let _ = std::fs::remove_file(&part_path);

            let resp = match download_client().get(&raw_url).send().await {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    last_err = format!("{mirror_label} 返回 HTTP {}", r.status());
                    continue;
                }
                Err(e) => {
                    last_err = format!("{mirror_label} 连接失败: {e}");
                    continue;
                }
            };
            let total = resp.content_length().unwrap_or(0);
            let mut file = match tokio::fs::File::create(&part_path).await {
                Ok(f) => f,
                Err(e) => {
                    last_err = format!("创建临时更新文件失败: {e}");
                    break;
                }
            };
            let mut hasher = Sha256::new();
            let mut received: u64 = 0;
            let mut stream_ok = true;
            let mut r = resp;
            loop {
                match r.chunk().await {
                    Ok(Some(chunk)) => {
                        hasher.update(&chunk);
                        received += chunk.len() as u64;
                        if let Err(e) = file.write_all(&chunk).await {
                            last_err = format!("写入更新包失败: {e}");
                            stream_ok = false;
                            break;
                        }
                        let mut st = hot_state().lock().await;
                        st.received_bytes = received;
                        st.total_bytes = total;
                        if total > 0 {
                            st.percent = ((received * 99) / total).min(99) as u32;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        last_err = format!("{mirror_label} 下载中断: {e}");
                        stream_ok = false;
                        break;
                    }
                }
            }
            if !stream_ok {
                continue;
            }
            let _ = file.flush().await;
            drop(file);

            if received < 1_000_000 || !has_pe_header(&part_path) {
                last_err = format!("{mirror_label} 返回的更新包无效");
                let _ = std::fs::remove_file(&part_path);
                continue;
            }
            if !expected_sha.is_empty() {
                let actual = hex::encode(hasher.finalize());
                if !actual.eq_ignore_ascii_case(&expected_sha) {
                    last_err = format!("{mirror_label} 更新包完整性校验未通过");
                    let _ = std::fs::remove_file(&part_path);
                    continue;
                }
            }
            if let Err(e) = std::fs::rename(&part_path, &ready_path) {
                last_err = format!("提交临时更新包失败: {e}");
                continue;
            }
            let mut st = hot_state().lock().await;
            *st = HotUpdateState {
                status: "ready".to_string(),
                percent: 100,
                received_bytes: received,
                total_bytes: if total > 0 { total } else { received },
                target_version: target_ver,
                staged_path: ready_path.to_string_lossy().to_string(),
                hit_mirror: mirror_label,
                message: "更新包已下载并校验完成，点击立即重启安装".to_string(),
                error: String::new(),
            };
            return;
        }

        let _ = std::fs::remove_file(&part_path);
        let mut st = hot_state().lock().await;
        st.status = "error".to_string();
        st.error = last_err;
        st.message = String::new();
    });

    Ok(initial)
}

#[cfg(target_os = "windows")]
fn build_windows_replace_script() -> &'static str {
    concat!(
        "$ErrorActionPreference = 'Stop'\r\n",
        "$oldPid = [int]$env:HG_OLD_PID\r\n",
        "$target = $env:HG_TARGET_EXE\r\n",
        "$staged = $env:HG_STAGED_EXE\r\n",
        "$backup = $env:HG_BACKUP_EXE\r\n",
        "$scriptSelf = $MyInvocation.MyCommand.Path\r\n",
        "try {\r\n",
        "  for ($i = 0; $i -lt 150; $i++) {\r\n",
        "    if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }\r\n",
        "    Start-Sleep -Milliseconds 200\r\n",
        "  }\r\n",
        "  if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { exit 1 }\r\n",
        "  if (-not (Test-Path -LiteralPath $staged)) { exit 1 }\r\n",
        "  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }\r\n",
        "  $moved = $false\r\n",
        "  try {\r\n",
        "    if (Test-Path -LiteralPath $target) {\r\n",
        "      Move-Item -LiteralPath $target -Destination $backup -Force\r\n",
        "      $moved = $true\r\n",
        "    }\r\n",
        "    Move-Item -LiteralPath $staged -Destination $target -Force\r\n",
        "  } catch {\r\n",
        "    if ($moved -and (Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $target)) {\r\n",
        "      try { Move-Item -LiteralPath $backup -Destination $target -Force } catch {}\r\n",
        "    }\r\n",
        "    exit 1\r\n",
        "  }\r\n",
        "  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue }\r\n",
        "  Start-Process -FilePath $target\r\n",
        "} finally {\r\n",
        "  if ($scriptSelf -and (Test-Path -LiteralPath $scriptSelf)) {\r\n",
        "    Remove-Item -LiteralPath $scriptSelf -Force -ErrorAction SilentlyContinue\r\n",
        "  }\r\n",
        "}\r\n",
    )
}

pub async fn apply_hot_update_and_restart(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("当前平台不支持自动替换重启".to_string())
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let st = hot_state().lock().await.clone();
        if st.status != "ready" || st.staged_path.is_empty() {
            return Err("尚未准备好更新包".to_string());
        }
        let staged = PathBuf::from(&st.staged_path);
        if !staged.exists() {
            return Err("更新临时文件已丢失，请重新下载".to_string());
        }
        let target = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径: {e}"))?;
        let backup = target.with_extension("old.exe");
        let script_path = std::env::temp_dir().join(format!("hongguo-apply-{}.ps1", std::process::id()));
        std::fs::write(&script_path, build_windows_replace_script())
            .map_err(|e| format!("写入更新脚本失败: {e}"))?;

        std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
                &script_path.to_string_lossy(),
            ])
            .env("HG_OLD_PID", std::process::id().to_string())
            .env("HG_TARGET_EXE", target.to_string_lossy().to_string())
            .env("HG_STAGED_EXE", staged.to_string_lossy().to_string())
            .env("HG_BACKUP_EXE", backup.to_string_lossy().to_string())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("启动更新替换进程失败: {e}"))?;

        app.exit(0);
        Ok(())
    }
}
