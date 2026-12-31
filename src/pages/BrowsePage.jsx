import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, AlertCircle, Play, Heart, Flame, CalendarDays, Bell } from 'lucide-react';
import { browseCatalog, getNewReleases } from '../lib/api';
import { getReservations, toggleReservation } from '../lib/storage';
import DramaCard from '../components/DramaCard.jsx';

const HONGGUO_CATEGORIES = [
  { id: 'hot-drama', label: '综合热播榜' },
  { id: 'hot-real-drama', label: '真人热播' },
  { id: 'hot-comic-drama', label: '漫剧热播' },
  { id: 'hot-ai-drama', label: 'AI 剧热播' },
  { id: 'new-releases', label: '上新日历' },
  { id: 'real-drama', label: '真人剧库' },
  { id: 'comic-drama', label: '漫剧库' },
  { id: 'ai-drama', label: 'AI 剧库' },
];

const CALENDAR_SLICE_SIZE = 36;

function todayShanghaiKey() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function BrowsePage({ onSelectDrama, favoriteIds, onToggleFavorite, refreshSignal = 0 }) {
  const source = 'hongguo';
  const [category, setCategory] = useState('hot-drama');
  const [genre, setGenre] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ results: [], genres: [], total_pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // 上新日历状态（支持 15 天完整排期与分片渐进渲染）
  const [releaseDate, setReleaseDate] = useState('');
  const [releaseKind, setReleaseKind] = useState('all'); // all | real | comic | ai
  const [releaseData, setReleaseData] = useState({ dates: [], items: [] });
  const [calendarVisibleCount, setCalendarVisibleCount] = useState(CALENDAR_SLICE_SIZE);
  const [reservedIds, setReservedIds] = useState(() => new Set(getReservations().map((r) => r.series_id)));
  const calendarSentinelRef = useRef(null);

  // Hero 轮播：前 3 部自动切换，点击右侧海报立即切换
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);

  const load = useCallback(async (cat, gen, pg, rDate, rKind) => {
    setLoading(true);
    setError('');
    try {
      if (cat === 'new-releases') {
        const res = await getNewReleases({ date: rDate, kind: rKind });
        setReleaseData({ dates: res.dates || [], items: res.items || [] });
        setCalendarVisibleCount(CALENDAR_SLICE_SIZE);
        if (!rDate && res.date) setReleaseDate(res.date);
        setData({ results: [], genres: [], total_pages: 1 });
      } else {
        const res = await browseCatalog({ source: 'hongguo', category: cat, genre: gen, page: pg });
        setData(res);
        setHeroIndex(0);
      }
    } catch (err) {
      setError(String(err?.message || err));
      setData({ results: [], genres: [], total_pages: 1 });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(category, genre, page, releaseDate, releaseKind);
  }, [category, genre, page, releaseDate, releaseKind, refreshSignal, load]);

  const handleReserveToggle = (item) => {
    const { list } = toggleReservation(item);
    setReservedIds(new Set(list.map((r) => r.series_id)));
  };

  const isCalendar = category === 'new-releases';
  const todayKey = todayShanghaiKey();
  const calendarItems = releaseData.items || [];
  const visibleCalendarItems = calendarItems.slice(0, calendarVisibleCount);
  const remainingCalendarCount = Math.max(0, calendarItems.length - visibleCalendarItems.length);

  useEffect(() => {
    if (!isCalendar || remainingCalendarCount <= 0 || !calendarSentinelRef.current) return undefined;
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setCalendarVisibleCount((c) => Math.min(calendarItems.length, c + CALENDAR_SLICE_SIZE));
        }
      },
      { rootMargin: '240px' }
    );
    observer.observe(calendarSentinelRef.current);
    return () => observer.disconnect();
  }, [isCalendar, remainingCalendarCount, calendarItems.length]);
  const showHero = !loading && !isCalendar && page === 1 && (data.results?.length || 0) >= 3;
  const heroItems = showHero ? data.results.slice(0, 3) : [];
  const gridItems = showHero ? data.results.slice(3) : (data.results || []);
  const activeHero = heroItems[heroIndex % Math.max(1, heroItems.length)] || null;
  const heroFavorited = activeHero ? favoriteIds.has(activeHero.series_id) : false;

  useEffect(() => {
    if (!showHero || heroPaused) return undefined;
    const timer = setInterval(() => {
      setHeroIndex((idx) => (idx + 1) % 3);
    }, 5000);
    return () => clearInterval(timer);
  }, [showHero, heroPaused]);

  const switchCategory = (id) => {
    setCategory(id);
    setGenre('');
    setPage(1);
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-5 p-6">
      {/* 电影级三图自动轮播 Hero 焦点横幅（列表中自动隐藏前三部） */}
      {showHero && activeHero && (
        <section
          onMouseEnter={() => setHeroPaused(true)}
          onMouseLeave={() => setHeroPaused(false)}
          onClick={() => onSelectDrama({ ...activeHero, source: activeHero.source || source })}
          className="group relative flex min-h-[240px] cursor-pointer items-center overflow-hidden rounded-2xl border border-white/10 bg-zinc-950 p-6 text-white shadow-xl"
        >
          {activeHero.cover && (
            <img
              key={activeHero.series_id}
              src={activeHero.cover}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-2xl transition-all duration-700"
            />
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-zinc-950/95 via-zinc-950/75 to-zinc-950/40" />

          <div className="relative z-10 flex w-full flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
            {/* 左侧当前激活剧集信息 */}
            <div className="flex min-w-0 max-w-xl flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-primary to-orange-400 px-2.5 py-0.5 font-semibold text-white shadow-sm tabular-nums">
                  {activeHero.rank ? `榜单 TOP ${activeHero.rank}` : `精选 #${heroIndex + 1}`}
                </span>
                {activeHero.heat && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-0.5 font-medium text-amber-300 backdrop-blur-md tabular-nums">
                    <Flame className="h-3 w-3" />
                    {activeHero.heat}
                  </span>
                )}
                {(activeHero.episode_label || activeHero.episode_count > 0) && (
                  <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-white/85 backdrop-blur-md tabular-nums">
                    {activeHero.episode_label || `共 ${activeHero.episode_count} 集`}
                  </span>
                )}
              </div>

              <h1 className="line-clamp-2 text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {activeHero.series_title}
              </h1>

              {activeHero.tags?.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeHero.tags.slice(0, 4).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] text-white/80 backdrop-blur-sm"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectDrama({ ...activeHero, source: activeHero.source || source });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-5 py-2 text-xs font-semibold text-zinc-950 shadow-md transition-transform hover:scale-[1.02] active:scale-[0.98]"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  立即观看
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite({ ...activeHero, source: activeHero.source || source });
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 text-xs font-medium backdrop-blur-md transition-colors ${
                    heroFavorited
                      ? 'border-primary/60 bg-primary/25 text-white'
                      : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                  }`}
                >
                  <Heart className={`h-3.5 w-3.5 ${heroFavorited ? 'fill-current text-primary' : ''}`} />
                  {heroFavorited ? '已收藏' : '加入收藏'}
                </button>
              </div>

              {/* 轮播指示点 */}
              <div className="flex items-center gap-1.5 pt-1">
                {heroItems.map((item, idx) => (
                  <button
                    key={item.series_id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHeroIndex(idx);
                    }}
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      idx === heroIndex ? 'w-6 bg-primary' : 'w-2 bg-white/30 hover:bg-white/60'
                    }`}
                    title={item.series_title}
                  />
                ))}
              </div>
            </div>

            {/* 右侧直接横排 3 张焦点海报，点击切换幻灯片 */}
            <div className="flex shrink-0 items-center gap-3">
              {heroItems.map((item, idx) => {
                const isActive = idx === heroIndex;
                return (
                  <button
                    key={item.series_id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isActive) {
                        onSelectDrama({ ...item, source: item.source || source });
                      } else {
                        setHeroIndex(idx);
                      }
                    }}
                    title={isActive ? `点击播放《${item.series_title}》` : `切换到《${item.series_title}》`}
                    className={`relative overflow-hidden rounded-xl transition-all duration-300 ${
                      isActive
                        ? 'h-48 w-36 scale-100 ring-2 ring-primary shadow-2xl shadow-primary/30'
                        : 'h-40 w-28 opacity-55 ring-1 ring-white/15 hover:opacity-85 hover:scale-[1.03]'
                    }`}
                  >
                    {item.cover ? (
                      <img
                        src={item.cover}
                        alt={item.series_title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center bg-zinc-800 text-xs text-zinc-400">
                        暂无封面
                      </div>
                    )}
                    <span
                      className={`absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums backdrop-blur-md ${
                        isActive ? 'bg-primary text-white' : 'bg-black/60 text-white/90'
                      }`}
                    >
                      #{item.rank || idx + 1}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* 分类胶囊（红果） */}
      {source === 'hongguo' && (
        <div className="flex flex-wrap gap-1.5">
          {HONGGUO_CATEGORIES.map((c) => {
            const active = category === c.id;
            return (
              <button
                key={c.id}
                onClick={() => switchCategory(c.id)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/30'
                    : 'bg-secondary/70 text-muted-foreground hover:bg-secondary hover:text-foreground'
                }`}
              >
                {c.label}
              </button>
            );
          })}
        </div>
      )}

      {/* 上新日历日期与类型筛选 */}
      {isCalendar && (
        <div className="space-y-3 rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            <CalendarDays className="mr-1 h-4 w-4 shrink-0 text-primary" />
            {(releaseData.dates || []).map((d) => {
              const active = releaseDate === d;
              const isToday = d === todayKey;
              const isFuture = d > todayKey;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setReleaseDate(d)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                    active
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : isFuture
                      ? 'border border-dashed border-border/70 bg-secondary/40 text-muted-foreground hover:text-foreground'
                      : 'bg-secondary/70 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span>{d.slice(5)}</span>
                  {isToday && (
                    <span className={`rounded px-1 text-[9px] font-semibold ${active ? 'bg-white/20 text-white' : 'bg-primary/15 text-primary'}`}>
                      今日
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'all', label: '全部类型' },
                { id: 'real', label: '真人剧' },
                { id: 'comic', label: '漫剧' },
                { id: 'ai', label: 'AI 剧' },
              ].map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setReleaseKind(k.id)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                    releaseKind === k.id
                      ? 'bg-foreground text-background'
                      : 'bg-secondary/60 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {k.label}
                </button>
              ))}
            </div>
            {!loading && calendarItems.length > 0 && (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                共 {calendarItems.length} 部排期
              </span>
            )}
          </div>
          {!loading && visibleCalendarItems.length > 0 && (
            <>
              <div className="grid grid-cols-2 gap-x-4 gap-y-5 pt-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {visibleCalendarItems.map((item) => {
                  const reserved = reservedIds.has(item.series_id);
                  return (
                    <div
                      key={item.series_id}
                      style={{ contentVisibility: 'auto', containIntrinsicSize: '200px 320px' }}
                      className="flex flex-col gap-1.5"
                    >
                      <DramaCard
                        drama={item}
                        onSelect={onSelectDrama}
                        isFavorited={favoriteIds.has(item.series_id)}
                        onToggleFavorite={onToggleFavorite}
                      />
                      <div className="flex items-center justify-between gap-1 px-0.5 text-[10px]">
                        <span
                          className={`truncate ${
                            item.online
                              ? 'text-muted-foreground'
                              : 'rounded bg-amber-500/12 px-1.5 py-0.5 font-medium text-amber-500'
                          }`}
                        >
                          {item.online ? '已上线' : item.expected_text || '待上线'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleReserveToggle(item)}
                          className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-medium transition-colors ${
                            reserved
                              ? 'bg-emerald-500/15 text-emerald-500'
                              : 'bg-secondary text-foreground hover:bg-primary hover:text-primary-foreground'
                          }`}
                        >
                          <Bell className="h-2.5 w-2.5" />
                          {reserved ? '已约' : '预约'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              {remainingCalendarCount > 0 && (
                <div ref={calendarSentinelRef} className="flex justify-center pt-3">
                  <button
                    type="button"
                    onClick={() => setCalendarVisibleCount((c) => Math.min(calendarItems.length, c + CALENDAR_SLICE_SIZE))}
                    className="rounded-lg border border-border/80 bg-card px-4 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary tabular-nums"
                  >
                    加载更多（剩余 {remainingCalendarCount} 部）
                  </button>
                </div>
              )}
            </>
          )}
          {!loading && calendarItems.length === 0 && (
            <div className="py-12 text-center text-xs text-muted-foreground">当前日期与类型暂无上新内容</div>
          )}
        </div>
      )}

      {/* 题材筛选 */}
      {!isCalendar && data.genres?.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-border/60 pb-3">
          <button
            onClick={() => { setGenre(''); setPage(1); }}
            className={`rounded-md px-2.5 py-1 text-[11px] transition-colors ${
              genre === ''
                ? 'bg-primary/15 font-medium text-primary'
                : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
            }`}
          >
            全部题材
          </button>
          {data.genres.slice(0, 24).map((g) => (
            <button
              key={g.slug}
              onClick={() => { setGenre(g.slug); setPage(1); }}
              className={`rounded-md px-2.5 py-1 text-[11px] transition-colors ${
                genre === g.slug
                  ? 'bg-primary/15 font-medium text-primary'
                  : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
              }`}
            >
              {g.label}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 骨架屏 / 无框海报网格 */}
      {loading ? (
        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="flex flex-col gap-2">
              <div className="aspect-[3/4] animate-pulse rounded-xl bg-muted/80" />
              <div className="h-3.5 w-4/5 animate-pulse rounded bg-muted/80" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-muted/60" />
            </div>
          ))}
        </div>
      ) : gridItems.length > 0 ? (
        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {gridItems.map((item) => (
            <DramaCard
              key={item.series_id}
              drama={{ ...item, source: item.source || source }}
              onSelect={onSelectDrama}
              isFavorited={favoriteIds.has(item.series_id)}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </div>
      ) : !error && !showHero ? (
        <div className="flex min-h-[260px] items-center justify-center rounded-2xl border border-dashed text-sm text-muted-foreground">
          暂无可展示的短剧数据
        </div>
      ) : null}

      {/* 分页 */}
      {!loading && (data.total_pages > 1 || data.has_more) && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-lg border bg-card px-3.5 py-1.5 text-xs font-medium transition-colors hover:bg-secondary disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            上一页
          </button>
          <span className="text-xs text-muted-foreground tabular-nums">
            第 {page} 页{data.total_pages > page ? ` / 共 ${data.total_pages} 页` : ''}
          </span>
          <button
            disabled={data.total_pages <= page && !data.has_more}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex items-center gap-1 rounded-lg border bg-card px-3.5 py-1.5 text-xs font-medium transition-colors hover:bg-secondary disabled:opacity-40"
          >
            下一页
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
