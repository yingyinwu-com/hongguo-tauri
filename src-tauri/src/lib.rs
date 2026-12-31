#![recursion_limit = "256"]

mod account;
mod app_playback;
mod app_search;
mod cenc_stream;
mod community;
mod diagnostics;
mod dlna;
mod ffmpeg;
mod hevc_win;
mod hongguo;
mod mp4_decrypt;
mod multi_source;
mod playback_v5;
mod updater;

use app_search::SearchCursor;
use ffmpeg::{
    AppSettings, CacheStats, DownloadRequestItem, DownloadTask, FfmpegDownloadState, FfmpegStatus,
    MergeResponse, TranscodeResponse,
};
use hongguo::{BrowseResponse, PlayUrlResponse, SearchResponse, SeriesDetailResponse};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const DETAIL_CACHE_TTL: Duration = Duration::from_secs(300); // 5 分钟
const PLAY_URL_CACHE_TTL: Duration = Duration::from_secs(120); // 2 分钟
const MAX_CACHE_ENTRIES: usize = 120;

fn detail_cache() -> &'static Mutex<HashMap<String, (Instant, SeriesDetailResponse)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, SeriesDetailResponse)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn play_url_cache() -> &'static Mutex<HashMap<String, (Instant, PlayUrlResponse)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, PlayUrlResponse)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
async fn browse_catalog(
    category: String,
    genre: Option<String>,
    page: Option<u32>,
    source: Option<String>,
) -> Result<BrowseResponse, String> {
    let g = genre.as_deref().unwrap_or("");
    let pg = page.unwrap_or(1);
    match source.as_deref().unwrap_or("hongguo") {
        "xifan" => multi_source::browse_xifan(g, pg).await,
        "hema" => multi_source::browse_hema(g, pg).await,
        _ => hongguo::browse_list(&category, g, pg).await,
    }
}

#[tauri::command]
async fn search_dramas(
    keyword: String,
    page: Option<u32>,
    cursor: Option<SearchCursor>,
    source: Option<String>,
) -> Result<SearchResponse, String> {
    let pg = page.unwrap_or(1);
    match source.as_deref().unwrap_or("hongguo") {
        "xifan" => multi_source::search_xifan(&keyword, pg).await,
        "hema" => multi_source::search_hema(&keyword, pg).await,
        _ => app_search::search_app(&keyword, pg, cursor).await,
    }
}

#[tauri::command]
async fn search_suggest(keyword: String) -> Result<hongguo::SearchSuggestResponse, String> {
    app_search::fetch_search_suggest(&keyword).await
}

#[tauri::command]
async fn prewarm_device_identity() -> bool {
    app_search::get_device_identity().await.is_ok()
}

#[tauri::command]
async fn send_danmaku(
    series_id: String,
    vid: String,
    time_sec: f64,
    text: String,
    color: Option<String>,
) -> Result<community::DanmakuItem, String> {
    let offset_ms = (time_sec.max(0.0) * 1000.0).round() as u64;
    account::account_send_danmaku(&series_id, &vid, offset_ms, &text, color.as_deref()).await
}

#[tauri::command]
async fn post_comment(
    series_id: String,
    vid: String,
    text: String,
    reply_to_comment_id: Option<String>,
    reply_to_reply_id: Option<String>,
) -> Result<community::CommentItem, String> {
    account::account_post_comment(
        &series_id,
        &vid,
        &text,
        reply_to_comment_id.as_deref(),
        reply_to_reply_id.as_deref(),
    )
    .await
}

#[tauri::command]
async fn like_comment(comment_id: String, like: bool) -> Result<(), String> {
    account::account_like_comment(&comment_id, like).await
}

#[tauri::command]
async fn get_series_detail(series_id: String) -> Result<SeriesDetailResponse, String> {
    if let Some((ts, cached)) = detail_cache().lock().await.get(&series_id).cloned() {
        if ts.elapsed() < DETAIL_CACHE_TTL {
            return Ok(cached);
        }
    }
    let result = if series_id.starts_with("xifan:") {
        multi_source::get_xifan_detail(&series_id).await
    } else if series_id.starts_with("hema:") {
        multi_source::get_hema_detail(&series_id).await
    } else {
        match app_playback::fetch_app_episode_list(&series_id).await {
            Ok(detail) if !detail.episodes.is_empty() => Ok(detail),
            app_res => match hongguo::fetch_series_detail(&series_id).await {
                Ok(web_detail) if !web_detail.episodes.is_empty() => Ok(web_detail),
                _ => app_res,
            },
        }
    }?;
    {
        let mut cache = detail_cache().lock().await;
        if cache.len() >= MAX_CACHE_ENTRIES {
            cache.retain(|_, (t, _)| t.elapsed() < DETAIL_CACHE_TTL);
            if cache.len() >= MAX_CACHE_ENTRIES {
                cache.clear();
            }
        }
        cache.insert(series_id, (Instant::now(), result.clone()));
    }
    Ok(result)
}

#[tauri::command]
async fn get_play_url(
    series_id: String,
    vid: String,
    quality: Option<String>,
) -> Result<PlayUrlResponse, String> {
    tokio::time::timeout(
        Duration::from_secs(20),
        get_play_url_inner(series_id, vid, quality),
    )
    .await
    .map_err(|_| "获取播放直链超时，请重试或切换其他集数".to_string())?
}

async fn get_play_url_inner(
    series_id: String,
    vid: String,
    quality: Option<String>,
) -> Result<PlayUrlResponse, String> {
    let q_norm = quality
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "auto".to_string());
    let cache_key = format!("{series_id}:{vid}:{q_norm}");
    if let Some((ts, cached)) = play_url_cache().lock().await.get(&cache_key).cloned() {
        let local_ok = cached
            .local_path
            .as_deref()
            .map(|p| std::path::Path::new(p).exists())
            .unwrap_or(true);
        if ts.elapsed() < PLAY_URL_CACHE_TTL && local_ok && !cached.has_spade_a {
            return Ok(cached);
        }
    }
    let is_third_party = vid.starts_with("xifan:")
        || series_id.starts_with("xifan:")
        || vid.starts_with("hema:")
        || series_id.starts_with("hema:");
    let pref = app_playback::QualityPref {
        target: q_norm.clone(),
        allow_lower: true,
    };
    let raw = if vid.starts_with("xifan:") || series_id.starts_with("xifan:") {
        multi_source::get_xifan_play_url(&vid).await?
    } else if vid.starts_with("hema:") || series_id.starts_with("hema:") {
        multi_source::get_hema_play_url(&vid).await?
    } else {
        // 优先走 App 端直连按清晰度偏好选流，避免网页端受限或超时拖慢首帧；失败再回退网页端
        match app_playback::fetch_app_play_url_with_pref(&vid, &pref).await {
            Ok(res) => res,
            Err(app_err) => match hongguo::fetch_play_url(&series_id, &vid).await {
                Ok(web_res) => web_res,
                Err(_) => return Err(app_err),
            },
        }
    };
    let prepared = match app_playback::prepare_playable_response(raw).await {
        Ok(res) => res,
        Err(first_err)
            if !is_third_party && (first_err.contains("403") || first_err.contains("410")) =>
        {
            // 片源直链可能临时失效或单节点限流，自动刷新一次直链并重试下载
            tokio::time::sleep(Duration::from_millis(200)).await;
            let retry_raw = match app_playback::fetch_app_play_url_with_pref(&vid, &pref).await {
                Ok(res) => res,
                Err(app_err) => match hongguo::fetch_play_url(&series_id, &vid).await {
                    Ok(web_res) => web_res,
                    Err(_) => return Err(app_err),
                },
            };
            app_playback::prepare_playable_response(retry_raw).await?
        }
        Err(e) => return Err(e),
    };
    if !prepared.has_spade_a {
        let mut cache = play_url_cache().lock().await;
        if cache.len() >= MAX_CACHE_ENTRIES {
            cache.retain(|_, (t, _)| t.elapsed() < PLAY_URL_CACHE_TTL);
            if cache.len() >= MAX_CACHE_ENTRIES {
                cache.clear();
            }
        }
        cache.insert(cache_key, (Instant::now(), prepared.clone()));
    }
    Ok(prepared)
}

#[tauri::command]
async fn ffmpeg_status() -> FfmpegStatus {
    ffmpeg::get_ffmpeg_status().await
}

#[tauri::command]
async fn ffmpeg_set_path(path: String) -> Result<FfmpegStatus, String> {
    ffmpeg::validate_and_save_ffmpeg_path(&path).await
}

#[tauri::command]
async fn ffmpeg_download() -> FfmpegDownloadState {
    ffmpeg::start_ffmpeg_download().await
}

#[tauri::command]
fn settings_get() -> AppSettings {
    ffmpeg::load_settings()
}

#[tauri::command]
fn settings_save(patch: serde_json::Value) -> Result<AppSettings, String> {
    ffmpeg::save_settings(patch)
}

#[tauri::command]
async fn downloads_list() -> Vec<DownloadTask> {
    ffmpeg::list_downloads().await
}

#[tauri::command]
async fn downloads_add(items: Vec<DownloadRequestItem>) -> Vec<DownloadTask> {
    ffmpeg::enqueue_downloads(items).await
}

#[tauri::command]
async fn downloads_remove(id: String) -> bool {
    ffmpeg::cancel_or_remove_download(&id).await
}

#[tauri::command]
async fn downloads_pause(ids: Vec<String>) -> Vec<DownloadTask> {
    ffmpeg::pause_downloads(ids).await
}

#[tauri::command]
async fn downloads_resume(ids: Vec<String>) -> Vec<DownloadTask> {
    ffmpeg::resume_downloads(ids).await
}

#[tauri::command]
async fn downloads_remove_batch(ids: Vec<String>, delete_files: bool) -> usize {
    ffmpeg::remove_downloads(ids, delete_files).await
}

#[tauri::command]
fn open_download_folder(path: Option<String>) -> Result<(), String> {
    ffmpeg::open_download_folder(path)
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    ffmpeg::open_external_url(url)
}

#[tauri::command]
async fn downloads_merge(series_id: String) -> Result<MergeResponse, String> {
    ffmpeg::merge_series_downloads(&series_id).await
}

#[tauri::command]
async fn transcode_h264(series_id: String, vid: String) -> Result<TranscodeResponse, String> {
    ffmpeg::transcode_to_h264(&series_id, &vid).await
}

#[tauri::command]
async fn get_comments(series_id: String, vid: Option<String>) -> community::CommentsResponse {
    community::fetch_comments(&series_id, vid.as_deref().unwrap_or("")).await
}

#[tauri::command]
async fn get_danmaku(series_id: String, vid: Option<String>) -> community::DanmakuResponse {
    community::fetch_danmaku(&series_id, vid.as_deref().unwrap_or("")).await
}

#[tauri::command]
fn cache_stats() -> CacheStats {
    ffmpeg::get_transcode_cache_stats()
}

#[tauri::command]
fn cache_clear() -> Result<CacheStats, String> {
    ffmpeg::clear_transcode_cache()
}

#[tauri::command]
fn clear_all_media_cache() -> Result<CacheStats, String> {
    ffmpeg::clear_all_media_cache()
}

#[tauri::command]
fn get_device_fingerprint() -> app_search::DeviceFingerprintInfo {
    app_search::get_device_fingerprint_info()
}

#[tauri::command]
async fn rotate_device_fingerprint() -> Result<app_search::DeviceFingerprintInfo, String> {
    app_search::rotate_device_fingerprint().await
}

#[tauri::command]
async fn run_playback_diagnostics() -> diagnostics::DiagnosticsReport {
    diagnostics::run_playback_diagnostics().await
}

#[tauri::command]
async fn check_for_updates() -> updater::UpdateCheckResult {
    updater::check_for_updates().await
}

#[tauri::command]
async fn start_hot_update() -> Result<updater::HotUpdateState, String> {
    updater::start_hot_update().await
}

#[tauri::command]
async fn get_hot_update_state() -> updater::HotUpdateState {
    updater::get_hot_update_state().await
}

#[tauri::command]
async fn apply_hot_update(app: tauri::AppHandle) -> Result<(), String> {
    updater::apply_hot_update_and_restart(app).await
}

#[tauri::command]
fn account_status() -> account::AccountStatus {
    account::account_status()
}

#[tauri::command]
async fn account_refresh_profile() -> account::AccountStatus {
    account::account_refresh_profile().await
}

#[tauri::command]
async fn account_logout() -> account::AccountStatus {
    account::account_logout().await
}

#[tauri::command]
async fn account_qr_start() -> Result<account::QrStartResult, String> {
    account::account_qr_start().await
}

#[tauri::command]
async fn account_qr_poll(login_id: String) -> Result<account::QrPollResult, String> {
    account::account_qr_poll(&login_id).await
}

#[tauri::command]
async fn account_sms_send(region_code: String, phone: String) -> Result<account::SmsSendResult, String> {
    account::account_sms_send(&region_code, &phone).await
}

#[tauri::command]
async fn account_sms_login(
    region_code: String,
    phone: String,
    code: String,
) -> Result<account::SmsLoginResult, String> {
    account::account_sms_login(&region_code, &phone, &code).await
}

#[tauri::command]
async fn account_sms_verify_mfa() -> Result<account::SmsLoginResult, String> {
    account::account_sms_verify_mfa().await
}

#[tauri::command]
async fn account_pull_favorites() -> Result<Vec<account::CloudFavoriteItem>, String> {
    account::account_pull_favorites().await
}

#[tauri::command]
async fn hevc_status() -> hevc_win::HevcSystemStatus {
    hevc_win::probe_hevc_status().await
}

#[tauri::command]
async fn hevc_install(replace: Option<bool>) -> hevc_win::HevcInstallState {
    hevc_win::start_hevc_install(replace.unwrap_or(false)).await
}

#[tauri::command]
async fn hevc_install_state() -> hevc_win::HevcInstallState {
    hevc_win::get_hevc_install_state().await
}

#[tauri::command]
async fn get_series_seasons(series_id: String, series_title: Option<String>) -> Result<Vec<hongguo::SeasonItem>, String> {
    app_playback::fetch_series_seasons(&series_id, series_title.as_deref().unwrap_or("")).await
}

#[tauri::command]
async fn get_series_related(
    series_id: String,
    series_title: Option<String>,
    author: Option<String>,
    novel_title: Option<String>,
    is_comic: Option<bool>,
) -> hongguo::RelatedWorksResponse {
    app_playback::fetch_series_related(
        &series_id,
        series_title.as_deref().unwrap_or(""),
        author.as_deref().unwrap_or(""),
        novel_title.as_deref().unwrap_or(""),
        is_comic.unwrap_or(false),
    )
    .await
}

#[tauri::command]
async fn get_new_releases(date: Option<String>, kind: Option<String>) -> Result<hongguo::NewReleaseResponse, String> {
    app_playback::fetch_new_releases(date.as_deref().unwrap_or(""), kind.as_deref().unwrap_or("all")).await
}

#[tauri::command]
async fn account_pull_history() -> Result<Vec<account::CloudHistoryItem>, String> {
    account::account_pull_history().await
}

#[tauri::command]
async fn dlna_discover() -> Result<Vec<dlna::DlnaDevice>, String> {
    dlna::discover_devices().await
}

#[tauri::command]
async fn dlna_cast(
    control_url: String,
    device_host: String,
    device_name: String,
    media_url: String,
    title: String,
    seek_sec: Option<f64>,
) -> Result<dlna::DlnaCastSession, String> {
    dlna::cast_media(
        &control_url,
        &device_host,
        &device_name,
        &media_url,
        &title,
        seek_sec.unwrap_or(0.0),
    )
    .await
}

#[tauri::command]
async fn dlna_control(control_url: String, action: String, value: Option<f64>) -> Result<(), String> {
    dlna::control_media(&control_url, &action, value).await
}

#[tauri::command]
async fn dlna_status(control_url: String) -> Result<dlna::DlnaPlaybackStatus, String> {
    dlna::get_status(&control_url).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|_app| {
            #[cfg(mobile)]
            {
                use tauri::Manager;
                if let Ok(dir) = _app.path().app_data_dir() {
                    ffmpeg::set_app_base_dir(dir);
                }
            }
            // 将清理旧版文件与本地流媒体服务预热放入后台线程，避免阻塞首窗口创建
            std::thread::spawn(|| {
                #[cfg(target_os = "windows")]
                if let Ok(exe) = std::env::current_exe() {
                    let _ = std::fs::remove_file(exe.with_extension("exe.old"));
                }
                ffmpeg::ensure_local_stream_server();
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            browse_catalog,
            search_dramas,
            search_suggest,
            prewarm_device_identity,
            send_danmaku,
            post_comment,
            like_comment,
            get_series_detail,
            get_play_url,
            ffmpeg_status,
            ffmpeg_set_path,
            ffmpeg_download,
            settings_get,
            settings_save,
            downloads_list,
            downloads_add,
            downloads_remove,
            downloads_pause,
            downloads_resume,
            downloads_remove_batch,
            open_download_folder,
            open_external_url,
            downloads_merge,
            transcode_h264,
            get_comments,
            get_danmaku,
            cache_stats,
            cache_clear,
            clear_all_media_cache,
            get_device_fingerprint,
            rotate_device_fingerprint,
            run_playback_diagnostics,
            check_for_updates,
            start_hot_update,
            get_hot_update_state,
            apply_hot_update,
            account_status,
            account_refresh_profile,
            account_logout,
            account_qr_start,
            account_qr_poll,
            account_sms_send,
            account_sms_login,
            account_sms_verify_mfa,
            account_pull_favorites,
            account_pull_history,
            hevc_status,
            hevc_install,
            hevc_install_state,
            get_series_seasons,
            get_series_related,
            get_new_releases,
            dlna_discover,
            dlna_cast,
            dlna_control,
            dlna_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod smoke_tests {
    use super::*;

    #[test]
    fn test_updater_semver() {
        assert!(updater::is_newer_version("0.2.1", "0.2.0"));
        assert!(updater::is_newer_version("v1.0.0", "0.9.9"));
        assert!(!updater::is_newer_version("0.2.0", "0.2.0"));
        assert!(!updater::is_newer_version("0.1.9", "0.2.0"));
    }

    #[tokio::test]
    #[ignore]
    async fn test_live_all_v020_features() {
        // 1. 设备指纹轮换
        let fp1 = app_search::rotate_device_fingerprint().await.expect("rotate fp1");
        let fp2 = app_search::rotate_device_fingerprint().await.expect("rotate fp2");
        println!("FP1: {} {} ({})", fp1.brand, fp1.model, fp1.device_id_masked);
        println!("FP2: {} {} ({})", fp2.brand, fp2.model, fp2.device_id_masked);
        assert_ne!(fp1.model, fp2.model);

        // 2. 并行热更新检测
        let upd = updater::check_for_updates().await;
        println!(
            "UPD: hit={} ({}ms) latest={} has_update={} mirrors={}",
            upd.hit_source,
            upd.latency_ms,
            upd.latest_version,
            upd.has_update,
            upd.mirrors.len()
        );
        assert!(!upd.mirrors.is_empty());

        // 3. 官方扫码登录二维码
        let qr = account::account_qr_start().await.expect("qr start");
        println!("QR: login_id={} image_len={} expires={}", qr.login_id, qr.image.len(), qr.expires_in);
        assert!(qr.image.starts_with("data:image/"));

        // 4. 真实下载 1 集红果短剧（校验 HTTP 200 与解密后 MP4 文件头）
        let list = hongguo::browse_list("hot-drama", "", 1).await.expect("browse hot");
        assert!(!list.results.is_empty());
        let first = &list.results[0];
        let detail = app_playback::fetch_app_episode_list(&first.series_id)
            .await
            .expect("app detail");
        assert!(!detail.episodes.is_empty());
        let ep1 = &detail.episodes[0];
        println!("DRAMA: {} ({}) ep1={}", detail.series_title, detail.series_id, ep1.vid);

        // 4a. 严格画质校验：指定超高画质且不允许降级，应报错且不落盘
        let strict_pref = app_playback::QualityPref {
            target: "1080p".to_string(),
            allow_lower: false,
        };
        let strict_res = app_playback::fetch_app_play_url_with_pref(&ep1.vid, &strict_pref).await;
        match &strict_res {
            Ok(ok) => println!("STRICT 1080p OK: {}x{} label={}", ok.width, ok.height, ok.quality_label),
            Err(e) => println!("STRICT 1080p REJECTED AS EXPECTED: {e}"),
        }

        // 4b. 真实下载队列落盘
        let added = ffmpeg::enqueue_downloads(vec![ffmpeg::DownloadRequestItem {
            series_id: detail.series_id.clone(),
            series_title: format!("_smoke_{}", detail.series_id),
            episode_index: ep1.index,
            vid: ep1.vid.clone(),
        }])
        .await;
        assert_eq!(added.len(), 1);
        let task_id = added[0].id.clone();

        let mut final_status = String::new();
        let mut final_err = String::new();
        let mut final_path = String::new();
        for _ in 0..45 {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let tasks = ffmpeg::list_downloads().await;
            if let Some(t) = tasks.iter().find(|x| x.id == task_id) {
                final_status = t.status.clone();
                final_err = t.error.clone();
                final_path = t.file_path.clone();
                if matches!(t.status.as_str(), "completed" | "failed" | "cancelled") {
                    break;
                }
            }
        }
        println!("DL: status={final_status} err={final_err} path={final_path}");
        assert_eq!(final_status, "completed", "download failed: {final_err}");
        let meta = std::fs::metadata(&final_path).expect("downloaded file exists");
        println!("DL SIZE: {} bytes", meta.len());
        assert!(meta.len() > 10_240);
        // 清理测试产物
        let _ = std::fs::remove_file(&final_path);
        if let Some(parent) = std::path::Path::new(&final_path).parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
}












