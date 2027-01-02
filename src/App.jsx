import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Flame,
  Search,
  Clock,
  Heart,
  Download,
  Settings,
  Play,
  Loader2,
  Sparkles,
  Activity,
  UserCircle2,
  ArrowUpCircle,
  RefreshCw,
  Clapperboard,
  PanelLeftClose,
  PanelLeftOpen,
  Tv,
} from 'lucide-react';
import { checkForUpdates, getAccountStatus, refreshAccountProfile } from './lib/api';
import { getFavorites, getPrefs, getReservations, markFavoriteSeen, savePrefs, toggleFavorite } from './lib/storage';
import { setManualTvMode } from './lib/nativePlayer';
const AccountModal = lazy(() => import('./components/AccountModal.jsx'));
const ContextMenu = lazy(() => import('./components/ContextMenu.jsx'));

// 按路由懒加载，确保首屏冷启动极快
const BrowsePage = lazy(() => import('./pages/BrowsePage.jsx'));
const RecommendPage = lazy(() => import('./pages/RecommendPage.jsx'));
const ImmersivePage = lazy(() => import('./pages/ImmersivePage.jsx'));
const SearchPage = lazy(() => import('./pages/SearchPage.jsx'));
const HistoryPage = lazy(() => import('./pages/HistoryPage.jsx'));
const DownloadsPage = lazy(() => import('./pages/DownloadsPage.jsx'));
const DiagnosticsPage = lazy(() => import('./pages/DiagnosticsPage.jsx'));
const SettingsPage = lazy(() => import('./pages/SettingsPage.jsx'));
const PlayerModal = lazy(() => import('./pages/PlayerModal.jsx'));

const NAV_GROUPS = [
  {
    title: '探索',
    items: [
      { id: 'browse', label: '发现热播', icon: Flame },
      { id: 'recommend', label: '热播推荐', icon: Sparkles },
      { id: 'immersive', label: '沉浸刷剧', icon: Clapperboard },
      { id: 'search', label: '搜索短剧', icon: Search },
    ],
  },
  {
    title: '片库',
    items: [
      { id: 'favorites', label: '我的收藏', icon: Heart },
      { id: 'history', label: '观看记录', icon: Clock },
      { id: 'downloads', label: '下载管理', icon: Download },
    ],
  },
  {
    title: '系统',
    items: [
      { id: 'diagnostics', label: '播放诊断', icon: Activity },
      { id: 'settings', label: '偏好设置', icon: Settings },
    ],
  },
];

const TAB_TITLE = {
  browse: '发现热播',
  recommend: '热播推荐',
  immersive: '沉浸刷剧',
  search: '搜索短剧',
  downloads: '下载管理',
  history: '观看记录',
  favorites: '我的收藏',
  diagnostics: '播放诊断',
  settings: '偏好设置',
};

function applyThemeClass(theme) {
  const root = document.documentElement;
  root.classList.remove('dark', 'theme-ink');
  if (theme === 'dark') root.classList.add('dark');
  else if (theme === 'ink') root.classList.add('theme-ink');
  else if (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    root.classList.add('dark');
  }
}

function PageFallback() {
  return (
    <div className="flex h-full min-h-[360px] items-center justify-center text-muted-foreground">
      <Loader2 className="mr-2 h-4 w-4 animate-spin text-primary" />
      <span className="text-xs tracking-wide">正在加载...</span>
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState('browse');
  const [prefs, setPrefs] = useState(() => getPrefs());
  const [selectedDrama, setSelectedDrama] = useState(null);
  const [favorites, setFavorites] = useState(() => getFavorites());
  const [reservationCount, setReservationCount] = useState(
    () => getReservations().filter((r) => r.online && !r.seen_online).length
  );
  const [accountStatus, setAccountStatus] = useState({ signed_in: false, account: null, auth_source: '' });
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const [browseRefreshSignal, setBrowseRefreshSignal] = useState(0);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const [immersiveFeed, setImmersiveFeed] = useState(null);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [globalMenu, setGlobalMenu] = useState(null);
  const sidebarCollapsed = Boolean(prefs.sidebarCollapsed);

  useEffect(() => {
    applyThemeClass(prefs.theme);
    if (prefs.theme !== 'system' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeClass('system');
    mq.addEventListener?.('change', handler);
    return () => mq.removeEventListener?.('change', handler);
  }, [prefs.theme]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [accountStatus?.account?.avatar_url]);

  useEffect(() => {
    getAccountStatus()
      .then((st) => {
        const cur = st || { signed_in: false, account: null, auth_source: '' };
        setAccountStatus(cur);
        if (cur.signed_in) {
          refreshAccountProfile()
            .then((refreshed) => {
              if (refreshed?.signed_in) setAccountStatus(refreshed);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    const timer = setTimeout(() => {
      checkForUpdates()
        .then((res) => {
          if (res?.has_update) setUpdateInfo(res);
        })
        .catch(() => {});
    }, 1800);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const handleGlobalContext = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      if (e.defaultPrevented) return;
      e.preventDefault();
      setGlobalMenu({ x: e.clientX, y: e.clientY });
    };
    window.addEventListener('contextmenu', handleGlobalContext);
    return () => window.removeEventListener('contextmenu', handleGlobalContext);
  }, []);

  const handleUpdatePrefs = useCallback((patch) => {
    setPrefs(savePrefs(patch));
  }, []);

  const favoriteIds = useMemo(() => new Set(favorites.map((item) => item.series_id)), [favorites]);
  const updatedFavCount = useMemo(
    () => favorites.filter((item) => Number(item.new_episodes) > 0 || item.sequel_hint).length + reservationCount,
    [favorites, reservationCount]
  );

  const handleToggleFavorite = (drama) => {
    const { list } = toggleFavorite(drama);
    setFavorites(list);
  };

  const handleSeriesSeen = useCallback((seriesId, episodeCount) => {
    setFavorites(markFavoriteSeen(seriesId, episodeCount));
  }, []);

  const handleDataSynced = useCallback(() => {
    setFavorites(getFavorites());
    setReservationCount(getReservations().filter((r) => r.online && !r.seen_online).length);
    setSyncVersion((v) => v + 1);
  }, []);

  const handleStartImmersive = useCallback((feed) => {
    setImmersiveFeed({ ...feed, _ts: Date.now() });
    setActiveTab('immersive');
  }, []);

  const openSearchTab = useCallback(() => {
    setActiveTab('search');
    setSearchFocusSignal((v) => v + 1);
  }, []);

  return (
    <div className="ambient-bg fixed inset-0 flex h-[100dvh] w-full overflow-hidden bg-background text-foreground">
      {/* 现代毛玻璃侧边导航 */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-border/70 bg-card/55 py-4 backdrop-blur-xl select-none transition-[width] duration-200 md:flex ${
          sidebarCollapsed ? 'w-[68px] px-2' : 'w-[212px] px-3'
        }`}
      >
        <div className={`mb-6 flex items-center ${sidebarCollapsed ? 'justify-center px-0' : 'justify-between gap-2 px-2'}`}>
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={() => handleUpdatePrefs({ sidebarCollapsed: false })}
              title="点击展开菜单"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary via-rose-500 to-orange-400 text-white shadow-md shadow-primary/25 transition-transform hover:scale-105"
            >
              <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <>
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary via-rose-500 to-orange-400 text-white shadow-md shadow-primary/25">
                  <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
                </div>
                <div className="min-w-0 leading-tight">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-[14px] font-semibold tracking-tight">红果极速版</span>
                  </div>
                  <span className="text-[10px] font-medium tracking-wide text-muted-foreground">极速影院</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleUpdatePrefs({ sidebarCollapsed: true })}
                title="收起菜单"
                aria-label="收起菜单"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary/80 hover:text-foreground"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </>
          )}
        </div>

        <nav className="flex flex-1 flex-col gap-5 overflow-y-auto pr-0.5">
          {NAV_GROUPS.map((group) => {
            const visibleItems = group.items.filter(
              (item) => item.id === 'settings' || prefs.sidebarVisible?.[item.id] !== false
            );
            if (!visibleItems.length) return null;
            return (
              <div key={group.title} className="flex flex-col gap-1">
                {!sidebarCollapsed && (
                  <span className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/70">
                    {group.title}
                  </span>
                )}
                {visibleItems.map(({ id, label, icon: Icon }) => {
                  const active = activeTab === id;
                  return (
                    <button
                      key={id}
                      onClick={() => (id === 'search' ? openSearchTab() : setActiveTab(id))}
                      title={sidebarCollapsed ? label : undefined}
                      className={`group relative flex items-center rounded-lg py-2 text-[13px] transition-all duration-150 ${
                        sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-2.5'
                      } ${
                        active
                          ? 'bg-primary/12 font-semibold text-foreground shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.25)]'
                          : 'text-muted-foreground hover:bg-secondary/70 hover:text-foreground'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon
                          className={`h-4 w-4 shrink-0 transition-colors ${
                            active ? 'text-primary' : 'text-muted-foreground group-hover:text-foreground'
                          }`}
                        />
                        {!sidebarCollapsed && <span>{label}</span>}
                      </span>
                      {!sidebarCollapsed && id === 'favorites' && updatedFavCount > 0 && (
                        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground tabular-nums shadow-sm">
                          {updatedFavCount}
                        </span>
                      )}
                      {!sidebarCollapsed && id === 'settings' && updateInfo?.has_update && (
                        <span className="h-2 w-2 rounded-full bg-primary" title={`发现新版本 v${updateInfo.latest_version}`} />
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="mt-3 space-y-2">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => handleUpdatePrefs({ sidebarCollapsed: false })}
              title="展开菜单"
              aria-label="展开菜单"
              className="flex w-full items-center justify-center rounded-xl border border-border/70 bg-background/50 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            title={accountStatus?.signed_in && accountStatus.account ? accountStatus.account.nickname : '登录红果账号'}
            className={`flex w-full items-center rounded-xl border border-border/70 bg-background/50 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-secondary ${
              sidebarCollapsed ? 'justify-center px-0' : 'gap-2 px-2.5'
            }`}
          >
            {accountStatus?.signed_in && accountStatus.account?.avatar_url && !avatarFailed ? (
              <img
                src={accountStatus.account.avatar_url}
                alt={accountStatus.account.nickname}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="h-6 w-6 shrink-0 rounded-full object-cover ring-1 ring-border"
              />
            ) : (
              <UserCircle2 className={`h-4 w-4 shrink-0 ${accountStatus?.signed_in ? 'text-emerald-500' : 'text-muted-foreground'}`} />
            )}
            {!sidebarCollapsed && (
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {accountStatus?.signed_in && accountStatus.account ? accountStatus.account.nickname : '登录红果账号'}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {accountStatus?.signed_in ? '点击同步收藏与记录' : '同步云端追剧进度'}
                </div>
              </div>
            )}
          </button>

          <div className="rounded-xl border border-border/70 bg-background/50 p-1.5">
            <button
              type="button"
              onClick={() => setManualTvMode(true)}
              className={`flex w-full items-center rounded-lg py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary ${
                sidebarCollapsed ? 'justify-center px-0' : 'justify-between px-2'
              }`}
              title="切换至 TV 影院模式"
            >
              <span className="flex items-center gap-2">
                <Tv className="h-3.5 w-3.5 text-primary" />
                {!sidebarCollapsed && <span>TV 模式</span>}
              </span>
              {!sidebarCollapsed && <Sparkles className="h-3 w-3 text-muted-foreground" />}
            </button>
          </div>
        </div>
      </aside>

      {/* 主内容区 */}
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* 固定通透顶部工具栏 */}
        <header
          className="relative z-30 flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-3.5 pb-2.5 backdrop-blur-2xl select-none md:px-6"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 className="truncate text-[15px] font-semibold tracking-tight md:text-[14px]">
              {TAB_TITLE[activeTab]}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {updateInfo?.has_update && (
              <button
                type="button"
                onClick={() => setActiveTab('settings')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/15"
              >
                <ArrowUpCircle className="h-3.5 w-3.5" />
                <span className="sm:hidden">v{updateInfo.latest_version}</span>
                <span className="hidden sm:inline">发现新版本 v{updateInfo.latest_version}</span>
              </button>
            )}
            {activeTab !== 'search' && (
              <button
                onClick={openSearchTab}
                aria-label="搜索短剧"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/80 bg-card/70 text-xs text-muted-foreground transition-all hover:border-primary/40 hover:bg-card hover:text-foreground sm:w-52 sm:justify-between sm:px-3"
              >
                <span className="flex items-center gap-1.5">
                  <Search className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">搜索短剧、题材...</span>
                </span>
                <kbd className="hidden rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline">
                  搜
                </kbd>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('downloads')}
              title="下载管理"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/80 bg-card/70 text-xs transition-colors hover:bg-secondary md:hidden ${
                activeTab === 'downloads' ? 'border-primary/40 text-primary' : 'text-foreground'
              }`}
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              title="观看记录"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/80 bg-card/70 text-xs transition-colors hover:bg-secondary md:hidden ${
                activeTab === 'history' ? 'border-primary/40 text-primary' : 'text-foreground'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeTab === 'browse' || activeTab === 'recommend') setBrowseRefreshSignal((v) => v + 1);
                else setActiveTab('browse');
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
              title="刷新红果片单"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-card/70 px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
              title={accountStatus?.signed_in ? '管理红果账号' : '登录红果账号'}
            >
              {accountStatus?.signed_in && accountStatus.account?.avatar_url && !avatarFailed ? (
                <img
                  src={accountStatus.account.avatar_url}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="h-4 w-4 rounded-full object-cover"
                />
              ) : (
                <UserCircle2 className={`h-3.5 w-3.5 ${accountStatus?.signed_in ? 'text-emerald-500' : 'text-primary'}`} />
              )}
              <span className="max-w-[88px] truncate">
                {accountStatus?.signed_in && accountStatus.account
                  ? accountStatus.account.nickname
                  : '登录红果'}
              </span>
            </button>
          </div>
        </header>

        <div
          key={activeTab}
          className={`animate-page-in min-h-0 flex-1 ${
            activeTab === 'immersive' ? 'overflow-hidden' : 'mobile-scroll overflow-y-auto pb-4 md:pb-0'
          }`}
        >
          <Suspense fallback={<PageFallback />}>
            {activeTab === 'browse' && (
              <BrowsePage
                onSelectDrama={setSelectedDrama}
                favoriteIds={favoriteIds}
                onToggleFavorite={handleToggleFavorite}
                refreshSignal={browseRefreshSignal}
              />
            )}
            {activeTab === 'recommend' && (
              <RecommendPage
                onSelectDrama={setSelectedDrama}
                onStartImmersive={handleStartImmersive}
                favoriteIds={favoriteIds}
                onToggleFavorite={handleToggleFavorite}
                refreshSignal={browseRefreshSignal}
              />
            )}
            {activeTab === 'immersive' && (
              <ImmersivePage
                initialFeed={immersiveFeed}
                favoriteIds={favoriteIds}
                suspended={Boolean(selectedDrama)}
                onToggleFavorite={handleToggleFavorite}
                onOpenFullPlayer={setSelectedDrama}
              />
            )}
            {activeTab === 'search' && (
              <SearchPage
                onSelectDrama={setSelectedDrama}
                favoriteIds={favoriteIds}
                onToggleFavorite={handleToggleFavorite}
                focusSignal={searchFocusSignal}
              />
            )}
            {(activeTab === 'history' || activeTab === 'favorites') && (
              <HistoryPage
                mode={activeTab}
                favorites={favorites}
                syncVersion={syncVersion}
                onFavoritesChange={setFavorites}
                onSelectDrama={setSelectedDrama}
                onToggleFavorite={handleToggleFavorite}
                onOpenAccount={() => setAccountOpen(true)}
              />
            )}
            {activeTab === 'downloads' && <DownloadsPage />}
            {activeTab === 'diagnostics' && <DiagnosticsPage />}
            {activeTab === 'settings' && (
              <SettingsPage
                prefs={prefs}
                onUpdatePrefs={handleUpdatePrefs}
                initialUpdateInfo={updateInfo}
                onUpdateInfo={setUpdateInfo}
              />
            )}
          </Suspense>
        </div>

        {/* 移动端固定底部导航栏 */}
        <nav
          className="relative z-30 flex shrink-0 items-center justify-around border-t border-border/60 bg-card/90 px-2 pt-1.5 backdrop-blur-2xl select-none touch-manipulation md:hidden"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 6px)' }}
        >
          {[
            { id: 'browse', label: '发现', icon: Flame },
            { id: 'recommend', label: '推荐', icon: Sparkles },
            { id: 'immersive', label: '刷剧', icon: Clapperboard },
            { id: 'favorites', label: '收藏', icon: Heart },
            { id: 'settings', label: '设置', icon: Settings },
          ].map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[10px] font-medium transition-all duration-150 active:scale-95 ${
                  active ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span
                  className={`relative flex h-6 w-10 items-center justify-center rounded-full transition-colors duration-150 ${
                    active ? 'bg-primary/12' : 'bg-transparent'
                  }`}
                >
                  <Icon className={`h-[18px] w-[18px] transition-transform duration-150 ${active ? 'scale-105' : ''}`} />
                  {id === 'favorites' && updatedFavCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold leading-none text-primary-foreground tabular-nums shadow-sm">
                      {updatedFavCount}
                    </span>
                  )}
                  {id === 'settings' && updateInfo?.has_update && (
                    <span className="absolute right-0.5 top-0 h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-card" />
                  )}
                </span>
                <span className={active ? 'font-semibold' : ''}>{label}</span>
              </button>
            );
          })}
        </nav>
      </main>

      {selectedDrama && (
        <Suspense fallback={null}>
          <PlayerModal
            drama={selectedDrama}
            isFavorited={favoriteIds.has(selectedDrama.series_id)}
            accountSignedIn={Boolean(accountStatus?.signed_in)}
            onOpenAccount={() => setAccountOpen(true)}
            onToggleFavorite={handleToggleFavorite}
            onSeriesSeen={handleSeriesSeen}
            onOpenDiagnostics={() => setActiveTab('diagnostics')}
            onSwitchDrama={(next) => setSelectedDrama(next)}
            onClose={() => setSelectedDrama(null)}
          />
        </Suspense>
      )}

      {accountOpen && (
        <Suspense fallback={null}>
          <AccountModal
            open={accountOpen}
            status={accountStatus}
            onClose={() => setAccountOpen(false)}
            onStatusChange={setAccountStatus}
            onDataSynced={handleDataSynced}
          />
        </Suspense>
      )}

      {globalMenu && (
        <Suspense fallback={null}>
          <ContextMenu
            x={globalMenu.x}
            y={globalMenu.y}
            onClose={() => setGlobalMenu(null)}
            items={[
              {
                label: '发现热播',
                icon: Flame,
                onClick: () => setActiveTab('browse'),
              },
              {
                label: '热播推荐',
                icon: Sparkles,
                onClick: () => setActiveTab('recommend'),
              },
              {
                label: '沉浸刷剧',
                icon: Clapperboard,
                onClick: () => setActiveTab('immersive'),
              },
              {
                label: '搜索短剧',
                icon: Search,
                onClick: openSearchTab,
              },
              {
                label: '下载管理',
                icon: Download,
                onClick: () => setActiveTab('downloads'),
              },
              { type: 'divider' },
              {
                label: '切换至 TV 模式',
                icon: Tv,
                onClick: () => setManualTvMode(true),
              },
              {
                label: '播放诊断',
                icon: Activity,
                onClick: () => setActiveTab('diagnostics'),
              },
              {
                label: '偏好设置',
                icon: Settings,
                onClick: () => setActiveTab('settings'),
              },
              { type: 'divider' },
              {
                label: '刷新当前界面',
                icon: RefreshCw,
                onClick: () => window.location.reload(),
              },
            ]}
          />
        </Suspense>
      )}
    </div>
  );
}
