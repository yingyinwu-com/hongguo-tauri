import React, { useCallback, useEffect, useState } from 'react';
import { Flame, Loader2, AlertCircle, ChevronLeft, ChevronRight } from 'lucide-react';
import { browseCatalog } from '../lib/api';
import { getCoverFallbackUrl } from '../lib/coverCache';

const TV_CATEGORIES = [
  { id: 'hot-drama', label: '综合热播' },
  { id: 'hot-real-drama', label: '真人热播' },
  { id: 'hot-comic-drama', label: '漫剧热播' },
  { id: 'hot-ai-drama', label: 'AI 剧热播' },
  { id: 'real-drama', label: '真人剧库' },
  { id: 'comic-drama', label: '漫剧库' },
  { id: 'ai-drama', label: 'AI 剧库' },
];

export default function TvHomePage({ onSelectDrama, largeScale = false }) {
  const [category, setCategory] = useState('hot-drama');
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ results: [], total_pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (cat, pg) => {
    setLoading(true);
    setError('');
    try {
      const res = await browseCatalog({ source: 'hongguo', category: cat, genre: '', page: pg });
      setData({
        results: Array.isArray(res?.results) ? res.results : [],
        total_pages: Math.max(1, Number(res?.total_pages) || 1),
      });
    } catch (err) {
      setError(String(err?.message || err));
      setData({ results: [], total_pages: 1 });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(category, page);
  }, [category, page, load]);

  const switchCategory = (id) => {
    setCategory(id);
    setPage(1);
  };

  const items = data.results || [];

  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-6 px-8 py-6">
      {/* 分类切换 */}
      <div className="flex flex-wrap items-center gap-3">
        {TV_CATEGORIES.map((cat, idx) => {
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              data-tv-focusable="true"
              data-tv-autofocus={idx === 0 ? 'true' : undefined}
              onClick={() => switchCategory(cat.id)}
              className={`tv-focusable h-11 rounded-full px-5 text-[15px] font-semibold ${
                active
                  ? 'bg-primary text-white shadow-lg shadow-primary/35'
                  : 'border border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
              }`}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* 内容网格 */}
      {loading ? (
        <div className="flex min-h-[420px] flex-col items-center justify-center gap-3 text-zinc-400">
          <Loader2 className="h-9 w-9 animate-spin text-primary" />
          <span className="text-base">正在加载片单...</span>
        </div>
      ) : error ? (
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-4 rounded-2xl border border-red-500/30 bg-red-500/10 p-8 text-center">
          <AlertCircle className="h-10 w-10 text-red-400" />
          <p className="max-w-lg text-base text-red-200">{error}</p>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => load(category, page)}
            className="tv-focusable h-12 rounded-xl bg-primary px-6 text-base font-semibold text-white"
          >
            重新加载
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="flex min-h-[320px] items-center justify-center text-lg text-zinc-400">
          当前分类暂无可播剧集
        </div>
      ) : (
        <div
          className={`grid ${
            largeScale
              ? 'grid-cols-2 gap-6 md:grid-cols-3 lg:grid-cols-4'
              : 'grid-cols-3 gap-5 md:grid-cols-4 lg:grid-cols-5'
          }`}
        >
          {items.map((item) => (
            <button
              key={item.series_id}
              type="button"
              data-tv-focusable="true"
              onClick={() => onSelectDrama({ ...item, source: item.source || 'hongguo' })}
              className="tv-focusable group flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/90 text-left"
            >
              <div className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-800">
                {item.cover ? (
                  <img
                    src={item.cover}
                    alt={item.series_title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      const fb = getCoverFallbackUrl(e.currentTarget.src);
                      if (fb && !e.currentTarget.dataset.fbTried) {
                        e.currentTarget.dataset.fbTried = '1';
                        e.currentTarget.src = fb;
                      } else {
                        e.currentTarget.style.visibility = 'hidden';
                      }
                    }}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-sm text-zinc-500">
                    暂无封面
                  </div>
                )}
                {item.rank ? (
                  <span
                    className={`absolute left-3 top-3 rounded-lg px-2.5 py-1 text-xs font-bold text-white tabular-nums ${
                      item.rank <= 3
                        ? 'bg-gradient-to-r from-primary to-orange-400'
                        : 'bg-black/70'
                    }`}
                  >
                    TOP {item.rank}
                  </span>
                ) : null}
                {(item.heat || item.episode_count > 0 || item.episode_label) && (
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/90 via-black/45 to-transparent px-3 pb-2.5 pt-8 text-xs font-medium text-white">
                    {item.heat ? (
                      <span className="inline-flex items-center gap-1 text-amber-300 tabular-nums">
                        <Flame className="h-3.5 w-3.5" />
                        {item.heat}
                      </span>
                    ) : <span />}
                    {(item.episode_count > 0 || item.episode_label) && (
                      <span className="text-zinc-200 tabular-nums">
                        {item.episode_count > 0 ? `${item.episode_count} 集` : item.episode_label}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-1 flex-col justify-center gap-1 px-3.5 py-3">
                <span
                  className={
                    largeScale
                      ? 'line-clamp-2 text-[20px] font-bold leading-snug text-zinc-100'
                      : 'line-clamp-1 text-[16px] font-semibold text-zinc-100'
                  }
                >
                  {item.series_title}
                </span>
                <span className={`line-clamp-1 text-zinc-400 ${largeScale ? 'text-sm' : 'text-xs'}`}>
                  {(item.tags || []).slice(0, 2).join(' · ') || '按确定开始播放'}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* 分页控件 */}
      {!loading && !error && data.total_pages > 1 && (
        <div className="flex items-center justify-center gap-5 pt-2">
          <button
            type="button"
            data-tv-focusable="true"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="tv-focusable inline-flex h-12 items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-6 text-[15px] font-semibold text-white disabled:opacity-35"
          >
            <ChevronLeft className="h-5 w-5" />
            上一页
          </button>
          <span className="text-base font-semibold text-zinc-300 tabular-nums">
            第 {page} / {data.total_pages} 页
          </span>
          <button
            type="button"
            data-tv-focusable="true"
            disabled={page >= data.total_pages}
            onClick={() => setPage((p) => Math.min(data.total_pages, p + 1))}
            className="tv-focusable inline-flex h-12 items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-6 text-[15px] font-semibold text-white disabled:opacity-35"
          >
            下一页
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      )}
    </div>
  );
}
