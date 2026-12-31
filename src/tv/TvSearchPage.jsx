import React, { useCallback, useState } from 'react';
import { Search, Delete, Trash2, Loader2, Flame, AlertCircle } from 'lucide-react';
import { searchAllSources } from '../lib/api';
import { getCoverFallbackUrl } from '../lib/coverCache';
import { clearSearchHistory, getSearchHistory, pushSearchHistory } from '../lib/storage';

const HOT_KEYWORDS = [
  '闪婚', '修仙', '逆袭', '重生', '战神', '甜宠',
  '古装', '豪门', '萌宝', '系统', '年代', '悬疑',
];

const ALPHA_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('');

export default function TvSearchPage({ onSelectDrama, largeScale = false }) {
  const [keyword, setKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  const [history, setHistory] = useState(() => getSearchHistory());
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const runSearch = useCallback(async (rawKw) => {
    const kw = String(rawKw || '').trim();
    if (!kw) return;
    setKeyword(kw);
    setActiveKeyword(kw);
    setHistory(pushSearchHistory(kw));
    setLoading(true);
    setError('');
    try {
      const res = await searchAllSources(kw);
      setResults(Array.isArray(res?.results) ? res.results : []);
    } catch (err) {
      setError(String(err?.message || err));
      setResults([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const appendChar = (ch) => {
    setKeyword((prev) => `${prev}${ch}`);
  };

  const handleBackspace = () => {
    setKeyword((prev) => prev.slice(0, -1));
  };

  const handleClearInput = () => {
    setKeyword('');
    setActiveKeyword('');
    setResults([]);
    setError('');
  };

  const handleClearHistory = () => {
    setHistory(clearSearchHistory());
  };

  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-6 px-8 py-6">
      {/* 搜索框 + 主操作 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(keyword);
        }}
        className="flex flex-wrap items-center gap-3"
      >
        <div className="relative min-w-[280px] flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            data-tv-focusable="true"
            data-tv-autofocus="true"
            placeholder="输入剧名、拼音或关键词..."
            className="tv-focusable h-14 w-full rounded-2xl border border-white/15 bg-zinc-900 pl-12 pr-4 text-lg text-white placeholder:text-zinc-500"
          />
        </div>
        <button
          type="submit"
          data-tv-focusable="true"
          className="tv-focusable inline-flex h-14 items-center gap-2 rounded-2xl bg-primary px-8 text-[17px] font-bold text-white"
        >
          <Search className="h-5 w-5" />
          搜索
        </button>
        <button
          type="button"
          data-tv-focusable="true"
          onClick={handleBackspace}
          className="tv-focusable inline-flex h-14 items-center gap-2 rounded-2xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-200"
        >
          <Delete className="h-5 w-5" />
          退格
        </button>
        <button
          type="button"
          data-tv-focusable="true"
          onClick={handleClearInput}
          className="tv-focusable inline-flex h-14 items-center gap-2 rounded-2xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-200"
        >
          <Trash2 className="h-5 w-5" />
          清空
        </button>
      </form>

      {/* 遥控器 A-Z / 0-9 虚拟键盘 */}
      <div className="rounded-2xl border border-white/10 bg-zinc-900/70 p-4">
        <div className="grid grid-cols-9 gap-2 sm:grid-cols-12">
          {ALPHA_KEYS.map((ch) => (
            <button
              key={ch}
              type="button"
              data-tv-focusable="true"
              onClick={() => appendChar(ch)}
              className="tv-focusable flex h-11 items-center justify-center rounded-xl border border-white/10 bg-zinc-800/90 text-base font-bold text-zinc-100 hover:bg-zinc-700"
            >
              {ch}
            </button>
          ))}
        </div>
      </div>

      {/* 热门关键词 & 最近搜索 */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="mr-1 inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-400">
            <Flame className="h-4 w-4 text-primary" />
            热搜词
          </span>
          {HOT_KEYWORDS.map((kw) => (
            <button
              key={kw}
              type="button"
              data-tv-focusable="true"
              onClick={() => runSearch(kw)}
              className="tv-focusable h-11 rounded-full border border-white/10 bg-zinc-900 px-5 text-[15px] font-medium text-zinc-200 hover:bg-zinc-800"
            >
              {kw}
            </button>
          ))}
        </div>

        {history.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="mr-1 text-sm font-semibold text-zinc-400">最近搜索</span>
            {history.slice(0, 8).map((kw) => (
              <button
                key={kw}
                type="button"
                data-tv-focusable="true"
                onClick={() => runSearch(kw)}
                className="tv-focusable h-10 rounded-full border border-white/10 bg-zinc-800/80 px-4 text-sm text-zinc-200"
              >
                {kw}
              </button>
            ))}
            <button
              type="button"
              data-tv-focusable="true"
              onClick={handleClearHistory}
              className="tv-focusable h-10 rounded-full border border-red-500/30 bg-red-500/10 px-4 text-sm font-medium text-red-300"
            >
              清空记录
            </button>
          </div>
        )}
      </div>

      {/* 搜索结果 */}
      {loading ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <span className="text-base">正在全网并发检索「{activeKeyword}」...</span>
        </div>
      ) : error ? (
        <div className="flex items-center gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-base text-red-200">
          <AlertCircle className="h-6 w-6 shrink-0" />
          <span>{error}</span>
        </div>
      ) : activeKeyword && results.length === 0 ? (
        <div className="flex min-h-[200px] items-center justify-center text-lg text-zinc-400">
          未找到与「{activeKeyword}」相关的剧集，换个关键词试试
        </div>
      ) : results.length > 0 ? (
        <div className="flex flex-col gap-4">
          <h2 className="text-lg font-bold text-zinc-200">
            「{activeKeyword}」共找到 {results.length} 部
          </h2>
          <div
            className={`grid ${
              largeScale
                ? 'grid-cols-2 gap-6 md:grid-cols-3 lg:grid-cols-4'
                : 'grid-cols-3 gap-5 md:grid-cols-4 lg:grid-cols-5'
            }`}
          >
            {results.map((item) => (
              <button
                key={item.series_id}
                type="button"
                data-tv-focusable="true"
                onClick={() => onSelectDrama({ ...item, source: item.source || 'hongguo' })}
                className="tv-focusable flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/90 text-left"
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
                  {(item.episode_count > 0 || item.episode_label) && (
                    <span className="absolute bottom-2.5 right-2.5 rounded-lg bg-black/75 px-2 py-0.5 text-xs font-medium text-zinc-100 tabular-nums">
                      {item.episode_count > 0 ? `${item.episode_count} 集` : item.episode_label}
                    </span>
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
        </div>
      ) : null}
    </div>
  );
}
