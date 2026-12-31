import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Loader2, AlertCircle, CheckCircle2, Flame, TrendingUp, Play, Trash2 } from 'lucide-react';
import { browseCatalog, inferDramaSource, prewarmDeviceIdentity, searchAllSources, searchDramas, searchSuggest, SOURCES } from '../lib/api';
import { clearSearchHistory, getPrefs, getSearchHistory, pushSearchHistory, savePrefs } from '../lib/storage';
import DramaCard from '../components/DramaCard.jsx';

const SEARCH_TABS = [{ id: 'all', label: '全源并发' }, ...SOURCES];

const HOT_KEYWORDS = [
  '闪婚', '修仙', '逆袭', '重生', '战神', '甜宠',
  '古装', '豪门', '萌宝', '系统', '年代', '悬疑',
];

export default function SearchPage({ onSelectDrama, favoriteIds, onToggleFavorite, focusSignal = 0 }) {
  const inputRef = useRef(null);
  const [sourceTab, setSourceTab] = useState(() => {
    const saved = getPrefs().defaultSearchSource;
    return SEARCH_TABS.some((t) => t.id === saved) ? saved : 'all';
  });
  const [keyword, setKeyword] = useState('');
  const [activeKeyword, setActiveKeyword] = useState('');
  const [history, setHistory] = useState(() => getSearchHistory());
  const [results, setResults] = useState([]);
  const [sourceStatus, setSourceStatus] = useState([]);
  const [activeSourceFilter, setActiveSourceFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState(null);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  // 未搜索时展示的实时热播排行榜
  const [hotRanks, setHotRanks] = useState([]);
  const [loadingRanks, setLoadingRanks] = useState(true);

  // 实时线上搜索联想状态
  const [suggestions, setSuggestions] = useState([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIdx, setSuggestIdx] = useState(-1);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const suggestSeqRef = useRef(0);
  const skipSuggestRef = useRef(false);
  const blurTimerRef = useRef(null);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [focusSignal]);

  useEffect(() => {
    prewarmDeviceIdentity();
  }, []);

  useEffect(() => {
    if (skipSuggestRef.current) {
      skipSuggestRef.current = false;
      return undefined;
    }
    const kw = String(keyword || '').trim();
    if (!kw) {
      setSuggestions([]);
      setSuggestOpen(false);
      setSuggestIdx(-1);
      setSuggestLoading(false);
      return undefined;
    }
    const seq = ++suggestSeqRef.current;
    const timer = window.setTimeout(() => {
      setSuggestLoading(true);
      searchSuggest(kw)
        .then((res) => {
          if (suggestSeqRef.current !== seq) return;
          const items = Array.isArray(res?.items) ? res.items : [];
          setSuggestions(items);
          setSuggestIdx(-1);
          setSuggestOpen(items.length > 0 && document.activeElement === inputRef.current);
        })
        .catch(() => {
          if (suggestSeqRef.current === seq) {
            setSuggestions([]);
            setSuggestOpen(false);
          }
        })
        .finally(() => {
          if (suggestSeqRef.current === seq) setSuggestLoading(false);
        });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [keyword]);

  useEffect(() => () => {
    if (blurTimerRef.current) window.clearTimeout(blurTimerRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingRanks(true);
    browseCatalog({ source: 'hongguo', category: 'hot-drama', page: 1 })
      .then((res) => {
        if (!cancelled) setHotRanks((res?.results || []).slice(0, 12));
      })
      .catch(() => {
        if (!cancelled) setHotRanks([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingRanks(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const runSearch = async (rawKw, tabOverride) => {
    const kw = String(rawKw ?? keyword).trim();
    const tab = tabOverride || sourceTab;
    if (!kw) return;
    suggestSeqRef.current += 1;
    skipSuggestRef.current = true;
    setSuggestOpen(false);
    setSuggestIdx(-1);
    setKeyword(kw);
    setActiveKeyword(kw);
    setLoading(true);
    setError('');
    setSearched(true);
    setHasMore(false);
    setCursor(null);
    setSourceStatus([]);
    setActiveSourceFilter('all');
    setPage(1);
    setHistory(pushSearchHistory(kw));
    try {
      if (tab === 'all') {
        const res = await searchAllSources(kw);
        setResults(res.results || []);
        setSourceStatus(res.sourceStatus || []);
      } else {
        const res = await searchDramas(kw, 1, null, tab);
        setResults((res.results || []).map((x) => ({ ...x, source: x.source || tab })));
        setHasMore(Boolean(res.has_more));
        setCursor(res.cursor || null);
      }
    } catch (err) {
      setError(String(err?.message || err));
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!hasMore || loadingMore || !activeKeyword || sourceTab === 'all') return;
    const nextPage = page + 1;
    setLoadingMore(true);
    setError('');
    try {
      const res = await searchDramas(activeKeyword, nextPage, cursor, sourceTab);
      const seen = new Set(results.map((x) => x.series_id));
      const merged = [...results];
      for (const item of res.results || []) {
        if (!seen.has(item.series_id)) {
          seen.add(item.series_id);
          merged.push({ ...item, source: item.source || sourceTab });
        }
      }
      setResults(merged);
      setPage(nextPage);
      setHasMore(Boolean(res.has_more));
      setCursor(res.cursor || null);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleTabChange = (tabId) => {
    setSourceTab(tabId);
    savePrefs({ defaultSearchSource: tabId });
    if (activeKeyword) {
      runSearch(activeKeyword, tabId);
    }
  };

  const visibleResults = useMemo(() => {
    if (activeSourceFilter === 'all') return results;
    return results.filter((item) => inferDramaSource(item) === activeSourceFilter);
  }, [results, activeSourceFilter]);

  const onSubmit = (e) => {
    e.preventDefault();
    if (suggestOpen && suggestIdx >= 0 && suggestions[suggestIdx]) {
      runSearch(suggestions[suggestIdx].text);
      return;
    }
    runSearch(keyword);
  };

  const handleInputKeyDown = (e) => {
    if (!suggestOpen || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSuggestIdx((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSuggestIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Escape') {
      setSuggestOpen(false);
      setSuggestIdx(-1);
    }
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">搜索短剧</h2>
          <p className="text-xs text-muted-foreground">支持红果、西饭、河马多源并发检索，单源异常不影响其他结果</p>
        </div>
        <div className="mygo-segmented">
          {SEARCH_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabChange(t.id)}
              data-active={sourceTab === t.id}
              className="mygo-segmented-btn"
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={onSubmit} className="relative flex max-w-2xl gap-2.5">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={inputRef}
            autoFocus
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={handleInputKeyDown}
            onFocus={() => {
              if (blurTimerRef.current) window.clearTimeout(blurTimerRef.current);
              if (suggestions.length > 0 && keyword.trim()) setSuggestOpen(true);
            }}
            onBlur={() => {
              blurTimerRef.current = window.setTimeout(() => setSuggestOpen(false), 150);
            }}
            placeholder="输入短剧名称关键词，如：闪婚、修仙..."
            className="w-full rounded-xl border border-border/80 bg-card/75 py-2.5 pl-10 pr-4 text-sm outline-none ring-primary/35 backdrop-blur-md transition-all focus:border-primary/50 focus:ring-2"
          />
          {suggestOpen && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 overflow-hidden rounded-xl border border-border bg-card py-1 shadow-2xl">
              {suggestions.map((item, idx) => {
                const active = idx === suggestIdx;
                return (
                  <div
                    key={`${item.series_id || 'kw'}-${item.text}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => runSearch(item.text)}
                    className={`flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2 text-xs transition-colors ${
                      active ? 'bg-primary/12 text-primary' : 'text-foreground hover:bg-secondary/75'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {item.series_id ? (
                        <Play className="h-3.5 w-3.5 shrink-0 text-primary/80" />
                      ) : (
                        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{item.text}</p>
                        {item.subtitle && (
                          <p className="truncate text-[10.5px] text-muted-foreground">{item.subtitle}</p>
                        )}
                      </div>
                    </div>
                    {item.series_id && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSuggestOpen(false);
                          onSelectDrama({
                            series_id: item.series_id,
                            series_title: item.text,
                            cover: '',
                            source: 'hongguo',
                          });
                        }}
                        className="shrink-0 rounded-md border border-primary/25 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                      >
                        直达
                      </button>
                    )}
                  </div>
                );
              })}
              {suggestLoading && (
                <div className="flex items-center justify-center gap-1.5 py-1.5 text-[10.5px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>正在更新联想...</span>
                </div>
              )}
            </div>
          )}
        </div>
        <button
          type="submit"
          disabled={loading || !keyword.trim()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-6 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition-all hover:opacity-95 active:scale-[0.98] disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : '搜索'}
        </button>
      </form>

      {/* 热门搜索词与最近搜索 */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-foreground">
            <TrendingUp className="h-3.5 w-3.5 text-primary" />
            热门搜索：
          </span>
          {HOT_KEYWORDS.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => runSearch(item)}
              className="rounded-full border border-border/70 bg-card/80 px-3 py-1 text-xs text-foreground/90 transition-all hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
            >
              {item}
            </button>
          ))}
        </div>

        {history.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-muted-foreground">最近搜索：</span>
            {history.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => runSearch(item)}
                className="rounded-full bg-secondary/70 px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                {item}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setHistory(clearSearchHistory())}
              className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-red-400"
              title="清空搜索历史"
            >
              <Trash2 className="h-3 w-3" />
              清空
            </button>
          </div>
        )}
      </div>

      {sourceStatus.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {sourceStatus.map((s) => {
            const active = activeSourceFilter === s.source;
            const clickable = s.ok && s.count > 0;
            return (
              <button
                key={s.source}
                type="button"
                disabled={!clickable}
                onClick={() => clickable && setActiveSourceFilter(active ? 'all' : s.source)}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-all ${
                  !s.ok
                    ? 'cursor-default border-amber-500/30 bg-amber-500/10 text-amber-500'
                    : active
                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500 hover:border-emerald-500/60 hover:bg-emerald-500/15'
                } ${!clickable && s.ok ? 'opacity-60 cursor-default' : ''}`}
                title={s.error || (clickable ? (active ? '点击恢复全部片源' : `仅查看${s.label}结果`) : '')}
              >
                {s.ok ? <CheckCircle2 className="h-3 w-3" /> : <AlertCircle className="h-3 w-3" />}
                {s.label}：{s.ok ? `${s.count} 条` : '暂不可用'}
              </button>
            );
          })}
          {activeSourceFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setActiveSourceFilter('all')}
              className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              显示全部（{results.length}）
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="flex min-h-[240px] items-center justify-center text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
          {sourceTab === 'all' ? '正在并发检索多个来源...' : '正在搜索...'}
        </div>
      ) : visibleResults.length > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {visibleResults.map((item) => (
              <DramaCard
                key={item.series_id}
                drama={item}
                onSelect={onSelectDrama}
                isFavorited={favoriteIds.has(item.series_id)}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
          </div>
          {hasMore && sourceTab !== 'all' && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-5 py-2 text-xs font-medium transition-colors hover:bg-secondary disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {loadingMore ? '正在加载...' : '加载更多结果'}
              </button>
            </div>
          )}
        </>
      ) : searched && !error ? (
        <div className="flex min-h-[220px] items-center justify-center rounded-2xl border border-dashed text-sm text-muted-foreground">
          没有找到相关短剧，换个关键词或来源试试
        </div>
      ) : (
        /* 未搜索时展示实时热播排行榜 */
        <section className="rounded-2xl border border-border/70 bg-card/65 p-5 backdrop-blur-md">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Flame className="h-4 w-4 text-primary" />
              全网热播排行
            </h3>
            <span className="text-[11px] text-muted-foreground">点击剧集直接播放</span>
          </div>

          {loadingRanks ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl bg-muted/70" />
              ))}
            </div>
          ) : hotRanks.length > 0 ? (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
              {hotRanks.map((item, idx) => {
                const rank = item.rank || idx + 1;
                const isTop3 = rank <= 3;
                return (
                  <button
                    key={item.series_id}
                    type="button"
                    onClick={() => onSelectDrama({ ...item, source: item.source || 'hongguo' })}
                    className="group flex items-center gap-3 rounded-xl border border-transparent bg-background/50 p-2 text-left transition-all hover:border-primary/40 hover:bg-background"
                  >
                    <span
                      className={`w-6 shrink-0 text-center text-sm font-bold tabular-nums ${
                        isTop3 ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      {rank}
                    </span>
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded-lg bg-muted">
                      {item.cover && (
                        <img
                          src={item.cover}
                          alt={item.series_title}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-foreground group-hover:text-primary">
                        {item.series_title}
                      </p>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                        {item.heat && (
                          <span className="inline-flex items-center gap-0.5 text-amber-500 tabular-nums">
                            <Flame className="h-3 w-3" />
                            {item.heat}
                          </span>
                        )}
                        {(item.episode_label || item.episode_count > 0) && (
                          <span className="tabular-nums">
                            {item.episode_label || `共 ${item.episode_count} 集`}
                          </span>
                        )}
                      </div>
                    </div>
                    <Play className="mr-1 h-4 w-4 shrink-0 text-primary opacity-0 transition-opacity group-hover:opacity-100" />
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="py-6 text-center text-xs text-muted-foreground">热播排行暂不可用</p>
          )}
        </section>
      )}
    </div>
  );
}
