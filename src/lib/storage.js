const HISTORY_KEY = 'hg_tauri_history_v1';
const FAVORITES_KEY = 'hg_tauri_favorites_v1';
const SEARCH_HISTORY_KEY = 'hg_tauri_search_history_v1';
const PREFS_KEY = 'hg_tauri_prefs_v1';
const FIT_MODE_KEY = 'hg_tauri_fit_modes_v1';

export const DEFAULT_PREFS = {
  theme: 'dark', // 'dark' | 'light' | 'ink' | 'system'
  danmakuEnabled: true,
  danmakuOpacity: 0.85,
  danmakuFontSize: 16,
  danmakuBlockedWords: [],
  sidebarCollapsed: false,
  sidebarVisible: {
    browse: true,
    recommend: true,
    immersive: true,
    search: true,
    downloads: true,
    history: true,
    favorites: true,
    diagnostics: true,
    settings: true,
  },
};

function readJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function getPrefs() {
  const saved = readJson(PREFS_KEY, {});
  return {
    ...DEFAULT_PREFS,
    ...saved,
    sidebarVisible: {
      ...DEFAULT_PREFS.sidebarVisible,
      ...(saved?.sidebarVisible || {}),
    },
    danmakuBlockedWords: Array.isArray(saved?.danmakuBlockedWords) ? saved.danmakuBlockedWords : [],
  };
}

export function savePrefs(patch) {
  const current = getPrefs();
  const next = {
    ...current,
    ...patch,
    sidebarVisible: {
      ...current.sidebarVisible,
      ...(patch?.sidebarVisible || {}),
    },
  };
  writeJson(PREFS_KEY, next);
  return next;
}

export function getSeriesFitMode(seriesId) {
  const map = readJson(FIT_MODE_KEY, {});
  return map[seriesId] === 'cover' ? 'cover' : 'contain';
}

export function saveSeriesFitMode(seriesId, mode) {
  const map = readJson(FIT_MODE_KEY, {});
  map[seriesId] = mode === 'cover' ? 'cover' : 'contain';
  writeJson(FIT_MODE_KEY, map);
  return map[seriesId];
}

function isValidSeriesId(id) {
  const s = String(id ?? '').trim();
  if (!s) return false;
  // 过滤全 0 异常剧集 ID（如 "0" 或 "0000000000000000000"）
  if (/^0+$/.test(s)) return false;
  return true;
}

export function getWatchHistory() {
  const list = readJson(HISTORY_KEY, []);
  return Array.isArray(list) ? list.filter((item) => isValidSeriesId(item?.series_id)) : [];
}

export function saveWatchProgress(entry) {
  if (!isValidSeriesId(entry?.series_id)) return getWatchHistory();
  const list = getWatchHistory().filter((item) => item.series_id !== entry.series_id);
  const next = [{ ...entry, updated_at: Date.now() }, ...list].slice(0, 80);
  writeJson(HISTORY_KEY, next);
  return next;
}

export function removeWatchHistory(seriesId) {
  const next = getWatchHistory().filter((item) => item.series_id !== seriesId);
  writeJson(HISTORY_KEY, next);
  return next;
}

export function clearWatchHistory() {
  writeJson(HISTORY_KEY, []);
  return [];
}

export function getFavorites() {
  const list = readJson(FAVORITES_KEY, []);
  return Array.isArray(list) ? list.filter((item) => isValidSeriesId(item?.series_id)) : [];
}

export function toggleFavorite(drama) {
  const list = getFavorites();
  if (!isValidSeriesId(drama?.series_id)) return { list, favorited: false };
  const exists = list.some((item) => item.series_id === drama.series_id);
  const next = exists
    ? list.filter((item) => item.series_id !== drama.series_id)
    : [{ ...drama, saved_at: Date.now(), last_known_count: Number(drama.episode_count) || 0, new_episodes: 0, sequel_hint: '' }, ...list].slice(0, 120);
  writeJson(FAVORITES_KEY, next);
  return { list: next, favorited: !exists };
}

export function updateFavoritesList(next) {
  const cleaned = Array.isArray(next) ? next.filter((item) => isValidSeriesId(item?.series_id)) : [];
  writeJson(FAVORITES_KEY, cleaned);
  return cleaned;
}

export function markFavoriteSeen(seriesId, episodeCount) {
  const list = getFavorites();
  const next = list.map((item) =>
    item.series_id === seriesId
      ? {
          ...item,
          episode_count: Math.max(Number(item.episode_count) || 0, Number(episodeCount) || 0),
          last_known_count: Math.max(Number(item.last_known_count) || 0, Number(episodeCount) || 0),
          new_episodes: 0,
        }
      : item
  );
  writeJson(FAVORITES_KEY, next);
  return next;
}

export function getSearchHistory() {
  return readJson(SEARCH_HISTORY_KEY, []);
}

export function pushSearchHistory(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return getSearchHistory();
  const next = [kw, ...getSearchHistory().filter((x) => x !== kw)].slice(0, 12);
  writeJson(SEARCH_HISTORY_KEY, next);
  return next;
}

export function clearSearchHistory() {
  writeJson(SEARCH_HISTORY_KEY, []);
  return [];
}

export function mergeCloudFavorites(cloudItems = []) {
  const local = getFavorites();
  const byId = new Map(local.map((item) => [String(item.series_id), { ...item }]));
  let added = 0;
  for (const row of cloudItems) {
    const sid = String(row?.series_id || '').trim();
    if (!sid) continue;
    const prev = byId.get(sid);
    if (!prev) {
      added += 1;
      byId.set(sid, {
        series_id: sid,
        series_title: row.series_title || `剧集 ${sid}`,
        cover: row.cover || '',
        episode_count: Number(row.episode_count) || 0,
        last_known_count: Number(row.episode_count) || 0,
        new_episodes: 0,
        sequel_hint: '',
        source: row.source || 'hongguo',
        saved_at: Number(row.collected_at) || Date.now(),
        from_cloud: true,
      });
    } else {
      const nextCount = Math.max(Number(prev.episode_count) || 0, Number(row.episode_count) || 0);
      byId.set(sid, {
        ...prev,
        series_title: prev.series_title || row.series_title || `剧集 ${sid}`,
        cover: prev.cover || row.cover || '',
        episode_count: nextCount,
        from_cloud: true,
      });
    }
  }
  const next = [...byId.values()]
    .sort((a, b) => (Number(b.saved_at) || 0) - (Number(a.saved_at) || 0))
    .slice(0, 200);
  writeJson(FAVORITES_KEY, next);
  return { list: next, added };
}

export function mergeCloudHistory(cloudItems = []) {
  const local = getWatchHistory();
  const byId = new Map(local.map((item) => [String(item.series_id), { ...item }]));
  let added = 0;
  let updated = 0;
  for (const row of cloudItems) {
    const sid = String(row?.series_id || '').trim();
    if (!sid) continue;
    const rowTime = Number(row.updated_at) || Date.now();
    const prev = byId.get(sid);
    if (!prev) {
      added += 1;
      byId.set(sid, {
        series_id: sid,
        series_title: row.series_title || `剧集 ${sid}`,
        cover: row.cover || '',
        episode_count: Number(row.episode_count) || 0,
        episode_index: Number(row.episode_index) || 1,
        vid: String(row.vid || ''),
        position: Number(row.position) || 0,
        updated_at: rowTime,
        source: row.source || 'hongguo',
        from_cloud: true,
      });
    } else if (rowTime > (Number(prev.updated_at) || 0)) {
      updated += 1;
      byId.set(sid, {
        ...prev,
        series_title: row.series_title || prev.series_title,
        cover: row.cover || prev.cover || '',
        episode_count: Math.max(Number(prev.episode_count) || 0, Number(row.episode_count) || 0),
        episode_index: Number(row.episode_index) || prev.episode_index || 1,
        vid: String(row.vid || prev.vid || ''),
        position: Number(row.position) || 0,
        updated_at: rowTime,
        from_cloud: true,
      });
    }
  }
  const next = [...byId.values()]
    .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0))
    .slice(0, 120);
  writeJson(HISTORY_KEY, next);
  return { list: next, added, updated };
}
