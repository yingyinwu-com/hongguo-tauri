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
  Download,
  Upload,
  Bell,
} from 'lucide-react';
import { getSeriesDetail, inferDramaSource, searchDramas } from '../lib/api';
import {
  exportWatchBackup,
  getReservations,
  getWatchHistory,
  importWatchBackup,
  isSeriesCompleted,
  markReservationSeen,
  parseSeasonInfo,
  removeWatchHistory,
  toggleReservation,
  updateFavoritesList,
  updateReservationsList,
} from '../lib/storage';
import DramaCard from '../components/DramaCard.jsx';

function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function HistoryCover({ src, title }) {
  const [broken, setBroken] = useState(false);
  React.useEffect(() => {
    setBroken(false);
  }, [src]);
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
      loading="lazy"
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
  const [reservations, setReservations] = useState(() => getReservations());
  const [favTab, setFavTab] = useState('follow'); // follow | reserve
  const [favFilter, setFavFilter] = useState('all'); // all | watching | done
  const [reserveFilter, setReserveFilter] = useState('all'); // all | waiting | online
  const [filterMode, setFilterMode] = useState('all'); // all | watching | done | pending
  const [query, setQuery] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkingRes, setCheckingRes] = useState(false);
  const [checkMsg, setCheckMsg] = useState('');
  const fileInputRef = React.useRef(null);

  const favMap = useMemo(() => {
    const m = new Map();
    for (const f of favorites) m.set(String(f.series_id), f);
    return m;
  }, [favorites]);

  const histMap = useMemo(() => {
    const m = new Map();
    for (const h of history) m.set(String(h.series_id), h);
    return m;
  }, [history]);

  const enrichedHistory = useMemo(() => {
    const out = history.map((item) => {
      const fav = favMap.get(String(item.series_id));
      const newEps = Number(fav?.new_episodes) || 0;
      const sequelHint = fav?.sequel_hint || '';
      const total = Math.max(Number(item.episode_count) || 0, Number(fav?.episode_count) || 0);
      const currentIdx = Number(item.episode_index) || 1;
      const remaining = total > currentIdx ? total - currentIdx : 0;
      const completed = isSeriesCompleted(item, total);
      const isPending = newEps > 0 || Boolean(sequelHint) || remaining > 0;
      return {
        ...item,
        episode_count: total || item.episode_count,
        new_episodes: newEps,
        sequel_hint: sequelHint,
        remaining_episodes: remaining,
        completed,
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
          completed: false,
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
      if (filterMode === 'watching' && item.completed) return false;
      if (filterMode === 'done' && !item.completed) return false;
      if (!kw) return true;
      return (
        String(item.series_title || '').toLowerCase().includes(kw) ||
        String(item.sequel_hint || '').toLowerCase().includes(kw)
      );
    });
  }, [enrichedHistory, filterMode, query]);

  const enrichedFavorites = useMemo(() => {
    return favorites.map((f) => {
      const h = histMap.get(String(f.series_id));
      const total = Math.max(Number(f.episode_count) || 0, Number(h?.episode_count) || 0);
      const completed = Boolean(h) && isSeriesCompleted(h, total);
      return {
        ...f,
        episode_count: total || f.episode_count,
        watched_ep: Number(h?.episode_index) || 0,
        completed,
      };
    });
  }, [favorites, histMap]);

  const favStats = useMemo(() => {
    const doneList = enrichedFavorites.filter((f) => f.completed);
    const totalEps = doneList.reduce((acc, f) => acc + (Number(f.episode_count) || Number(f.watched_ep) || 0), 0);
    return {
      doneCount: doneList.length,
      totalEps,
      unreadRes: reservations.filter((r) => r.online && !r.seen_online).length,
    };
  }, [enrichedFavorites, reservations]);

  const filteredFavorites = useMemo(() => {
    const kw = query.trim().toLowerCase();
    const list = enrichedFavorites.filter((item) => {
      if (favFilter === 'watching' && item.completed) return false;
      if (favFilter === 'done' && !item.completed) return false;
      if (!kw) return true;
      return (
        String(item.series_title || '').toLowerCase().includes(kw) ||
        String(item.sequel_hint || '').toLowerCase().includes(kw)
      );
    });
    // 「全部」视图将未看完短剧置顶排列
    if (favFilter === 'all') {
      return [...list].sort((a, b) => Number(a.completed) - Number(b.completed));
    }
    return list;
  }, [enrichedFavorites, favFilter, query]);

  const filteredReservations = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return reservations.filter((r) => {
      if (reserveFilter === 'waiting' && r.online) return false;
      if (reserveFilter === 'online' && !r.online) return false;
      if (!kw) return true;
      return String(r.series_title || '').toLowerCase().includes(kw);
    });
  }, [reservations, reserveFilter, query]);

  const handleExportBackup = () => {
    try {
      const json = exportWatchBackup();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hongguo-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setCheckMsg('已导出追剧、进度与预约备份 JSON');
    } catch (err) {
      setCheckMsg(`导出失败：${String(err?.message || err)}`);
    }
  };

  const handleImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const res = importWatchBackup(text);
      if (onFavoritesChange) onFavoritesChange(res.favorites);
      setReservations(getReservations());
      setHistoryVersion((v) => v + 1);
      setCheckMsg(`导入完成：收藏 +${res.favAdded} · 进度新增 ${res.added} / 前进更新 ${res.updated} · 跳过 ${res.skipped}`);
    } catch (err) {
      setCheckMsg(`导入失败：${String(err?.message || err)}`);
    }
  };

  const handleCheckReservations = async () => {
    if (!reservations.length || checkingRes) return;
    setCheckingRes(true);
    setCheckMsg('');
    let newlyOnline = 0;
    const next = [];
    for (const r of reservations) {
      if (r.online) {
        next.push(r);
        continue;
      }
      try {
        const d = await getSeriesDetail(r.series_id);
        const cnt = Number(d?.episode_count || d?.total || 0);
        if (cnt > 0) {
          newlyOnline += 1;
          next.push({ ...r, online: true, episode_count: cnt, notified_at: Date.now(), seen_online: false });
        } else {
          next.push(r);
        }
      } catch {
        next.push(r);
      }
    }
    setReservations(updateReservationsList(next));
    setCheckMsg(newlyOnline > 0 ? `检测到 ${newlyOnline} 部预约剧集已上线！` : '暂无新上线的预约剧集');
    setCheckingRes(false);
  };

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
        <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={handleImportFile} className="hidden" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">我的追剧</h2>
            <p className="text-xs text-muted-foreground">
              已看完 <span className="font-semibold text-foreground tabular-nums">{favStats.doneCount}</span> 部 · 共{' '}
              <span className="font-semibold text-foreground tabular-nums">{favStats.totalEps}</span> 集 · 支持最靠前进度 JSON 备份迁移
            </p>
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
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex h-8 items-center gap-1 rounded-md border bg-card px-2.5 text-xs font-medium hover:bg-accent"
              title="导出追剧、进度与预约备份"
            >
              <Download className="h-3.5 w-3.5" />
              导出
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-8 items-center gap-1 rounded-md border bg-card px-2.5 text-xs font-medium hover:bg-accent"
              title="导入备份（最靠前进度优先合并）"
            >
              <Upload className="h-3.5 w-3.5" />
              导入
            </button>
            {onOpenAccount && (
              <button
                type="button"
                onClick={onOpenAccount}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium transition-colors hover:bg-accent"
              >
                <CloudDownload className="h-3.5 w-3.5 text-primary" />
                云端拉取
              </button>
            )}
            {favTab === 'follow' && favorites.length > 0 && (
              <button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checking}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-50"
              >
                {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {checking ? '检查中...' : '检查更新'}
              </button>
            )}
            {favTab === 'reserve' && reservations.length > 0 && (
              <button
                type="button"
                onClick={handleCheckReservations}
                disabled={checkingRes}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium transition-colors hover:bg-accent disabled:opacity-50"
              >
                {checkingRes ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bell className="h-3.5 w-3.5" />}
                {checkingRes ? '检查中...' : '检查上线'}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-card/70 p-1">
            <button
              type="button"
              onClick={() => setFavTab('follow')}
              className={`h-7 rounded-md px-3 text-xs font-medium transition-colors ${favTab === 'follow' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              追剧清单 ({favorites.length})
            </button>
            <button
              type="button"
              onClick={() => setFavTab('reserve')}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${favTab === 'reserve' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <span>我的预约 ({reservations.length})</span>
              {favStats.unreadRes > 0 && (
                <span className="rounded-full bg-emerald-500 px-1.5 text-[10px] font-semibold text-white">{favStats.unreadRes}</span>
              )}
            </button>
          </div>

          {favTab === 'follow' ? (
            <div className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-card/70 p-1 text-xs">
              {[
                { id: 'all', label: '全部（未看置顶）' },
                { id: 'watching', label: '未看完' },
                { id: 'done', label: '已看完' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFavFilter(t.id)}
                  className={`h-7 rounded-md px-2.5 font-medium ${favFilter === t.id ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-card/70 p-1 text-xs">
              {[
                { id: 'all', label: '全部' },
                { id: 'waiting', label: '待上线' },
                { id: 'online', label: '已上线' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setReserveFilter(t.id)}
                  className={`h-7 rounded-md px-2.5 font-medium ${reserveFilter === t.id ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {checkMsg && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-500">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{checkMsg}</span>
          </div>
        )}

        {favTab === 'follow' ? (
          filteredFavorites.length === 0 ? (
            <div className="flex min-h-[260px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
              {favorites.length === 0
                ? '还没有收藏短剧，去「发现热播」挑几部或从账号拉取吧'
                : '未找到匹配的追剧记录'}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {filteredFavorites.map((item) => (
                <div key={item.series_id} className="relative flex flex-col gap-1">
                  <DramaCard
                    drama={item}
                    onSelect={onSelectDrama}
                    isFavorited={true}
                    onToggleFavorite={onToggleFavorite}
                    updateBadge={Number(item.new_episodes) || 0}
                    sequelHint={item.sequel_hint || ''}
                  />
                  {item.completed && (
                    <span className="w-fit rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500">
                      已看完
                    </span>
                  )}
                </div>
              ))}
            </div>
          )
        ) : filteredReservations.length === 0 ? (
          <div className="flex min-h-[260px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
            暂无预约剧集，可在「发现热播 → 上新日历」或剧集多季面板一键预约
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredReservations.map((r) => (
              <div
                key={r.series_id}
                onClick={() => {
                  if (r.online) {
                    setReservations(markReservationSeen(r.series_id));
                    onSelectDrama(r);
                  }
                }}
                className="flex cursor-pointer items-center gap-3 rounded-xl border border-border/70 bg-card/75 p-3 hover:border-primary/40"
              >
                <HistoryCover src={r.cover} title={r.series_title} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <h4 className="truncate text-sm font-medium">{r.series_title}</h4>
                    {r.online && !r.seen_online && (
                      <span className="shrink-0 rounded bg-emerald-500 px-1.5 py-0.2 text-[9.5px] text-white">新上线</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {r.online ? `已上线 · ${r.episode_count || ''} 集` : r.expected_text || '待上线'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const { list } = toggleReservation(r);
                    setReservations(list);
                  }}
                  className="rounded-md border px-2 py-1 text-[11px] text-muted-foreground hover:text-red-400"
                >
                  取消
                </button>
              </div>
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
          {[
            { id: 'all', label: '全部', count: enrichedHistory.length },
            { id: 'watching', label: '未看完' },
            { id: 'done', label: '已看完' },
            { id: 'pending', label: '待观看', count: pendingCount, icon: Sparkles },
          ].map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilterMode(btn.id)}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors ${
                filterMode === btn.id
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {btn.icon && <btn.icon className="h-3 w-3" />}
              {btn.label}
              {btn.count !== undefined && <span className="tabular-nums opacity-80">{btn.count}</span>}
            </button>
          ))}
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
                  {item.completed && !item.fromFavoriteHint && (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                      已看完
                    </span>
                  )}
                  {item.remaining_episodes > 0 && !item.fromFavoriteHint && !item.completed && (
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
