import React, { useEffect, useState } from 'react';
import { Clock, Heart, Trash2, Play } from 'lucide-react';
import { getFavorites, getWatchHistory, removeWatchHistory } from '../lib/storage';
import { getCoverFallbackUrl } from '../lib/coverCache';

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export default function TvHistoryPage({ favorites, largeScale = false, onToggleFavorite, onSelectDrama }) {
  const [subTab, setSubTab] = useState('history'); // 'history' | 'favorites'
  const [history, setHistory] = useState(() => getWatchHistory());
  const [manageMode, setManageMode] = useState(false);

  useEffect(() => {
    setHistory(getWatchHistory());
  }, [subTab]);

  const list = subTab === 'history' ? history : (Array.isArray(favorites) ? favorites : getFavorites());

  const handleCardClick = (item) => {
    if (manageMode) {
      if (subTab === 'history') {
        setHistory(removeWatchHistory(item.series_id));
      } else {
        onToggleFavorite?.(item);
      }
      return;
    }
    onSelectDrama({ ...item, source: item.source || 'hongguo' });
  };

  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-6 px-8 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-tv-focusable="true"
            data-tv-autofocus="true"
            onClick={() => {
              setSubTab('history');
              setManageMode(false);
            }}
            className={`tv-focusable inline-flex h-12 items-center gap-2 rounded-full px-6 text-[16px] font-semibold ${
              subTab === 'history'
                ? 'bg-primary text-white shadow-lg shadow-primary/35'
                : 'border border-white/10 bg-zinc-900 text-zinc-200'
            }`}
          >
            <Clock className="h-5 w-5" />
            观看记录（{history.length}）
          </button>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => {
              setSubTab('favorites');
              setManageMode(false);
            }}
            className={`tv-focusable inline-flex h-12 items-center gap-2 rounded-full px-6 text-[16px] font-semibold ${
              subTab === 'favorites'
                ? 'bg-primary text-white shadow-lg shadow-primary/35'
                : 'border border-white/10 bg-zinc-900 text-zinc-200'
            }`}
          >
            <Heart className="h-5 w-5" />
            我的收藏（{favorites?.length || 0}）
          </button>
        </div>

        {list.length > 0 && (
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => setManageMode((v) => !v)}
            className={`tv-focusable inline-flex h-12 items-center gap-2 rounded-xl px-5 text-[15px] font-semibold ${
              manageMode
                ? 'bg-red-600 text-white'
                : 'border border-white/15 bg-zinc-900 text-zinc-200'
            }`}
          >
            <Trash2 className="h-5 w-5" />
            {manageMode ? '完成管理（按确定删除）' : '管理删除'}
          </button>
        )}
      </div>

      {list.length === 0 ? (
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/10 bg-zinc-900/50 text-zinc-400">
          {subTab === 'history' ? <Clock className="h-12 w-12 opacity-50" /> : <Heart className="h-12 w-12 opacity-50" />}
          <span className="text-lg">
            {subTab === 'history' ? '还没有观看记录，去首页挑一部开始看吧' : '还没有收藏剧集'}
          </span>
        </div>
      ) : (
        <div
          className={`grid ${
            largeScale
              ? 'grid-cols-2 gap-6 md:grid-cols-3 lg:grid-cols-4'
              : 'grid-cols-3 gap-5 md:grid-cols-4 lg:grid-cols-5'
          }`}
        >
          {list.map((item) => (
            <button
              key={item.series_id}
              type="button"
              data-tv-focusable="true"
              onClick={() => handleCardClick(item)}
              className={`tv-focusable flex flex-col overflow-hidden rounded-2xl border text-left ${
                manageMode ? 'border-red-500/50 bg-red-950/30' : 'border-white/10 bg-zinc-900/90'
              }`}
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
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/90 via-black/45 to-transparent px-3 pb-2.5 pt-8 text-xs font-medium text-white">
                  {subTab === 'history' ? (
                    <span className="tabular-nums text-amber-300">
                      第 {item.episode_index || 1} 集 · {formatClock(item.position || 0)}
                    </span>
                  ) : (
                    <span className="tabular-nums text-zinc-200">
                      {item.episode_count > 0 ? `共 ${item.episode_count} 集` : '已收藏'}
                    </span>
                  )}
                  {manageMode ? (
                    <span className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-bold">删除</span>
                  ) : (
                    <Play className="h-4 w-4 fill-current text-white/90" />
                  )}
                </div>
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
                  {manageMode
                    ? '按确定移除此项'
                    : subTab === 'history'
                    ? `共 ${item.episode_count || '?'} 集 · 按确定续播`
                    : '按确定立即播放'}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
