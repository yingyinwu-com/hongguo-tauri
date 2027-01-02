import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DanmakuLayer from '../components/DanmakuLayer.jsx';
import { allocateDanmakuTrack, createDanmakuClock } from '../lib/danmakuTrack';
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
  Info,
  Eye,
  EyeOff,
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
import {
  EnhanceSvgFilters,
  VideoEnhanceCanvas,
  getCssEnhanceFilter,
  isWebglEnhanceMode,
} from '../components/VideoEnhance.jsx';
import {
  isNativePlayerAvailable,
  openNativePlayer,
  requestAndroidAudioFocus,
  setAndroidKeepScreenOn,
} from '../lib/nativePlayer';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const MAX_SAFE_SPEED = 3;
const IS_MOBILE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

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
  suspended = false,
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
  const [volume, setVolume] = useState(() => {
    if (IS_MOBILE) return 1;
    const saved = Number(getPrefs().volume ?? 1);
    return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
  });
  const [muted, setMuted] = useState(() => {
    if (IS_MOBILE) return false;
    const saved = Number(getPrefs().volume ?? 1);
    return Number.isFinite(saved) && saved === 0;
  });
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [speed, setSpeed] = useState(() => {
    const saved = Number(getPrefs().playbackSpeed);
    return SPEEDS.includes(saved) ? saved : 1;
  });
  const [webglFallback, setWebglFallback] = useState(false);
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
  const [cleanScreen, setCleanScreen] = useState(false);

  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const volumeBoxRef = useRef(null);
  const volumeVerticalDraggingRef = useRef(false);
  const lastVolumeRef = useRef(volume > 0 ? volume : 0.8);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const userMutedRef = useRef(muted);
  const [videoInstanceKey, setVideoInstanceKey] = useState(0);
  const switchCountRef = useRef(0);
  volumeRef.current = volume;
  mutedRef.current = muted;
  const wheelLockRef = useRef(0);
  const touchStartYRef = useRef(null);
  const touchStartXRef = useRef(null);
  const touchStartTimeRef = useRef(0);
  const touchAxisRef = useRef(null); // null | 'x' | 'y'
  const seekGestureRef = useRef(null);
  const seekHudTimerRef = useRef(null);
  const lastSwipeAtRef = useRef(0);
  const [seekHud, setSeekHud] = useState(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const firedDanmakuRef = useRef(new Set());
  const danmakuTracksRef = useRef([]);
  const danmakuClockRef = useRef(createDanmakuClock(true));
  const lastTimeRef = useRef(0);
  const lastSaveRef = useRef(0);
  const detailCacheRef = useRef(new Map());
  const urlCacheRef = useRef(new Map());
  const loadSeqRef = useRef(0);
  const delayedPrefetchDoneRef = useRef('');
  const speedRecheckTimerRef = useRef(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

  // 组件卸载时释放视频连接，避免返回列表后占用 WebView 连接池
  useEffect(() => {
    return () => {
      if (seekHudTimerRef.current) clearTimeout(seekHudTimerRef.current);
      if (speedRecheckTimerRef.current) clearTimeout(speedRecheckTimerRef.current);
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {}
      }
    };
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // 用 volume = 0 替代 muted 属性，规避部分 Windows 系统关闭动画时静音起播卡住的问题
    v.muted = false;
    v.volume = muted ? 0 : volume;
  }, [muted, volume, playUrl]);

  // 打开影院播放器时立即暂停沉浸刷剧背景视频，彻底杜绝双重播放
  useEffect(() => {
    if (suspended) {
      const v = videoRef.current;
      if (v && !v.paused) v.pause();
      setIsPlaying(false);
    } else {
      // 从影院返回时同步可能被修改的全局倍速与画质增强偏好
      const latestPrefs = getPrefs();
      setPrefs(latestPrefs);
      const saved = Number(latestPrefs.playbackSpeed);
      if (SPEEDS.includes(saved)) setSpeed(saved);
      setWebglFallback(false);
    }
  }, [suspended]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const safe = Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(speed) || 1));
    if (v.defaultPlaybackRate !== safe) v.defaultPlaybackRate = safe;
    if (v.playbackRate !== safe) v.playbackRate = safe;
  }, [speed, playUrl]);

  const currentDrama = dramas[currentIndex] || null;
  const isFavorited = currentDrama ? favoriteIds.has(currentDrama.series_id) : false;

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2000);
  }, []);

  const applyVolume = useCallback((nextVal, { toast = false, persist = true } = {}) => {
    const clamped = Math.min(1, Math.max(0, Math.round((Number(nextVal) || 0) * 100) / 100));
    if (clamped > 0) lastVolumeRef.current = clamped;
    userMutedRef.current = clamped === 0;
    const v = videoRef.current;
    if (v) {
      v.muted = false;
      v.volume = clamped;
    }
    setVolume(clamped);
    setMuted(clamped === 0);
    if (persist && (!IS_MOBILE || clamped > 0)) {
      savePrefs({ volume: clamped });
    }
    if (toast) {
      showToast(clamped === 0 ? '已静音' : `音量 ${Math.round(clamped * 100)}%`);
    }
    return clamped;
  }, [showToast]);

  const ensureAudioActive = useCallback((videoEl) => {
    if (!videoEl || userMutedRef.current) return;
    const targetVol = volumeRef.current > 0 ? volumeRef.current : (lastVolumeRef.current || 1);
    if (videoEl.muted || videoEl.volume === 0) {
      try {
        videoEl.muted = false;
        videoEl.volume = targetVol;
      } catch {}
    }
    if (isNativePlayerAvailable()) {
      requestAndroidAudioFocus();
    }
  }, []);

  useEffect(() => {
    const onRestoreAudio = () => {
      if (document.visibilityState === 'hidden' || suspendedRef.current) return;
      const v = videoRef.current;
      if (v && !v.paused) {
        ensureAudioActive(v);
      }
    };
    document.addEventListener('visibilitychange', onRestoreAudio);
    window.addEventListener('focus', onRestoreAudio);
    return () => {
      document.removeEventListener('visibilitychange', onRestoreAudio);
      window.removeEventListener('focus', onRestoreAudio);
    };
  }, [ensureAudioActive]);

  useEffect(() => {
    const active = Boolean(isPlaying && playUrl && !suspended);
    setAndroidKeepScreenOn(active);
    return () => {
      setAndroidKeepScreenOn(false);
    };
  }, [isPlaying, playUrl, suspended]);

  useEffect(() => {
    if (!volumeOpen) return undefined;
    const onPointerDown = (e) => {
      if (volumeBoxRef.current && !volumeBoxRef.current.contains(e.target)) {
        setVolumeOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [volumeOpen]);

  useEffect(() => {
    const box = volumeBoxRef.current;
    if (!box) return undefined;
    const onWheel = (e) => {
      if (Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      e.stopPropagation();
      const baseVol = mutedRef.current ? 0 : volumeRef.current;
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      applyVolume(baseVol + step, { toast: true });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [applyVolume, loadingFeed, dramas.length]);

  const changeSpeed = useCallback((nextSpeed) => {
    const safe = SPEEDS.includes(Number(nextSpeed))
      ? Number(nextSpeed)
      : Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(nextSpeed) || 1));
    setSpeed(safe);
    savePrefs({ playbackSpeed: safe });
    return safe;
  }, []);

  const cycleSpeed = useCallback(() => {
    const idx = SPEEDS.indexOf(speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
    changeSpeed(next);
    showToast(`播放速度：${next}x`);
  }, [speed, changeSpeed, showToast]);

  const openInFullPlayer = useCallback((dramaObj) => {
    if (videoRef.current) {
      videoRef.current.pause();
    }
    setIsPlaying(false);
    onOpenFullPlayer?.(dramaObj);
  }, [onOpenFullPlayer]);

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
    const q = prefs.videoQuality || 'auto';
    const key = `${seriesId}:${vid}:${q}`;
    if (urlCacheRef.current.has(key)) return urlCacheRef.current.get(key);
    const res = await getPlayUrl(seriesId, vid, q);
    if (!res?.has_spade_a && res?.url) {
      urlCacheRef.current.set(key, res);
    }
    return res;
  }, [prefs.videoQuality]);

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
    if (videoRef.current && !videoRef.current.paused) {
      try {
        videoRef.current.pause();
      } catch {}
    }
    if (IS_MOBILE) {
      switchCountRef.current += 1;
      if (switchCountRef.current >= 10) {
        switchCountRef.current = 0;
        setVideoInstanceKey((k) => k + 1);
      }
    }
    setCurrentEp(ep);
    setPlayUrl('');
    setPlayError('');
    setLoadingPlay(true);
    setCurrentTime(0);
    setDuration(0);
    setDanmakuList([]);
    setActiveDanmaku([]);
    firedDanmakuRef.current = new Set();
    danmakuTracksRef.current = [];
    danmakuClockRef.current.reset(true);
    lastTimeRef.current = 0;

    // 并发请求本集弹幕，不等待播放直链
    getDanmaku(seriesId, ep.vid)
      .then((res) => {
        if (loadSeqRef.current === seq) {
          setDanmakuList(Array.isArray(res?.items) ? res.items : []);
        }
      })
      .catch(() => {
        if (loadSeqRef.current === seq) setDanmakuList([]);
      });

    try {
      const res = await fetchPlayUrlCached(seriesId, ep.vid);
      if (loadSeqRef.current !== seq) return;
      if (res?.has_spade_a || !res?.url) {
        setPlayError('该集片源暂无法直接播放，可切换下一部或在完整播放器中打开');
        return;
      }
      setPlayUrl(res.url);
      if (!suspendedRef.current) {
        setIsPlaying(true);
      } else {
        setIsPlaying(false);
      }
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setPlayError(String(err?.message || err));
    } finally {
      if (loadSeqRef.current === seq) setLoadingPlay(false);
    }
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
    const nextDrama = dramas[currentIndex + 1];
    if (nextDrama) {
      showToast(`已播完，即将播放《${nextDrama.series_title}》`);
      goNext();
    } else {
      showToast('已播完最后一部啦');
    }
  }, [afterEpMode, detail, currentEp, loadEpisodePlay, dramas, currentIndex, goNext, showToast]);

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime || 0;
    const dur = v.duration || 0;
    setCurrentTime(t);
    setDuration(dur);

    // 播放进度 >= 35% 且本剧尚未预取时，后台静默预取下一部剧第 1 集播放地址
    // 按进度百分比或真实剩余秒数取先到者预取下一部，避免高倍速或短视频切剧等待
    if (
      dur > 0 &&
      (t / dur >= 0.35 || (t >= 2 && dur - t <= 20)) &&
      currentDrama?.series_id &&
      delayedPrefetchDoneRef.current !== currentDrama.series_id
    ) {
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

    // 触发分时弹幕（暂停感知墙钟 + 恒定像素速度防追尾重叠）
    if (!v.paused && v.readyState >= 2) {
      danmakuClockRef.current.resume();
    }
    if (prefs.danmakuEnabled && filteredDanmaku.length > 0 && !v.paused) {
      if (t + 1 < lastTimeRef.current) {
        firedDanmakuRef.current = new Set();
        danmakuTracksRef.current = [];
        danmakuClockRef.current.reset(true);
        setActiveDanmaku([]);
      }
      const fontSize = Math.max(12, (prefs.danmakuFontSize || 16) - 2);
      const rowHeight = fontSize + 14;
      const trackCount = Math.max(3, Math.min(5, Math.floor(144 / rowHeight)));
      const containerWidth = videoRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 480);
      const clockNow = danmakuClockRef.current.now();
      const due = [];
      for (let i = 0; i < filteredDanmaku.length; i += 1) {
        const d = filteredDanmaku[i];
        const sec = Number(d.time ?? d.offset ?? d.ts ?? 0);
        if (sec >= lastTimeRef.current && sec <= t + 0.35 && !firedDanmakuRef.current.has(i)) {
          firedDanmakuRef.current.add(i);
          const alloc = allocateDanmakuTrack({
            tracks: danmakuTracksRef.current,
            trackCount,
            text: d.text,
            fontSize,
            now: clockNow,
            containerWidth,
            gap: 56,
          });
          if (!alloc) continue;
          due.push({
            id: `${i}_${Date.now()}_${due.length}`,
            text: d.text,
            color: d.color || '#FFFFFF',
            row: alloc.track,
            rowHeight,
            duration: alloc.duration,
            travelPx: alloc.travelPx,
            delay: alloc.delay,
          });
        }
        if (due.length >= 3) break;
      }
      if (due.length > 0) {
        setActiveDanmaku((prev) => [...prev.slice(-30), ...due]);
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

  // 触摸上下滑动切换剧集、左右滑动调节进度（手机端）
  const handleTouchStart = (e) => {
    if (drawer || loadingFeed || dramas.length === 0) return;
    if (e.target?.closest?.('[data-no-swipe="true"]')) return;
    const t = e.touches?.[0];
    if (!t) return;
    touchStartYRef.current = t.clientY;
    touchStartXRef.current = t.clientX;
    touchStartTimeRef.current = Date.now();
    touchAxisRef.current = null;
    const v = videoRef.current;
    const startTime = Number(v?.currentTime ?? currentTime) || 0;
    const dur = Number.isFinite(v?.duration) && v.duration > 0 ? v.duration : (Number(duration) || 0);
    seekGestureRef.current = {
      width: Math.max(240, e.currentTarget.getBoundingClientRect().width || 320),
      startTime,
      duration: dur,
      target: startTime,
    };
    setIsDragging(false);
  };

  const handleTouchMove = (e) => {
    if (touchStartYRef.current === null || touchStartXRef.current === null) return;
    const t = e.touches?.[0];
    if (!t) return;
    const dy = t.clientY - touchStartYRef.current;
    const dx = t.clientX - touchStartXRef.current;
    if (!touchAxisRef.current) {
      if (Math.abs(dy) < 10 && Math.abs(dx) < 10) return;
      touchAxisRef.current = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
    }
    if (touchAxisRef.current === 'x') {
      const sg = seekGestureRef.current;
      if (!sg || sg.duration <= 0) return;
      if (seekHudTimerRef.current) {
        clearTimeout(seekHudTimerRef.current);
        seekHudTimerRef.current = null;
      }
      const seekSpan = Math.min(Math.max(sg.duration * 0.55, 45), 180);
      const delta = (dx / sg.width) * seekSpan;
      const target = Math.min(sg.duration, Math.max(0, sg.startTime + delta));
      sg.target = target;
      setSeekHud({ target, delta: target - sg.startTime, duration: sg.duration });
      return;
    }
    // 阻尼跟手反馈，边界处加大阻尼
    const atTopEdge = currentIndex <= 0 && dy > 0;
    const atBottomEdge = currentIndex >= dramas.length - 1 && dy < 0;
    const factor = atTopEdge || atBottomEdge ? 0.25 : 0.65;
    const clamped = Math.max(-140, Math.min(140, dy * factor));
    setIsDragging(true);
    setDragOffsetY(clamped);
  };

  const handleTouchEnd = (e) => {
    const startY = touchStartYRef.current;
    const axis = touchAxisRef.current;
    const sg = seekGestureRef.current;
    const elapsed = Date.now() - touchStartTimeRef.current;
    touchStartYRef.current = null;
    touchStartXRef.current = null;
    touchAxisRef.current = null;
    seekGestureRef.current = null;
    setIsDragging(false);
    setDragOffsetY(0);

    if (axis === 'x') {
      if (sg && sg.duration > 0 && videoRef.current) {
        videoRef.current.currentTime = sg.target;
        setCurrentTime(sg.target);
        ensureAudioActive(videoRef.current);
        lastSwipeAtRef.current = Date.now();
        if (seekHudTimerRef.current) clearTimeout(seekHudTimerRef.current);
        seekHudTimerRef.current = setTimeout(() => {
          setSeekHud(null);
          seekHudTimerRef.current = null;
        }, 450);
      }
      return;
    }

    if (startY === null || axis !== 'y') return;
    const t = e.changedTouches?.[0];
    if (!t) return;
    const dy = t.clientY - startY;
    const absDy = Math.abs(dy);
    const isQuickFlick = absDy > 32 && elapsed < 280;
    const isLongSwipe = absDy > 56;
    if (!isQuickFlick && !isLongSwipe) return;

    if (dy < 0) goNext();
    else goPrev();
    lastSwipeAtRef.current = Date.now();
  };

  const handleTouchCancel = () => {
    touchStartYRef.current = null;
    touchStartXRef.current = null;
    touchAxisRef.current = null;
    seekGestureRef.current = null;
    setIsDragging(false);
    setDragOffsetY(0);
    setSeekHud(null);
  };

  // 键盘快捷键（打开影院播放器时让出按键控制权）
  useEffect(() => {
    if (suspended) return undefined;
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
        setMuted((v) => {
          const next = !v;
          userMutedRef.current = next;
          return next;
        });
      } else if (e.key.toLowerCase() === 'd') {
        toggleDanmaku();
      } else if (e.key.toLowerCase() === 'x') {
        const idx = SPEEDS.indexOf(speed);
        const next = SPEEDS[Math.min(SPEEDS.length - 1, idx + 1)] ?? MAX_SAFE_SPEED;
        changeSpeed(next);
        showToast(`播放速度：${next}x`);
      } else if (e.key.toLowerCase() === 'z') {
        const idx = SPEEDS.indexOf(speed);
        const next = SPEEDS[Math.max(0, idx - 1)] ?? 0.75;
        changeSpeed(next);
        showToast(`播放速度：${next}x`);
      } else if (e.key.toLowerCase() === 'e') {
        setDrawer((cur) => (cur === 'episodes' ? null : 'episodes'));
      } else if (e.key.toLowerCase() === 'c') {
        setDrawer((cur) => (cur === 'comments' ? null : 'comments'));
      } else if (e.key === 'ArrowRight' && videoRef.current) {
        videoRef.current.currentTime = Math.min(videoRef.current.duration || 0, (videoRef.current.currentTime || 0) + 5);
      } else if (e.key === 'ArrowLeft' && videoRef.current) {
        if ((videoRef.current.currentTime || 0) <= 3 && detail?.episodes?.length && currentEp) {
          const idx = detail.episodes.findIndex((x) => x.vid === currentEp.vid);
          if (idx > 0) {
            const seq = ++loadSeqRef.current;
            loadEpisodePlay(detail.series_id, detail.episodes[idx - 1], seq);
            showToast(`切回第 ${detail.episodes[idx - 1].index} 集`);
            return;
          }
        }
        videoRef.current.currentTime = Math.max(0, (videoRef.current.currentTime || 0) - 5);
      } else if (e.key.toLowerCase() === 'h') {
        setCleanScreen((cur) => {
          const next = !cur;
          showToast(next ? '已清屏（弹幕独立保留）' : '已退出清屏');
          return next;
        });
      } else if (e.key === 'Escape') {
        if (cleanScreen) setCleanScreen(false);
        else setDrawer(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [suspended, goNext, goPrev, togglePlay, toggleDanmaku, cleanScreen, detail, currentEp, loadEpisodePlay, showToast, speed, changeSpeed]);

  const effectiveEnhanceMode = prefs.immersiveEnhanceEnabled
    ? webglFallback && isWebglEnhanceMode(prefs.videoEnhanceMode)
      ? 'css-sharp'
      : prefs.videoEnhanceMode || 'off'
    : 'off';
  const immersiveCssFilter = getCssEnhanceFilter(effectiveEnhanceMode, prefs.videoEnhanceStrength);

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
      <div
        data-no-swipe="true"
        className="relative z-20 flex flex-col gap-2 px-3 pt-2.5 md:flex-row md:flex-wrap md:items-center md:justify-between md:px-5 md:pt-4"
      >
        <div className="no-scrollbar flex w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-full border border-white/10 bg-black/65 p-1 md:w-auto md:flex-wrap md:gap-1.5 md:bg-black/70">
          {initialFeed?.dramas?.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setChannel('custom');
                setDramas(initialFeed.dramas);
                setCurrentIndex(0);
              }}
              className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[11.5px] font-medium transition-all ${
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
                className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[11.5px] font-medium transition-all ${
                  active ? 'bg-white text-zinc-950 shadow' : 'text-white/75 hover:text-white'
                }`}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1.5 md:justify-end">
          <button
            type="button"
            onClick={() => setAfterEpMode((m) => (m === 'next-ep' ? 'next-drama' : 'next-ep'))}
            className="inline-flex h-7 max-w-full shrink-0 items-center gap-1 rounded-full border border-white/12 bg-black/65 px-2.5 text-[11px] font-medium whitespace-nowrap text-white/90 transition-colors hover:bg-black/75 md:h-8 md:gap-1.5 md:bg-black/70 md:px-3"
            title="切换本集播完后的默认动作"
          >
            <Repeat className="h-3 w-3 shrink-0 text-primary md:h-3.5 md:w-3.5" />
            <span className="sm:hidden">{afterEpMode === 'next-ep' ? '连播下集' : '自动刷剧'}</span>
            <span className="hidden sm:inline">{afterEpMode === 'next-ep' ? '播完连播下集' : '播完自动刷下剧'}</span>
          </button>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={cycleSpeed}
              className="inline-flex h-7 min-w-[42px] items-center justify-center rounded-full border border-white/12 bg-black/65 px-2 text-[11px] font-semibold tabular-nums whitespace-nowrap text-white/95 transition-colors hover:bg-black/75 md:h-8 md:min-w-[44px] md:bg-black/70 md:px-2.5"
              title="点击切换倍速（Z 减速 / X 加速，与影院播放器同步）"
            >
              {speed}x
            </button>
            <button
              type="button"
              onClick={toggleFit}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-white/12 bg-black/65 px-2.5 text-[11px] font-medium whitespace-nowrap text-white/90 transition-colors hover:bg-black/75 md:h-8 md:gap-1.5 md:bg-black/70 md:px-3"
              title="切换画面适应/铺满"
            >
              <Monitor className="h-3 w-3 md:h-3.5 md:w-3.5" />
              <span>{fitMode === 'cover' ? '铺满' : '适应'}</span>
            </button>
            <button
              type="button"
              onClick={() => setCleanScreen((v) => !v)}
              className="hidden h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-black/70 text-white/80 transition-colors hover:bg-black/65 hover:text-white md:inline-flex"
              title="清屏模式 (H)"
            >
              {cleanScreen ? <Eye className="h-3.5 w-3.5 text-primary" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setShowKeyHint((v) => !v)}
              className="hidden h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-black/70 text-white/80 transition-colors hover:bg-black/65 hover:text-white md:inline-flex"
              title="快捷键说明"
            >
              <Info className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 主舞台 */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        className="relative z-10 flex flex-1 items-center justify-center gap-5 overflow-hidden px-0 pb-0 pt-2 md:px-6 md:pb-5 md:pt-3"
        style={{ touchAction: drawer ? 'auto' : 'pan-x' }}
      >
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
          <div
            style={
              dragOffsetY !== 0
                ? { transform: `translateY(${dragOffsetY}px)` }
                : undefined
            }
            className={`relative flex h-full w-full items-center justify-center gap-4 md:max-h-[820px] md:w-auto ${
              isDragging ? '' : 'transition-transform duration-200 ease-out'
            }`}
          >
            {/* 居中竖屏播放器（手机端全宽沉浸，桌面端居中竖屏卡片） */}
            <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-black md:aspect-[9/16] md:w-auto md:max-w-[calc(100vw-240px)] md:rounded-2xl md:shadow-2xl md:ring-1 md:ring-white/15">
              {playUrl ? (
                <>
                  <EnhanceSvgFilters />
                  <video
                    key={videoInstanceKey}
                    ref={videoRef}
                    src={playUrl}
                    crossOrigin="anonymous"
                    autoPlay={!suspended}
                    playsInline
                    style={immersiveCssFilter !== 'none' ? { filter: immersiveCssFilter } : undefined}
                    onClick={() => {
                      if (Date.now() - lastSwipeAtRef.current < 280) return;
                      togglePlay();
                    }}
                    onPlay={() => {
                      if (suspendedRef.current) {
                        videoRef.current?.pause();
                        setIsPlaying(false);
                        danmakuClockRef.current.pause();
                        return;
                      }
                      setIsPlaying(true);
                      danmakuClockRef.current.resume();
                    }}
                    onPlaying={(e) => {
                      danmakuClockRef.current.resume();
                      ensureAudioActive(e.currentTarget);
                      const vEl = e.currentTarget;
                      const target = Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(speedRef.current) || 1));
                      if (vEl.defaultPlaybackRate !== target) vEl.defaultPlaybackRate = target;
                      if (vEl.playbackRate !== target) vEl.playbackRate = target;
                      if (speedRecheckTimerRef.current) clearTimeout(speedRecheckTimerRef.current);
                      speedRecheckTimerRef.current = setTimeout(() => {
                        speedRecheckTimerRef.current = null;
                        const cur = videoRef.current;
                        const expected = Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(speedRef.current) || 1));
                        if (cur && !cur.paused && Math.abs(cur.playbackRate - expected) > 0.01) {
                          cur.defaultPlaybackRate = expected;
                          cur.playbackRate = expected;
                        }
                      }, 400);
                    }}
                    onSeeked={(e) => {
                      ensureAudioActive(e.currentTarget);
                      const safe = Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(speed) || 1));
                      if (e.currentTarget.playbackRate !== safe) e.currentTarget.playbackRate = safe;
                    }}
                    onWaiting={() => {
                      danmakuClockRef.current.pause();
                    }}
                    onPause={() => {
                      setIsPlaying(false);
                      danmakuClockRef.current.pause();
                    }}
                    onLoadedMetadata={(e) => {
                      const safe = Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(speed) || 1));
                      e.currentTarget.defaultPlaybackRate = safe;
                      e.currentTarget.playbackRate = safe;
                      ensureAudioActive(e.currentTarget);
                    }}
                    onTimeUpdate={handleTimeUpdate}
                    onEnded={handleEnded}
                    onError={() => setPlayError('当前视频流解码或加载失败，可跳过到下一部或在完整播放器中打开')}
                    className={`h-full w-full cursor-pointer ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
                  />
                  <VideoEnhanceCanvas
                    videoRef={videoRef}
                    mode={effectiveEnhanceMode}
                    strength={prefs.videoEnhanceStrength || 0.6}
                    fitMode={fitMode}
                    active={Boolean(playUrl) && !loadingPlay && !playError && !suspended}
                    onFallback={() => setWebglFallback(true)}
                  />
                </>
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
                <DanmakuLayer
                  items={activeDanmaku}
                  isPlaying={isPlaying}
                  opacity={prefs.danmakuOpacity ?? 0.85}
                  fontSize={Math.max(12, (prefs.danmakuFontSize || 16) - 2)}
                  rowGap={14}
                  topOffset={0}
                  className="absolute inset-x-0 top-12 z-10 h-36"
                  onFinish={(finishedId) => {
                    setActiveDanmaku((prev) => prev.filter((x) => (x.key ?? x.id) !== finishedId));
                  }}
                />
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
                    {isNativePlayerAvailable() && playUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          const v = videoRef.current;
                          const pos = v?.currentTime || 0;
                          if (v) {
                            try {
                              v.pause();
                              v.removeAttribute('src');
                              v.load();
                            } catch {}
                          }
                          setIsPlaying(false);
                          openNativePlayer({
                            url: playUrl,
                            title: detail?.series_title || currentDrama.series_title,
                            subtitle: currentEp ? `第 ${currentEp.index} 集` : '',
                            startTime: pos,
                            speed,
                            fitMode,
                            hasPrev: false,
                            hasNext: false,
                            landscape: typeof window !== 'undefined' && window.innerWidth > window.innerHeight,
                          });
                        }}
                        className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white"
                      >
                        原生硬解播放
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openInFullPlayer({ ...currentDrama, source: currentDrama.source || 'hongguo' })}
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
              {!isPlaying && !prefs.hidePauseCenterIcon && playUrl && !loadingPlay && !playError && (
                <button
                  type="button"
                  onClick={() => {
                    if (Date.now() - lastSwipeAtRef.current < 280) return;
                    togglePlay();
                  }}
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

              {/* 底部信息与进度条（清屏时隐藏，弹幕层独立保留） */}
              {!cleanScreen && (
              <div className="absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/92 via-black/55 to-transparent px-3.5 pb-2.5 pt-14 md:px-4 md:pb-3 md:pt-12">
                <div className="flex flex-col gap-1 pr-14 md:pr-0">
                  <div className="flex items-center gap-2">
                    <h2 className="line-clamp-1 text-[15.5px] font-bold text-white drop-shadow md:text-[15px]">
                      {detail?.series_title || currentDrama.series_title}
                    </h2>
                    {currentEp && (
                      <span className="shrink-0 rounded bg-primary/90 px-1.5 py-0.5 text-[10px] font-semibold text-white tabular-nums">
                        第 {currentEp.index} 集
                      </span>
                    )}
                  </div>
                  {(detail?.intro || currentDrama.tags?.length > 0) && (
                    <p className="line-clamp-2 text-[11.5px] leading-snug text-white/80 md:text-white/75">
                      {detail?.intro || currentDrama.tags.join(' · ')}
                    </p>
                  )}
                  {currentDrama.tags?.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {currentDrama.tags.slice(0, 3).map((tag) => (
                        <span key={tag} className="rounded bg-white/12 px-1.5 py-0.5 text-[10px] text-white/90 md:bg-black/55">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* 可点击进度条 */}
                <div
                  data-no-swipe="true"
                  className="flex items-center gap-2.5 text-[10.5px] text-white/85 tabular-nums md:gap-2 md:text-white/80"
                >
                  <button type="button" onClick={togglePlay} className="p-0.5 text-white hover:text-primary">
                    {isPlaying ? <Pause className="h-4 w-4 md:h-3.5 md:w-3.5" /> : <Play className="h-4 w-4 fill-current md:h-3.5 md:w-3.5" />}
                  </button>
                  <div
                    onClick={(e) => {
                      if (!videoRef.current || !duration) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                      videoRef.current.currentTime = pct * duration;
                      ensureAudioActive(videoRef.current);
                    }}
                    className="group relative flex-1 cursor-pointer py-2 md:py-0.5"
                  >
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/25">
                      <div className="h-full rounded-full bg-primary transition-[width] duration-100" style={{ width: `${progressPct}%` }} />
                    </div>
                  </div>
                  <span className="shrink-0">{formatTime(currentTime)} / {formatTime(duration)}</span>
                </div>
              </div>
              )}

              {/* Toast 提示 */}
              {toast && (
                <div className="pointer-events-none absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full bg-zinc-900/95 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg">
                  {toast}
                </div>
              )}

              {/* 水平滑动调节进度 HUD */}
              {seekHud && (
                <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 flex min-w-[148px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 rounded-2xl border border-white/15 bg-zinc-950/88 px-4 py-3 text-white shadow-2xl backdrop-blur-md">
                  <div className="flex items-center gap-1.5 text-xs font-medium tabular-nums">
                    <span>{formatTime(seekHud.target)}</span>
                    <span className="text-white/50">/</span>
                    <span className="text-white/70">{formatTime(seekHud.duration)}</span>
                  </div>
                  <span className="text-[11px] font-medium tabular-nums text-primary">
                    {seekHud.delta >= 0 ? '+' : ''}
                    {Math.round(seekHud.delta)} 秒
                  </span>
                  <div className="h-1.5 w-32 overflow-hidden rounded-full bg-white/20">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{
                        width: `${seekHud.duration > 0 ? Math.min(100, (seekHud.target / seekHud.duration) * 100) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* 右侧悬浮交互操作栏（手机端贴合右下角自适应限高防撞顶，桌面端独立列） */}
            <div
              data-no-swipe="true"
              className="no-scrollbar absolute bottom-16 right-2 z-20 flex max-h-[calc(100%-5.5rem)] flex-col items-center gap-1.5 overflow-y-auto py-0.5 md:static md:bottom-auto md:right-auto md:max-h-none md:gap-3 md:overflow-visible md:py-0"
            >
              <button
                type="button"
                onClick={goPrev}
                disabled={currentIndex <= 0}
                title="上一部 (↑ / K)"
                className="hidden h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-black/70 disabled:opacity-30 md:flex"
              >
                <ChevronUp className="h-5 w-5" />
              </button>

              <button
                type="button"
                onClick={() => onToggleFavorite?.({ ...currentDrama, source: currentDrama.source || 'hongguo' })}
                title={isFavorited ? '取消收藏' : '加入收藏'}
                className="group flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
              >
                <span className={`flex h-9 w-9 items-center justify-center rounded-full border transition-all md:h-11 md:w-11 ${
                  isFavorited
                    ? 'border-primary/60 bg-primary text-white shadow-lg shadow-primary/35'
                    : 'border-white/15 bg-black/50 text-white backdrop-blur-sm hover:bg-black/70 md:bg-black/45'
                }`}>
                  <Heart className={`h-4 w-4 md:h-5 md:w-5 ${isFavorited ? 'fill-current' : ''}`} />
                </span>
                <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">{isFavorited ? '已藏' : '收藏'}</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawer((cur) => (cur === 'episodes' ? null : 'episodes'))}
                title="选集 (E)"
                className="flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
              >
                <span className={`flex h-9 w-9 items-center justify-center rounded-full border transition-all md:h-11 md:w-11 ${
                  drawer === 'episodes' ? 'border-white/40 bg-white text-zinc-950' : 'border-white/15 bg-black/50 text-white backdrop-blur-sm hover:bg-black/70 md:bg-black/45'
                }`}>
                  <ListVideo className="h-4 w-4 md:h-5 md:w-5" />
                </span>
                <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">{detail?.episodes?.length ? `${detail.episodes.length}集` : '选集'}</span>
              </button>

              <button
                type="button"
                onClick={() => setDrawer((cur) => (cur === 'comments' ? null : 'comments'))}
                title="评论 (C)"
                className="flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
              >
                <span className={`flex h-9 w-9 items-center justify-center rounded-full border transition-all md:h-11 md:w-11 ${
                  drawer === 'comments' ? 'border-white/40 bg-white text-zinc-950' : 'border-white/15 bg-black/50 text-white backdrop-blur-sm hover:bg-black/70 md:bg-black/45'
                }`}>
                  <MessageSquare className="h-4 w-4 md:h-5 md:w-5" />
                </span>
                <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">评论</span>
              </button>

              <button
                type="button"
                onClick={toggleDanmaku}
                title="开关弹幕 (D)"
                className="flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
              >
                <span className={`flex h-9 w-9 items-center justify-center rounded-full border transition-all md:h-11 md:w-11 ${
                  prefs.danmakuEnabled ? 'border-primary/50 bg-primary/30 text-primary backdrop-blur-sm md:bg-primary/25' : 'border-white/15 bg-black/50 text-white/80 backdrop-blur-sm hover:bg-black/70 md:bg-black/45 md:text-white/70'
                }`}>
                  <Sparkles className="h-4 w-4 md:h-5 md:w-5" />
                </span>
                <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">弹幕</span>
              </button>

              <div ref={volumeBoxRef} data-no-swipe="true" className="relative flex shrink-0 flex-col items-center">
                <button
                  type="button"
                  onClick={() => setVolumeOpen((v) => !v)}
                  title={`点击/滚轮调节音量 (${Math.round((muted ? 0 : volume) * 100)}%)`}
                  className="flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
                >
                  <span className={`flex h-9 w-9 items-center justify-center rounded-full border text-white backdrop-blur-sm transition-all md:h-11 md:w-11 ${
                    volumeOpen
                      ? 'border-white/40 bg-white/25'
                      : 'border-white/15 bg-black/50 hover:bg-black/70 md:bg-black/70'
                  }`}>
                    {muted || volume === 0 ? <VolumeX className="h-4 w-4 text-amber-400 md:h-5 md:w-5" /> : <Volume2 className="h-4 w-4 md:h-5 md:w-5" />}
                  </span>
                  <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">
                    {muted || volume === 0 ? '静音' : `${Math.round(volume * 100)}%`}
                  </span>
                </button>
                {volumeOpen && (
                  <div
                    data-no-swipe="true"
                    onClick={(e) => e.stopPropagation()}
                    className="absolute bottom-full right-0 z-40 mb-2 flex w-11 flex-col items-center gap-2 rounded-xl border border-white/15 bg-zinc-900/95 px-2 py-2.5 shadow-2xl backdrop-blur-md md:bottom-auto md:right-full md:top-1/2 md:mb-0 md:mr-2 md:-translate-y-1/2"
                  >
                    <span className="tabular-nums text-[10px] font-medium text-white/85">
                      {Math.round((muted ? 0 : volume) * 100)}%
                    </span>
                    <div
                      role="slider"
                      aria-label="音量调节"
                      aria-orientation="vertical"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round((muted ? 0 : volume) * 100)}
                      tabIndex={0}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                        volumeVerticalDraggingRef.current = true;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const val = 1 - Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                        applyVolume(val);
                      }}
                      onPointerMove={(e) => {
                        if (!volumeVerticalDraggingRef.current) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const val = 1 - Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
                        applyVolume(val);
                      }}
                      onPointerUp={() => {
                        volumeVerticalDraggingRef.current = false;
                      }}
                      onPointerCancel={() => {
                        volumeVerticalDraggingRef.current = false;
                      }}
                      className="relative flex h-24 w-6 cursor-pointer touch-none justify-center py-0.5"
                    >
                      <div className="relative h-full w-1.5 rounded-full bg-white/20">
                        <div
                          className="absolute inset-x-0 bottom-0 rounded-full bg-primary"
                          style={{ height: `${Math.round((muted ? 0 : volume) * 100)}%` }}
                        >
                          <span className="absolute left-1/2 top-0 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow" />
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (muted || volume === 0) {
                          applyVolume(lastVolumeRef.current > 0 ? lastVolumeRef.current : 0.8, { toast: true });
                        } else {
                          applyVolume(0, { toast: true });
                        }
                      }}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-white/10 text-white/85 hover:bg-white/20"
                      title={muted || volume === 0 ? '恢复声音' : '静音'}
                    >
                      {muted || volume === 0 ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleDownloadCurrent}
                title="下载当前集"
                className="flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur-sm transition-all hover:bg-black/70 md:h-11 md:w-11 md:bg-black/70">
                  <Download className="h-4 w-4 md:h-4.5 md:w-4.5" />
                </span>
                <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">下载</span>
              </button>

              <button
                type="button"
                onClick={() => openInFullPlayer({ ...currentDrama, source: currentDrama.source || 'hongguo' })}
                title="在完整影院播放器中打开（支持倍速/转码/置顶/画中画）"
                className="flex shrink-0 flex-col items-center gap-0.5 md:gap-1"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white backdrop-blur-sm transition-all hover:bg-white hover:text-zinc-950 md:h-11 md:w-11 md:bg-black/70">
                  <Maximize2 className="h-4 w-4 md:h-4.5 md:w-4.5" />
                </span>
                <span className="text-[9.5px] leading-none text-white/90 drop-shadow md:text-[10px] md:text-white/75">影院</span>
              </button>

              <button
                type="button"
                onClick={goNext}
                disabled={currentIndex >= dramas.length - 1}
                title="下一部 (↓ / J)"
                className="hidden h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white transition-all hover:bg-black/70 disabled:opacity-30 md:flex"
              >
                <ChevronDown className="h-5 w-5" />
              </button>
            </div>

            {/* 选集 / 评论抽屉（手机端底部弹出，桌面端侧边栏） */}
            {drawer && (
              <>
                <div
                  data-no-swipe="true"
                  onClick={() => setDrawer(null)}
                  className="fixed inset-0 z-30 bg-black/55 md:hidden"
                />
                <aside
                  data-no-swipe="true"
                  className="fixed inset-x-0 bottom-0 z-40 flex h-[58vh] flex-col overflow-hidden rounded-t-2xl border border-white/12 bg-zinc-950/96 shadow-2xl md:static md:h-full md:w-72 md:shrink-0 md:rounded-2xl md:bg-zinc-950/94"
                >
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
              </>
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
            <div className="flex justify-between"><span>音量调节</span><kbd className="rounded bg-white/15 px-1.5">点击/悬停滚轮</kbd></div>
            <div className="flex justify-between"><span>倍速调节</span><kbd className="rounded bg-white/15 px-1.5">Z / X</kbd></div>
            <div className="flex justify-between"><span>弹幕开关</span><kbd className="rounded bg-white/15 px-1.5">D</kbd></div>
            <div className="flex justify-between"><span>选集 / 评论</span><kbd className="rounded bg-white/15 px-1.5">E / C</kbd></div>
          </div>
        </div>
      )}
    </div>
  );
}
