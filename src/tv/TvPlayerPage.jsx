import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Heart,
  ArrowLeft,
  Loader2,
  AlertCircle,
  SkipBack,
  SkipForward,
  Gauge,
  Tv,
  Sparkles,
  Maximize2,
  Minimize2,
  Bell,
} from 'lucide-react';
import {
  browseCatalog,
  getPlayUrl,
  getSeriesDetail,
  getSeriesRelated,
  getSeriesSeasons,
} from '../lib/api';
import {
  getPrefs,
  getReservations,
  getSeriesFitMode,
  getWatchHistory,
  savePrefs,
  saveSeriesFitMode,
  saveWatchProgress,
  toggleReservation,
} from '../lib/storage';
import {
  isAndroidTvNative,
  isNativePlayerAvailable,
  openNativePlayer,
  requestAndroidAudioFocus,
  setAndroidImmersiveFullscreen,
  subscribeNativePlayerEvent,
} from '../lib/nativePlayer';
import { focusFirstIn } from './useTvNavigation';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const QUALITIES = [
  { value: 'auto', label: '自动' },
  { value: '1080p', label: '1080P' },
  { value: '720p', label: '720P' },
  { value: '540p', label: '540P' },
];

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export default function TvPlayerPage({
  drama,
  largeScale = false,
  isFavorited,
  onToggleFavorite,
  onSwitchDrama,
  onBack,
}) {
  const nativeAvailable = isNativePlayerAvailable();
  const isRealTv = isAndroidTvNative();
  // 仅真正 Android TV 盒子默认直接走全屏原生 ExoPlayer；手机/平板手动切 TV 模式默认页内 <video> 播放
  const nativeMode = nativeAvailable && isRealTv;

  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [currentEp, setCurrentEp] = useState(null);
  const [playUrl, setPlayUrl] = useState('');
  const [loadingPlay, setLoadingPlay] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [seasons, setSeasons] = useState([]);
  const [reservedIds, setReservedIds] = useState(() => new Set(getReservations().map((r) => r.series_id)));
  const [related, setRelated] = useState(null);

  const [quality, setQuality] = useState(() => getPrefs().videoQuality || 'auto');
  const [speed, setSpeed] = useState(() => {
    const s = Number(getPrefs().playbackSpeed);
    return SPEEDS.includes(s) ? s : 1;
  });
  const [fitMode, setFitMode] = useState(() => getSeriesFitMode(drama.series_id));
  const [resumePos, setResumePos] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const effectiveFullscreen = isFullscreen || pseudoFullscreen;

  const pageRef = useRef(null);
  const stageRef = useRef(null);
  const videoRef = useRef(null);
  const epBtnRefs = useRef(new Map());
  const pendingSeekRef = useRef(0);
  const lastSaveRef = useRef(0);
  const launchSeqRef = useRef(0);
  const autoOpenNativeRef = useRef(true);
  const nativeLandscapeRef = useRef(isRealTv);
  const speedRecheckTimerRef = useRef(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2400);
  }, []);

  const currentEpIndex = useMemo(() => {
    if (!detail?.episodes?.length || !currentEp) return -1;
    return detail.episodes.findIndex((e) => e.vid === currentEp.vid);
  }, [detail?.episodes, currentEp]);

  const hasPrevEp = currentEpIndex > 0;
  const hasNextEp = currentEpIndex >= 0 && detail?.episodes ? currentEpIndex < detail.episodes.length - 1 : false;

  const qualityLabel = useMemo(
    () => QUALITIES.find((q) => q.value === quality)?.label || quality,
    [quality]
  );

  const ensureAudioActive = useCallback((videoEl) => {
    if (!videoEl) return;
    if (videoEl.muted || videoEl.volume === 0) {
      try {
        videoEl.muted = false;
        videoEl.volume = 1;
      } catch {}
    }
    if (nativeAvailable) {
      requestAndroidAudioFocus();
    }
  }, [nativeAvailable]);

  useEffect(() => {
    if (nativeMode) return undefined;
    const onRestoreAudio = () => {
      if (document.visibilityState === 'hidden') return;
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
  }, [nativeMode, ensureAudioActive]);

  const launchNative = useCallback(
    (url, dObj, epObj, seekSec = 0, force = false) => {
      if (!nativeAvailable || (!nativeMode && !force) || !url || !dObj || !epObj) return false;
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {}
      }
      const idx = dObj.episodes?.findIndex((e) => e.vid === epObj.vid) ?? -1;
      const hasPrev = idx > 0;
      const hasNext = idx >= 0 && dObj.episodes ? idx < dObj.episodes.length - 1 : false;
      return openNativePlayer({
        url,
        title: dObj.series_title || drama.series_title,
        subtitle: `第 ${epObj.index} 集`,
        startTime: Math.max(0, Number(seekSec) || 0),
        speed,
        fitMode,
        hasPrev,
        hasNext,
        hideControls: true,
        landscape:
          isRealTv ||
          nativeLandscapeRef.current ||
          (typeof window !== 'undefined' && window.innerWidth > window.innerHeight),
      });
    },
    [nativeAvailable, nativeMode, isRealTv, drama.series_title, speed, fitMode]
  );

  const loadEpisode = useCallback(
    async (dObj, ep, seekTo = 0, options = {}) => {
      if (!dObj || !ep) return;
      const seq = ++launchSeqRef.current;
      const targetQuality = options.quality || quality || 'auto';
      const shouldLaunchNative = options.launchNative !== undefined ? options.launchNative : autoOpenNativeRef.current;

      setCurrentEp(ep);
      setPlayUrl('');
      setError('');
      setLoadingPlay(true);
      setResumePos(seekTo);
      setCurTime(seekTo);
      pendingSeekRef.current = seekTo;

      try {
        const res = await getPlayUrl(dObj.series_id, ep.vid, targetQuality);
        if (launchSeqRef.current !== seq) return;
        if (res?.has_spade_a || !res?.url) {
          setError('该集片源暂未就绪，请重试或切换其他集数');
          return;
        }
        setPlayUrl(res.url);
        saveWatchProgress({
          series_id: dObj.series_id,
          series_title: dObj.series_title,
          cover: dObj.cover || drama.cover || '',
          episode_count: dObj.episode_count || dObj.episodes?.length || 0,
          episode_index: ep.index,
          vid: ep.vid,
          position: Math.floor(seekTo || 0),
          source: drama.source || undefined,
        });
        if (nativeMode && shouldLaunchNative) {
          launchNative(res.url, dObj, ep, seekTo);
        }
      } catch (err) {
        if (launchSeqRef.current !== seq) return;
        setError(String(err?.message || err));
      } finally {
        if (launchSeqRef.current === seq) setLoadingPlay(false);
      }
    },
    [quality, drama.cover, drama.source, nativeMode, launchNative]
  );

  const handleEndedOrNextDrama = useCallback(async () => {
    if (!detail || !currentEp) return;
    const idx = detail.episodes?.findIndex((e) => e.vid === currentEp.vid) ?? -1;
    if (idx >= 0 && idx < (detail.episodes?.length || 0) - 1) {
      const nextEp = detail.episodes[idx + 1];
      showToast(`自动连播第 ${nextEp.index} 集`);
      loadEpisode(detail, nextEp, 0, { launchNative: true });
      return;
    }

    if (!onSwitchDrama) {
      showToast('全剧已播完');
      return;
    }

    if (seasons.length > 1) {
      const sIdx = seasons.findIndex((s) => s.series_id === detail.series_id);
      const nextSeason = seasons.slice(sIdx + 1).find((s) => !s.upcoming && s.series_id !== detail.series_id);
      if (nextSeason) {
        showToast(`即将连播 ${nextSeason.label || nextSeason.series_title}`);
        onSwitchDrama({
          series_id: nextSeason.series_id,
          series_title: nextSeason.series_title,
          cover: nextSeason.cover || detail.cover || drama.cover || '',
          episode_count: nextSeason.episode_count,
          source: 'hongguo',
          episode_index: 1,
        });
        return;
      }
    }

    const seenIds = new Set([String(detail.series_id)]);
    const relatedPool = [
      ...(related?.recommends || []),
      ...(related?.author_works || []),
      ...(related?.adaptations || []),
    ].filter((r) => {
      const id = String(r?.series_id || '');
      if (!id || seenIds.has(id) || r?.current) return false;
      seenIds.add(id);
      return true;
    });

    let nextDrama = null;
    if (relatedPool.length > 0) {
      nextDrama = relatedPool[Math.floor(Math.random() * relatedPool.length)];
    } else {
      const channels = ['real-drama', 'comic-drama', 'ai-drama'];
      const randCh = channels[Math.floor(Math.random() * channels.length)];
      const randPg = Math.floor(Math.random() * 4) + 1;
      try {
        const res = await browseCatalog({ source: 'hongguo', category: randCh, genre: '', page: randPg });
        const pool = (res?.results || []).filter((r) => r?.series_id && String(r.series_id) !== String(detail.series_id));
        if (pool.length > 0) {
          nextDrama = pool[Math.floor(Math.random() * pool.length)];
        }
      } catch {
        nextDrama = null;
      }
    }

    if (nextDrama) {
      showToast(`全剧已播完，切换《${nextDrama.series_title}》`);
      onSwitchDrama({
        series_id: nextDrama.series_id,
        series_title: nextDrama.series_title,
        cover: nextDrama.cover || '',
        episode_count: nextDrama.episode_count || 0,
        source: nextDrama.source || 'hongguo',
        episode_index: 1,
      });
    } else {
      showToast('全剧已播完');
    }
  }, [detail, currentEp, seasons, related, drama.cover, onSwitchDrama, loadEpisode, showToast]);

  // 加载剧集详情 + 后台获取多季/相关作品
  useEffect(() => {
    let cancelled = false;
    autoOpenNativeRef.current = true;
    setLoadingDetail(true);
    setError('');
    setDetail(null);
    setCurrentEp(null);
    setPlayUrl('');
    setSeasons([]);
    setRelated(null);
    setFitMode(getSeriesFitMode(drama.series_id));

    getSeriesDetail(drama.series_id)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        if (res?.episodes?.length > 0) {
          const hist = getWatchHistory().find((h) => h.series_id === drama.series_id);
          const targetIdx = drama.episode_index || hist?.episode_index || 1;
          const targetEp = res.episodes.find((e) => e.index === targetIdx) || res.episodes[0];
          const seekTo = hist?.episode_index === targetEp.index ? Number(hist.position) || 0 : 0;
          loadEpisode(res, targetEp, seekTo, { launchNative: true });
        } else {
          setError('暂无可用分集');
        }

        const isComic =
          res.content_type === 1004 ||
          /漫剧|动态漫|动漫|AI剧/i.test(`${res.series_title} ${(res.tags || []).join(' ')}`);
        getSeriesSeasons(drama.series_id, res.series_title)
          .then((list) => {
            if (!cancelled && Array.isArray(list)) setSeasons(list);
          })
          .catch(() => {});
        getSeriesRelated({
          seriesId: drama.series_id,
          seriesTitle: res.series_title,
          author: res.author || '',
          novelTitle: res.related_novel_title || '',
          isComic,
        })
          .then((rel) => {
            if (!cancelled && rel) {
              setRelated(rel);
              if (Array.isArray(rel.seasons) && rel.seasons.length > 0) {
                setSeasons(rel.seasons);
              }
            }
          })
          .catch(() => {});
      })
      .catch((err) => {
        if (!cancelled) setError(String(err?.message || err));
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drama.series_id, drama.episode_index]);

  // 订阅 Android 原生 ExoPlayer 返回事件（包括手机/平板报错兜底或手动开启原生硬解）
  useEffect(() => {
    if (!nativeAvailable) return undefined;
    return subscribeNativePlayerEvent((evt) => {
      if (!evt || !detail || !currentEp) return;
      if (typeof evt.landscape === 'boolean') {
        nativeLandscapeRef.current = isRealTv || evt.landscape;
      }
      const pos = Number(evt.positionSec) || 0;
      if (evt.speed && Number(evt.speed) >= 0.75 && Number(evt.speed) <= 3) {
        const nextSpeed = Number(evt.speed);
        setSpeed(nextSpeed);
        savePrefs({ playbackSpeed: nextSpeed });
      }
      if (evt.fitMode === 'cover' || evt.fitMode === 'contain') {
        setFitMode(saveSeriesFitMode(drama.series_id, evt.fitMode));
      }
      if (pos > 0) {
        setResumePos(pos);
        setCurTime(pos);
        saveWatchProgress({
          series_id: detail.series_id,
          series_title: detail.series_title,
          cover: detail.cover || drama.cover || '',
          episode_count: detail.episode_count || detail.episodes?.length || 0,
          episode_index: currentEp.index,
          vid: currentEp.vid,
          position: Math.floor(pos),
          source: drama.source || undefined,
        });
      }

      const idx = detail.episodes?.findIndex((e) => e.vid === currentEp.vid) ?? -1;
      if (evt.action === 'prev' && idx > 0) {
        loadEpisode(detail, detail.episodes[idx - 1], 0, { launchNative: true });
      } else if (evt.action === 'next' && idx >= 0 && idx < (detail.episodes?.length || 0) - 1) {
        loadEpisode(detail, detail.episodes[idx + 1], 0, { launchNative: true });
      } else if (evt.action === 'ended') {
        handleEndedOrNextDrama();
      } else if (evt.action === 'error' && evt.error) {
        setError(`原生硬解播放失败：${evt.error}`);
      } else {
        autoOpenNativeRef.current = false;
        requestAnimationFrame(() => focusFirstIn(pageRef.current));
      }
    });
  }, [nativeAvailable, detail, currentEp, drama, loadEpisode, handleEndedOrNextDrama]);

  // 同步预览模式 <video> 倍速
  useEffect(() => {
    if (nativeMode || !videoRef.current) return;
    videoRef.current.defaultPlaybackRate = speed;
    videoRef.current.playbackRate = speed;
  }, [nativeMode, speed, playUrl]);

  // 选集按钮自动滚入视野
  useEffect(() => {
    if (!currentEp?.vid) return;
    const btn = epBtnRefs.current.get(currentEp.vid);
    if (btn && typeof btn.scrollIntoView === 'function') {
      requestAnimationFrame(() => btn.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }
  }, [currentEp?.vid, detail?.episodes?.length]);

  // 非原生预览模式下支持遥控器播放/快进快退快捷键
  useEffect(() => {
    if (nativeMode) return undefined;
    const onKey = (e) => {
      const v = videoRef.current;
      if (!v || !playUrl) return;
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (e.key === ' ' && tag !== 'button') {
        e.preventDefault();
        if (v.paused) v.play().catch(() => {});
        else v.pause();
      } else if (e.key === 'MediaPlayPause') {
        e.preventDefault();
        if (v.paused) v.play().catch(() => {});
        else v.pause();
      } else if (e.key === 'MediaFastForward') {
        e.preventDefault();
        v.currentTime = Math.min(v.duration || 99999, v.currentTime + 10);
      } else if (e.key === 'MediaRewind') {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 10);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nativeMode, playUrl]);

  const toggleFullscreen = useCallback(() => {
    if (nativeMode) return;
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      if (exitFn) exitFn.call(document).catch(() => {});
      return;
    }
    const stage = stageRef.current;
    const reqFn = stage?.requestFullscreen || stage?.webkitRequestFullscreen;
    if (reqFn) {
      Promise.resolve(reqFn.call(stage)).catch(() => {
        setPseudoFullscreen(true);
      });
    } else {
      setPseudoFullscreen(true);
    }
  }, [nativeMode, pseudoFullscreen]);

  useEffect(() => {
    if (nativeMode) return undefined;
    const onFsChange = () => {
      const fs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      setIsFullscreen(fs);
      if (fs) setPseudoFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, [nativeMode]);

  useEffect(() => {
    setAndroidImmersiveFullscreen(effectiveFullscreen || isRealTv);
  }, [effectiveFullscreen, isRealTv]);

  useEffect(() => {
    return () => {
      if (speedRecheckTimerRef.current) clearTimeout(speedRecheckTimerRef.current);
      if (!isRealTv) setAndroidImmersiveFullscreen(false);
      const v = videoRef.current;
      if (v) {
        try {
          v.pause();
          v.removeAttribute('src');
          v.load();
        } catch {}
      }
    };
  }, [isRealTv]);

  const handlePlayNow = () => {
    if (!detail || !currentEp) return;
    if (nativeMode) {
      if (playUrl) {
        launchNative(playUrl, detail, currentEp, resumePos);
      } else {
        loadEpisode(detail, currentEp, resumePos, { launchNative: true });
      }
      return;
    }
    const v = videoRef.current;
    if (v) {
      if (v.paused) v.play().catch(() => {});
      else v.pause();
    }
  };

  const cycleQuality = () => {
    const idx = QUALITIES.findIndex((q) => q.value === quality);
    const next = QUALITIES[(idx + 1) % QUALITIES.length] || QUALITIES[0];
    setQuality(next.value);
    savePrefs({ videoQuality: next.value });
    showToast(`清晰度：${next.label}`);
    if (detail && currentEp) {
      loadEpisode(detail, currentEp, nativeMode ? resumePos : (videoRef.current?.currentTime || 0), {
        quality: next.value,
        launchNative: false,
      });
    }
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
    setSpeed(next);
    savePrefs({ playbackSpeed: next });
    showToast(`倍速：${next}x`);
  };

  const handlePrevEp = () => {
    if (!detail?.episodes || !hasPrevEp) return;
    loadEpisode(detail, detail.episodes[currentEpIndex - 1], 0, { launchNative: nativeMode });
  };

  const handleToggleReserveSeason = useCallback((s) => {
    const { list, reserved } = toggleReservation({
      series_id: s.series_id,
      series_title: s.series_title,
      cover: s.cover || detail?.cover || drama.cover || '',
      episode_count: s.episode_count || 0,
      expected_text: s.upcoming ? '新季待上线' : '已上线',
      online: !s.upcoming,
      source: drama.source || 'hongguo',
    });
    setReservedIds(new Set(list.map((r) => r.series_id)));
    showToast(reserved ? `已预约《${s.label || s.series_title}》，上线后提醒` : '已取消预约');
  }, [detail?.cover, drama.cover, drama.source, showToast]);

  const handleNextEp = () => {
    if (!detail?.episodes || !hasNextEp) return;
    loadEpisode(detail, detail.episodes[currentEpIndex + 1], 0, { launchNative: nativeMode });
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v || !detail || !currentEp) return;
    const t = v.currentTime || 0;
    setCurTime(t);
    setResumePos(t);
    if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration);

    const now = Date.now();
    if (now - lastSaveRef.current < 5000) return;
    lastSaveRef.current = now;
    saveWatchProgress({
      series_id: detail.series_id,
      series_title: detail.series_title,
      cover: detail.cover || drama.cover || '',
      episode_count: detail.episode_count || detail.episodes?.length || 0,
      episode_index: currentEp.index,
      vid: currentEp.vid,
      position: Math.floor(t),
      source: drama.source || undefined,
    });
  };

  return (
    <div
      ref={pageRef}
      className="relative mx-auto flex min-h-full max-w-[1440px] flex-col gap-6 px-8 py-6 lg:flex-row"
    >
      {toast && (
        <div className="pointer-events-none fixed left-1/2 top-20 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-zinc-900/95 px-6 py-2.5 text-base font-semibold text-white shadow-2xl">
          {toast}
        </div>
      )}

      {/* 左侧：播放舞台 / 剧集信息 + 大号操作按钮 */}
      <section className="flex flex-1 flex-col gap-5">
        <div
          ref={stageRef}
          onDoubleClick={() => {
            if (!nativeMode && playUrl) toggleFullscreen();
          }}
          className={
            pseudoFullscreen
              ? 'fixed inset-0 z-[90] flex h-[100dvh] w-screen items-center justify-center bg-black'
              : 'relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-3xl border border-white/10 bg-black shadow-2xl'
          }
        >
          {(detail?.cover || drama.cover) && (
            <img
              src={detail?.cover || drama.cover}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-2xl"
            />
          )}

          {nativeMode ? (
            <div className="relative z-10 flex flex-col items-center gap-4 px-8 text-center">
              {(detail?.cover || drama.cover) && (
                <img
                  src={detail?.cover || drama.cover}
                  alt={detail?.series_title || drama.series_title}
                  referrerPolicy="no-referrer"
                  className="h-52 w-36 rounded-2xl object-cover shadow-2xl ring-1 ring-white/20"
                />
              )}
              <div className="inline-flex items-center gap-2 rounded-full bg-emerald-500/20 px-4 py-1 text-sm font-semibold text-emerald-300">
                <Tv className="h-4 w-4" />
                Android TV 原生硬解 · Media3 ExoPlayer
              </div>
              {loadingDetail || loadingPlay ? (
                <div className="flex items-center gap-2 text-base text-zinc-200">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                  <span>{loadingDetail ? '正在加载全集列表...' : '正在获取播放直链...'}</span>
                </div>
              ) : error ? (
                <div className="flex flex-col items-center gap-2 text-red-300">
                  <AlertCircle className="h-7 w-7" />
                  <p className="max-w-md text-sm">{error}</p>
                </div>
              ) : (
                <p className="text-sm text-zinc-300">
                  按下方「{resumePos > 5 ? `续播第 ${currentEp?.index || 1} 集` : '立即播放'}」进入全屏硬解，遥控器支持 ↑↓ 切集 · ←→ 快进退 · 菜单调速
                </p>
              )}
            </div>
          ) : playUrl ? (
            <video
              ref={videoRef}
              src={playUrl}
              autoPlay
              playsInline
              onPlay={() => setIsPlaying(true)}
              onPlaying={(e) => {
                ensureAudioActive(e.currentTarget);
                const vEl = e.currentTarget;
                const target = speedRef.current;
                if (vEl.defaultPlaybackRate !== target) vEl.defaultPlaybackRate = target;
                if (vEl.playbackRate !== target) vEl.playbackRate = target;
                if (speedRecheckTimerRef.current) clearTimeout(speedRecheckTimerRef.current);
                speedRecheckTimerRef.current = setTimeout(() => {
                  speedRecheckTimerRef.current = null;
                  const cur = videoRef.current;
                  const expected = speedRef.current;
                  if (cur && !cur.paused && Math.abs(cur.playbackRate - expected) > 0.01) {
                    cur.defaultPlaybackRate = expected;
                    cur.playbackRate = expected;
                  }
                }, 400);
              }}
              onSeeked={(e) => {
                ensureAudioActive(e.currentTarget);
                if (e.currentTarget.playbackRate !== speed) e.currentTarget.playbackRate = speed;
              }}
              onPause={() => setIsPlaying(false)}
              onLoadedMetadata={(e) => {
                const dur = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
                setDuration(dur);
                if (pendingSeekRef.current > 2 && dur > pendingSeekRef.current + 2) {
                  e.currentTarget.currentTime = pendingSeekRef.current;
                  pendingSeekRef.current = 0;
                }
                e.currentTarget.playbackRate = speed;
                ensureAudioActive(e.currentTarget);
              }}
              onTimeUpdate={handleTimeUpdate}
              onEnded={handleEndedOrNextDrama}
              onError={() => {
                if (nativeAvailable && playUrl && detail && currentEp) {
                  showToast('正在自动切换原生硬解播放');
                  const pos = videoRef.current?.currentTime || curTime || 0;
                  launchNative(playUrl, detail, currentEp, pos, true);
                }
              }}
              className={`relative z-10 h-full w-full ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
            />
          ) : (
            <div className="relative z-10 flex flex-col items-center gap-3 text-zinc-300">
              {loadingDetail || loadingPlay ? (
                <>
                  <Loader2 className="h-9 w-9 animate-spin text-primary" />
                  <span className="text-base">{loadingDetail ? '正在加载全集...' : '正在获取直链...'}</span>
                </>
              ) : error ? (
                <>
                  <AlertCircle className="h-9 w-9 text-red-400" />
                  <span className="max-w-md text-center text-sm text-red-300">{error}</span>
                </>
              ) : null}
            </div>
          )}
        </div>

        {/* 剧名与简介 */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold text-white">
              {detail?.series_title || drama.series_title}
            </h1>
            {currentEp && (
              <span className="rounded-lg bg-primary/25 px-3 py-1 text-sm font-semibold text-rose-200 tabular-nums">
                第 {currentEp.index} 集
              </span>
            )}
            {!nativeMode && duration > 0 && (
              <span className="text-sm text-zinc-400 tabular-nums">
                {formatClock(curTime)} / {formatClock(duration)}
              </span>
            )}
          </div>
          {detail?.intro && (
            <p className="line-clamp-2 text-[15px] leading-relaxed text-zinc-400">{detail.intro}</p>
          )}
        </div>

        {/* 遥控器大号操作栏 */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            data-tv-focusable="true"
            data-tv-autofocus="true"
            disabled={!currentEp}
            onClick={handlePlayNow}
            className="tv-focusable inline-flex h-13 min-h-[48px] items-center gap-2 rounded-xl bg-primary px-7 text-[16px] font-bold text-white shadow-lg shadow-primary/35 disabled:opacity-40"
          >
            {nativeMode ? (
              <Play className="h-5 w-5 fill-current" />
            ) : isPlaying ? (
              <Pause className="h-5 w-5" />
            ) : (
              <Play className="h-5 w-5 fill-current" />
            )}
            {nativeMode
              ? resumePos > 5
                ? `续播 ${formatClock(resumePos)}`
                : '立即播放'
              : isPlaying
              ? '暂停'
              : '继续播放'}
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            disabled={!hasPrevEp}
            onClick={handlePrevEp}
            className="tv-focusable inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-100 disabled:opacity-35"
          >
            <SkipBack className="h-5 w-5" />
            上一集
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            disabled={!hasNextEp}
            onClick={handleNextEp}
            className="tv-focusable inline-flex min-h-[48px] items-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-100 disabled:opacity-35"
          >
            <SkipForward className="h-5 w-5" />
            下一集
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => onToggleFavorite?.(detail || drama)}
            className={`tv-focusable inline-flex min-h-[48px] items-center gap-2 rounded-xl border px-5 text-[15px] font-semibold ${
              isFavorited
                ? 'border-primary/60 bg-primary/20 text-rose-200'
                : 'border-white/15 bg-zinc-900 text-zinc-100'
            }`}
          >
            <Heart className={`h-5 w-5 ${isFavorited ? 'fill-current text-primary' : ''}`} />
            {isFavorited ? '已藏' : '收藏'}
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={cycleQuality}
            className="tv-focusable inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-100"
          >
            <Sparkles className="h-5 w-5 text-amber-300" />
            清晰度：{qualityLabel}
          </button>

          <button
            type="button"
            data-tv-focusable="true"
            onClick={cycleSpeed}
            className="tv-focusable inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold tabular-nums text-zinc-100"
          >
            <Gauge className="h-5 w-5 text-emerald-300" />
            倍速：{speed}x
          </button>

          {!nativeMode && nativeAvailable && (
            <button
              type="button"
              data-tv-focusable="true"
              disabled={!playUrl || !detail || !currentEp}
              onClick={() => {
                const pos = videoRef.current?.currentTime || curTime || 0;
                launchNative(playUrl, detail, currentEp, pos, true);
              }}
              className="tv-focusable inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-5 text-[15px] font-semibold text-emerald-200 disabled:opacity-35"
            >
              <Tv className="h-5 w-5 text-emerald-300" />
              原生硬解
            </button>
          )}

          {!nativeMode && (
            <button
              type="button"
              data-tv-focusable="true"
              disabled={!playUrl}
              onClick={toggleFullscreen}
              className="tv-focusable inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-100 disabled:opacity-35"
            >
              {effectiveFullscreen ? (
                <Minimize2 className="h-5 w-5 text-sky-300" />
              ) : (
                <Maximize2 className="h-5 w-5 text-sky-300" />
              )}
              {effectiveFullscreen ? '退出全屏' : '全屏'}
            </button>
          )}

          <button
            type="button"
            data-tv-focusable="true"
            onClick={onBack}
            className="tv-focusable inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-5 text-[15px] font-semibold text-zinc-200"
          >
            <ArrowLeft className="h-5 w-5" />
            返回列表
          </button>
        </div>
      </section>

      {/* 右侧：大号选集网格 */}
      <aside className="flex w-full flex-col gap-4 rounded-3xl border border-white/10 bg-zinc-900/75 p-5 lg:w-[390px] lg:shrink-0">
        {seasons.length > 1 && (
          <div className="flex flex-col gap-2 border-b border-white/10 pb-3">
            <span className={`font-semibold text-zinc-300 ${largeScale ? 'text-base' : 'text-xs'}`}>
              多季切换 / 预约
            </span>
            <div className="flex flex-wrap gap-2">
              {seasons.map((s) => {
                const isCurrent = s.series_id === detail?.series_id;
                const reserved = reservedIds.has(s.series_id);
                return (
                  <button
                    key={s.series_id}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => {
                      if (s.upcoming) handleToggleReserveSeason(s);
                      else onSwitchDrama?.({ ...s, source: drama.source || 'hongguo', episode_index: 1 });
                    }}
                    className={`tv-focusable inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 font-semibold ${
                      largeScale ? 'text-[15px]' : 'text-xs'
                    } ${
                      isCurrent
                        ? 'bg-primary text-white shadow-md shadow-primary/30'
                        : s.upcoming
                        ? reserved
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'border border-dashed border-white/25 bg-zinc-800/80 text-zinc-200'
                        : 'border border-white/10 bg-zinc-800/90 text-zinc-100'
                    }`}
                  >
                    {s.upcoming && <Bell className="h-3.5 w-3.5" />}
                    <span>{s.label || s.series_title}</span>
                    {s.upcoming && <span className="opacity-80">{reserved ? '已约' : '待上线'}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="flex items-center justify-between">
          <h2 className={`font-bold text-white ${largeScale ? 'text-xl' : 'text-lg'}`}>
            选集（{detail?.episodes?.length || 0}）
          </h2>
          <span className={`text-zinc-400 ${largeScale ? 'text-sm' : 'text-xs'}`}>按确定立即播放</span>
        </div>

        {loadingDetail ? (
          <div className="flex h-48 items-center justify-center text-zinc-400">
            <Loader2 className="mr-2 h-5 w-5 animate-spin text-primary" />
            加载中...
          </div>
        ) : (
          <div className={`grid max-h-[62vh] gap-3 overflow-y-auto pr-1 ${largeScale ? 'grid-cols-4' : 'grid-cols-5'}`}>
            {(detail?.episodes || []).map((ep) => {
              const active = currentEp?.vid === ep.vid;
              return (
                <button
                  key={ep.vid}
                  ref={(el) => {
                    if (el) epBtnRefs.current.set(ep.vid, el);
                    else epBtnRefs.current.delete(ep.vid);
                  }}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => loadEpisode(detail, ep, 0, { launchNative: nativeMode })}
                  className={`tv-focusable flex items-center justify-center rounded-xl font-semibold tabular-nums ${
                    largeScale ? 'h-14 text-lg' : 'h-12 text-base'
                  } ${
                    active
                      ? 'bg-primary text-white shadow-lg shadow-primary/35'
                      : 'border border-white/10 bg-zinc-800/90 text-zinc-100 hover:bg-zinc-700'
                  }`}
                >
                  {ep.index}
                </button>
              );
            })}
          </div>
        )}
      </aside>
    </div>
  );
}
