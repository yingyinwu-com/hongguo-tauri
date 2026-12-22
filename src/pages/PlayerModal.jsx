import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Loader2,
  Heart,
  AlertCircle,
  SkipForward,
  Download,
  Sparkles,
  MessageSquare,
  Maximize2,
  PictureInPicture2,
  Pin,
  PinOff,
  Monitor,
  SlidersHorizontal,
  ThumbsUp,
  Plus,
  Lock,
  Fingerprint,
  RefreshCw,
  Activity,
  Play,
  Pause,
  Repeat,
  RotateCcw,
  RotateCw,
} from 'lucide-react';
import ContextMenu from '../components/ContextMenu.jsx';
import Select from '../components/Select.jsx';
import {
  addDownloads,
  downloadFfmpeg,
  getAppSettings,
  getComments,
  getDanmaku,
  getFfmpegStatus,
  getPlayUrl,
  getSeriesDetail,
  rotateDeviceFingerprint,
  transcodeEpisodeH264,
} from '../lib/api';
import {
  getPrefs,
  getSeriesFitMode,
  getWatchHistory,
  savePrefs,
  saveSeriesFitMode,
  saveWatchProgress,
} from '../lib/storage';

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const IS_MOBILE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

export default function PlayerModal({
  drama,
  isFavorited,
  onToggleFavorite,
  onSeriesSeen,
  onOpenDiagnostics,
  onClose,
}) {
  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(true);
  const [currentEp, setCurrentEp] = useState(null);
  const [playUrl, setPlayUrl] = useState('');
  const [playMeta, setPlayMeta] = useState(null);
  const [loadingPlay, setLoadingPlay] = useState(false);
  const [transcoding, setTranscoding] = useState(false);
  const [error, setError] = useState('');
  const [videoError, setVideoError] = useState('');
  const [hevcNeedTranscode, setHevcNeedTranscode] = useState(false);
  const [ffmpegDownloading, setFfmpegDownloading] = useState(false);
  const [ffmpegDlState, setFfmpegDlState] = useState({ progress: 0, status: '', error: '' });
  const [toast, setToast] = useState('');
  const [speed, setSpeed] = useState(1);
  const [autoNext, setAutoNext] = useState(true);

  // 右侧栏标签：episodes / comments / danmaku
  const [sideTab, setSideTab] = useState('episodes');
  const [comments, setComments] = useState([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [danmakuList, setDanmakuList] = useState([]);
  const [activeDanmaku, setActiveDanmaku] = useState([]);
  const [blockedInput, setBlockedInput] = useState('');

  // 偏好与画面模式
  const [prefs, setPrefs] = useState(() => getPrefs());
  const [fitMode, setFitMode] = useState(() => getSeriesFitMode(drama.series_id));
  const [pinned, setPinned] = useState(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [rotatingFp, setRotatingFp] = useState(false);
  const [loopSingle, setLoopSingle] = useState(false);
  const [videoMenu, setVideoMenu] = useState(null);

  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const lastSaveRef = useRef(0);
  const pendingSeekRef = useRef(0);
  const firedDanmakuRef = useRef(new Set());
  const lastTimeRef = useRef(0);
  const hevcCheckTimerRef = useRef(null);
  const hevcCheckedRef = useRef(false);
  const dlPollTimerRef = useRef(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2200);
  }, []);

  const updatePref = useCallback((patch) => {
    setPrefs(savePrefs(patch));
  }, []);

  const filteredDanmaku = useMemo(() => {
    const words = (prefs.danmakuBlockedWords || []).map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (!words.length) return danmakuList;
    return danmakuList.filter((item) => {
      const lower = String(item.text || '').toLowerCase();
      return !words.some((w) => lower.includes(w));
    });
  }, [danmakuList, prefs.danmakuBlockedWords]);

  const runTranscode = useCallback(async (seriesId, ep) => {
    setTranscoding(true);
    setError('');
    setVideoError('');
    setHevcNeedTranscode(false);
    try {
      const tc = await transcodeEpisodeH264(seriesId, ep.vid);
      setPlayUrl(tc.url);
      setPlayMeta({ source: tc.source || 'app', codec: 'h264', transcoded: true });
      showToast(tc.cached ? '已命中 H.264 转码缓存' : '已完成 H.264 兼容转码');
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setTranscoding(false);
    }
  }, [showToast]);

  const checkHevcNoVideo = useCallback(async () => {
    if (IS_MOBILE) return;
    if (hevcCheckedRef.current || !videoRef.current || !detail || !currentEp) return;
    if (playMeta?.codec !== 'hevc' || playMeta?.transcoded) return;
    if (videoRef.current.videoWidth > 0) return;
    hevcCheckedRef.current = true;
    try {
      const st = await getFfmpegStatus();
      if (st?.available) {
        showToast('检测到当前设备不支持直接解码 HEVC，正在自动转码为 H.264...');
        await runTranscode(detail.series_id, currentEp);
      } else {
        setHevcNeedTranscode(true);
      }
    } catch {
      setHevcNeedTranscode(true);
    }
  }, [detail, currentEp, playMeta, runTranscode, showToast]);

  const scheduleHevcCheck = useCallback(() => {
    if (IS_MOBILE) return;
    if (hevcCheckTimerRef.current) clearTimeout(hevcCheckTimerRef.current);
    hevcCheckTimerRef.current = setTimeout(() => {
      checkHevcNoVideo();
    }, 1500);
  }, [checkHevcNoVideo]);

  const handleInstallFfmpegAndTranscode = useCallback(async () => {
    if (!detail || !currentEp || ffmpegDownloading) return;
    setFfmpegDownloading(true);
    setFfmpegDlState({ progress: 2, status: '正在准备下载 FFmpeg 组件...', error: '' });
    try {
      await downloadFfmpeg();
      if (dlPollTimerRef.current) clearInterval(dlPollTimerRef.current);
      dlPollTimerRef.current = setInterval(async () => {
        try {
          const st = await getFfmpegStatus();
          const dl = st?.downloadState || {};
          setFfmpegDlState({
            progress: Number(dl.progress) || 0,
            status: dl.status || '',
            error: dl.error || '',
          });
          if (!dl.downloading) {
            clearInterval(dlPollTimerRef.current);
            dlPollTimerRef.current = null;
            setFfmpegDownloading(false);
            if (st?.available) {
              await runTranscode(detail.series_id, currentEp);
            } else if (!dl.error) {
              setFfmpegDlState({ progress: 0, status: '', error: '组件安装未完成，请稍后重试或到设置中手动指定路径' });
            }
          }
        } catch (err) {
          clearInterval(dlPollTimerRef.current);
          dlPollTimerRef.current = null;
          setFfmpegDownloading(false);
          setFfmpegDlState({ progress: 0, status: '', error: String(err?.message || err) });
        }
      }, 1000);
    } catch (err) {
      setFfmpegDownloading(false);
      setFfmpegDlState({ progress: 0, status: '', error: String(err?.message || err) });
    }
  }, [detail, currentEp, ffmpegDownloading, runTranscode]);

  useEffect(() => {
    return () => {
      if (hevcCheckTimerRef.current) clearTimeout(hevcCheckTimerRef.current);
      if (dlPollTimerRef.current) clearInterval(dlPollTimerRef.current);
    };
  }, []);

  const loadEpisode = useCallback(async (seriesId, ep, seekTo = 0) => {
    setCurrentEp(ep);
    setPlayUrl('');
    setPlayMeta(null);
    setError('');
    setVideoError('');
    setHevcNeedTranscode(false);
    hevcCheckedRef.current = false;
    if (hevcCheckTimerRef.current) clearTimeout(hevcCheckTimerRef.current);
    setLoadingPlay(true);
    setActiveDanmaku([]);
    firedDanmakuRef.current = new Set();
    lastTimeRef.current = 0;
    pendingSeekRef.current = seekTo;

    try {
      const [res, settings] = await Promise.all([
        getPlayUrl(seriesId, ep.vid),
        getAppSettings().catch(() => ({ autoTranscodeHevc: false })),
      ]);
      if (res.has_spade_a) {
        setError('该集片源暂未完成解密，请重试或切换其他集数');
        return;
      }
      if (settings.autoTranscodeHevc && String(res.codec || '').toLowerCase() === 'hevc') {
        setLoadingPlay(false);
        await runTranscode(seriesId, ep);
        return;
      }
      setPlayUrl(res.url);
      setPlayMeta({ source: res.source || 'web', codec: res.codec || '' });
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setLoadingPlay(false);
    }

    // 零阻塞懒加载本集弹幕与评论
    getDanmaku(seriesId, ep.vid)
      .then((res) => setDanmakuList(Array.isArray(res?.items) ? res.items : []))
      .catch(() => setDanmakuList([]));
  }, [runTranscode]);

  useEffect(() => {
    let cancelled = false;
    setLoadingDetail(true);
    setError('');
    setFitMode(getSeriesFitMode(drama.series_id));
    getSeriesDetail(drama.series_id)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        if (onSeriesSeen && res.episode_count > 0) {
          onSeriesSeen(drama.series_id, res.episode_count);
        }
        if (res.episodes?.length > 0) {
          const hist = getWatchHistory().find((h) => h.series_id === drama.series_id);
          const targetIdx = drama.episode_index || hist?.episode_index || 1;
          const targetEp = res.episodes.find((e) => e.index === targetIdx) || res.episodes[0];
          const seekTo = hist?.episode_index === targetEp.index ? Number(hist.position) || 0 : 0;
          loadEpisode(drama.series_id, targetEp, seekTo);
        } else {
          setError('暂无可用分集');
        }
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
  }, [drama.series_id, drama.episode_index, loadEpisode, onSeriesSeen]);

  // 切换到评论标签时懒加载评论
  useEffect(() => {
    if (sideTab !== 'comments' || !detail) return;
    let cancelled = false;
    setLoadingComments(true);
    getComments(detail.series_id, currentEp?.vid || '')
      .then((res) => {
        if (!cancelled) setComments(Array.isArray(res?.comments) ? res.comments : []);
      })
      .catch(() => {
        if (!cancelled) setComments([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingComments(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sideTab, detail, currentEp?.vid]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, playUrl]);

  // 快捷键支持
  useEffect(() => {
    const onKey = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const v = videoRef.current;

      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (!v) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (v.paused) { v.play().catch(() => {}); showToast('继续播放'); }
        else { v.pause(); showToast('已暂停'); }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 5);
        showToast('快退 5 秒');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        v.currentTime = Math.min(v.duration || 99999, v.currentTime + 5);
        showToast('快进 5 秒');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        v.volume = Math.min(1, Number((v.volume + 0.1).toFixed(2)));
        showToast(`音量 ${Math.round(v.volume * 100)}%`);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        v.volume = Math.max(0, Number((v.volume - 0.1).toFixed(2)));
        showToast(`音量 ${Math.round(v.volume * 100)}%`);
      } else if (e.key.toLowerCase() === 'd') {
        setSpeed((cur) => {
          const idx = SPEEDS.indexOf(cur);
          const next = SPEEDS[Math.min(SPEEDS.length - 1, idx + 1)] ?? 2;
          showToast(`倍速 ${next}x`);
          return next;
        });
      } else if (e.key.toLowerCase() === 's') {
        setSpeed((cur) => {
          const idx = SPEEDS.indexOf(cur);
          const next = SPEEDS[Math.max(0, idx - 1)] ?? 0.75;
          showToast(`倍速 ${next}x`);
          return next;
        });
      } else if (e.key.toLowerCase() === 'f') {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else stageRef.current?.requestFullscreen?.().catch(() => {});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showToast]);

  const toggleFitMode = () => {
    const next = fitMode === 'contain' ? 'cover' : 'contain';
    setFitMode(saveSeriesFitMode(drama.series_id, next));
    showToast(next === 'cover' ? '画面模式：保持宽度铺满' : '画面模式：适应窗口');
  };

  const togglePiP = async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) {
      showToast('当前环境不支持画中画');
      return;
    }
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
      showToast('切换画中画失败');
    }
  };

  const togglePin = async () => {
    if (!window.__TAURI_INTERNALS__) {
      showToast('置顶小窗仅在桌面客户端可用');
      return;
    }
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const next = !pinned;
      await getCurrentWindow().setAlwaysOnTop(next);
      setPinned(next);
      showToast(next ? '已开启窗口置顶' : '已取消窗口置顶');
    } catch {
      showToast('窗口置顶切换失败');
    }
  };

  const handleRotateAndRetry = async () => {
    if (rotatingFp || !detail || !currentEp) return;
    setRotatingFp(true);
    try {
      const next = await rotateDeviceFingerprint();
      showToast(`已切换至 ${next.brand} ${next.model}，正在重试...`);
      await loadEpisode(detail.series_id, currentEp, 0);
    } catch (err) {
      showToast(String(err?.message || err));
    } finally {
      setRotatingFp(false);
    }
  };

  const handleDownloadCurrent = async () => {
    if (!detail || !currentEp) return;
    await addDownloads([{
      series_id: detail.series_id,
      series_title: detail.series_title,
      episode_index: currentEp.index,
      vid: currentEp.vid,
    }]);
    showToast(`已将第 ${currentEp.index} 集加入下载队列`);
  };

  const handleDownloadAll = async () => {
    if (!detail?.episodes?.length) return;
    await addDownloads(detail.episodes.map((ep) => ({
      series_id: detail.series_id,
      series_title: detail.series_title,
      episode_index: ep.index,
      vid: ep.vid,
    })));
    showToast(`已将全部 ${detail.episodes.length} 集加入下载队列`);
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !currentEp || !detail) return;
    const t = video.currentTime || 0;

    // 拖动回退时重置已发射弹幕
    if (t + 2 < lastTimeRef.current) {
      firedDanmakuRef.current = new Set();
      setActiveDanmaku([]);
    }
    lastTimeRef.current = t;

    // 发射当前时间轴弹幕
    if (prefs.danmakuEnabled && filteredDanmaku.length > 0 && !video.paused) {
      const newly = [];
      for (const item of filteredDanmaku) {
        if (item.time <= t && t - item.time < 2.2 && !firedDanmakuRef.current.has(item.id)) {
          firedDanmakuRef.current.add(item.id);
          newly.push({
            ...item,
            key: `${item.id}-${Date.now()}`,
            track: Math.floor(Math.random() * 6),
            duration: 8 + Math.random() * 3,
          });
        }
      }
      if (newly.length > 0) {
        setActiveDanmaku((prev) => [...prev.slice(-24), ...newly]);
      }
    }

    const now = Date.now();
    if (now - lastSaveRef.current < 3000) return;
    lastSaveRef.current = now;
    saveWatchProgress({
      series_id: detail.series_id,
      series_title: detail.series_title,
      cover: drama.cover || detail.cover || '',
      episode_count: detail.episode_count,
      episode_index: currentEp.index,
      vid: currentEp.vid,
      position: Math.floor(t),
      source: drama.source || undefined,
    });
  };

  const handleEnded = () => {
    if (!autoNext || !detail?.episodes || !currentEp) return;
    const idx = detail.episodes.findIndex((e) => e.vid === currentEp.vid);
    const nextEp = detail.episodes[idx + 1];
    if (nextEp) loadEpisode(detail.series_id, nextEp, 0);
  };

  const addBlockedWord = (e) => {
    e.preventDefault();
    const w = blockedInput.trim();
    if (!w) return;
    const next = [...new Set([...(prefs.danmakuBlockedWords || []), w])].slice(0, 30);
    updatePref({ danmakuBlockedWords: next });
    setBlockedInput('');
  };

  const removeBlockedWord = (w) => {
    updatePref({
      danmakuBlockedWords: (prefs.danmakuBlockedWords || []).filter((x) => x !== w),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-0 backdrop-blur-xl sm:p-4">
      <div className="safe-pt safe-pb flex h-full w-full max-w-[1280px] flex-col overflow-hidden border-0 border-white/10 bg-zinc-950 text-zinc-100 shadow-2xl shadow-black/80 sm:h-[92vh] sm:rounded-2xl sm:border md:flex-row">
        {/* 左侧沉浸式播放舞台 */}
        <div
          ref={stageRef}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setVideoMenu({ x: e.clientX, y: e.clientY });
          }}
          className="relative flex flex-1 flex-col overflow-hidden bg-zinc-950"
        >
          {/* 柔和封面环境光底图：消除竖屏短剧左右纯黑死边 */}
          {(drama.cover || detail?.cover) && (
            <img
              src={drama.cover || detail?.cover}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl"
            />
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/70 via-black/35 to-black/80" />

          <div className="relative z-40 flex h-12 shrink-0 flex-nowrap items-center justify-between gap-3 border-b border-white/10 bg-black/75 px-4 text-white">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <h3 className="truncate text-sm font-medium">
                {detail?.series_title || drama.series_title}
                {currentEp ? ` · 第 ${currentEp.index} 集` : ''}
              </h3>
              {playMeta && (
                <span className="hidden shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/75 md:inline-flex">
                  {playMeta.transcoded ? 'H.264 转码' : playMeta.source === 'app' ? '全集直连' : playMeta.source === 'xifan' ? '西饭' : playMeta.source === 'hema' ? '河马' : '网页明文'}
                  {playMeta.codec && !playMeta.transcoded ? ` · ${playMeta.codec.toUpperCase()}` : ''}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!IS_MOBILE && currentEp && playMeta?.codec === 'hevc' && !playMeta?.transcoded && (
                <button
                  onClick={() => runTranscode(detail.series_id, currentEp)}
                  disabled={transcoding}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded bg-amber-500/20 px-2 text-[11px] leading-none text-amber-300 hover:bg-amber-500/30 disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" />
                  转码
                </button>
              )}
              <button
                onClick={() => updatePref({ danmakuEnabled: !prefs.danmakuEnabled })}
                className={`inline-flex h-7 items-center justify-center gap-1 rounded px-2 text-[11px] leading-none ${
                  prefs.danmakuEnabled ? 'bg-primary/25 text-rose-200' : 'bg-white/10 text-white/60'
                }`}
                title="开关弹幕"
              >
                <MessageSquare className="h-3 w-3" />
                弹幕
              </button>
              <button
                onClick={toggleFitMode}
                className="inline-flex h-7 items-center justify-center gap-1 rounded bg-white/10 px-2 text-[11px] leading-none text-white/80 hover:bg-white/20"
                title="切换画面模式（按剧记忆）"
              >
                <Monitor className="h-3 w-3" />
                {fitMode === 'cover' ? '铺满' : '适应'}
              </button>
              <button
                onClick={togglePiP}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20"
                title="画中画"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
              </button>
              {!IS_MOBILE && (
                <button
                  onClick={togglePin}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/20 ${pinned ? 'bg-primary/40 text-white' : 'bg-white/10 text-white/80'}`}
                  title={pinned ? '取消置顶' : '窗口置顶'}
                >
                  {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                </button>
              )}
              <button
                onClick={() => {
                  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                  else stageRef.current?.requestFullscreen?.().catch(() => {});
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20"
                title="全屏 (F)"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleDownloadCurrent}
                disabled={!currentEp}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20 disabled:opacity-40"
                title="下载本集"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => onToggleFavorite(detail || drama)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors ${
                  isFavorited ? 'bg-primary text-white' : 'bg-white/10 text-white/80 hover:bg-white/20'
                }`}
                title={isFavorited ? '取消收藏' : '收藏'}
              >
                <Heart className={`h-3.5 w-3.5 ${isFavorited ? 'fill-current' : ''}`} />
              </button>
              <button
                onClick={() => setAutoNext((v) => !v)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded ${
                  autoNext ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-white/60'
                }`}
                title="自动连播"
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
              <Select
                value={speed}
                onChange={(v) => setSpeed(Number(v))}
                theme="dark"
                align="right"
                title="倍速 (S/D)"
                className="h-7 px-2 text-[11px]"
                options={SPEEDS.map((s) => ({ value: s, label: `${s}x` }))}
              />
              <button
                onClick={onClose}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20 md:hidden"
                title="关闭"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {toast && (
            <div className="pointer-events-none absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-900/90 px-4 py-1.5 text-xs text-white shadow-lg">
              {toast}
            </div>
          )}

          <div className="relative flex flex-1 items-center justify-center overflow-hidden">
            {loadingDetail || loadingPlay || transcoding ? (
              <div className="flex flex-col items-center gap-2 text-zinc-300">
                <Loader2 className="h-7 w-7 animate-spin text-primary" />
                <span className="text-xs">
                  {loadingDetail
                    ? '正在加载全集列表...'
                    : transcoding
                    ? '正在兼容转码为 H.264...'
                    : '正在获取播放直链...'}
                </span>
              </div>
            ) : error ? (
              <div className="relative z-10 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-white/10 bg-zinc-950/90 px-6 py-6 text-center">
                <AlertCircle className="h-7 w-7 text-red-400" />
                <p className="text-sm text-red-300">{error}</p>
                <p className="text-[11px] leading-relaxed text-white/60">
                  切换设备指纹会同步轮换机型标识并清空受限缓存；如果当前网络 IP 也同时受限，请稍等片刻或切换网络/代理后再试。
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {currentEp && detail && (
                    <button
                      type="button"
                      onClick={handleRotateAndRetry}
                      disabled={rotatingFp}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {rotatingFp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Fingerprint className="h-3.5 w-3.5" />}
                      切换设备指纹
                    </button>
                  )}
                  {currentEp && detail && (
                    <button
                      type="button"
                      onClick={() => loadEpisode(detail.series_id, currentEp, 0)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 text-xs text-white hover:bg-white/20"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      重试
                    </button>
                  )}
                  {onOpenDiagnostics && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenDiagnostics();
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 text-xs text-white hover:bg-white/20"
                    >
                      <Activity className="h-3.5 w-3.5" />
                      播放诊断
                    </button>
                  )}
                </div>
              </div>
            ) : playUrl ? (
              <>
                <video
                  ref={videoRef}
                  key={playUrl}
                  src={playUrl}
                  controls
                  autoPlay
                  loop={loopSingle}
                  playsInline
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onLoadedMetadata={(e) => {
                    setVideoError('');
                    if (pendingSeekRef.current > 2 && e.currentTarget.duration > pendingSeekRef.current + 2) {
                      e.currentTarget.currentTime = pendingSeekRef.current;
                      pendingSeekRef.current = 0;
                    }
                    e.currentTarget.playbackRate = speed;
                    scheduleHevcCheck();
                  }}
                  onCanPlay={() => {
                    scheduleHevcCheck();
                  }}
                  onError={(e) => {
                    const code = e.currentTarget.error?.code;
                    const msgMap = {
                      1: '视频加载已中止',
                      2: '网络中断，视频流读取失败',
                      3: playMeta?.codec === 'hevc'
                        ? '当前系统无法解码 HEVC 视频，请点击「转码」为 H.264 播放'
                        : '视频解码失败，请尝试切换集数或转码播放',
                      4: playMeta?.codec === 'hevc'
                        ? '当前设备不支持该 HEVC 片源，请转码为 H.264 后播放'
                        : '视频格式暂不支持或片源已失效',
                    };
                    setVideoError(msgMap[code] || '视频播放失败，请稍后重试');
                    if (playMeta?.codec === 'hevc' && !playMeta?.transcoded) {
                      scheduleHevcCheck();
                    }
                  }}
                  onTimeUpdate={handleTimeUpdate}
                  onEnded={handleEnded}
                  className={`relative z-10 h-full w-full bg-transparent ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
                />
                {/* HEVC 缺少系统解码器时的引导卡片（仅桌面端提供 FFmpeg 下载转码） */}
                {!IS_MOBILE && hevcNeedTranscode && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/85 p-6">
                    <div className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-white/10 bg-zinc-900/95 p-5 text-white shadow-2xl">
                      <div className="flex items-start gap-2.5">
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-amber-500/15 text-amber-400">
                          <Sparkles className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold">需要兼容转码</h4>
                          <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                            该集为 HEVC (H.265) 编码，当前系统缺少对应解码器，直接播放会出现黑屏。
                          </p>
                        </div>
                      </div>
                      {(ffmpegDownloading || ffmpegDlState.error || ffmpegDlState.status) && (
                        <div className="space-y-1.5 rounded-md border border-white/10 bg-black/40 p-2.5 text-[11px]">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                            <div
                              className="h-full bg-primary transition-all"
                              style={{ width: `${ffmpegDlState.progress || 0}%` }}
                            />
                          </div>
                          <p className={ffmpegDlState.error ? 'text-red-400' : 'text-zinc-300'}>
                            {ffmpegDlState.error || ffmpegDlState.status}
                          </p>
                        </div>
                      )}
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handleInstallFfmpegAndTranscode}
                          disabled={ffmpegDownloading}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-2 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          {ffmpegDownloading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          {ffmpegDownloading ? '正在下载组件...' : '一键下载 FFmpeg 并转码播放'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setHevcNeedTranscode(false)}
                          className="rounded-md border border-white/15 px-3 py-2 text-xs text-zinc-300 hover:bg-white/10"
                        >
                          稍后
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                {/* 非 HEVC 或普通视频错误提示 */}
                {videoError && !hevcNeedTranscode && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/75 p-6">
                    <div className="flex max-w-sm flex-col items-center gap-2.5 rounded-lg border border-red-500/30 bg-zinc-900/95 px-5 py-4 text-center text-red-400">
                      <AlertCircle className="h-6 w-6" />
                      <p className="text-xs leading-relaxed">{videoError}</p>
                      <button
                        type="button"
                        onClick={() => detail && currentEp && loadEpisode(detail.series_id, currentEp, 0)}
                        className="rounded-md border border-white/15 px-3 py-1 text-[11px] text-white hover:bg-white/10"
                      >
                        重试本集
                      </button>
                    </div>
                  </div>
                )}
                {/* 时间轴弹幕层（零阻塞 CSS 动画，限制在舞台内） */}
                {prefs.danmakuEnabled && activeDanmaku.length > 0 && (
                  <div
                    className="pointer-events-none absolute inset-x-0 top-3 bottom-16 z-20 overflow-hidden"
                    style={{ opacity: prefs.danmakuOpacity }}
                  >
                    {activeDanmaku.map((d) => (
                      <div
                        key={d.key}
                        onAnimationEnd={() => {
                          setActiveDanmaku((prev) => prev.filter((x) => x.key !== d.key));
                        }}
                        className="danmaku-track-item absolute font-medium text-white"
                        style={{
                          top: `${d.track * (prefs.danmakuFontSize + 12) + 4}px`,
                          fontSize: `${prefs.danmakuFontSize}px`,
                          animationDuration: `${d.duration}s`,
                          animationPlayState: isPlaying ? 'running' : 'paused',
                        }}
                      >
                        {d.text}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>

          <div className="relative z-10 hidden items-center justify-between border-t border-white/10 bg-black/70 px-4 py-1.5 text-[10px] text-white/55 sm:flex">
            <span>快捷键：空格 播放/暂停 · ←/→ 快退快进 · ↑/↓ 音量 · S/D 倍速 · F 全屏</span>
            <span className="tabular-nums">{filteredDanmaku.length > 0 ? `已载入 ${filteredDanmaku.length} 条弹幕` : '暂无弹幕'}</span>
          </div>
        </div>

        {/* 右侧栏：统一深色影院主题（选集 / 评论 / 弹幕设置） */}
        <aside className="flex h-[42%] w-full shrink-0 flex-col border-t border-white/10 bg-zinc-900/95 text-zinc-100 md:h-auto md:w-[290px] md:border-l md:border-t-0">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-2.5">
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/40 p-0.5">
              {[
                { id: 'episodes', label: `选集${detail?.total ? ` ${detail.total}` : ''}` },
                { id: 'comments', label: '评论' },
                { id: 'danmaku', label: '弹幕' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setSideTab(t.id)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
                    sideTab === t.id
                      ? 'bg-zinc-800 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <button
              onClick={onClose}
              className="hidden rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white md:inline-flex"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {sideTab === 'episodes' && (
            <>
              {detail?.intro && (
                <div className="border-b border-white/10 px-3.5 py-3">
                  <p className="line-clamp-3 text-[11.5px] leading-relaxed text-zinc-400">{detail.intro}</p>
                </div>
              )}
              {detail?.episodes?.length > 0 && (
                <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2">
                  <span className="text-[11px] text-zinc-500">点击集数立即切换</span>
                  <button
                    onClick={handleDownloadAll}
                    className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-200 transition-colors hover:bg-white/15"
                  >
                    全部下载
                  </button>
                </div>
              )}
              <div className="flex-1 overflow-y-auto p-3">
                <div className="grid grid-cols-4 gap-2">
                  {(detail?.episodes || []).map((ep) => {
                    const active = currentEp?.vid === ep.vid;
                    const locked = ep.web_available === false;
                    return (
                      <button
                        key={ep.vid}
                        onClick={() => loadEpisode(detail.series_id, ep, 0)}
                        title={locked ? `第 ${ep.index} 集需官方端解锁` : `第 ${ep.index} 集`}
                        className={`relative inline-flex h-9 items-center justify-center gap-0.5 rounded-lg text-xs font-medium tabular-nums transition-all ${
                          active
                            ? 'bg-primary text-white shadow-md shadow-primary/35 ring-1 ring-primary'
                            : locked
                            ? 'bg-white/[0.03] text-zinc-500 hover:bg-white/[0.08]'
                            : 'bg-white/[0.06] text-zinc-200 hover:bg-white/[0.14] hover:text-white'
                        }`}
                      >
                        <span>{ep.index}</span>
                        {locked && <Lock className="h-2.5 w-2.5 opacity-60" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {sideTab === 'comments' && (
            <div className="flex-1 overflow-y-auto p-3">
              {loadingComments ? (
                <div className="flex items-center justify-center py-10 text-xs text-zinc-400">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-primary" />
                  正在加载公开评论...
                </div>
              ) : comments.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  暂无公开剧评或本集评论
                </div>
              ) : (
                <div className="space-y-2.5">
                  {comments.map((c) => (
                    <div key={c.id} className="rounded-lg border border-white/10 bg-white/[0.04] p-2.5 text-xs">
                      <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
                        <span className="truncate font-medium text-zinc-200">{c.author}</span>
                        <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums">
                          <ThumbsUp className="h-3 w-3" />
                          {c.likes}
                        </span>
                      </div>
                      <p className="leading-relaxed text-zinc-300">{c.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {sideTab === 'danmaku' && (
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium text-zinc-200">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-primary" />
                  显示弹幕
                </span>
                <input
                  type="checkbox"
                  checked={prefs.danmakuEnabled}
                  onChange={(e) => updatePref({ danmakuEnabled: e.target.checked })}
                  className="accent-primary"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>透明度</span>
                  <span className="tabular-nums">{Math.round(prefs.danmakuOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0.2"
                  max="1"
                  step="0.05"
                  value={prefs.danmakuOpacity}
                  onChange={(e) => updatePref({ danmakuOpacity: Number(e.target.value) })}
                  className="w-full accent-primary"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] text-zinc-400">
                  <span>字号大小</span>
                  <span className="tabular-nums">{prefs.danmakuFontSize}px</span>
                </div>
                <input
                  type="range"
                  min="12"
                  max="26"
                  step="1"
                  value={prefs.danmakuFontSize}
                  onChange={(e) => updatePref({ danmakuFontSize: Number(e.target.value) })}
                  className="w-full accent-primary"
                />
              </div>

              <div className="space-y-2 border-t border-white/10 pt-3">
                <span className="font-medium text-zinc-200">本机屏蔽词</span>
                <form onSubmit={addBlockedWord} className="flex gap-1.5">
                  <input
                    type="text"
                    value={blockedInput}
                    onChange={(e) => setBlockedInput(e.target.value)}
                    placeholder="添加屏蔽关键词..."
                    className="flex-1 rounded-md border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-zinc-500 focus:border-primary/60"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-primary px-2.5 py-1.5 text-white hover:opacity-90"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </form>
                {(prefs.danmakuBlockedWords || []).length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {prefs.danmakuBlockedWords.map((w) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => removeBlockedWord(w)}
                        className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-zinc-200 hover:bg-red-500/25 hover:text-red-300"
                        title="点击移除"
                      >
                        {w}
                        <X className="h-2.5 w-2.5" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-zinc-500">暂无屏蔽词</p>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      {videoMenu && (
        <ContextMenu
          x={videoMenu.x}
          y={videoMenu.y}
          theme="dark"
          onClose={() => setVideoMenu(null)}
          items={[
            {
              label: isPlaying ? '暂停播放' : '继续播放',
              icon: isPlaying ? Pause : Play,
              shortcut: '空格',
              disabled: !playUrl,
              onClick: () => {
                const v = videoRef.current;
                if (!v) return;
                if (v.paused) v.play().catch(() => {});
                else v.pause();
              },
            },
            {
              label: '快退 10 秒',
              icon: RotateCcw,
              shortcut: '←',
              disabled: !playUrl,
              onClick: () => {
                if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10);
              },
            },
            {
              label: '快进 10 秒',
              icon: RotateCw,
              shortcut: '→',
              disabled: !playUrl,
              onClick: () => {
                if (videoRef.current) videoRef.current.currentTime += 10;
              },
            },
            { type: 'divider' },
            {
              label: '单集循环',
              icon: Repeat,
              checked: loopSingle,
              onClick: () => setLoopSingle((v) => !v),
            },
            {
              label: '自动连播',
              icon: SkipForward,
              checked: autoNext,
              onClick: () => setAutoNext((v) => !v),
            },
            {
              label: '开启弹幕',
              icon: MessageSquare,
              checked: prefs.danmakuEnabled,
              onClick: () => updatePref({ danmakuEnabled: !prefs.danmakuEnabled }),
            },
            {
              label: fitMode === 'cover' ? '切换为适应窗口' : '切换为画面铺满',
              icon: Monitor,
              onClick: toggleFitMode,
            },
            { type: 'divider' },
            {
              label: '画中画',
              icon: PictureInPicture2,
              disabled: !playUrl,
              onClick: togglePiP,
            },
            {
              label: pinned ? '取消窗口置顶' : '窗口置顶',
              icon: pinned ? PinOff : Pin,
              onClick: togglePin,
            },
            {
              label: '全屏播放',
              icon: Maximize2,
              shortcut: 'F',
              onClick: () => {
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                else stageRef.current?.requestFullscreen?.().catch(() => {});
              },
            },
            { type: 'divider' },
            {
              label: '下载本集',
              icon: Download,
              disabled: !currentEp,
              onClick: handleDownloadCurrent,
            },
            {
              label: '切换设备指纹并重试',
              icon: Fingerprint,
              disabled: !currentEp || !detail || rotatingFp,
              onClick: handleRotateAndRetry,
            },
          ]}
        />
      )}
    </div>
  );
}
