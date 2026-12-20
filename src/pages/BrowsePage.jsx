import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ChevronLeft, ChevronRight, AlertCircle, Play, Heart, Flame, UserCircle2, ExternalLink, Copy, Check, X } from 'lucide-react';
import { browseCatalog, openExternalUrl, SOURCES } from '../lib/api';
import DramaCard from '../components/DramaCard.jsx';

const SOURCE_OFFICIAL_META = {
  xifan: {
    name: '西饭短剧',
    url: 'https://www.kuaishou.com/',
    desc: '西饭当前仅接入公开免费集直连，暂不支持在本应用内登录或解锁付费集。如需观看锁定集数，请前往官方端登录观看。',
  },
  hema: {
    name: '河马短剧',
    url: 'https://www.kuaikaw.cn/',
    desc: '河马当前仅接入公开免费集直连，暂不支持在本应用内登录或解锁付费集。如需观看锁定集数，请前往河马官方端登录观看。',
  },
};

const HONGGUO_CATEGORIES = [
  { id: 'hot-drama', label: '综合热播榜' },
  { id: 'hot-real-drama', label: '真人热播' },
  { id: 'hot-comic-drama', label: '漫剧热播' },
  { id: 'hot-ai-drama', label: 'AI 剧热播' },
  { id: 'real-drama', label: '真人剧库' },
  { id: 'comic-drama', label: '漫剧库' },
  { id: 'ai-drama', label: 'AI 剧库' },
];

export default function BrowsePage({ onSelectDrama, favoriteIds, onToggleFavorite, accountStatus, onOpenAccount }) {
  const [source, setSource] = useState('hongguo');
  const [category, setCategory] = useState('hot-drama');
  const [genre, setGenre] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ results: [], genres: [], total_pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Hero 轮播：前 3 部自动切换，点击右侧海报立即切换
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [thirdPartyModal, setThirdPartyModal] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [openErr, setOpenErr] = useState('');

  const load = useCallback(async (src, cat, gen, pg) => {
    setLoading(true);
    setError('');
    try {
      const res = await browseCatalog({ source: src, category: cat, genre: gen, page: pg });
      setData(res);
      setHeroIndex(0);
    } catch (err) {
      setError(String(err?.message || err));
      setData({ results: [], genres: [], total_pages: 1 });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(source, category, genre, page);
  }, [source, category, genre, page, load]);

  const showHero = !loading && page === 1 && (data.results?.length || 0) >= 3;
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

  const switchSource = (srcId) => {
    setSource(srcId);
    setGenre('');
    setPage(1);
  };

  const switchCategory = (id) => {
    setCategory(id);
    setGenre('');
    setPage(1);
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 p-6">
      {/* 顶部控制条：来源分段 + 刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="mygo-segmented">
          {SOURCES.map((s) => (
            <button
              key={s.id}
              onClick={() => switchSource(s.id)}
              data-active={source === s.id}
              className="mygo-segmented-btn"
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {source === 'hongguo' ? (
            <button
              type="button"
              onClick={() => onOpenAccount?.()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-3 text-xs font-medium text-foreground backdrop-blur-md transition-colors hover:bg-secondary"
            >
              {accountStatus?.signed_in && accountStatus.account?.avatar_url ? (
                <img
                  src={accountStatus.account.avatar_url}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="h-4 w-4 rounded-full object-cover"
                />
              ) : (
                <UserCircle2 className={`h-3.5 w-3.5 ${accountStatus?.signed_in ? 'text-emerald-500' : 'text-primary'}`} />
              )}
              <span className="max-w-[96px] truncate">
                {accountStatus?.signed_in && accountStatus.account
                  ? accountStatus.account.nickname
                  : '登录红果'}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setCopiedUrl(false);
                setOpenErr('');
                setThirdPartyModal(SOURCE_OFFICIAL_META[source] || SOURCE_OFFICIAL_META.hema);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-3 text-xs font-medium text-foreground backdrop-blur-md transition-colors hover:bg-secondary"
              title="查看官方端登录说明"
            >
              <ExternalLink className="h-3.5 w-3.5 text-primary" />
              <span>{source === 'xifan' ? '登录西饭' : '登录河马'}</span>
            </button>
          )}

          <button
            onClick={() => load(source, category, genre, page)}
            disabled={loading}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-3 text-xs font-medium text-foreground backdrop-blur-md transition-colors hover:bg-secondary disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新片单
          </button>
        </div>
      </div>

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

      {/* 题材筛选 */}
      {data.genres?.length > 0 && (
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

      {/* 西饭/河马官方端登录说明弹窗 */}
      {thirdPartyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 text-foreground shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{thirdPartyModal.name} · 官方端登录</h3>
              <button
                type="button"
                onClick={() => setThirdPartyModal(null)}
                className="rounded p-1 text-muted-foreground hover:bg-accent"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{thirdPartyModal.desc}</p>
            <div className="mt-3 rounded-lg border bg-background/70 px-3 py-2 text-[11px] text-muted-foreground break-all">
              {thirdPartyModal.url}
            </div>
            {openErr && <p className="mt-2 text-[11px] text-red-400">{openErr}</p>}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(thirdPartyModal.url).catch(() => {});
                  setCopiedUrl(true);
                  setTimeout(() => setCopiedUrl(false), 1800);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs hover:bg-accent"
              >
                {copiedUrl ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedUrl ? '已复制' : '复制网址'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenErr('');
                  openExternalUrl(thirdPartyModal.url).catch((err) => {
                    setOpenErr(String(err?.message || '无法自动拉起浏览器，请复制网址手动打开'));
                  });
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                浏览器打开
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
