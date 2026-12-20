#![recursion_limit = "256"]

mod app_playback;
mod app_search;
mod community;
mod ffmpeg;
mod hongguo;
mod mp4_decrypt;
mod multi_source;

use app_search::SearchCursor;
use ffmpeg::{
    AppSettings, CacheStats, DownloadRequestItem, DownloadTask, FfmpegDownloadState, FfmpegStatus,
    MergeResponse, TranscodeResponse,
};
use hongguo::{BrowseResponse, PlayUrlResponse, SearchResponse, SeriesDetailResponse};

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
async fn get_series_detail(series_id: String) -> Result<SeriesDetailResponse, String> {
    if series_id.starts_with("xifan:") {
        return multi_source::get_xifan_detail(&series_id).await;
    }
    if series_id.starts_with("hema:") {
        return multi_source::get_hema_detail(&series_id).await;
    }
    match app_playback::fetch_app_episode_list(&series_id).await {
        Ok(detail) => Ok(detail),
        Err(_) => hongguo::fetch_series_detail(&series_id).await,
    }
}

#[tauri::command]
async fn get_play_url(series_id: String, vid: String) -> Result<PlayUrlResponse, String> {
    let raw = if vid.starts_with("xifan:") || series_id.starts_with("xifan:") {
        multi_source::get_xifan_play_url(&vid).await?
    } else if vid.starts_with("hema:") || series_id.starts_with("hema:") {
        multi_source::get_hema_play_url(&vid).await?
    } else {
        match hongguo::fetch_play_url(&series_id, &vid).await {
            Ok(res) => res,
            Err(_) => app_playback::fetch_app_play_url(&vid).await?,
        }
    };
    app_playback::prepare_playable_response(raw).await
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ffmpeg::ensure_local_stream_server();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            browse_catalog,
            search_dramas,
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
            downloads_merge,
            transcode_h264,
            get_comments,
            get_danmaku,
            cache_stats,
            cache_clear,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}












