const HISTORY_KEY = 'hg_tauri_history_v1';
const HISTORY_HIDDEN_KEY = 'hg_tauri_history_hidden_v1';
const FAVORITES_KEY = 'hg_tauri_favorites_v1';
const RESERVATIONS_KEY = 'hg_tauri_reservations_v1';
const SEARCH_HISTORY_KEY = 'hg_tauri_search_history_v1';
const PREFS_KEY = 'hg_tauri_prefs_v1';
const FIT_MODE_KEY = 'hg_tauri_fit_modes_v1';
const MAX_BACKUP_BYTES = 4 * 1024 * 1024;

export const DEFAULT_PREFS = {
  theme: 'system', // 'dark' | 'light' | 'ink' | 'system'
  playbackSpeed: 1,
  volume: 1,
  videoQuality: 'auto', // 'auto' | '1080p' | '720p' | '540p' | '480p' | '360p'
  videoEnhanceMode: 'off', // 'off' | 'cas' | 'anime4k' | 'css-sharp' | 'css-vivid'
  videoEnhanceStrength: 0.6, // 0.2 ~ 1.0
  immersiveEnhanceEnabled: false,
  hidePauseCenterIcon: false,
  danmakuEnabled: true,
  danmakuOpacity: 0.85,
  danmakuFontSize: 16,
  danmakuBlockedWords: [],
  defaultSearchSource: 'all',
  tvLargeScale: false,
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

export function parseSeasonInfo(title) {
  const t = String(title || '').trim();
  const cnMap = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
    十一: 11,
    十二: 12,
    十三: 13,
    十四: 14,
    十五: 15,
    十六: 16,
    十七: 17,
    十八: 18,
    十九: 19,
    二十: 20,
  };
  const parseNum = (raw) => {
    if (!raw) return 0;
    return cnMap[raw] || Number(raw) || 0;
  };
  const cleanBase = (s) =>
    String(s || '')
      .replace(/[《》\s，,：:\-·—]+$/g, '')
      .trim();

  // 1. 显式季/部/期/篇/season/sN
  const explicitMatch = t.match(
    /^(.*?)\s*[（(【]?(?:第\s*(二十|十[一二三四五六七八九]|[一二两三四五六七八九十]|\d+)\s*[季部期篇]|season\s*(\d+)|\bs(\d+)\b)[）)】]?\s*$/i
  );
  if (explicitMatch) {
    const season = parseNum(explicitMatch[2] || explicitMatch[3] || explicitMatch[4]) || 1;
    return { base: cleanBase(explicitMatch[1]) || t, season, explicit: true };
  }

  // 2. "之二 / 之三 ..."
  const zhiMatch = t.match(/^(.*?)之\s*([二三四五六七八九十两])\s*$/);
  if (zhiMatch) {
    const season = parseNum(zhiMatch[2]);
    if (season >= 2) {
      return { base: cleanBase(zhiMatch[1]) || t, season, explicit: true };
    }
  }

  // 3. 罗马数字 II/III/IV/Ⅱ/Ⅲ/Ⅳ
  const romanMatch = t.match(/^(.*?)\s*(Ⅱ|ⅱ|Ⅲ|ⅲ|Ⅳ|ⅳ|\b(?:II|III|IV)\b)\s*$/);
  if (romanMatch) {
    const romanMap = { Ⅱ: 2, ⅱ: 2, II: 2, Ⅲ: 3, ⅲ: 3, III: 3, Ⅳ: 4, ⅳ: 4, IV: 4 };
    const season = romanMap[romanMatch[2]] || 0;
    if (season >= 2) {
      return { base: cleanBase(romanMatch[1]) || t, season, explicit: true };
    }
  }

  // 4. 续集 / 下部 / 下篇
  const sequelMatch = t.match(/^(.*?)\s*(?:续集|下部|下篇)\s*$/);
  if (sequelMatch) {
    return { base: cleanBase(sequelMatch[1]) || t, season: 2, explicit: true };
  }

  // 5. 剥除末尾括号标签与版本后缀后，识别独立末尾季号（如《剧名2》-> 2，排除年份 1998/2025）
  let cleaned = t.replace(/^[《"'“‘]+|[》"'”’]+$/g, '').trim();
  const bracketRe = /[(（\[【][^）)\]】]{1,20}[)）\]】]\s*$/;
  const versionRe = /\s*(?:短剧版|漫剧版|动态漫版|动漫版|真人版|新版|旧版|完整版|精编版|特别篇|番外篇?)\s*$/;
  for (let i = 0; i < 3; i++) {
    const prev = cleaned;
    cleaned = cleaned.replace(bracketRe, '').trim().replace(versionRe, '').trim();
    if (cleaned === prev) break;
  }
  const trailingMatch = cleaned.match(/^(.*?)(\d{1,2})\s*$/);
  if (trailingMatch) {
    const before = trailingMatch[1] || '';
    const prevIsDigit = /\d$/.test(before);
    const num = Number(trailingMatch[2]);
    if (!prevIsDigit && num >= 2 && num <= 20) {
      return { base: cleanBase(before) || t, season: num, explicit: true };
    }
  }

  return { base: t, season: 1, explicit: false };
}

export function isFurtherProgress(candidate, current) {
  if (!current) return true;
  const cEp = Number(candidate?.episode_index) || 1;
  const pEp = Number(current?.episode_index) || 1;
  if (cEp !== pEp) return cEp > pEp;
  const cPos = Number(candidate?.position) || 0;
  const pPos = Number(current?.position) || 0;
  if (cPos !== pPos) return cPos > pPos;
  return (Number(candidate?.updated_at) || 0) > (Number(current?.updated_at) || 0);
}

export function isSeriesCompleted(historyEntry, episodeCount = 0) {
  const total = Math.max(Number(episodeCount) || 0, Number(historyEntry?.episode_count) || 0);
  const idx = Number(historyEntry?.episode_index) || 0;
  return total > 0 && idx >= total;
}

function getHiddenMap() {
  const obj = readJson(HISTORY_HIDDEN_KEY, {});
  return obj && typeof obj === 'object' ? obj : {};
}

function saveHiddenMap(map) {
  writeJson(HISTORY_HIDDEN_KEY, map);
}

export function getWatchHistory() {
  const list = readJson(HISTORY_KEY, []);
  return Array.isArray(list) ? list.filter((item) => isValidSeriesId(item?.series_id)) : [];
}

export function saveWatchProgress(entry) {
  if (!isValidSeriesId(entry?.series_id)) return getWatchHistory();
  const hidden = getHiddenMap();
  if (hidden[entry.series_id]) {
    delete hidden[entry.series_id];
    saveHiddenMap(hidden);
  }
  const list = getWatchHistory().filter((item) => item.series_id !== entry.series_id);
  const next = [{ ...entry, updated_at: Date.now() }, ...list].slice(0, 120);
  writeJson(HISTORY_KEY, next);
  return next;
}

export function removeWatchHistory(seriesId) {
  if (isValidSeriesId(seriesId)) {
    const hidden = getHiddenMap();
    hidden[seriesId] = Date.now();
    saveHiddenMap(hidden);
  }
  const next = getWatchHistory().filter((item) => item.series_id !== seriesId);
  writeJson(HISTORY_KEY, next);
  return next;
}

export function clearWatchHistory() {
  writeJson(HISTORY_KEY, []);
  saveHiddenMap({});
  return [];
}

export function getReservations() {
  const list = readJson(RESERVATIONS_KEY, []);
  return Array.isArray(list) ? list.filter((item) => isValidSeriesId(item?.series_id)) : [];
}

export function toggleReservation(item) {
  const list = getReservations();
  if (!isValidSeriesId(item?.series_id)) return { list, reserved: false };
  const exists = list.some((x) => x.series_id === item.series_id);
  const next = exists
    ? list.filter((x) => x.series_id !== item.series_id)
    : [{
        series_id: String(item.series_id),
        series_title: item.series_title || `剧集 ${item.series_id}`,
        cover: item.cover || '',
        episode_count: Number(item.episode_count) || 0,
        expected_text: item.expected_text || (item.release_date ? `预计 ${item.release_date} 上线` : '待上线'),
        online: Boolean(item.online) || Number(item.episode_count) > 0,
        seen_online: Boolean(item.online),
        reserved_at: Date.now(),
        notified_at: item.online ? Date.now() : 0,
        source: item.source || 'hongguo',
      }, ...list].slice(0, 300);
  writeJson(RESERVATIONS_KEY, next);
  return { list: next, reserved: !exists };
}

export function updateReservationsList(next) {
  const cleaned = Array.isArray(next) ? next.filter((x) => isValidSeriesId(x?.series_id)) : [];
  writeJson(RESERVATIONS_KEY, cleaned);
  return cleaned;
}

export function markReservationSeen(seriesId) {
  const list = getReservations();
  const next = list.map((x) =>
    x.series_id === seriesId ? { ...x, seen_online: true } : x
  );
  writeJson(RESERVATIONS_KEY, next);
  return next;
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
  const hidden = getHiddenMap();
  const byId = new Map(local.map((item) => [String(item.series_id), { ...item }]));
  let added = 0;
  let updated = 0;
  let hiddenChanged = false;
  for (const row of cloudItems) {
    const sid = String(row?.series_id || '').trim();
    if (!isValidSeriesId(sid)) continue;
    const rowTime = Number(row.updated_at) || Date.now();
    const goneAt = Number(hidden[sid]) || 0;
    if (goneAt > 0 && rowTime <= goneAt) {
      // 尊重本地已删除墓碑，避免旧进度复活
      continue;
    }
    const candidate = {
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
    };
    const prev = byId.get(sid);
    if (!prev) {
      added += 1;
      byId.set(sid, candidate);
      if (goneAt > 0) {
        delete hidden[sid];
        hiddenChanged = true;
      }
    } else if (isFurtherProgress(candidate, prev)) {
      updated += 1;
      byId.set(sid, {
        ...prev,
        series_title: candidate.series_title || prev.series_title,
        cover: candidate.cover || prev.cover || '',
        episode_count: Math.max(Number(prev.episode_count) || 0, candidate.episode_count),
        episode_index: candidate.episode_index,
        vid: candidate.vid || prev.vid || '',
        position: candidate.position,
        updated_at: Math.max(Number(prev.updated_at) || 0, rowTime),
        from_cloud: true,
      });
    }
  }
  if (hiddenChanged) saveHiddenMap(hidden);
  const next = [...byId.values()]
    .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0))
    .slice(0, 120);
  writeJson(HISTORY_KEY, next);
  return { list: next, added, updated };
}

/** 导出追剧收藏、观看进度、预约与删除墓碑的 JSON 备份（兼容跨设备免登录迁移）。 */
export function exportWatchBackup() {
  const payload = {
    kind: 'hongguo-tauri-backup',
    version: 1,
    exported_at: new Date().toISOString(),
    favorites: getFavorites(),
    history: getWatchHistory(),
    reservations: getReservations(),
    hidden: getHiddenMap(),
  };
  return JSON.stringify(payload, null, 2);
}

/** 导入 JSON 备份（兼容 `hongguo-tauri-backup` 与 `mydouyin-hongguo-history`），遵守最靠前进度优先与墓碑规则。 */
export function importWatchBackup(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('备份内容为空');
  }
  if (rawText.length > MAX_BACKUP_BYTES) {
    throw new Error('备份文件超过 4 MB 限制');
  }
  let doc;
  try {
    doc = JSON.parse(rawText);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }
  if (!doc || typeof doc !== 'object') {
    throw new Error('备份格式无效');
  }
  const kind = String(doc.kind || '');
  if (kind !== 'hongguo-tauri-backup' && kind !== 'mydouyin-hongguo-history') {
    throw new Error('不支持的备份文件类型');
  }
  if (Number(doc.version) > 1) {
    throw new Error('备份来自更新的版本，请先升级应用');
  }

  let favAdded = 0;
  let resAdded = 0;
  let added = 0;
  let updated = 0;
  let skipped = 0;

  const hidden = getHiddenMap();
  const inHidden = doc.hidden && typeof doc.hidden === 'object' ? doc.hidden : {};
  for (const [k, v] of Object.entries(inHidden)) {
    const ts = Number(v) || 0;
    if (isValidSeriesId(k) && ts > (Number(hidden[k]) || 0)) {
      hidden[k] = ts;
    }
  }

  // 1. 兼容 MyDouyin `entries` 格式
  const favInputs = [];
  const histInputs = [];
  if (kind === 'mydouyin-hongguo-history' && Array.isArray(doc.entries)) {
    for (const e of doc.entries) {
      const sid = String(e?.series_id || '').trim();
      if (!isValidSeriesId(sid)) {
        skipped += 1;
        continue;
      }
      const uAt = e.updated_at ? Date.parse(e.updated_at) || Date.now() : Date.now();
      if (e.favorited) {
        favInputs.push({
          series_id: sid,
          series_title: e.title || `剧集 ${sid}`,
          cover: e.cover_url || '',
          episode_count: Number(e.episode_count) || 0,
          saved_at: e.favorited_at ? Date.parse(e.favorited_at) || uAt : uAt,
          source: 'hongguo',
        });
      }
      if (Number(e.episode_index) > 0) {
        histInputs.push({
          series_id: sid,
          series_title: e.title || `剧集 ${sid}`,
          cover: e.cover_url || '',
          episode_count: Number(e.episode_count) || 0,
          episode_index: Number(e.episode_index) || 1,
          position: Number(e.position_sec || e.position || 0),
          updated_at: uAt,
          source: 'hongguo',
        });
      }
    }
  } else {
    if (Array.isArray(doc.favorites)) favInputs.push(...doc.favorites);
    if (Array.isArray(doc.history)) histInputs.push(...doc.history);
  }

  // 2. 合并收藏
  const favById = new Map(getFavorites().map((x) => [String(x.series_id), { ...x }]));
  for (const f of favInputs) {
    const sid = String(f?.series_id || '').trim();
    if (!isValidSeriesId(sid)) continue;
    if (!favById.has(sid)) {
      favAdded += 1;
      favById.set(sid, {
        ...f,
        series_id: sid,
        last_known_count: Number(f.last_known_count ?? f.episode_count ?? 0),
        new_episodes: Number(f.new_episodes) || 0,
        sequel_hint: f.sequel_hint || '',
        saved_at: Number(f.saved_at) || Date.now(),
      });
    } else {
      const prev = favById.get(sid);
      favById.set(sid, {
        ...prev,
        series_title: prev.series_title || f.series_title,
        cover: prev.cover || f.cover || '',
        episode_count: Math.max(Number(prev.episode_count) || 0, Number(f.episode_count) || 0),
      });
    }
  }
  const nextFavs = [...favById.values()]
    .sort((a, b) => (Number(b.saved_at) || 0) - (Number(a.saved_at) || 0))
    .slice(0, 300);
  writeJson(FAVORITES_KEY, nextFavs);

  // 3. 合并历史（最靠前进度优先 + 墓碑过滤）
  const histById = new Map(getWatchHistory().map((x) => [String(x.series_id), { ...x }]));
  for (const h of histInputs) {
    const sid = String(h?.series_id || '').trim();
    if (!isValidSeriesId(sid)) {
      skipped += 1;
      continue;
    }
    const rowTime = Number(h.updated_at) || Date.now();
    const goneAt = Number(hidden[sid]) || 0;
    if (goneAt > 0 && rowTime <= goneAt) {
      skipped += 1;
      continue;
    }
    const prev = histById.get(sid);
    if (!prev) {
      added += 1;
      histById.set(sid, { ...h, series_id: sid, updated_at: rowTime });
      if (goneAt > 0) delete hidden[sid];
    } else if (isFurtherProgress(h, prev)) {
      updated += 1;
      histById.set(sid, {
        ...prev,
        ...h,
        series_id: sid,
        episode_count: Math.max(Number(prev.episode_count) || 0, Number(h.episode_count) || 0),
        updated_at: Math.max(Number(prev.updated_at) || 0, rowTime),
      });
    } else {
      skipped += 1;
    }
  }
  saveHiddenMap(hidden);
  const nextHist = [...histById.values()]
    .sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0))
    .slice(0, 200);
  writeJson(HISTORY_KEY, nextHist);

  // 4. 合并预约
  if (Array.isArray(doc.reservations)) {
    const resById = new Map(getReservations().map((x) => [String(x.series_id), { ...x }]));
    for (const r of doc.reservations) {
      const sid = String(r?.series_id || '').trim();
      if (!isValidSeriesId(sid)) continue;
      if (!resById.has(sid)) {
        resAdded += 1;
        resById.set(sid, { ...r, series_id: sid });
      }
    }
    writeJson(RESERVATIONS_KEY, [...resById.values()].slice(0, 300));
  }

  return { added, updated, skipped, favAdded, resAdded, favorites: nextFavs, history: nextHist };
}
