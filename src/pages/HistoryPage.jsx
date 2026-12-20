import React, { useMemo, useState } from 'react';
import {
  Trash2,
  Play,
  RefreshCw,
  Loader2,
  CheckCircle2,
  Search,
  X,
  CloudDownload,
  Sparkles,
} from 'lucide-react';
import { getSeriesDetail, inferDramaSource, searchDramas } from '../lib/api';
import { getWatchHistory, removeWatchHistory, updateFavoritesList } from '../lib/storage';
import DramaCard from '../components/DramaCard.jsx';

function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function parseSeasonInfo(title) {
  const t = String(title || '').trim();
  const cnMap = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const m = t.match(/^(.*?)(?:第([一二三四五六七八九\d]+)季|([2-9]))\s*$/);
  if (!m) return { base: t, season: 1 };
  const base = m[1].trim();
  const rawNum = m[2] || m[3];
  const season = cnMap[rawNum] || Number(rawNum) || 1;
  return { base: base || t, season };
}

function HistoryCover({ src, title }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return (
      <div className="flex h-20 w-14 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-primary/20 to-muted text-lg font-semibold text-primary">
        {String(title || '剧').trim().slice(0, 1)}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={title}
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="h-20 w-14 shrink-0 rounded-md bg-muted object-cover"
    />
  );
}

export default function HistoryPage({
  mode,
  favorites,
  syncVersion,
  onFavoritesChange,
  onSelectDrama,
  onToggleFavorite,
  onOpenAccount,
}) {
  const [historyVersion, setHistoryVersion] = useState(0);
  const history = useMemo(() => getWatchHistory(), [historyVersion, syncVersion]);
  const [filterMode, setFilterMode] = useState('all'); // all | pending
  const [query, setQuery] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState('');

  const favMap = useMemo(() => {
    const m = new Map();
    for (const f of favorites) m.set(String(f.series_id), f);
    return m;
  }, [favorites]);

  const enrichedHistory = useMemo(() => {
    const out = history.map((item) => {
      const fav = favMap.get(String(item.series_id));
      const newEps = Number(fav?.new_episodes) || 0;
      const sequelHint = fav?.sequel_hint || '';
      const total = Math.max(Number(item.episode_count) || 0, Number(fav?.episode_count) || 0);
      const currentIdx = Number(item.episode_index) || 1;
      const remaining = total > currentIdx ? total - currentIdx : 0;
      const isPending = newEps > 0 || Boolean(sequelHint) || remaining > 0;
      return {
        ...item,
        episode_count: total || item.episode_count,
        new_episodes: newEps,
        sequel_hint: sequelHint,
        remaining_episodes: remaining,
        isPending,
      };
    });

    // 把存在新增集数或续作提醒、但尚未出现在观看记录里的收藏也纳入待观看列表
    const seen = new Set(out.map((x) => String(x.series_id)));
    for (const fav of favorites) {
      const sid = String(fav.series_id);
      if (seen.has(sid)) continue;
      const newEps = Number(fav.new_episodes) || 0;
      const sequelHint = fav.sequel_hint || '';
      if (newEps > 0 || sequelHint) {
        out.push({
          ...fav,
          episode_index: 1,
          position: 0,
          new_episodes: newEps,
          sequel_hint: sequelHint,
          remaining_episodes: Number(fav.episode_count) || 0,
          isPending: true,
          fromFavoriteHint: true,
        });
      }
    }
    return out;
  }, [history, favorites, favMap]);

  const pendingCount = useMemo(
    () => enrichedHistory.filter((item) => item.isPending).length,
    [enrichedHistory]
  );

  const filteredHistory = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return enrichedHistory.filter((item) => {
      if (filterMode === 'pending' && !item.isPending) return false;
      if (!kw) return true;
      return (
        String(item.series_title || '').toLowerCase().includes(kw) ||
        String(item.sequel_hint || '').toLowerCase().includes(kw)
      );
    });
  }, [enrichedHistory, filterMode, query]);

  const filteredFavorites = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return favorites;
    return favorites.filter(
      (item) =>
        String(item.series_title || '').toLowerCase().includes(kw) ||
        String(item.sequel_hint || '').toLowerCase().includes(kw)
    );
  }, [favorites, query]);

  const handleCheckUpdates = async () => {
    if (!favorites.length || checking) return;
    setChecking(true);
    setCheckMsg('');
    let updatedCount = 0;
    let sequelCount = 0;
    const nextList = [];

    for (const item of favorites) {
      let nextItem = { ...item };
      try {
        const detail = await getSeriesDetail(item.series_id);
        const latest = Number(detail.episode_count || detail.total || 0);
        const known = Number(item.last_known_count ?? item.episode_count ?? 0);
        if (latest > known && known > 0) {
          nextItem.new_episodes = latest - known;
          nextItem.episode_count = latest;
          updatedCount += 1;
        } else if (known === 0 && latest > 0) {
          nextItem.last_known_count = latest;
          nextItem.episode_count = latest;
        }
      } catch {}

      try {
        const { base, season } = parseSeasonInfo(item.series_title);
        if (base.length >= 2) {
          const src = inferDramaSource(item);
          const sr = await searchDramas(base, 1, null, src);
          const sequel = (sr.results || []).find((cand) => {
            if (cand.series_id === item.series_id) return false;
            const ci = parseSeasonInfo(cand.series_title);
            return ci.base === base && ci.season > season;
          });
          if (sequel) {
            nextItem.sequel_hint = sequel.series_title;
            sequelCount += 1;
          }
        }
      } catch {}

      nextList.push(nextItem);
    }

    const saved = updateFavoritesList(nextList);
    if (onFavoritesChange) onFavoritesChange(saved);
    setCheckMsg(
      updatedCount > 0 || sequelCount > 0
        ? `检查完成：发现 ${updatedCount} 部剧有更新，${sequelCount} 部疑似有续作`
        : '检查完成：所有收藏剧集暂无新增集数'
    );
    setChecking(false);
  };

  if (mode === 'favorites') {
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">我的收藏</h2>
            <p className="text-xs text-muted-foreground">数据保存在本机，支持从账号拉取并检测更新与续作</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选剧名或续作名..."
                className="h-8 w-44 rounded-md border bg-card pl-8 pr-7 text-xs outline-none focus:ring-2 focus:ring-primary/40 sm:w-52"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {onOpenAccount && (
              <button
                type="button"
                onClick={onOpenAccount}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium transition-colors hover:bg-accent"
              >
                <CloudDownload className="h-3.5 w-3.5 text-primary" />
                从账号拉取
              </button>
            )}
            {favorites.length > 0 && (
              <button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checking}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3.5 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-50"
              >
                {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {checking ? '正在检查...' : '检查更新'}
              </button>
            )}
          </div>
        </div>

        {checkMsg && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-500">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{checkMsg}</span>
          </div>
        )}

        {filteredFavorites.length === 0 ? (
          <div className="flex min-h-[260px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
            {favorites.length === 0
              ? '还没有收藏短剧，去「发现热播」挑几部或从账号拉取吧'
              : '未找到匹配的收藏剧集'}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {filteredFavorites.map((item) => (
              <DramaCard
                key={item.series_id}
                drama={item}
                onSelect={onSelectDrama}
                isFavorited={true}
                onToggleFavorite={onToggleFavorite}
                updateBadge={Number(item.new_episodes) || 0}
                sequelHint={item.sequel_hint || ''}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">观看记录</h2>
          <p className="text-xs text-muted-foreground">
            自动记忆观看集数与进度，并自动归类有续作或更新的待观看剧集
          </p>
        </div>
        {onOpenAccount && (
          <button
            type="button"
            onClick={onOpenAccount}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium hover:bg-accent"
          >
            <CloudDownload className="h-3.5 w-3.5 text-primary" />
            从账号拉取
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-card/70 p-1">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
              filterMode === 'all'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            全部
            <span className="tabular-nums opacity-80">{enrichedHistory.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('pending')}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
              filterMode === 'pending'
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            待观看
            <span className="tabular-nums opacity-80">{pendingCount}</span>
          </button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索剧名或续作名..."
            className="h-8 w-56 rounded-lg border border-border/70 bg-card/80 pl-8 pr-7 text-xs outline-none focus:ring-2 focus:ring-primary/40 sm:w-64"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {filteredHistory.length === 0 ? (
        <div className="flex min-h-[260px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
          {enrichedHistory.length === 0
            ? '暂无观看记录'
            : filterMode === 'pending' && !query
            ? '暂无待观看剧集（新增集数、未看完或检测到续作时会自动归入此处）'
            : '未找到匹配的剧集记录'}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {filteredHistory.map((item) => (
            <div
              key={item.series_id}
              onClick={() => onSelectDrama(item)}
              className="flex cursor-pointer items-center gap-4 rounded-xl border border-border/70 bg-card/70 p-3 backdrop-blur-md transition-all hover:border-primary/40 hover:bg-card hover:shadow-md"
            >
              <HistoryCover src={item.cover} title={item.series_title} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="truncate text-sm font-medium">{item.series_title}</h3>
                  {item.new_episodes > 0 && (
                    <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-500">
                      新增 {item.new_episodes} 集
                    </span>
                  )}
                  {item.sequel_hint && (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-500">
                      疑似续作：{item.sequel_hint}
                    </span>
                  )}
                  {item.remaining_episodes > 0 && !item.fromFavoriteHint && (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                      剩 {item.remaining_episodes} 集
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {item.fromFavoriteHint
                    ? `收藏更新提醒 · 共 ${item.episode_count || '?'} 集`
                    : `看到第 ${item.episode_index || 1} 集 · 进度 ${formatTime(item.position)}${
                        item.episode_count ? ` / 共 ${item.episode_count} 集` : ''
                      }`}
                </p>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectDrama(item);
                }}
                className="inline-flex h-8 items-center gap-1 rounded-md bg-primary/15 px-3 text-xs font-medium text-primary hover:bg-primary/25"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                {item.fromFavoriteHint ? '观看' : '续播'}
              </button>
              {!item.fromFavoriteHint && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeWatchHistory(item.series_id);
                    setHistoryVersion((v) => v + 1);
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-red-400"
                  title="删除记录"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
