import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Sparkles,
  Flame,
  Play,
  Heart,
  RefreshCw,
  EyeOff,
  Eye,
  AlertCircle,
  Loader2,
  ChevronRight,
  Clapperboard,
  TrendingUp,
} from 'lucide-react';
import { browseCatalog } from '../lib/api';
import { getFavorites, getWatchHistory } from '../lib/storage';

const BOARD_SOURCES = [
  { id: 'hot-real-drama', label: '真人飙升榜', short: '真人榜', accent: 'from-rose-500 to-orange-400', weight: 10 },
  { id: 'hot-comic-drama', label: '漫剧人气榜', short: '漫剧榜', accent: 'from-sky-500 to-cyan-400', weight: 8 },
  { id: 'hot-ai-drama', label: 'AI 剧黑马榜', short: 'AI 剧榜', accent: 'from-violet-500 to-fuchsia-400', weight: 7 },
];

const EXTRA_CATALOG_SOURCES = [
  { id: 'hot-drama', label: '综合热播', weight: 11 },
  { id: 'real-drama', label: '真人剧库', weight: 5 },
  { id: 'comic-drama', label: '漫剧库', weight: 4 },
];

const RECOMMEND_CACHE_KEY = 'hg_recommend_cache_v1';
const RECOMMEND_CACHE_TTL = 8 * 60 * 1000; // 8 分钟短时缓存
let recommendMemCache = null;

function readRecommendCache() {
  const now = Date.now();
  if (recommendMemCache && now - recommendMemCache.ts < RECOMMEND_CACHE_TTL) {
    return recommendMemCache;
  }
  try {
    const raw = window.sessionStorage.getItem(RECOMMEND_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && now - Number(parsed.ts || 0) < RECOMMEND_CACHE_TTL && Array.isArray(parsed.pool) && parsed.pool.length > 0) {
      recommendMemCache = parsed;
      return parsed;
    }
  } catch {}
  return null;
}

function writeRecommendCache(boards, pool) {
  const payload = { ts: Date.now(), boards, pool };
  recommendMemCache = payload;
  try {
    window.sessionStorage.setItem(RECOMMEND_CACHE_KEY, JSON.stringify(payload));
  } catch {}
}

function buildTasteProfile(favorites = [], history = []) {
  const tagScore = new Map();
  const watchedIds = new Set();
  const favIds = new Set();

  for (const item of favorites) {
    if (!item?.series_id) continue;
    favIds.add(String(item.series_id));
    for (const tag of item.tags || []) {
      const t = String(tag || '').trim();
      if (t) tagScore.set(t, (tagScore.get(t) || 0) + 3);
    }
  }
  for (const item of history) {
    if (!item?.series_id) continue;
    watchedIds.add(String(item.series_id));
    for (const tag of item.tags || []) {
      const t = String(tag || '').trim();
      if (t) tagScore.set(t, (tagScore.get(t) || 0) + 2);
    }
  }
  const topTags = [...tagScore.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([tag, score]) => ({ tag, score }));

  return { tagScore, topTags, watchedIds, favIds };
}

function scoreItem(item, profile, seed = 0) {
  let score = Number(item._weight) || 0;
  const matched = (item.tags || []).filter((t) => profile.tagScore.has(String(t || '').trim()));
  let reason = item._boardLabel ? `${item._boardLabel}严选` : '编辑精选';

  if (matched.length > 0) {
    const bonus = matched.reduce((acc, t) => acc + Math.min(8, profile.tagScore.get(String(t).trim()) || 0), 0);
    score += 22 + bonus * 2.4;
    reason = `契合你常看的「${matched[0]}」`;
  } else if (item.rank && item.rank <= 5) {
    reason = `${item._boardLabel || '热播榜'} TOP ${item.rank}`;
  } else if (item._isLibrary) {
    reason = '高潜力剧库发掘';
  }

  if (profile.watchedIds.has(String(item.series_id))) {
    score -= 30;
    if (matched.length === 0) reason = '已看过 · 可重温';
  } else {
    score += 9;
  }
  if (profile.favIds.has(String(item.series_id))) {
    score -= 10;
  }

  // 强混淆哈希（避免仅改 seed 末位导致评分几乎不变）
  const s = `${seed}:${item.series_id}:${seed * 2654435761}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const jitter = ((h >>> 0) % 1000) / 1000;
  // 首次加载（seed === 0）优先按偏好与热度排序；点击“换一批”后加大随机扰动以保证明显换新
  score += jitter * (seed === 0 ? 12 : 42);

  const matchPct = Math.min(99, Math.max(70, Math.round(74 + Math.min(score, 80) * 0.3)));
  return { ...item, _score: score, _matchPct: matchPct, _reason: reason };
}

export default function RecommendPage({
  onSelectDrama,
  onStartImmersive,
  favoriteIds,
  onToggleFavorite,
  refreshSignal = 0,
}) {
  const [boards, setBoards] = useState([]);
  const [pool, setPool] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hideWatched, setHideWatched] = useState(false);
  const [selectedTag, setSelectedTag] = useState('');
  const [seed, setSeed] = useState(0);

  const loadAll = useCallback(async (force = false) => {
    if (!force) {
      const cached = readRecommendCache();
      if (cached) {
        setBoards(cached.boards || []);
        setPool(cached.pool || []);
        setError('');
        setLoading(false);
        return;
      }
    }
    setLoading(true);
    setError('');
    try {
      const boardJobs = BOARD_SOURCES.map(async (b) => {
        try {
          const res = await browseCatalog({ source: 'hongguo', category: b.id, genre: '', page: 1 });
          return {
            ...b,
            ok: true,
            items: (res?.results || []).map((x) => ({
              ...x,
              source: x.source || 'hongguo',
              _boardLabel: b.short,
              _weight: b.weight,
            })),
          };
        } catch {
          return { ...b, ok: false, items: [] };
        }
      });

      const extraJobs = EXTRA_CATALOG_SOURCES.map(async (src) => {
        try {
          const res = await browseCatalog({ source: 'hongguo', category: src.id, genre: '', page: 1 });
          return (res?.results || []).map((x) => ({
            ...x,
            source: x.source || 'hongguo',
            _boardLabel: src.label,
            _weight: src.weight,
            _isLibrary: !src.id.startsWith('hot-'),
          }));
        } catch {
          return [];
        }
      });

      const [boardRes, extraRes] = await Promise.all([Promise.all(boardJobs), Promise.all(extraJobs)]);
      const validBoards = boardRes.filter((b) => b.ok && b.items.length > 0);
      setBoards(validBoards);

      const merged = new Map();
      const ingest = (item, idxBonus = 0) => {
        const sid = String(item?.series_id || '');
        if (!sid) return;
        const prev = merged.get(sid);
        if (!prev) {
          merged.set(sid, { ...item, _weight: (item._weight || 4) + idxBonus });
        } else {
          prev._weight = Math.max(prev._weight, (item._weight || 4) + idxBonus) + 3;
          if (!prev.tags?.length && item.tags?.length) prev.tags = item.tags;
          if (!prev.heat && item.heat) prev.heat = item.heat;
          if (!prev.rank && item.rank) prev.rank = item.rank;
        }
      };

      validBoards.forEach((b) => b.items.forEach((it, idx) => ingest(it, Math.max(0, 12 - idx * 0.4))));
      extraRes.forEach((arr) => arr.forEach((it, idx) => ingest(it, Math.max(0, 8 - idx * 0.25))));

      const list = [...merged.values()];
      if (list.length === 0) {
        setError('暂无可用推荐片单，请检查网络或前往「播放诊断」排查');
      } else {
        writeRecommendCache(validBoards, list);
      }
      setPool(list);
    } catch (err) {
      setError(String(err?.message || err));
      setPool([]);
      setBoards([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll(refreshSignal > 0);
  }, [loadAll, refreshSignal]);

  const profile = useMemo(
    () => buildTasteProfile(getFavorites(), getWatchHistory()),
    [favoriteIds, seed]
  );

  const scoredPool = useMemo(() => {
    let list = pool;
    if (hideWatched) list = list.filter((it) => !profile.watchedIds.has(String(it.series_id)));
    if (selectedTag) list = list.filter((it) => (it.tags || []).includes(selectedTag));
    return list.map((it) => scoreItem(it, profile, seed)).sort((a, b) => b._score - a._score);
  }, [pool, hideWatched, selectedTag, profile, seed]);

  // 严选双列宽卡：排除三榜 TOP 5 以增强内容新鲜度
  const boardTopIds = useMemo(() => {
    const ids = new Set();
    boards.forEach((b) => b.items.slice(0, 5).forEach((it) => ids.add(String(it.series_id))));
    return ids;
  }, [boards]);

  const dailyPicks = useMemo(() => {
    const fresh = scoredPool.filter((it) => !boardTopIds.has(String(it.series_id)));
    const base = fresh.length >= 6 ? fresh : scoredPool;
    const batchSize = 8;
    if (base.length <= batchSize) return base;
    const offset = (seed * batchSize) % base.length;
    const picked = [];
    for (let i = 0; i < batchSize; i += 1) {
      picked.push(base[(offset + i) % base.length]);
    }
    return picked;
  }, [scoredPool, boardTopIds, seed]);

  // 按题材自动编组横向精选货架
  const themeShelves = useMemo(() => {
    const byTag = new Map();
    for (const it of scoredPool) {
      for (const raw of it.tags || []) {
        const tag = String(raw || '').trim();
        if (!tag) continue;
        if (!byTag.has(tag)) byTag.set(tag, []);
        const arr = byTag.get(tag);
        if (!arr.some((x) => x.series_id === it.series_id)) arr.push(it);
      }
    }
    const entries = [...byTag.entries()]
      .filter(([, arr]) => arr.length >= 4)
      .sort((a, b) => {
        const aFav = profile.tagScore.get(a[0]) || 0;
        const bFav = profile.tagScore.get(b[0]) || 0;
        if (bFav !== aFav) return bFav - aFav;
        return b[1].length - a[1].length;
      });
    return entries.slice(0, 3).map(([tag, items]) => ({ tag, items: items.slice(0, 10) }));
  }, [scoredPool, profile.tagScore]);

  const launchImmersive = (items, startDrama = null, title = '热播推荐') => {
    if (!onStartImmersive || !items?.length) return;
    onStartImmersive({
      dramas: items.slice(0, 40),
      startSeriesId: startDrama?.series_id || items[0]?.series_id || '',
      title,
    });
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 p-6">
      {/* 清爽编辑风顶部栏（与发现热播大 Hero 彻底区分） */}
      <header className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-card/55 px-5 py-4 backdrop-blur-xl sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-md bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
              <Sparkles className="h-3 w-3" />
              每日严选
            </span>
            <h1 className="text-lg font-bold tracking-tight">今天值得刷什么</h1>
            {selectedTag && (
              <button
                type="button"
                onClick={() => setSelectedTag('')}
                className="rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-medium text-white"
              >
                题材：{selectedTag} ×
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
            <span>综合热播榜 × 真人/漫剧/AI 剧库交叉编排，按本机偏好排序</span>
            {profile.topTags.length > 0 && (
              <span className="inline-flex items-center gap-1">
                <span>偏好：</span>
                {profile.topTags.slice(0, 3).map(({ tag }) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedTag((cur) => (cur === tag ? '' : tag))}
                    className={`rounded px-1.5 py-0.5 text-[10.5px] transition-colors ${
                      selectedTag === tag
                        ? 'bg-primary text-white'
                        : 'bg-secondary text-foreground hover:bg-primary/15 hover:text-primary'
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setHideWatched((v) => !v)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
              hideWatched
                ? 'border-primary/40 bg-primary/12 text-primary'
                : 'border-border/80 bg-background/60 text-muted-foreground hover:bg-secondary hover:text-foreground'
            }`}
          >
            {hideWatched ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {hideWatched ? '已隐藏看过' : '隐藏已看'}
          </button>
          <button
            type="button"
            onClick={() => setSeed((s) => s + 1)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-background/60 px-3 text-xs font-medium text-foreground transition-all hover:bg-secondary active:scale-95"
          >
            <RefreshCw className="h-3.5 w-3.5 transition-transform duration-300" style={{ transform: `rotate(${seed * 180}deg)` }} />
            换一批
          </button>
          <button
            type="button"
            disabled={scoredPool.length === 0}
            onClick={() => launchImmersive(scoredPool, null, '热播推荐')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-primary to-orange-500 px-3.5 text-xs font-semibold text-white shadow-sm shadow-primary/25 transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-45"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            一键沉浸刷
          </button>
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          <span className="text-xs">正在交叉编排三榜风向与今日片单...</span>
        </div>
      ) : (
        <>
          {/* 模块一：三列紧凑风向榜 */}
          {boards.length > 0 && (
            <section className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary" />
                <h2 className="text-[14px] font-semibold tracking-tight">三榜风向标</h2>
                <span className="text-[11px] text-muted-foreground">真人 / 漫剧 / AI 剧实时 TOP 5 速览</span>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {boards.map((board) => (
                  <div
                    key={board.id}
                    className="flex flex-col overflow-hidden rounded-2xl border border-border/70 bg-card/55 backdrop-blur-xl"
                  >
                    <div className={`flex items-center justify-between bg-gradient-to-r ${board.accent} px-4 py-2.5 text-white`}>
                      <span className="text-[13px] font-bold tracking-tight">{board.label}</span>
                      <button
                        type="button"
                        onClick={() => launchImmersive(board.items, null, board.short)}
                        className="inline-flex items-center gap-0.5 rounded-full bg-black/25 px-2.5 py-0.5 text-[10.5px] font-medium text-white transition-colors hover:bg-black/40"
                      >
                        刷本榜
                        <ChevronRight className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="flex flex-col divide-y divide-border/50 p-1.5">
                      {board.items.slice(0, 5).map((item, idx) => (
                        <div
                          key={item.series_id}
                          onClick={() => onSelectDrama({ ...item, source: item.source || 'hongguo' })}
                          className="group flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 transition-colors hover:bg-secondary/70"
                        >
                          <span
                            className={`w-5 shrink-0 text-center text-sm font-black italic tabular-nums ${
                              idx === 0
                                ? 'text-rose-500'
                                : idx === 1
                                ? 'text-orange-400'
                                : idx === 2
                                ? 'text-amber-400'
                                : 'text-muted-foreground/60'
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <div className="h-12 w-9 shrink-0 overflow-hidden rounded-md bg-muted ring-1 ring-border/60">
                            {item.cover && (
                              <img
                                src={item.cover}
                                alt={item.series_title}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12.5px] font-medium text-foreground group-hover:text-primary">
                              {item.series_title}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                              {item.heat && (
                                <span className="inline-flex items-center gap-0.5 text-amber-500 tabular-nums">
                                  <Flame className="h-2.5 w-2.5" />
                                  {item.heat}
                                </span>
                              )}
                              <span className="truncate">
                                {(item.tags || []).slice(0, 2).join(' · ') || (item.episode_count ? `${item.episode_count} 集` : '点击播放')}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              launchImmersive(board.items, item, board.short);
                            }}
                            title="从此剧沉浸刷"
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground opacity-0 transition-all hover:bg-primary hover:text-white group-hover:opacity-100"
                          >
                            <Play className="ml-0.5 h-3 w-3 fill-current" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 模块二：双列横向严选卡片（完全区别于竖版海报墙） */}
          {dailyPicks.length > 0 && (
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-primary" />
                  <h2 className="text-[14px] font-semibold tracking-tight">为你严选 · 每日片单</h2>
                  <span className="text-[11px] text-muted-foreground">避开三榜前五，优先发掘高契合新剧</span>
                </div>
                <span className="text-[11px] text-muted-foreground tabular-nums">共 {dailyPicks.length} 部</span>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {dailyPicks.map((item) => {
                  const fav = favoriteIds.has(item.series_id);
                  return (
                    <div
                      key={item.series_id}
                      onClick={() => onSelectDrama({ ...item, source: item.source || 'hongguo' })}
                      className="group flex cursor-pointer gap-4 rounded-2xl border border-border/70 bg-card/55 p-3 backdrop-blur-xl transition-all hover:border-primary/40 hover:bg-card/85 hover:shadow-lg"
                    >
                      <div className="relative h-32 w-24 shrink-0 overflow-hidden rounded-xl bg-muted ring-1 ring-border/70">
                        {item.cover ? (
                          <img
                            src={item.cover}
                            alt={item.series_title}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[10px] text-muted-foreground">暂无封面</div>
                        )}
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="line-clamp-1 text-[14px] font-semibold tracking-tight text-foreground group-hover:text-primary">
                              {item.series_title}
                            </h3>
                            <span className="shrink-0 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-500 tabular-nums">
                              契合 {item._matchPct}%
                            </span>
                          </div>

                          <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-primary to-orange-400"
                              style={{ width: `${item._matchPct}%` }}
                            />
                          </div>

                          <p className="line-clamp-1 text-[11.5px] font-medium text-primary/90">
                            {item._reason}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
                            {(item.episode_label || item.episode_count > 0) && (
                              <span className="rounded bg-secondary px-1.5 py-0.5 tabular-nums">
                                {item.episode_label || `${item.episode_count} 集`}
                              </span>
                            )}
                            {(item.tags || []).slice(0, 3).map((tag) => (
                              <span key={tag} className="rounded bg-secondary/70 px-1.5 py-0.5">
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectDrama({ ...item, source: item.source || 'hongguo' });
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-3 text-[11px] font-semibold text-white hover:bg-primary/90"
                          >
                            <Play className="h-3 w-3 fill-current" />
                            播放
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              launchImmersive(dailyPicks, item, '每日严选');
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/80 bg-background/60 px-2.5 text-[11px] font-medium text-foreground hover:bg-secondary"
                          >
                            <Clapperboard className="h-3 w-3 text-primary" />
                            沉浸刷
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleFavorite({ ...item, source: item.source || 'hongguo' });
                            }}
                            className={`ml-auto inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                              fav
                                ? 'border-primary/40 bg-primary/15 text-primary'
                                : 'border-border/80 text-muted-foreground hover:bg-secondary hover:text-foreground'
                            }`}
                            title={fav ? '取消收藏' : '加入收藏'}
                          >
                            <Heart className={`h-3.5 w-3.5 ${fav ? 'fill-current' : ''}`} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 模块三：题材精选横向货架 */}
          {themeShelves.map((shelf) => (
            <section key={shelf.tag} className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="h-3.5 w-1 rounded-full bg-primary" />
                  <h2 className="text-[14px] font-semibold tracking-tight">「{shelf.tag}」专题货架</h2>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{shelf.items.length} 部</span>
                </div>
                <button
                  type="button"
                  onClick={() => launchImmersive(shelf.items, null, `${shelf.tag}专题`)}
                  className="inline-flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-primary hover:text-white"
                >
                  刷这一组
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>

              <div className="flex gap-3.5 overflow-x-auto pb-2">
                {shelf.items.map((item) => (
                  <div
                    key={item.series_id}
                    onClick={() => onSelectDrama({ ...item, source: item.source || 'hongguo' })}
                    className="group flex w-36 shrink-0 cursor-pointer flex-col gap-1.5"
                  >
                    <div className="relative aspect-[3/4] overflow-hidden rounded-xl bg-muted ring-1 ring-border/70 transition-all group-hover:-translate-y-0.5 group-hover:ring-primary/50 group-hover:shadow-lg">
                      {item.cover && (
                        <img
                          src={item.cover}
                          alt={item.series_title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                        />
                      )}
                      {item.heat && (
                        <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 backdrop-blur-sm tabular-nums">
                          <Flame className="h-2.5 w-2.5" />
                          {item.heat}
                        </span>
                      )}
                    </div>
                    <span className="truncate text-[12px] font-medium text-foreground group-hover:text-primary">
                      {item.series_title}
                    </span>
                    <span className="truncate text-[10.5px] text-muted-foreground">
                      {item._reason}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
