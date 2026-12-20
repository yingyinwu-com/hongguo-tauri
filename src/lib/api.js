// 自动判断运行环境：Tauri 桌面壳内走原生命令，浏览器预览走本地开发代理。
const isTauri = () => typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);

async function tauriInvoke(cmd, args) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(cmd, args);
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
    return tauriInvoke('browse_catalog', { category, genre: genre || null, page, source });
  }
  return devFetch('browse', { category, genre, page, source });
}

export function searchDramas(keyword, page = 1, cursor = null, source = 'hongguo') {
  if (isTauri()) {
    return tauriInvoke('search_dramas', { keyword, page, cursor, source });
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
  if (isTauri()) return tauriInvoke('get_series_detail', { seriesId });
  return devFetch('detail', { series_id: seriesId });
}

export function getPlayUrl(seriesId, vid) {
  if (isTauri()) return tauriInvoke('get_play_url', { seriesId, vid });
  return devFetch('play', { series_id: seriesId, vid });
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
