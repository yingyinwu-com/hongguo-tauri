import pkg from '../../package.json';

export const APP_VERSION = pkg?.version || '0.0.0';

// 自动判断运行环境：Tauri 桌面壳内走原生命令，浏览器预览走本地开发代理。
const isTauri = () => typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);

async function tauriInvoke(cmd, args, timeoutMs = 0) {
  const { invoke } = await import('@tauri-apps/api/core');
  if (!timeoutMs || timeoutMs <= 0) return invoke(cmd, args);
  let timer;
  try {
    return await Promise.race([
      invoke(cmd, args),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('请求超时，请检查网络或重试')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function devFetch(path, params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  });
  const res = await fetch(`/__hg_api/${path}?${qs.toString()}`);
  const data = await res.json();
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `请求失败 (${res.status})`);
  }
  return data;
}

async function devPost(path, body = {}) {
  const res = await fetch(`/__hg_api/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || `请求失败 (${res.status})`);
  }
  return data;
}

export const SOURCES = [
  { id: 'hongguo', label: '红果短剧' },
  { id: 'xifan', label: '西饭短剧' },
  { id: 'hema', label: '河马短剧' },
];

export const SOURCE_NAME_MAP = {
  hongguo: '红果',
  xifan: '西饭',
  hema: '河马',
};

export function inferDramaSource(drama) {
  if (drama?.source) return drama.source;
  const sid = String(drama?.series_id || '');
  if (sid.startsWith('xifan:')) return 'xifan';
  if (sid.startsWith('hema:')) return 'hema';
  return 'hongguo';
}

export const runtimeMode = () => (isTauri() ? 'desktop' : 'preview');

export function browseCatalog({ category = 'hot-drama', genre = '', page = 1, source = 'hongguo' } = {}) {
  if (isTauri()) {
    return tauriInvoke('browse_catalog', { category, genre: genre || null, page, source }, 15000);
  }
  return devFetch('browse', { category, genre, page, source });
}

export function searchDramas(keyword, page = 1, cursor = null, source = 'hongguo') {
  if (isTauri()) {
    return tauriInvoke('search_dramas', { keyword, page, cursor, source }, 15000);
  }
  return devFetch('search', {
    keyword,
    page,
    source,
    search_id: cursor?.search_id || '',
    passback: cursor?.passback || '',
    next_offset: cursor?.next_offset ?? '',
  });
}

export function searchSuggest(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return Promise.resolve({ success: true, items: [] });
  if (isTauri()) return tauriInvoke('search_suggest', { keyword: kw }, 6000);
  return Promise.resolve({ success: true, items: [] });
}

export function prewarmDeviceIdentity() {
  if (isTauri()) return tauriInvoke('prewarm_device_identity', {}, 8000).catch(() => false);
  return Promise.resolve(false);
}

export function sendDanmaku({ seriesId, vid, timeSec = 0, text, color = '#FFFFFF' }) {
  if (isTauri()) {
    return tauriInvoke(
      'send_danmaku',
      { seriesId, vid, timeSec: Number(timeSec) || 0, text, color },
      12000
    );
  }
  return Promise.reject(new Error('发送弹幕请在客户端中使用'));
}

export function postComment({ seriesId, vid, text, replyToCommentId = '', replyToReplyId = '' }) {
  if (isTauri()) {
    return tauriInvoke(
      'post_comment',
      {
        seriesId,
        vid,
        text,
        replyToCommentId: replyToCommentId || null,
        replyToReplyId: replyToReplyId || null,
      },
      12000
    );
  }
  return Promise.reject(new Error('发表评论请在客户端中使用'));
}

export function likeComment({ commentId, like = true }) {
  if (isTauri()) {
    return tauriInvoke('like_comment', { commentId, like: Boolean(like) }, 10000);
  }
  return Promise.reject(new Error('点赞评论请在客户端中使用'));
}

/** 多源并发搜索：单源失败不影响其他源结果返回 */
export async function searchAllSources(keyword) {
  const jobs = SOURCES.map(async (src) => {
    try {
      const res = await searchDramas(keyword, 1, null, src.id);
      const items = (res.results || []).map((item) => ({ ...item, source: item.source || src.id }));
      return { source: src.id, label: src.label, ok: true, results: items, error: '', hasMore: Boolean(res.has_more), cursor: res.cursor || null };
    } catch (err) {
      return { source: src.id, label: src.label, ok: false, results: [], error: String(err?.message || err), hasMore: false, cursor: null };
    }
  });
  const settled = await Promise.all(jobs);
  const seen = new Set();
  const merged = [];
  for (const s of settled) {
    for (const item of s.results) {
      if (!seen.has(item.series_id)) {
        seen.add(item.series_id);
        merged.push(item);
      }
    }
  }
  return {
    success: true,
    results: merged,
    sourceStatus: settled.map(({ results, ...rest }) => ({ ...rest, count: results.length })),
  };
}

export function getSeriesDetail(seriesId) {
  if (isTauri()) return tauriInvoke('get_series_detail', { seriesId }, 15000);
  return devFetch('detail', { series_id: seriesId });
}

export function getPlayUrl(seriesId, vid, quality = 'auto') {
  const q = quality && quality !== 'auto' ? quality : 'auto';
  if (isTauri()) return tauriInvoke('get_play_url', { seriesId, vid, quality: q }, 15000);
  return devFetch('play', { series_id: seriesId, vid, quality: q });
}

export function getComments(seriesId, vid = '') {
  if (isTauri()) return tauriInvoke('get_comments', { seriesId, vid: vid || null });
  return devFetch('comments', { series_id: seriesId, vid });
}

export function getDanmaku(seriesId, vid = '') {
  if (isTauri()) return tauriInvoke('get_danmaku', { seriesId, vid: vid || null });
  return devFetch('danmaku', { series_id: seriesId, vid });
}

export function getFfmpegStatus() {
  if (isTauri()) return tauriInvoke('ffmpeg_status');
  return devFetch('ffmpeg/status');
}

export function setCustomFfmpegPath(ffmpegPath) {
  if (isTauri()) return tauriInvoke('ffmpeg_set_path', { path: ffmpegPath });
  return devPost('ffmpeg/set-path', { path: ffmpegPath });
}

export function downloadFfmpeg() {
  if (isTauri()) return tauriInvoke('ffmpeg_download');
  return devPost('ffmpeg/download');
}

export function getAppSettings() {
  if (isTauri()) return tauriInvoke('settings_get');
  return devFetch('settings/get');
}

export function saveAppSettings(patch) {
  if (isTauri()) return tauriInvoke('settings_save', { patch });
  return devPost('settings/save', patch);
}

export async function listDownloads() {
  if (isTauri()) {
    const tasks = await tauriInvoke('downloads_list');
    return { success: true, tasks: Array.isArray(tasks) ? tasks : [] };
  }
  return devFetch('downloads/list');
}

export function addDownloads(items) {
  if (isTauri()) return tauriInvoke('downloads_add', { items });
  return devPost('downloads/add', { items });
}

export function removeDownload(id) {
  if (isTauri()) return tauriInvoke('downloads_remove', { id });
  return devPost('downloads/remove', { id });
}

export function pauseDownloads(ids) {
  if (isTauri()) return tauriInvoke('downloads_pause', { ids });
  return Promise.resolve([]);
}

export function resumeDownloads(ids) {
  if (isTauri()) return tauriInvoke('downloads_resume', { ids });
  return Promise.resolve([]);
}

export function removeDownloadsBatch(ids, deleteFiles = false) {
  if (isTauri()) return tauriInvoke('downloads_remove_batch', { ids, deleteFiles });
  return Promise.resolve(0);
}

export function openDownloadFolder(path = '') {
  if (isTauri()) return tauriInvoke('open_download_folder', { path: path || null });
  return Promise.reject(new Error('打开本地文件夹仅在桌面客户端可用'));
}

export function openExternalUrl(url) {
  if (isTauri()) return tauriInvoke('open_external_url', { url });
  window.open(url, '_blank', 'noopener,noreferrer');
  return Promise.resolve();
}

export function mergeSeries(seriesId) {
  if (isTauri()) return tauriInvoke('downloads_merge', { seriesId });
  return devPost('downloads/merge', { series_id: seriesId });
}

export function transcodeEpisodeH264(seriesId, vid) {
  if (isTauri()) return tauriInvoke('transcode_h264', { seriesId, vid });
  return devPost('transcode', { series_id: seriesId, vid });
}

export function getCacheStats() {
  if (isTauri()) return tauriInvoke('cache_stats');
  return devFetch('cache/stats');
}

export function clearTranscodeCache() {
  if (isTauri()) return tauriInvoke('cache_clear');
  return devPost('cache/clear');
}

export function clearAllMediaCache() {
  if (isTauri()) return tauriInvoke('clear_all_media_cache');
  return devPost('cache/clear');
}

export function getDeviceFingerprint() {
  if (isTauri()) return tauriInvoke('get_device_fingerprint');
  return Promise.resolve({
    brand: '预览模式',
    model: 'Browser',
    os_version: 'Web',
    device_id_masked: '未连接桌面端',
    registered: false,
    profile_index: 1,
    profile_total: 6,
  });
}

export function rotateDeviceFingerprint() {
  if (isTauri()) return tauriInvoke('rotate_device_fingerprint');
  return Promise.reject(new Error('切换设备指纹请在桌面客户端使用'));
}

export function runPlaybackDiagnostics() {
  if (isTauri()) return tauriInvoke('run_playback_diagnostics');
  return Promise.resolve({
    checked_at: Date.now(),
    overall: 'warn',
    summary: '当前为网页预览模式，完整诊断请在桌面客户端运行',
    advice: ['请在桌面客户端打开「播放诊断」以检测本机流媒体与多节点连通性。'],
    fingerprint: {
      brand: '预览模式',
      model: 'Browser',
      os_version: 'Web',
      device_id_masked: '未连接桌面端',
      registered: false,
      profile_index: 1,
      profile_total: 6,
    },
    proxy_detected: false,
    proxy_summary: '预览模式下跳过本机代理检测',
    cache_files: 0,
    cache_bytes: 0,
    items: [],
  });
}

export function checkForUpdates() {
  if (isTauri()) return tauriInvoke('check_for_updates');
  return Promise.resolve({
    current_version: APP_VERSION,
    latest_version: APP_VERSION,
    has_update: false,
    release_notes: '',
    published_at: '',
    hit_source: '',
    latency_ms: 0,
    release_url: 'https://github.com/yingyinwu-com/hongguo-tauri/releases/latest',
    download_urls: [],
    sha256: '',
    can_hot_update: false,
    mirrors: [],
  });
}

export function startHotUpdate() {
  if (isTauri()) return tauriInvoke('start_hot_update');
  return Promise.reject(new Error('热更新仅支持桌面客户端'));
}

export function getHotUpdateState() {
  if (isTauri()) return tauriInvoke('get_hot_update_state');
  return Promise.resolve({ status: 'idle', percent: 0, received_bytes: 0, total_bytes: 0, message: '', error: '' });
}

export function applyHotUpdate() {
  if (isTauri()) return tauriInvoke('apply_hot_update');
  return Promise.reject(new Error('热更新仅支持桌面客户端'));
}

export function getAccountStatus() {
  if (isTauri()) return tauriInvoke('account_status');
  return Promise.resolve({ signed_in: false, account: null, auth_source: '' });
}

export function refreshAccountProfile() {
  if (isTauri()) return tauriInvoke('account_refresh_profile');
  return Promise.resolve({ signed_in: false, account: null, auth_source: '' });
}

export function logoutAccount() {
  if (isTauri()) return tauriInvoke('account_logout');
  return Promise.resolve({ signed_in: false, account: null, auth_source: '' });
}

export function startQrLogin() {
  if (isTauri()) return tauriInvoke('account_qr_start');
  return Promise.reject(new Error('账号登录请在桌面客户端使用'));
}

export function pollQrLogin(loginId) {
  if (isTauri()) return tauriInvoke('account_qr_poll', { loginId });
  return Promise.reject(new Error('账号登录请在桌面客户端使用'));
}

export function sendSmsCode(regionCode, phone) {
  if (isTauri()) return tauriInvoke('account_sms_send', { regionCode, phone });
  return Promise.reject(new Error('账号登录请在桌面客户端使用'));
}

export function loginWithSms(regionCode, phone, code) {
  if (isTauri()) return tauriInvoke('account_sms_login', { regionCode, phone, code });
  return Promise.reject(new Error('账号登录请在桌面客户端使用'));
}

export function verifySmsMfa() {
  if (isTauri()) return tauriInvoke('account_sms_verify_mfa');
  return Promise.reject(new Error('账号登录请在桌面客户端使用'));
}

export function pullCloudFavorites() {
  if (isTauri()) return tauriInvoke('account_pull_favorites');
  return Promise.reject(new Error('从账号拉取请在桌面客户端使用'));
}

export function pullCloudHistory() {
  if (isTauri()) return tauriInvoke('account_pull_history');
  return Promise.reject(new Error('从账号拉取请在桌面客户端使用'));
}

export function getHevcStatus() {
  if (isTauri()) return tauriInvoke('hevc_status');
  return Promise.resolve({
    supported_os: false,
    free_installed: false,
    paid_installed: false,
    hardware_decode: false,
    gpu_info: '',
    os_info: 'Web',
    status_label: '网页预览模式跳过系统解码器检测',
    store_url: 'https://apps.microsoft.com/detail/9n4wgh0z6vhq',
  });
}

export function installHevcExtension(replace = false) {
  if (isTauri()) return tauriInvoke('hevc_install', { replace });
  return Promise.reject(new Error('一键安装微软免费 HEVC 扩展仅支持 Windows 桌面端'));
}

export function getHevcInstallState() {
  if (isTauri()) return tauriInvoke('hevc_install_state');
  return Promise.resolve({ installing: false, progress: 0, status: '', error: '', done: false });
}

export function getSeriesSeasons(seriesId, seriesTitle = '') {
  if (isTauri()) return tauriInvoke('get_series_seasons', { seriesId, seriesTitle: seriesTitle || null });
  return Promise.resolve([]);
}

export function getSeriesRelated({ seriesId, seriesTitle = '', author = '', novelTitle = '', isComic = false } = {}) {
  if (isTauri()) {
    return tauriInvoke('get_series_related', {
      seriesId,
      seriesTitle: seriesTitle || null,
      author: author || null,
      novelTitle: novelTitle || null,
      isComic: Boolean(isComic),
    });
  }
  return Promise.resolve({
    success: true,
    novel_title: '',
    novel_book_id: '',
    seasons: [],
    adaptations: [],
    author_works: [],
    recommends: [],
  });
}

export function getNewReleases({ date = '', kind = 'all' } = {}) {
  if (isTauri()) return tauriInvoke('get_new_releases', { date: date || null, kind });
  return Promise.resolve({
    success: true,
    date: date || '',
    kind,
    dates: [],
    items: [],
  });
}

export function dlnaDiscover() {
  if (isTauri()) return tauriInvoke('dlna_discover', {}, 8000);
  return Promise.reject(new Error('DLNA 投屏仅支持桌面端与移动客户端'));
}

export function dlnaCast({ controlUrl, deviceHost, deviceName, mediaUrl, title, seekSec = 0 }) {
  if (isTauri()) {
    return tauriInvoke(
      'dlna_cast',
      { controlUrl, deviceHost, deviceName, mediaUrl, title, seekSec: Number(seekSec) || 0 },
      12000
    );
  }
  return Promise.reject(new Error('DLNA 投屏仅支持桌面端与移动客户端'));
}

export function dlnaControl({ controlUrl, action, value = null }) {
  if (isTauri()) {
    return tauriInvoke(
      'dlna_control',
      { controlUrl, action, value: value === null || value === undefined ? null : Number(value) },
      8000
    );
  }
  return Promise.reject(new Error('DLNA 投屏仅支持桌面端与移动客户端'));
}

export function dlnaStatus(controlUrl) {
  if (isTauri()) return tauriInvoke('dlna_status', { controlUrl }, 5000);
  return Promise.resolve({ transport_state: 'UNKNOWN', position_sec: 0, duration_sec: 0 });
}
