import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flame, Search, Clock, Play, LogOut, Type } from 'lucide-react';
import { getFavorites, getPrefs, savePrefs, toggleFavorite } from '../lib/storage';
import { isAndroidTvNative, setAndroidImmersiveFullscreen, setManualTvMode } from '../lib/nativePlayer';
import { focusFirstIn, useTvNavigation } from './useTvNavigation';
import TvHomePage from './TvHomePage.jsx';
import TvSearchPage from './TvSearchPage.jsx';
import TvHistoryPage from './TvHistoryPage.jsx';
import TvPlayerPage from './TvPlayerPage.jsx';

const TV_TABS = [
  { id: 'home', label: '首页热播', icon: Flame },
  { id: 'search', label: '搜索', icon: Search },
  { id: 'history', label: '追剧历史', icon: Clock },
];

function formatClockNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function TvApp() {
  const [activeTab, setActiveTab] = useState('home');
  const [selectedDrama, setSelectedDrama] = useState(null);
  const [favorites, setFavorites] = useState(() => getFavorites());
  const [largeScale, setLargeScale] = useState(() => Boolean(getPrefs().tvLargeScale));
  const [clock, setClock] = useState(() => formatClockNow());
  const [toast, setToast] = useState('');

  const rootRef = useRef(null);
  const mainRef = useRef(null);
  const isRealTv = isAndroidTvNative();

  const favoriteIds = useMemo(
    () => new Set(favorites.map((item) => item.series_id)),
    [favorites]
  );

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2000);
  }, []);

  useEffect(() => {
    document.documentElement.classList.remove('theme-ink');
    document.documentElement.classList.add('dark');
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setClock(formatClockNow()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // 切页或开关播放器后把遥控器焦点放到默认元素
  useEffect(() => {
    const t = setTimeout(() => focusFirstIn(mainRef.current), 60);
    return () => clearTimeout(t);
  }, [activeTab, selectedDrama?.series_id]);

  const handleToggleFavorite = useCallback((drama) => {
    const { list, favorited } = toggleFavorite(drama);
    setFavorites(list);
    showToast(favorited ? '已加入收藏' : '已取消收藏');
  }, [showToast]);

  const handleBack = useCallback(() => {
    if (selectedDrama) {
      setSelectedDrama(null);
      return;
    }
    if (activeTab !== 'home') {
      setActiveTab('home');
      return;
    }
    showToast('已在首页，按系统返回键退出应用');
  }, [selectedDrama, activeTab, showToast]);

  useTvNavigation({
    containerRef: rootRef,
    onBack: handleBack,
    enabled: true,
  });

  useEffect(() => {
    if (isAndroidTvNative()) {
      setAndroidImmersiveFullscreen(true);
    }
    return () => {
      if (!isAndroidTvNative()) {
        setAndroidImmersiveFullscreen(false);
      }
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 flex h-[100dvh] w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100 select-none"
    >
      {/* 精简 TV 顶栏（仅保留 首页热播 / 搜索 / 追剧历史） */}
      <header className="flex h-20 shrink-0 items-center justify-between gap-6 border-b border-white/10 bg-zinc-950/95 px-8">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-3 pr-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-primary via-rose-500 to-orange-400 text-white shadow-lg shadow-primary/30">
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            </div>
            <div className="leading-tight">
              <div className="text-lg font-bold tracking-tight">红果极速版</div>
              <div className="text-xs font-medium text-zinc-400">TV 影院版</div>
            </div>
          </div>

          <nav className="flex items-center gap-3">
            {TV_TABS.map(({ id, label, icon: Icon }) => {
              const active = !selectedDrama && activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    setSelectedDrama(null);
                    setActiveTab(id);
                  }}
                  className={`tv-focusable inline-flex h-12 items-center gap-2 rounded-xl px-5 text-[16px] font-semibold ${
                    active
                      ? 'bg-white text-zinc-950 shadow-lg'
                      : 'border border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  }`}
                >
                  <Icon className={`h-5 w-5 ${active ? 'text-primary' : 'text-zinc-400'}`} />
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-4">
          <span className="hidden text-xs text-zinc-400 xl:inline">
            方向键移动 · 确定选择 · 返回键退出
          </span>
          <span className="text-lg font-semibold tabular-nums text-zinc-200">{clock}</span>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => {
              const next = !largeScale;
              setLargeScale(next);
              savePrefs({ tvLargeScale: next });
              showToast(next ? '已切换至远距离大字模式' : '已切换回标准视图');
            }}
            className={`tv-focusable inline-flex h-11 items-center gap-1.5 rounded-xl border px-4 text-sm font-medium ${
              largeScale
                ? 'border-primary/60 bg-primary/20 text-white'
                : 'border-white/15 bg-zinc-900 text-zinc-200'
            }`}
          >
            <Type className="h-4 w-4" />
            {largeScale ? '大字模式' : '标准字号'}
          </button>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => setManualTvMode(false)}
            className="tv-focusable inline-flex h-11 items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-4 text-sm font-medium text-zinc-200"
          >
            <LogOut className="h-4 w-4" />
            {isRealTv ? '切回完整版' : '退出 TV 模式'}
          </button>
        </div>
      </header>

      {/* 主内容区 */}
      <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto pb-8">
        {selectedDrama ? (
          <TvPlayerPage
            drama={selectedDrama}
            largeScale={largeScale}
            isFavorited={favoriteIds.has(selectedDrama.series_id)}
            onToggleFavorite={handleToggleFavorite}
            onSwitchDrama={(next) => setSelectedDrama(next)}
            onBack={() => setSelectedDrama(null)}
          />
        ) : activeTab === 'home' ? (
          <TvHomePage onSelectDrama={setSelectedDrama} largeScale={largeScale} />
        ) : activeTab === 'search' ? (
          <TvSearchPage onSelectDrama={setSelectedDrama} largeScale={largeScale} />
        ) : (
          <TvHistoryPage
            favorites={favorites}
            largeScale={largeScale}
            onToggleFavorite={handleToggleFavorite}
            onSelectDrama={setSelectedDrama}
          />
        )}
      </main>

      {toast && (
        <div className="pointer-events-none fixed bottom-8 left-1/2 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-zinc-900/95 px-6 py-2.5 text-base font-medium text-white shadow-2xl">
          {toast}
        </div>
      )}
    </div>
  );
}
