import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Heart,
  ChevronUp,
  ChevronDown,
  Play,
  Pause,
  Volume2,
  VolumeX,
  ListVideo,
  MessageSquare,
  Sparkles,
  Download,
  Maximize2,
  Loader2,
  AlertCircle,
  SkipForward,
  X,
  Flame,
  Repeat,
  Monitor,
  Keyboard,
} from 'lucide-react';
import {
  addDownloads,
  browseCatalog,
  getComments,
  getDanmaku,
  getPlayUrl,
  getSeriesDetail,
} from '../lib/api';
import {
  getFavorites,
  getPrefs,
  getSeriesFitMode,
  savePrefs,
  saveSeriesFitMode,
  saveWatchProgress,
} from '../lib/storage';

const FEED_CHANNELS = [
  { id: 'random-discover', label: '随机刷剧' },
  { id: 'real-drama', label: '真人剧库' },
  { id: 'comic-drama', label: '漫剧库' },
  { id: 'ai-drama', label: 'AI 剧库' },
  { id: 'favorites', label: '我的收藏' },
];

function shuffleItems(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export default function ImmersivePage({
  initialFeed = null,
  favoriteIds,
  onToggleFavorite,
  onOpenFullPlayer,
}) {
  const [channel, setChannel] = useState(() => (initialFeed?.dramas?.length ? 'custom' : 'random-discover'));
  const [dramas, setDramas] = useState(() => (initialFeed?.dramas?.length ? initialFeed.dramas : []));
  const [currentIndex, setCurrentIndex] = useState(() => {
    if (initialFeed?.dramas?.length && initialFeed?.startSeriesId) {
      const idx = initialFeed.dramas.findIndex((d) => d.series_id === initialFeed.startSeriesId);
      return idx >= 0 ? idx : 0;
    }
    return 0;
  });

  const [loadingFeed, setLoadingFeed] = useState(() => !(initialFeed?.dramas?.length > 0));
  const [feedError, setFeedError] = useState('');

  // 当前剧集播放状态
  const [detail, setDetail] = useState(null);
  const [currentEp, setCurrentEp] = useState(null);
  const [playUrl, setPlayUrl] = useState('');
  const [loadingPlay, setLoadingPlay] = useState(false);
  const [playError, setPlayError] = useState('');
  const [isPlaying, setIsPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // 模式与偏好
  const [prefs, setPrefs] = useState(() => getPrefs());
  const [afterEpMode, setAfterEpMode] = useState('next-ep'); // 'next-ep' | 'next-drama'
  const [fitMode, setFitMode] = useState('cover');
  const [drawer, setDrawer] = useState(null); // null | 'episodes' | 'comments'
  const [comments, setComments] = useState([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [danmakuList, setDanmakuList] = useState([]);
  const [activeDanmaku, setActiveDanmaku] = useState([]);
  const [toast, setToast] = useState('');
  const [showKeyHint, setShowKeyHint] = useState(false);

  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const wheelLockRef = useRef(0);
  const firedDanmakuRef = useRef(new Set());
  const lastTimeRef = useRef(0);
  const lastSaveRef = useRef(0);
  const detailCacheRef = useRef(new Map());
  const urlCacheRef = useRef(new Map());
  const loadSeqRef = useRef(0);
  const delayedPrefetchDoneRef = useRef('');

  const currentDrama = dramas[currentIndex] || null;
  const isFavorited = currentDrama ? favoriteIds.has(currentDrama.series_id) : false;

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2000);
  }, []);

  // 响应外部「从此剧开始沉浸刷剧」传入
  useEffect(() => {
    if (!initialFeed?.dramas?.length) return;
    setChannel('custom');
    setDramas(initialFeed.dramas);
    const idx = initialFeed.startSeriesId
      ? initialFeed.dramas.findIndex((d) => d.series_id === initialFeed.startSeriesId)
      : 0;
    setCurrentIndex(idx >= 0 ? idx : 0);
    setLoadingFeed(false);
    setFeedError('');
  }, [initialFeed]);

  const loadChannel = useCallback(async (ch) => {
    if (ch === 'custom') return;
    setLoadingFeed(true);
    setFeedError('');
    try {
      if (ch === 'favorites') {
        const favs = shuffleItems(getFavorites());
        setDramas(favs);
        setCurrentIndex(0);
        if (favs.length === 0) setFeedError('你的收藏夹还是空的，先去收藏几部短剧吧');
        return;
      }
      if (ch === 'random-discover') {
        const randPage = Math.floor(Math.random() * 4) + 1;
        const results = await Promise.allSettled([
          browseCatalog({ source: 'hongguo', category: 'real-drama', genre: '', page: randPage }),
          browseCatalog({ source: 'hongguo', category: 'comic-drama', genre: '', page: Math.floor(Math.random() * 3) + 1 }),
          browseCatalog({ source: 'hongguo', category: 'ai-drama', genre: '', page: Math.floor(Math.random() * 2) + 1 }),
        ]);
        const seen = new Set();
        const merged = [];
        for (const r of results) {
          if (r.status !== 'fulfilled') continue;
          for (const item of r.value?.results || []) {
            if (!item?.series_id || seen.has(item.series_id)) continue;
            seen.add(item.series_id);
            merged.push({ ...item, source: item.source || 'hongguo', rank: null });
          }
        }
        const items = shuffleItems(merged);
        setDramas(items);
        setCurrentIndex(0);
        if (items.length === 0) setFeedError('当前频道暂无可刷剧集');
        return;
      }
      const randPage = Math.floor(Math.random() * 4) + 1;
      let res = await browseCatalog({ source: 'hongguo', category: ch, genre: '', page: randPage });
      if (!res?.results?.length && randPage > 1) {
        res = await browseCatalog({ source: 'hongguo', category: ch, genre: '', page: 1 });
      }
      const items = shuffleItems(
        (res?.results || []).map((item) => ({ ...item, source: item.source || 'hongguo', rank: null }))
      );
      setDramas(items);
      setCurrentIndex(0);
      if (items.length === 0) setFeedError('当前频道暂无可刷剧集');
    } catch (err) {
      setFeedError(String(err?.message || err));
      setDramas([]);
    } finally {
      setLoadingFeed(false);
    }
  }, []);

  useEffect(() => {
    if (channel !== 'custom') {
      loadChannel(channel);
    }
  }, [channel, loadChannel]);

  const fetchDetailCached = useCallback(async (seriesId) => {
    if (detailCacheRef.current.has(seriesId)) return detailCacheRef.current.get(seriesId);
    const data = await getSeriesDetail(seriesId);
    detailCacheRef.current.set(seriesId, data);
    return data;
  }, []);

  const fetchPlayUrlCached = useCallback(async (seriesId, vid) => {
    const key = `${seriesId}:${vid}`;
    if (urlCacheRef.current.has(key)) return urlCacheRef.current.get(key);
    const res = await getPlayUrl(seriesId, vid);
    if (!res?.has_spade_a && res?.url) {
      urlCacheRef.current.set(key, res);
    }
    return res;
  }, []);

  // 智能延迟预取：仅在当前剧播放稳定（进度 >= 30%）后才在后台拉取下一部剧第 1 集播放地址，不抢首帧带宽
  const prefetchNextMedia = useCallback(async (drama) => {
    if (!drama?.series_id) return;
    try {
      const d = await fetchDetailCached(drama.series_id);
      const firstEp = d?.episodes?.[0];
      if (firstEp?.vid) {
        await fetchPlayUrlCached(drama.series_id, firstEp.vid);
      }
    } catch {
      // 预取失败静默忽略
    }
  }, [fetchDetailCached, fetchPlayUrlCached]);

  const loadEpisodePlay = useCallback(async (seriesId, ep, seq) => {
    setCurrentEp(ep);
    setPlayUrl('');
    setPlayError('');
    setLoadingPlay(true);
    setCurrentTime(0);
    setDuration(0);
    setActiveDanmaku([]);
    firedDanmakuRef.current = new Set();
    lastTimeRef.current = 0;

    try {
      const res = await fetchPlayUrlCached(seriesId, ep.vid);
      if (loadSeqRef.current !== seq) return;
      if (res?.has_spade_a || !res?.url) {
        setPlayError('该集片源暂无法直接播放，可切换下一部或在完整播放器中打开');
        return;
      }
      setPlayUrl(res.url);
      setIsPlaying(true);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setPlayError(String(err?.message || err));
    } finally {
      if (loadSeqRef.current === seq) setLoadingPlay(false);
    }

    getDanmaku(seriesId, ep.vid)
      .then((res) => {
        if (loadSeqRef.current === seq) {
          setDanmakuList(Array.isArray(res?.items) ? res.items : []);
        }
      })
      .catch(() => {
        if (loadSeqRef.current === seq) setDanmakuList([]);
      });
  }, [fetchPlayUrlCached]);

  // 切换当前短剧
  useEffect(() => {
    if (!currentDrama?.series_id) {
      setDetail(null);
      setCurrentEp(null);
      setPlayUrl('');
      return;
    }
    const seq = ++loadSeqRef.current;
    setFitMode(getSeriesFitMode(currentDrama.series_id) || 'cover');
    setDrawer(null);
    setComments([]);
    setDetail(null);
    setCurrentEp(null);
    setPlayUrl('');
    setPlayError('');
    setLoadingPlay(true);

    fetchDetailCached(currentDrama.series_id)
      .then(async (d) => {
        if (loadSeqRef.current !== seq) return;
        setDetail(d);
        const firstEp = d?.episodes?.[0];
        if (!firstEp) {
          setLoadingPlay(false);
          setPlayError('未找到可播放集数');
          return;
        }
        await loadEpisodePlay(d.series_id, firstEp, seq);
        // 首帧阶段只预取下一部剧的轻量目录信息；视频地址延迟到播放进度 >= 30% 后再静默预取
        delayedPrefetchDoneRef.current = '';
        const nextDrama = dramas[currentIndex + 1];
        if (nextDrama?.series_id) {
          fetchDetailCached(nextDrama.series_id).catch(() => {});
        }
      })
      .catch((err) => {
        if (loadSeqRef.current !== seq) return;
        setLoadingPlay(false);
        setPlayError(String(err?.message || err));
      });
  }, [currentDrama?.series_id, currentIndex, dramas, fetchDetailCached, loadEpisodePlay]);

  // 展开评论抽屉时按需拉取
  useEffect(() => {
    if (drawer !== 'comments' || !currentDrama?.series_id) return;
    setLoadingComments(true);
    getComments(currentDrama.series_id, currentEp?.vid || '')
      .then((res) => setComments(Array.isArray(res?.items) ? res.items : []))
      .catch(() => setComments([]))
      .finally(() => setLoadingComments(false));
  }, [drawer, currentDrama?.series_id, currentEp?.vid]);

  const filteredDanmaku = useMemo(() => {
    const words = (prefs.danmakuBlockedWords || []).map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (!words.length) return danmakuList;
    return danmakuList.filter((item) => {
      const lower = String(item.text || '').toLowerCase();
      return !words.some((w) => lower.includes(w));
    });
  }, [danmakuList, prefs.danmakuBlockedWords]);

  const goPrev = useCallback(() => {
    if (dramas.length === 0) return;
    setCurrentIndex((i) => Math.max(0, i - 1));
  }, [dramas.length]);

  const goNext = useCallback(() => {
    if (dramas.length === 0) return;
    setCurrentIndex((i) => {
      if (i >= dramas.length - 1) {
        showToast('已经是最后一部啦');
        return i;
      }
      return i + 1;
    });
  }, [dramas.length, showToast]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  }, []);

  const toggleFit = useCallback(() => {
    if (!currentDrama?.series_id) return;
    const next = fitMode === 'cover' ? 'contain' : 'cover';
    setFitMode(next);
    saveSeriesFitMode(currentDrama.series_id, next);
    showToast(next === 'cover' ? '已切换：铺满画面' : '已切换：完整适应');
  }, [currentDrama?.series_id, fitMode, showToast]);

  const toggleDanmaku = useCallback(() => {
    const next = !prefs.danmakuEnabled;
    setPrefs(savePrefs({ danmakuEnabled: next }));
    if (!next) setActiveDanmaku([]);
    showToast(next ? '弹幕已开启' : '弹幕已关闭');
  }, [prefs.danmakuEnabled, showToast]);

  const handleDownloadCurrent = useCallback(async () => {
    if (!detail || !currentEp) return;
    try {
      await addDownloads([{
        series_id: detail.series_id,
        series_title: detail.series_title || currentDrama?.series_title || detail.series_id,
        episode_index: currentEp.index,
        vid: currentEp.vid,
      }]);
      showToast(`已将第 ${currentEp.index} 集加入下载队列`);
    } catch (err) {
      showToast(`下载失败：${String(err?.message || err)}`);
    }
  }, [detail, currentEp, currentDrama?.series_title, showToast]);

  const handleEnded = useCallback(() => {
    if (afterEpMode === 'next-ep' && detail?.episodes?.length && currentEp) {
      const idx = detail.episodes.findIndex((e) => e.vid === currentEp.vid);
      if (idx >= 0 && idx < detail.episodes.length - 1) {
        const nextEp = detail.episodes[idx + 1];
        const seq = ++loadSeqRef.current;
        loadEpisodePlay(detail.series_id, nextEp, seq);
        showToast(`自动连播第 ${nextEp.index} 集`);
        return;
      }
    }
    goNext();
  }, [afterEpMode, detail, currentEp, loadEpisodePlay, goNext, showToast]);

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime || 0;
    const dur = v.duration || 0;
    setCurrentTime(t);
    setDuration(dur);

    // 播放进度 >= 30% 且本剧尚未预取时，后台静默预取下一部剧第 1 集播放地址
    if (dur > 0 && t / dur >= 0.3 && currentDrama?.series_id && delayedPrefetchDoneRef.current !== currentDrama.series_id) {
      delayedPrefetchDoneRef.current = currentDrama.series_id;
      const nextDrama = dramas[currentIndex + 1];
      if (nextDrama) prefetchNextMedia(nextDrama);
    }

    // 节流保存观看历史
    const now = Date.now();
    if (currentDrama && currentEp && now - lastSaveRef.current > 4000 && t > 2) {
      lastSaveRef.current = now;
      saveWatchProgress({
        series_id: currentDrama.series_id,
        series_title: detail?.series_title || currentDrama.series_title,
        cover: detail?.cover || currentDrama.cover || '',
        episode_count: detail?.episode_count || currentDrama.episode_count || 0,
        tags: currentDrama.tags || [],
        episode_index: currentEp.index,
        vid: currentEp.vid,
        position: Math.floor(t),
        source: currentDrama.source || 'hongguo',
      });
    }

    // 触发分时弹幕
    if (prefs.danmakuEnabled && filteredDanmaku.length > 0) {
      if (t + 1 < lastTimeRef.current) {
        firedDanmakuRef.current = new Set();
      }
      const due = [];
      for (let i = 0; i < filteredDanmaku.length; i += 1) {
        const d = filteredDanmaku[i];
        const sec = Number(d.time ?? d.offset ?? d.ts ?? 0);
        if (sec >= lastTimeRef.current && sec <= t + 0.35 && !firedDanmakuRef.current.has(i)) {
          firedDanmakuRef.current.add(i);
          due.push({ id: `${i}_${Date.now()}`, text: d.text, row: i % 5 });
        }
        if (due.length >= 3) break;
      }
      if (due.length > 0) {
        setActiveDanmaku((prev) => [...prev.slice(-14), ...due]);
      }
    }
    lastTimeRef.current = t;
  };

  // 滚轮切换剧集（抽屉打开时不抢滚轮）
  const handleWheel = (e) => {
    if (drawer) return;
    if (Math.abs(e.deltaY) < 28) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 480) return;
    wheelLockRef.current = now;
    if (e.deltaY > 0) goNext();
    else goPrev();
  };

  // 键盘快捷键
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      if (e.key === 'ArrowDown' || e.key.toLowerCase() === 'j') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        goPrev();
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'm') {
        setMuted((v) => !v);
      } else if (e.key.toLowerCase() === 'd') {
        toggleDanmaku();
      } else if (e.key.toLowerCase() === 'e') {
        setDrawer((cur) => (cur === 'episodes' ? null : 'episodes'));
      } else if (e.key.toLowerCase() === 'c') {
        setDrawer((cur) => (cur === 'comments' ? null : 'comments'));
      } else if (e.key === 'ArrowRight' && videoRef.current) {
        videoRef.current.currentTime = Math.min(videoRef.current.duration || 0, (videoRef.current.currentTime || 0) + 5);
      } else if (e.key === 'ArrowLeft' && videoRef.current) {
        videoRef.current.currentTime = Math.max(0, (videoRef.current.currentTime || 0) - 5);
      } else if (e.key === 'Escape') {
        setDrawer(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goNext, goPrev, togglePlay, toggleDanmaku]);

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      className="relative flex h-full w-full flex-col overflow-hidden bg-zinc-950 text-white select-none"
    >
      {/* 氛围毛玻璃海报背景 */}
      {currentDrama?.cover && (
        <img
          key={currentDrama.series_id}
          src={currentDrama.cover}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-3xl transition-all duration-700"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/55 via-black/30 to-black/75" />

      {/* 顶部悬浮片流与模式条 */}
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-2 px-5 pt-4">
        <div className="flex flex-wrap items-center gap-1.5 rounded-full border border-white/10 bg-black/70 p-1">
          {initialFeed?.dramas?.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setChannel('custom');
                setDramas(initialFeed.dramas);
                setCurrentIndex(0);
              }}
              className={`rounded-full px-3 py-1 text-[11.5px] font-medium transition-all ${
                channel === 'custom'
                  ? 'bg-primary text-white shadow'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              {initialFeed.title || '推荐流'}
            </button>
          )}
          {FEED_CHANNELS.map((c) => {
            const active = channel === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setChannel(c.id)}
                className={`rounded-full px-3 py-1 text-[11.5px] font-medium transition-all ${
                  active ? 'bg-white text-zinc-950 shadow' : 'text-white/75 hover:text-white'
                }`}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAfterEpMode((m) => (m === 'next-ep' ? 'next-drama' : 'next-ep'))}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-black/70 px-3 text-[11px] font-medium text-white/90 transition-colors hover:bg-black/65"
            title="切换本集播完后的默认动作"
          >
            <Repeat className="h-3.5 w-3.5 text-primary" />
            <span>{afterEpMode === 'next-ep' ? '播完连播下集' : '播完自动刷下剧'}</span>
          </button>
          <button
            type="button"
            onClick={toggleFit}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/12 bg-black/70 px-3 text-[11px] font-medium text-white/90 transition-colors hover:bg-black/65"
            title="切换画面适应/铺满"
          >
            <Monitor className="h-3.5 w-3.5" />
            <span>{fitMode === 'cover' ? '铺满' : '适应'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowKeyHint((v) => !v)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-black/70 text-white/80 transition-colors hover:bg-black/65 hover:text-white"
            title="快捷键说明"
          >
            <Keyboard className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 主舞台 */}
      <div className="relative z-10 flex flex-1 items-center justify-center gap-5 overflow-hidden px-6 pb-5 pt-3">
        {loadingFeed ? (
          <div className="flex flex-col items-center gap-2 text-white/80">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
            <span className="text-xs">正在准备刷剧片流...</span>
          </div>
        ) : feedError || !currentDrama ? (
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-2xl border border-white/10 bg-zinc-950/90 p-6 text-center">
            <AlertCircle className="h-7 w-7 text-amber-400" />
            <p className="text-sm text-white/85">{feedError || '暂无可刷剧集'}</p>
            <button
              type="button"
              onClick={() => loadChannel(channel === 'custom' ? 'hot-drama' : channel)}
              className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-white hover:bg-primary/90"
            >
              重新加载
            </button>
          </div>
        ) : (
          <div className="relative flex h-full max-h-[820px] items-center justify-center gap-4">
            {/* 居中竖屏播放器 */}
            <div className="relative flex aspect-[9/16] h-full w-full max-w-full items-center justify-center overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/15 md:w-auto md:max-w-[calc(100vw-240px)]">
              {playUrl ? (
                <video
                  ref={videoRef}
                  src={playUrl}
                  autoPlay
                  playsInline
                  muted={muted}
                  onClick={togglePlay}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onTimeUpdate={handleTimeUpdate}
                  onEnded={handleEnded}
                  onError={() => setPlayError('当前视频流解码或加载失败，可跳过到下一部或在完整播放器中打开')}
                  className={`h-full w-full cursor-pointer ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
                />
              ) : currentDrama.cover ? (
                <img
                  src={currentDrama.cover}
                  alt={currentDrama.series_title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover opacity-55"
                />
              ) : null}

              {/* 分时弹幕层 */}
              {prefs.danmakuEnabled && activeDanmaku.length > 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-12 z-10 h-36 overflow-hidden">
                  {activeDanmaku.map((d) => (
                    <div
                      key={d.id}
                      style={{
                        top: `${d.row * 26}px`,
                        opacity: prefs.danmakuOpacity ?? 0.85,
                        fontSize: `${Math.max(12, (prefs.danmakuFontSize || 16) - 2)}px`,
                        animationDuration: '8s',
                      }}
                      className="danmaku-track-item absolute font-medium text-white"
                    >
                      {d.text}
                    </div>
                  ))}
                </div>
              )}

              {/* 加载/错误遮罩 */}
              {loadingPlay && (
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/45">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                  <span className="text-xs text-white/90">正在直连片源...</span>
                </div>
              )}

              {playError && !loadingPlay && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/85 px-6 text-center">
                  <AlertCircle className="h-7 w-7 text-amber-400" />
                  <p className="text-xs leading-relaxed text-white/85">{playError}</p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenFullPlayer?.({ ...currentDrama, source: currentDrama.source || 'hongguo' })}
                      className="rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-zinc-950"
                    >
                      完整播放器打开
                    </button>
                    <button
                      type="button"
                      onClick={goNext}
                      className="rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-white"
                    >
                      刷下一部
                    </button>
                  </div>
                </div>
              )}

              {/* 中央暂停指示 */}
              {!isPlaying && playUrl && !loadingPlay && !playError && (
                <button
                  type="button"
                  onClick={togglePlay}
                  className="absolute flex h-14 w-14 items-center justify-center rounded-full bg-black/70 text-white transition-transform hover:scale-105"
                >
                  <Play className="ml-0.5 h-6 w-6 fill-current" />
                </button>
              )}

              {/* 顶部序号角标 */}
              <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5">
                <span className="rounded-full bg-black/70 px-2.5 py-0.5 text-[10.5px] font-medium text-white/90 tabular-nums">
                  {currentIndex + 1} / {dramas.length}
                </span>
                {currentDrama.heat && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10.5px] text-amber-300 tabular-nums">
                    <Flame className="h-3 w-3" />
                    {currentDrama.heat}
                  </span>
                )}
              </div>

              {/* 底部信息与进度条 */}
              <div className="absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-4 pb-3 pt-12">
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <h2 className="line-clamp-1 text-[15px] font-bold text-white drop-shadow">
                      {detail?.series_title || currentDrama.series_title}
                    </h2>
                    {currentEp && (
                      <span className="shrink-0 rounded bg-primary/85 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                        第 {currentEp.index} 集
                      </span>
                    )}
                  </div>
                  {(detail?.intro || currentDrama.tags?.length > 0) && (
                    <p className="line-clamp-2 text-[11.5px] leading-snug text-white/75">
                      {detail?.intro || currentDrama.tags.join(' · ')}
                    </p>
                  )}
                  {currentDrama.tags?.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {currentDrama.tags.slice(0, 3).map((tag) => (
                        <span key={tag} className="rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white/90">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* 可点击进度条 */}
                <div className="flex items-center gap-2 text-[10.5px] text-white/80 tabular-nums">
                  <button type="button" onClick={togglePlay} className="text-white hover:text-primary">
                    {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                  </button>
                  <div
                    onClick={(e) => {
                      if (!videoRef.current || !duration) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                      videoRef.current.currentTime = pct * duration;
                    }}
                    className="group relative h-2 flex-1 cursor-pointer py-0.5"
                  >
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/25">
                      <div className="h-full rounded-full bg-primary transition-[width] duration-100" style={{ width: `${progressPct}%` }} />
                    </div>
                  </div>
                  <span>{formatTime(currentTime)} / {formatTime(duration)}</span>
                </div>
              </div>

              {/* Toast 提示 */}
              {toast && (
                <div className="pointer-events-none absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full bg-zinc-900/95 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg">
                  {toast}
                </div>
              )}
            </div>

            {/* 右侧悬浮交互操作栏 */}
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={goPrev}
                disabled={currentIndex <= 0}
                title="上一部 (↑ / K)"
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-black/70 disabled:opacity-30"
              >
                <ChevronUp className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite?.({ ...currentDrama, source: currentDrama.source || 'hongguo' })}
                title={isFavorited ? '取消收藏' : '加入收藏'}
                className="group flex flex-col items-center gap-1"
              >
                <span className={`flex h-11 w-11 items-center justify-center rounded-full border bg-black/70 transition-all ${
                  isFavorited
                    ? 'border-primary/60 bg-primary text-white shadow-lg shadow-primary/35'
                    : 'border-white/15 bg-black/45 text-white hover:bg-black/70'
                }`}>
                  <Heart className={`h-5 w-5 ${isFavorited ? 'fill-current' : ''}`} />
                </span>
                <span className="text-[10px] text-white/75">{isFavorited ? '已藏' : '收藏'}</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawer((cur) => (cur === 'episodes' ? null : 'episodes'))}
                title="选集 (E)"
                className="flex flex-col items-center gap-1"
              >
                <span className={`flex h-11 w-11 items-center justify-center rounded-full border bg-black/70 transition-all ${
                  drawer === 'episodes' ? 'border-white/40 bg-white text-zinc-950' : 'border-white/15 bg-black/45 text-white hover:bg-black/70'
                }`}>
                  <ListVideo className="h-5 w-5" />
                </span>
                <span className="text-[10px] text-white/75">{detail?.episodes?.length ? `${detail.episodes.length}集` : '选集'}</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawer((cur) => (cur === 'comments' ? null : 'comments'))}
                title="评论 (C)"
                className="flex flex-col items-center gap-1"
              >
                <span className={`flex h-11 w-11 items-center justify-center rounded-full border bg-black/70 transition-all ${
                  drawer === 'comments' ? 'border-white/40 bg-white text-zinc-950' : 'border-white/15 bg-black/45 text-white hover:bg-black/70'
                }`}>
                  <MessageSquare className="h-5 w-5" />
                </span>
                <span className="text-[10px] text-white/75">评论</span>
              </button>

              <button
                type="button"
                onClick={toggleDanmaku}
                title="开关弹幕 (D)"
                className="flex flex-col items-center gap-1"
              >
                <span className={`flex h-11 w-11 items-center justify-center rounded-full border bg-black/70 transition-all ${
                  prefs.danmakuEnabled ? 'border-primary/50 bg-primary/25 text-primary' : 'border-white/15 bg-black/45 text-white/70 hover:bg-black/70'
                }`}>
                  <Sparkles className="h-5 w-5" />
                </span>
                <span className="text-[10px] text-white/75">弹幕</span>
              </button>

              <button
                type="button"
                onClick={() => setMuted((v) => !v)}
                title="静音 (M)"
                className="flex flex-col items-center gap-1"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-black/70">
                  {muted ? <VolumeX className="h-5 w-5 text-amber-400" /> : <Volume2 className="h-5 w-5" />}
                </span>
                <span className="text-[10px] text-white/75">{muted ? '静音' : '声音'}</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadCurrent}
                title="下载当前集"
                className="flex flex-col items-center gap-1"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-black/70">
                  <Download className="h-4.5 w-4.5" />
                </span>
                <span className="text-[10px] text-white/75">下载</span>
              </button>

              <button
                type="button"
                onClick={() => onOpenFullPlayer?.({ ...currentDrama, source: currentDrama.source || 'hongguo' })}
                title="在完整影院播放器中打开（支持倍速/转码/置顶/画中画）"
                className="flex flex-col items-center gap-1"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-white hover:text-zinc-950">
                  <Maximize2 className="h-4.5 w-4.5" />
                </span>
                <span className="text-[10px] text-white/75">影院</span>
              </button>

              <button
                type="button"
                onClick={goNext}
                disabled={currentIndex >= dramas.length - 1}
                title="下一部 (↓ / J)"
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-black/70 disabled:opacity-30"
              >
                <ChevronDown className="h-5 w-5" />
              </button>
            </div>

            {/* 侧边抽屉：选集 / 评论 */}
            {drawer && (
              <aside className="flex h-full w-72 shrink-0 flex-col overflow-hidden rounded-2xl border border-white/12 bg-zinc-950/94">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    {drawer === 'episodes' ? <ListVideo className="h-4 w-4 text-primary" /> : <MessageSquare className="h-4 w-4 text-primary" />}
                    <span>{drawer === 'episodes' ? `选集（${detail?.episodes?.length || 0}）` : '本集热评'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDrawer(null)}
                    className="rounded-md p-1 text-white/60 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {drawer === 'episodes' ? (
                  <div className="flex-1 overflow-y-auto p-3">
                    {detail?.episodes?.length ? (
                      <div className="grid grid-cols-4 gap-2">
                        {detail.episodes.map((ep) => {
                          const active = currentEp?.vid === ep.vid;
                          return (
                            <button
                              key={ep.vid}
                              type="button"
                              onClick={() => {
                                const seq = ++loadSeqRef.current;
                                loadEpisodePlay(detail.series_id, ep, seq);
                              }}
                              className={`flex h-9 items-center justify-center rounded-lg text-xs font-medium tabular-nums transition-all ${
                                active
                                  ? 'bg-primary text-white shadow'
                                  : 'bg-white/8 text-white/80 hover:bg-white/18 hover:text-white'
                              }`}
                            >
                              {ep.index}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="flex h-32 items-center justify-center text-xs text-white/50">正在加载集数...</div>
                    )}
                    {currentEp && (
                      <button
                        type="button"
                        onClick={handleEnded}
                        className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/10 py-2 text-xs font-medium text-white hover:bg-white/20"
                      >
                        <SkipForward className="h-3.5 w-3.5" />
                        跳到下一集 / 下一部
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto p-3">
                    {loadingComments ? (
                      <div className="flex h-32 items-center justify-center text-xs text-white/60">
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        加载评论中...
                      </div>
                    ) : comments.length > 0 ? (
                      comments.map((c, idx) => (
                        <div key={c.id || idx} className="rounded-xl bg-white/6 p-2.5 text-xs">
                          <div className="flex items-center justify-between text-[10.5px] text-white/55">
                            <span className="truncate font-medium text-white/80">{c.user || c.nickname || '剧友'}</span>
                            {c.likes > 0 && <span className="tabular-nums">{c.likes} 赞</span>}
                          </div>
                          <p className="mt-1 leading-relaxed text-white/90">{c.content || c.text}</p>
                        </div>
                      ))
                    ) : (
                      <div className="flex h-32 items-center justify-center text-xs text-white/50">本集暂无评论</div>
                    )}
                  </div>
                )}
              </aside>
            )}
          </div>
        )}
      </div>

      {/* 快捷键浮层 */}
      {showKeyHint && (
        <div className="absolute right-5 top-14 z-30 w-56 rounded-xl border border-white/15 bg-zinc-950/95 p-3.5 text-[11px] text-white/85 shadow-2xl">
          <div className="mb-2 flex items-center justify-between font-semibold text-white">
            <span>沉浸刷剧快捷键</span>
            <button type="button" onClick={() => setShowKeyHint(false)} className="text-white/50 hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1.5">
            <div className="flex justify-between"><span>上下切剧</span><kbd className="rounded bg-white/15 px-1.5">滚轮 / ↑↓ / JK</kbd></div>
            <div className="flex justify-between"><span>播放 / 暂停</span><kbd className="rounded bg-white/15 px-1.5">Space</kbd></div>
            <div className="flex justify-between"><span>快退 / 快进 5 秒</span><kbd className="rounded bg-white/15 px-1.5">← / →</kbd></div>
            <div className="flex justify-between"><span>静音开关</span><kbd className="rounded bg-white/15 px-1.5">M</kbd></div>
            <div className="flex justify-between"><span>弹幕开关</span><kbd className="rounded bg-white/15 px-1.5">D</kbd></div>
            <div className="flex justify-between"><span>选集 / 评论</span><kbd className="rounded bg-white/15 px-1.5">E / C</kbd></div>
          </div>
        </div>
      )}
    </div>
  );
}
