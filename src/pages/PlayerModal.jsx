import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { allocateDanmakuTrack, createDanmakuClock } from '../lib/danmakuTrack';
import {
  X,
  Loader2,
  Heart,
  AlertCircle,
  SkipBack,
  SkipForward,
  Download,
  Sparkles,
  MessageSquare,
  Maximize2,
  Minimize2,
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
  Volume2,
  VolumeX,
  Repeat,
  RotateCcw,
  RotateCw,
  Eye,
  EyeOff,
  BookOpen,
  Wrench,
  Cast,
  Send,
  Reply,
  Gauge,
  Wand2,
  Info,
  Sun,
  Minus,
} from 'lucide-react';
import {
  enterDesktopPip,
  exitDesktopPip,
  isDesktopTauri,
  minimizeDesktopWindow,
  startDesktopWindowDrag,
  startDesktopWindowResize,
  updateDesktopPipTitle,
} from '../lib/desktopPip';
import ContextMenu from '../components/ContextMenu.jsx';
import DanmakuLayer from '../components/DanmakuLayer.jsx';
import Select from '../components/Select.jsx';
import DlnaCastModal from '../components/DlnaCastModal.jsx';
import {
  getAndroidMediaVolume,
  getAndroidScreenBrightness,
  isNativePlayerAvailable,
  openNativePlayer,
  requestAndroidAudioFocus,
  setAndroidImmersiveFullscreen,
  setAndroidKeepScreenOn,
  setAndroidMediaVolume,
  setAndroidOrientation,
  setAndroidScreenBrightness,
  startAndroidCastKeepAlive,
  stopAndroidCastKeepAlive,
  subscribeNativePlayerEvent,
} from '../lib/nativePlayer';
import {
  ENHANCE_MODE_OPTIONS,
  EnhanceSvgFilters,
  VIDEO_QUALITY_OPTIONS,
  VideoEnhanceCanvas,
  getCssEnhanceFilter,
  isWebglEnhanceMode,
} from '../components/VideoEnhance.jsx';
import {
  addDownloads,
  browseCatalog,
  dlnaCast,
  dlnaControl,
  dlnaStatus,
  downloadFfmpeg,
  getAppSettings,
  getComments,
  getDanmaku,
  getFfmpegStatus,
  getHevcInstallState,
  getHevcStatus,
  getPlayUrl,
  getSeriesDetail,
  getSeriesRelated,
  getSeriesSeasons,
  installHevcExtension,
  likeComment,
  openExternalUrl,
  postComment,
  rotateDeviceFingerprint,
  sendDanmaku,
  transcodeEpisodeH264,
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

const SPEEDS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const DANMAKU_COLORS = ['#FFFFFF', '#FDE047', '#FB7185', '#38BDF8', '#4ADE80'];
const MAX_SAFE_SPEED = 3; // Windows Media Foundation 超过 3.0x 会卡在关键帧
const IS_MOBILE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
const IS_IOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent || '');

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export default function PlayerModal({
  drama,
  isFavorited,
  accountSignedIn = false,
  onOpenAccount,
  onToggleFavorite,
  onSeriesSeen,
  onOpenDiagnostics,
  onSwitchDrama,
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
  const [hevcSysStatus, setHevcSysStatus] = useState(null);
  const [hevcInstalling, setHevcInstalling] = useState(false);
  const [hevcInstallState, setHevcInstallState] = useState({ progress: 0, status: '', error: '' });
  const [ffmpegDownloading, setFfmpegDownloading] = useState(false);
  const [ffmpegDlState, setFfmpegDlState] = useState({ progress: 0, status: '', error: '' });
  const [toast, setToast] = useState('');
  const [speed, setSpeed] = useState(() => {
    const saved = Number(getPrefs().playbackSpeed);
    return SPEEDS.includes(saved) ? saved : 1;
  });
  const [tempSpeed, setTempSpeed] = useState(null);
  const [cleanScreen, setCleanScreen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [mobileLandscapeLock, setMobileLandscapeLock] = useState(false);
  const effectiveFullscreen = isFullscreen || pseudoFullscreen;
  const [controlsVisible, setControlsVisible] = useState(true);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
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
  const [volumePopoverOpen, setVolumePopoverOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [brightness, setBrightness] = useState(() => {
    const raw = getAndroidScreenBrightness();
    return raw !== null ? Math.min(1, Math.max(0.15, Number(raw.toFixed(2)))) : 1;
  });
  const [touchGestureHud, setTouchGestureHud] = useState(null);
  const [autoNext, setAutoNext] = useState(true);

  // 右侧栏标签：episodes / info / comments / danmaku
  const [sideTab, setSideTab] = useState('episodes');
  const [comments, setComments] = useState([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');
  const [sendingComment, setSendingComment] = useState(false);
  const [replyTarget, setReplyTarget] = useState(null); // { id, author }
  const [likedCommentIds, setLikedCommentIds] = useState(() => new Set());
  const [likingCommentId, setLikingCommentId] = useState('');
  const [danmakuList, setDanmakuList] = useState([]);
  const [danmakuLoading, setDanmakuLoading] = useState(false);
  const [danmakuSource, setDanmakuSource] = useState('');
  const [activeDanmaku, setActiveDanmaku] = useState([]);
  const [danmakuDraft, setDanmakuDraft] = useState('');
  const [danmakuColor, setDanmakuColor] = useState('#FFFFFF');
  const [sendingDanmaku, setSendingDanmaku] = useState(false);
  const [blockedInput, setBlockedInput] = useState('');

  // 多季、相关作品、同原著改编与作者作品
  const [seasons, setSeasons] = useState([]);
  const [seasonBatchOpen, setSeasonBatchOpen] = useState(false);
  const [selectedSeasonIds, setSelectedSeasonIds] = useState(() => new Set());
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ done: 0, total: 0, episodes: 0 });
  const [related, setRelated] = useState(null);
  const [showAuthorWorks, setShowAuthorWorks] = useState(false);
  const [reservedIds, setReservedIds] = useState(() => new Set(getReservations().map((r) => r.series_id)));

  // 进度条拖拽与松手防无声
  const [seeking, setSeeking] = useState(false);
  const [seekPreviewTime, setSeekPreviewTime] = useState(0);
  const wasPlayingBeforeSeekRef = useRef(false);
  const progressBarRef = useRef(null);
  const batchAbortRef = useRef(false);

  // 偏好与画面模式
  const [prefs, setPrefs] = useState(() => getPrefs());
  const [fitMode, setFitMode] = useState(() => getSeriesFitMode(drama.series_id));
  const [pinned, setPinned] = useState(false);
  const [desktopPip, setDesktopPip] = useState(false);
  const desktopPipRef = useRef(false);
  desktopPipRef.current = desktopPip;
  const [pipControlsVisible, setPipControlsVisible] = useState(false);
  const pipHoverRef = useRef(false);
  const pipHideTimerRef = useRef(null);
  const pipDragStartRef = useRef(null);
  const pipDraggedRef = useRef(false);
  const [isPlaying, setIsPlaying] = useState(true);
  const [rotatingFp, setRotatingFp] = useState(false);
  const [loopSingle, setLoopSingle] = useState(false);
  const [videoMenu, setVideoMenu] = useState(null);
  const [videoQuality, setVideoQuality] = useState(() => getPrefs().videoQuality || 'auto');
  const [enhanceMode, setEnhanceMode] = useState(() => getPrefs().videoEnhanceMode || 'off');
  const [enhanceStrength, setEnhanceStrength] = useState(() => Number(getPrefs().videoEnhanceStrength) || 0.6);
  const [webglFallback, setWebglFallback] = useState(false);
  const [autoNextDrama, setAutoNextDrama] = useState(null); // { target, label, seconds }
  const [castModalOpen, setCastModalOpen] = useState(false);
  const [castBusy, setCastBusy] = useState(false);
  const [castSession, setCastSession] = useState(null);
  const castSessionRef = useRef(null);
  const lastCastStateRef = useRef('');
  const lastCastVidRef = useRef('');

  useEffect(() => {
    castSessionRef.current = castSession;
  }, [castSession]);

  const firstFsEffectRef = useRef(true);
  useEffect(() => {
    if (firstFsEffectRef.current) {
      firstFsEffectRef.current = false;
      return;
    }
    // 全屏或桌面画中画状态切换会导致舞台宽度突变，清理旧行程弹幕并重置轨道时钟避免视觉重叠
    danmakuTracksRef.current = [];
    danmakuClockRef.current.reset(!videoRef.current?.paused);
    setActiveDanmaku([]);
  }, [effectiveFullscreen, desktopPip]);

  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const epBtnRefs = useRef(new Map());
  const hideControlsTimerRef = useRef(null);
  const hoveringControlsRef = useRef(false);
  const clickPlayTimerRef = useRef(null);
  const lastUiTimeRef = useRef(-1);
  const autoTranscodeRef = useRef(null);
  const autoNextTimerRef = useRef(null);
  const volumeVerticalDraggingRef = useRef(false);
  const volumeBoxRef = useRef(null);
  const shortcutBoxRef = useRef(null);
  const lastVolumeRef = useRef(volume > 0 ? volume : 0.8);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const userMutedRef = useRef(muted);
  const audioHealMetaRef = useRef({ count: 0, resetAt: 0 });
  const [nativePlaybackActive, setNativePlaybackActive] = useState(false);
  const nativePlaybackActiveRef = useRef(false);
  nativePlaybackActiveRef.current = nativePlaybackActive;
  const [videoInstanceKey, setVideoInstanceKey] = useState(0);
  const epSwitchCountRef = useRef(0);
  volumeRef.current = volume;
  mutedRef.current = muted;
  const brightnessRef = useRef(brightness);
  brightnessRef.current = brightness;
  const nativeBrightnessTouchedRef = useRef(false);
  const touchGestureRef = useRef(null);
  const touchHudTimerRef = useRef(null);
  const speedRecheckTimerRef = useRef(null);
  const lastTouchGestureAtRef = useRef(0);
  const epLoadSeqRef = useRef(0);
  const autoLaunchNativeRef = useRef(false);
  const nativeLandscapeRef = useRef(false);
  const lastNativeVidRef = useRef('');
  const lastSaveRef = useRef(0);
  const pendingSeekRef = useRef(0);
  const pendingSeekTailRef = useRef(false);
  const firedDanmakuRef = useRef(new Set());
  const danmakuTracksRef = useRef([]);
  const danmakuClockRef = useRef(createDanmakuClock(true));
  const lastTimeRef = useRef(0);
  const prewarmedVidRef = useRef('');
  const tempSpeedActiveRef = useRef(false);
  const holdRightTimerRef = useRef(null);
  const hevcCheckTimerRef = useRef(null);
  const hevcCheckedRef = useRef(false);
  const hevcPollTimerRef = useRef(null);
  const dlPollTimerRef = useRef(null);
  const effectiveSpeed = Math.min(MAX_SAFE_SPEED, tempSpeed || speed || 1);
  const effectiveSpeedRef = useRef(effectiveSpeed);
  effectiveSpeedRef.current = effectiveSpeed;

  const clearHideControlsTimer = useCallback(() => {
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideControlsTimer();
    if ((!effectiveFullscreen && !cleanScreen) || minimized || hoveringControlsRef.current) return;
    hideControlsTimerRef.current = setTimeout(() => {
      if (!hoveringControlsRef.current) {
        setControlsVisible(false);
      }
    }, 2800);
  }, [clearHideControlsTimer, effectiveFullscreen, cleanScreen, minimized]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHideControls();
  }, [scheduleHideControls]);

  const toggleFullscreen = useCallback(() => {
    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      return;
    }
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      exitFn?.call(document)?.catch?.(() => {});
      return;
    }
    // 移动端 WebView（Android / iOS WKWebView）普遍缺失 div.requestFullscreen 或未实现全屏回调，
    // 直接使用沉浸伪全屏铺满视口并保留弹幕与可自动隐藏工具栏。
    if (IS_MOBILE) {
      setPseudoFullscreen(true);
      setControlsVisible(true);
      return;
    }
    const stage = stageRef.current;
    const reqFn = stage?.requestFullscreen || stage?.webkitRequestFullscreen;
    if (reqFn) {
      const res = reqFn.call(stage);
      if (res && typeof res.catch === 'function') {
        res.catch(() => {
          setPseudoFullscreen(true);
          setControlsVisible(true);
        });
      }
    } else {
      setPseudoFullscreen(true);
      setControlsVisible(true);
    }
  }, [pseudoFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      const fs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      setIsFullscreen(fs);
      setControlsVisible(true);
      if (fs) {
        setPseudoFullscreen(false);
        scheduleHideControls();
      } else {
        clearHideControlsTimer();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      clearHideControlsTimer();
    };
  }, [scheduleHideControls, clearHideControlsTimer]);

  useEffect(() => {
    setAndroidImmersiveFullscreen(effectiveFullscreen);
    if (!effectiveFullscreen && mobileLandscapeLock) {
      setMobileLandscapeLock(false);
      setAndroidOrientation('auto');
    }
    if (!effectiveFullscreen && !cleanScreen) {
      setControlsVisible(true);
      clearHideControlsTimer();
    } else if (!minimized) {
      setControlsVisible(true);
      scheduleHideControls();
    }
  }, [effectiveFullscreen, cleanScreen, minimized, mobileLandscapeLock, scheduleHideControls, clearHideControlsTimer]);

  // 组件卸载时显式恢复系统栏、屏幕亮度并释放 <video> 解码器管线，杜绝安卓反复播放返回后白屏
  useEffect(() => {
    return () => {
      setAndroidImmersiveFullscreen(false);
      setAndroidOrientation('auto');
      if (nativeBrightnessTouchedRef.current) {
        setAndroidScreenBrightness(-1);
        nativeBrightnessTouchedRef.current = false;
      }
      if (touchHudTimerRef.current) clearTimeout(touchHudTimerRef.current);
      if (speedRecheckTimerRef.current) clearTimeout(speedRecheckTimerRef.current);
      if (pipHideTimerRef.current) clearTimeout(pipHideTimerRef.current);
      if (desktopPipRef.current) {
        desktopPipRef.current = false;
        exitDesktopPip().catch(() => {});
      }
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

  const currentEpIndex = useMemo(() => {
    if (!detail?.episodes?.length || !currentEp) return -1;
    return detail.episodes.findIndex((e) => e.vid === currentEp.vid);
  }, [detail?.episodes, currentEp]);
  const hasPrevEp = currentEpIndex > 0;
  const hasNextEp = currentEpIndex >= 0 && detail?.episodes ? currentEpIndex < detail.episodes.length - 1 : false;

  // 切换新剧时自动从迷你小屏恢复大屏播放并取消旧的自动切剧倒计时
  useEffect(() => {
    setMinimized(false);
    setAutoNextDrama(null);
    if (autoNextTimerRef.current) {
      clearInterval(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
  }, [drama.series_id]);

  // 选集列表自动跟随当前播放集数滚动
  useEffect(() => {
    if (minimized || sideTab !== 'episodes' || !currentEp?.vid) return;
    const btn = epBtnRefs.current.get(currentEp.vid);
    if (btn && typeof btn.scrollIntoView === 'function') {
      requestAnimationFrame(() => {
        btn.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
  }, [currentEp?.vid, sideTab, minimized, detail?.episodes?.length]);

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2200);
  }, []);

  const updatePref = useCallback((patch) => {
    setPrefs(savePrefs(patch));
  }, []);

  const changeSpeed = useCallback((nextSpeed) => {
    const safe = SPEEDS.includes(Number(nextSpeed))
      ? Number(nextSpeed)
      : Math.min(MAX_SAFE_SPEED, Math.max(0.75, Number(nextSpeed) || 1));
    setSpeed(safe);
    savePrefs({ playbackSpeed: safe });
    return safe;
  }, []);

  const applyVolume = useCallback((nextVal, { toast = false, persist = true } = {}) => {
    const clamped = Math.min(1, Math.max(0, Math.round((Number(nextVal) || 0) * 100) / 100));
    if (clamped > 0) lastVolumeRef.current = clamped;
    userMutedRef.current = clamped === 0;
    const v = videoRef.current;
    if (v) {
      v.volume = clamped;
      v.muted = clamped === 0;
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

  // 前台切回或窗口重获焦点时，自动恢复可能被系统打断的音频焦点与音量
  useEffect(() => {
    const onRestoreAudio = () => {
      if (document.visibilityState === 'hidden') return;
      const v = videoRef.current;
      if (v && !v.paused && !nativePlaybackActiveRef.current) {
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

  // 播放中同步 Android 竖屏常亮，避免长时间看剧熄屏导致音频中断
  useEffect(() => {
    const active = Boolean(isPlaying && playUrl && !minimized && !nativePlaybackActive);
    setAndroidKeepScreenOn(active);
    return () => {
      setAndroidKeepScreenOn(false);
    };
  }, [isPlaying, playUrl, minimized, nativePlaybackActive]);

  const applyBrightness = useCallback((nextVal) => {
    const clamped = Math.min(1, Math.max(0.15, Math.round((Number(nextVal) || 0) * 100) / 100));
    setBrightness(clamped);
    brightnessRef.current = clamped;
    if (setAndroidScreenBrightness(clamped)) {
      nativeBrightnessTouchedRef.current = true;
    }
    return clamped;
  }, []);

  const scheduleHideTouchHud = useCallback(() => {
    if (touchHudTimerRef.current) clearTimeout(touchHudTimerRef.current);
    touchHudTimerRef.current = setTimeout(() => {
      setTouchGestureHud(null);
      touchHudTimerRef.current = null;
    }, 450);
  }, []);

  const fetchEpisodeDanmaku = useCallback((seriesId, vid, seq = null) => {
    if (!seriesId || !vid) {
      setDanmakuList([]);
      setDanmakuSource('');
      setDanmakuLoading(false);
      return;
    }
    const targetSeq = seq ?? epLoadSeqRef.current;
    setDanmakuList([]);
    setDanmakuSource('');
    setDanmakuLoading(true);
    getDanmaku(seriesId, vid)
      .then((res) => {
        if (epLoadSeqRef.current !== targetSeq) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        setDanmakuList(items);
        setDanmakuSource(String(res?.source || (items.length ? 'official' : 'empty')));
      })
      .catch(() => {
        if (epLoadSeqRef.current !== targetSeq) return;
        setDanmakuList([]);
        setDanmakuSource('error');
      })
      .finally(() => {
        if (epLoadSeqRef.current === targetSeq) {
          setDanmakuLoading(false);
        }
      });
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
      const [st, sysHevc] = await Promise.all([
        getFfmpegStatus().catch(() => null),
        getHevcStatus().catch(() => null),
      ]);
      if (sysHevc) setHevcSysStatus(sysHevc);
      if (sysHevc?.supported_os && !sysHevc.free_installed) {
        setHevcNeedTranscode(true);
        return;
      }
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

  const handleInstallSystemHevc = useCallback(async (replace = false) => {
    if (hevcInstalling) return;
    setHevcInstalling(true);
    setHevcInstallState({ progress: 5, status: replace ? '正在清理付费版扩展...' : '正在请求微软免费 HEVC 扩展...', error: '' });
    try {
      await installHevcExtension(replace);
      if (hevcPollTimerRef.current) clearInterval(hevcPollTimerRef.current);
      hevcPollTimerRef.current = setInterval(async () => {
        try {
          const st = await getHevcInstallState();
          setHevcInstallState({
            progress: Number(st.progress) || 0,
            status: st.status || '',
            error: st.error || '',
          });
          if (!st.installing) {
            clearInterval(hevcPollTimerRef.current);
            hevcPollTimerRef.current = null;
            setHevcInstalling(false);
            if (st.done) {
              setHevcNeedTranscode(false);
              showToast('已安装微软免费 HEVC 扩展，正在重试播放...');
              if (detail && currentEp) {
                loadEpisode(detail.series_id, currentEp, videoRef.current?.currentTime || 0);
              }
            }
          }
        } catch (err) {
          clearInterval(hevcPollTimerRef.current);
          hevcPollTimerRef.current = null;
          setHevcInstalling(false);
          setHevcInstallState({ progress: 0, status: '', error: String(err?.message || err) });
        }
      }, 900);
    } catch (err) {
      setHevcInstalling(false);
      setHevcInstallState({ progress: 0, status: '', error: String(err?.message || err) });
    }
  }, [hevcInstalling, detail, currentEp, showToast]);

  useEffect(() => {
    return () => {
      if (hevcCheckTimerRef.current) clearTimeout(hevcCheckTimerRef.current);
      if (dlPollTimerRef.current) clearInterval(dlPollTimerRef.current);
      if (hevcPollTimerRef.current) clearInterval(hevcPollTimerRef.current);
      if (holdRightTimerRef.current) clearTimeout(holdRightTimerRef.current);
      if (clickPlayTimerRef.current) clearTimeout(clickPlayTimerRef.current);
      if (autoNextTimerRef.current) clearInterval(autoNextTimerRef.current);
      // 卸载时显式释放底层视频流连接，避免安卓 WebView 连接池被旧播放连接占满导致返回列表不加载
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

  const loadEpisode = useCallback(async (seriesId, ep, seekTo = 0, seekTail = false, overrideQuality = null) => {
    const loadSeq = ++epLoadSeqRef.current;
    const reqQuality = overrideQuality || videoQuality || 'auto';
    // 切集前先暂停旧流，防止后台残留音轨或与新集抢占解码器
    if (videoRef.current && !videoRef.current.paused) {
      try {
        videoRef.current.pause();
      } catch {}
    }
    if (isNativePlayerAvailable() && autoLaunchNativeRef.current) {
      nativePlaybackActiveRef.current = true;
      setNativePlaybackActive(true);
    } else if (IS_MOBILE && !nativePlaybackActiveRef.current && !desktopPipRef.current) {
      epSwitchCountRef.current += 1;
      if (epSwitchCountRef.current >= 8) {
        epSwitchCountRef.current = 0;
        setVideoInstanceKey((k) => k + 1);
      }
    }
    setCurrentEp(ep);
    setPlayMeta(null);
    setError('');
    setVideoError('');
    setHevcNeedTranscode(false);
    hevcCheckedRef.current = false;
    if (hevcCheckTimerRef.current) clearTimeout(hevcCheckTimerRef.current);
    setLoadingPlay(true);
    setActiveDanmaku([]);
    setReplyTarget(null);
    setLikedCommentIds(new Set());
    setAutoNextDrama(null);
    if (autoNextTimerRef.current) {
      clearInterval(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
    firedDanmakuRef.current = new Set();
    danmakuTracksRef.current = [];
    danmakuClockRef.current.reset(true);
    lastTimeRef.current = 0;
    prewarmedVidRef.current = '';
    pendingSeekRef.current = seekTo;
    pendingSeekTailRef.current = seekTail;

    // 立即并发拉取本集弹幕，避免被视频直链请求或自动转码提前 return 阻断
    fetchEpisodeDanmaku(seriesId, ep.vid, loadSeq);

    try {
      const settingsPromise =
        autoTranscodeRef.current !== null
          ? Promise.resolve({ autoTranscodeHevc: autoTranscodeRef.current })
          : getAppSettings()
              .then((s) => {
                autoTranscodeRef.current = Boolean(s?.autoTranscodeHevc);
                return s;
              })
              .catch(() => ({ autoTranscodeHevc: false }));
      const [res, settings] = await Promise.all([
        getPlayUrl(seriesId, ep.vid, reqQuality),
        settingsPromise,
      ]);
      if (epLoadSeqRef.current !== loadSeq) return;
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
      setPlayMeta({
        source: res.source || 'web',
        codec: res.codec || '',
        width: Number(res.width) || 0,
        height: Number(res.height) || 0,
        qualityLabel: res.quality_label || '',
      });
    } catch (err) {
      if (epLoadSeqRef.current !== loadSeq) return;
      setError(String(err?.message || err));
    } finally {
      if (epLoadSeqRef.current === loadSeq) {
        setLoadingPlay(false);
      }
    }
  }, [runTranscode, videoQuality, fetchEpisodeDanmaku]);

  const handleQualityChange = useCallback((nextQ) => {
    setVideoQuality(nextQ);
    savePrefs({ videoQuality: nextQ });
    if (detail && currentEp) {
      const curPos = videoRef.current?.currentTime || 0;
      loadEpisode(detail.series_id, currentEp, curPos, false, nextQ);
      const label = VIDEO_QUALITY_OPTIONS.find((x) => x.value === nextQ)?.label || nextQ;
      showToast(`已切换清晰度：${label}`);
    }
  }, [detail, currentEp, loadEpisode, showToast]);

  const handleEnhanceModeChange = useCallback((nextMode) => {
    setEnhanceMode(nextMode);
    setWebglFallback(false);
    savePrefs({ videoEnhanceMode: nextMode });
    const label = ENHANCE_MODE_OPTIONS.find((x) => x.value === nextMode)?.label || nextMode;
    showToast(`画面增强：${label}`);
  }, [showToast]);

  const handleWebglFallback = useCallback(() => {
    setWebglFallback(true);
    showToast('当前环境不支持 WebGL 着色器，已自动回退轻量锐化');
  }, [showToast]);

  const effectiveEnhanceMode =
    webglFallback && isWebglEnhanceMode(enhanceMode) ? 'css-sharp' : enhanceMode;
  const videoCssFilter = getCssEnhanceFilter(effectiveEnhanceMode, enhanceStrength);

  const handlePlayPrevEp = useCallback(() => {
    if (!detail?.episodes?.length || !currentEp) return;
    const idx = detail.episodes.findIndex((e) => e.vid === currentEp.vid);
    if (idx > 0) {
      const prevEp = detail.episodes[idx - 1];
      loadEpisode(detail.series_id, prevEp, 0);
      showToast(`已切换至第 ${prevEp.index} 集`);
    } else {
      showToast('已经是第 1 集了');
    }
  }, [detail, currentEp, loadEpisode, showToast]);

  const handleCastToDevice = useCallback(async (device, overrideUrl = '', overrideEp = null, overrideSeek = null) => {
    const targetUrl = overrideUrl || playUrl;
    const epObj = overrideEp || currentEp;
    const dTitle = detail?.series_title || drama.series_title || '红果短剧';
    if (!device || !targetUrl) {
      showToast('请先等待本集直链就绪后再投屏');
      return;
    }
    const seekSec = overrideSeek !== null ? overrideSeek : (videoRef.current?.currentTime || curTime || 0);
    const fullTitle = epObj ? `${dTitle} · 第 ${epObj.index} 集` : dTitle;
    setCastBusy(true);
    try {
      const res = await dlnaCast({
        controlUrl: device.av_transport_control_url,
        deviceHost: device.host || '',
        deviceName: device.friendly_name || 'DLNA 电视',
        mediaUrl: targetUrl,
        title: fullTitle,
        seekSec,
      });
      if (videoRef.current && !videoRef.current.paused) {
        videoRef.current.pause();
      }
      lastCastVidRef.current = epObj?.vid || '';
      lastCastStateRef.current = 'PLAYING';
      setCastSession({
        controlUrl: res.control_url || device.av_transport_control_url,
        deviceHost: device.host || '',
        deviceName: res.device_name || device.friendly_name || 'DLNA 电视',
        udn: device.udn || '',
        vid: epObj?.vid || '',
        transportState: 'PLAYING',
        positionSec: seekSec,
        durationSec: duration || 0,
      });
      startAndroidCastKeepAlive(fullTitle, res.device_name || device.friendly_name || 'DLNA 电视');
      showToast(`已投屏至 ${res.device_name || device.friendly_name}`);
    } catch (err) {
      showToast(`投屏失败：${String(err?.message || err)}`);
    } finally {
      setCastBusy(false);
    }
  }, [playUrl, currentEp, detail?.series_title, drama.series_title, curTime, duration, showToast]);

  const handleCastControl = useCallback(async (action, value = null) => {
    const cs = castSessionRef.current;
    if (!cs?.controlUrl) return;
    setCastBusy(true);
    try {
      await dlnaControl({ controlUrl: cs.controlUrl, action, value });
      setCastSession((prev) => {
        if (!prev) return prev;
        if (action === 'play') return { ...prev, transportState: 'PLAYING' };
        if (action === 'pause') return { ...prev, transportState: 'PAUSED_PLAYBACK' };
        if (action === 'seek' && value !== null) return { ...prev, positionSec: Number(value) || 0 };
        return prev;
      });
    } catch (err) {
      showToast(`投屏控制失败：${String(err?.message || err)}`);
    } finally {
      setCastBusy(false);
    }
  }, [showToast]);

  const handleStopCast = useCallback(async () => {
    const cs = castSessionRef.current;
    if (cs?.controlUrl) {
      try {
        await dlnaControl({ controlUrl: cs.controlUrl, action: 'stop' });
      } catch {}
    }
    setCastSession(null);
    lastCastVidRef.current = '';
    lastCastStateRef.current = '';
    stopAndroidCastKeepAlive();
    showToast('已退出投屏');
  }, [showToast]);

  // 投屏中切换集数：待新集直链就绪后自动推送至已连接电视并更新保活通知
  useEffect(() => {
    if (!castSession?.controlUrl || !playUrl || !currentEp?.vid) return;
    if (lastCastVidRef.current === currentEp.vid) return;
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
    handleCastToDevice(
      {
        av_transport_control_url: castSession.controlUrl,
        host: castSession.deviceHost,
        friendly_name: castSession.deviceName,
        udn: castSession.udn,
      },
      playUrl,
      currentEp,
      0
    );
  }, [castSession, playUrl, currentEp, handleCastToDevice]);

  // 投屏中每 2.5s 轮询电视状态：同步进度、保存历史并在自然播完后自动连播下一集
  useEffect(() => {
    const ctrlUrl = castSession?.controlUrl;
    if (!ctrlUrl) return undefined;
    let disposed = false;
    const timer = setInterval(async () => {
      if (disposed) return;
      try {
        const st = await dlnaStatus(ctrlUrl);
        if (disposed || !st) return;
        const nextState = String(st.transport_state || '').toUpperCase();
        const pos = Number(st.position_sec) || 0;
        const dur = Number(st.duration_sec) || 0;
        const prevState = lastCastStateRef.current;
        lastCastStateRef.current = nextState;

        setCastSession((prev) =>
          prev && prev.controlUrl === ctrlUrl
            ? {
                ...prev,
                transportState: nextState || prev.transportState,
                positionSec: pos,
                durationSec: dur > 0 ? dur : prev.durationSec,
              }
            : prev
        );

        if (detail && currentEp && pos > 0) {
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

        if (
          prevState === 'PLAYING' &&
          nextState === 'STOPPED' &&
          dur > 10 &&
          pos >= dur - 6 &&
          autoNext &&
          detail?.episodes?.length &&
          currentEp
        ) {
          const idx = detail.episodes.findIndex((e) => e.vid === currentEp.vid);
          if (idx >= 0 && idx < detail.episodes.length - 1) {
            const nextEp = detail.episodes[idx + 1];
            showToast(`电视播完，自动连播第 ${nextEp.index} 集`);
            loadEpisode(detail.series_id, nextEp, 0);
          }
        }
      } catch {}
    }, 2500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [castSession?.controlUrl, detail, currentEp, drama.cover, drama.source, autoNext, loadEpisode, showToast]);

  const handlePlayNextEp = useCallback(() => {
    if (!detail?.episodes?.length || !currentEp) return;
    const idx = detail.episodes.findIndex((e) => e.vid === currentEp.vid);
    const nextEp = detail.episodes[idx + 1];
    if (nextEp) {
      loadEpisode(detail.series_id, nextEp, 0);
      showToast(`已切换至第 ${nextEp.index} 集`);
    } else {
      showToast('已经是最后一集了');
    }
  }, [detail, currentEp, loadEpisode, showToast]);

  const togglePlayPause = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      showToast('继续播放');
    } else {
      v.pause();
      showToast('已暂停');
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    setLoadingDetail(true);
    setError('');
    setSeasons([]);
    setRelated(null);
    setShowAuthorWorks(false);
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
        // 后台并发拉取多季与相关作品（零阻塞起播）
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
    const v = videoRef.current;
    if (!v) return;
    if (v.defaultPlaybackRate !== effectiveSpeed) v.defaultPlaybackRate = effectiveSpeed;
    if (v.playbackRate !== effectiveSpeed) v.playbackRate = effectiveSpeed;
  }, [effectiveSpeed, playUrl]);

  useEffect(() => {
    if (!volumePopoverOpen && !shortcutHelpOpen) return undefined;
    const onPointerDown = (e) => {
      if (volumePopoverOpen && volumeBoxRef.current && !volumeBoxRef.current.contains(e.target)) {
        setVolumePopoverOpen(false);
      }
      if (shortcutHelpOpen && shortcutBoxRef.current && !shortcutBoxRef.current.contains(e.target)) {
        setShortcutHelpOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [volumePopoverOpen, shortcutHelpOpen]);

  // 播放舞台与音量区域支持鼠标滚轮调节音量（±5%）
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || minimized) return undefined;
    const onWheel = (e) => {
      if (Math.abs(e.deltaY) < 4) return;
      if (e.target?.closest?.('[data-allow-scroll="true"]')) return;
      e.preventDefault();
      const baseVol = mutedRef.current ? 0 : volumeRef.current;
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      applyVolume(baseVol + step, { toast: true });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [minimized, applyVolume]);

  const pipTitleText = useMemo(() => {
    const base = detail?.series_title || drama.series_title || '红果极速版';
    return currentEp ? `${base} · 第 ${currentEp.index} 集` : base;
  }, [detail?.series_title, drama.series_title, currentEp]);

  const clearPipHideTimer = useCallback(() => {
    if (pipHideTimerRef.current) {
      clearTimeout(pipHideTimerRef.current);
      pipHideTimerRef.current = null;
    }
  }, []);

  const scheduleHidePipControls = useCallback(
    (delay = 300) => {
      clearPipHideTimer();
      pipHideTimerRef.current = setTimeout(() => {
        if (!pipHoverRef.current) {
          setPipControlsVisible(false);
        }
      }, delay);
    },
    [clearPipHideTimer]
  );

  const exitDesktopPipMode = useCallback(async () => {
    if (!desktopPipRef.current) return;
    clearPipHideTimer();
    desktopPipRef.current = false;
    setDesktopPip(false);
    setPipControlsVisible(false);
    await exitDesktopPip().catch(() => {});
  }, [clearPipHideTimer]);

  const handleClosePlayer = useCallback(async () => {
    if (desktopPipRef.current) {
      await exitDesktopPipMode();
    }
    onClose();
  }, [exitDesktopPipMode, onClose]);

  useEffect(() => {
    if (!desktopPip) return;
    updateDesktopPipTitle(`${pipTitleText} - 红果极速版`);
  }, [desktopPip, pipTitleText]);

  // 快捷键支持（捕获阶段防止 Space 在 video/button 焦点上双触发；适配笔记本无 PageUp/PageDown：[/]、N/P、Shift+←/→ 切换上下集）
  useEffect(() => {
    const onKey = (e) => {
      if (minimized) return;
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const v = videoRef.current;

      if (e.key === 'Escape') {
        if (desktopPip) {
          exitDesktopPipMode();
          return;
        }
        if (shortcutHelpOpen || volumePopoverOpen) {
          setShortcutHelpOpen(false);
          setVolumePopoverOpen(false);
          return;
        }
        if (cleanScreen) {
          setCleanScreen(false);
          return;
        }
        if (pseudoFullscreen) {
          setPseudoFullscreen(false);
          return;
        }
        if (document.fullscreenElement || document.webkitFullscreenElement) {
          const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
          exitFn?.call(document)?.catch?.(() => {});
          return;
        }
        handleClosePlayer();
        return;
      }
      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setShortcutHelpOpen((cur) => !cur);
        return;
      }
      if (e.key.toLowerCase() === 'h') {
        setCleanScreen((cur) => {
          const next = !cur;
          showToast(next ? '已进入清屏（弹幕仍独立保留）' : '已退出清屏');
          return next;
        });
        return;
      }
      if (
        e.key === '[' ||
        e.key === 'PageUp' ||
        (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'p') ||
        (e.shiftKey && e.key === 'ArrowLeft')
      ) {
        e.preventDefault();
        handlePlayPrevEp();
        return;
      }
      if (
        e.key === ']' ||
        e.key === 'PageDown' ||
        (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'n') ||
        (e.shiftKey && e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        handlePlayNextEp();
        return;
      }
      if (!v) return;

      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        togglePlayPause();
        if (effectiveFullscreen) revealControls();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (v.currentTime <= 3 && detail?.episodes?.length && currentEp) {
          const idx = detail.episodes.findIndex((x) => x.vid === currentEp.vid);
          if (idx > 0) {
            const prevEp = detail.episodes[idx - 1];
            showToast(`切回第 ${prevEp.index} 集末尾`);
            loadEpisode(detail.series_id, prevEp, 0, true);
            return;
          }
        }
        v.currentTime = Math.max(0, v.currentTime - 5);
        showToast('快退 5 秒');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.repeat) return;
        if (holdRightTimerRef.current) clearTimeout(holdRightTimerRef.current);
        tempSpeedActiveRef.current = false;
        holdRightTimerRef.current = setTimeout(() => {
          tempSpeedActiveRef.current = true;
          const boost = Math.min(MAX_SAFE_SPEED, Math.max(2, speed < 2 ? 2 : 3));
          setTempSpeed(boost);
          if (videoRef.current) videoRef.current.playbackRate = boost;
        }, 320);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        applyVolume((mutedRef.current ? 0 : volumeRef.current) + 0.05, { toast: true });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        applyVolume((mutedRef.current ? 0 : volumeRef.current) - 0.05, { toast: true });
      } else if (e.key.toLowerCase() === 'd') {
        const idx = SPEEDS.indexOf(speed);
        const next = SPEEDS[Math.min(SPEEDS.length - 1, idx + 1)] ?? MAX_SAFE_SPEED;
        changeSpeed(next);
        showToast(`倍速 ${next}x`);
      } else if (e.key.toLowerCase() === 's') {
        const idx = SPEEDS.indexOf(speed);
        const next = SPEEDS[Math.max(0, idx - 1)] ?? 0.75;
        changeSpeed(next);
        showToast(`倍速 ${next}x`);
      } else if (e.key.toLowerCase() === 'f') {
        if (desktopPip) exitDesktopPipMode();
        else toggleFullscreen();
      } else if (e.key === 'Enter' && !e.repeat) {
        const interactive = tag === 'button' || tag === 'a';
        if (e.altKey || !interactive) {
          e.preventDefault();
          e.stopPropagation();
          if (desktopPip) exitDesktopPipMode();
          else toggleFullscreen();
        }
      }
    };
    const onKeyUp = (e) => {
      if (minimized) return;
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key === 'ArrowRight') {
        if (holdRightTimerRef.current) {
          clearTimeout(holdRightTimerRef.current);
          holdRightTimerRef.current = null;
        }
        if (tempSpeedActiveRef.current) {
          tempSpeedActiveRef.current = false;
          setTempSpeed(null);
          if (videoRef.current) videoRef.current.playbackRate = Math.min(MAX_SAFE_SPEED, speed);
        } else if (videoRef.current) {
          videoRef.current.currentTime = Math.min(
            videoRef.current.duration || 99999,
            videoRef.current.currentTime + 5
          );
          showToast('快进 5 秒');
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [handleClosePlayer, showToast, cleanScreen, detail, currentEp, loadEpisode, speed, changeSpeed, minimized, desktopPip, exitDesktopPipMode, toggleFullscreen, handlePlayPrevEp, handlePlayNextEp, togglePlayPause, effectiveFullscreen, pseudoFullscreen, revealControls, shortcutHelpOpen, volumePopoverOpen, applyVolume]);

  const toggleFitMode = () => {
    const next = fitMode === 'contain' ? 'cover' : 'contain';
    setFitMode(saveSeriesFitMode(drama.series_id, next));
    showToast(next === 'cover' ? '画面模式：保持宽度铺满' : '画面模式：适应窗口');
  };

  const togglePiP = async () => {
    const v = videoRef.current;
    if (isDesktopTauri()) {
      if (desktopPipRef.current) {
        await exitDesktopPipMode();
        return;
      }
      if (!v) return;
      try {
        setMinimized(false);
        setCleanScreen(false);
        setPseudoFullscreen(false);
        setVideoMenu(null);
        setVolumePopoverOpen(false);
        setShortcutHelpOpen(false);
        const entered = await enterDesktopPip({
          videoWidth: v.videoWidth,
          videoHeight: v.videoHeight,
          title: `${pipTitleText} - 红果极速版`,
          pinnedBefore: pinned,
        });
        if (entered) {
          desktopPipRef.current = true;
          setDesktopPip(true);
          setPipControlsVisible(true);
          scheduleHidePipControls(2000);
        }
      } catch {
        showToast('切换画中画失败');
      }
      return;
    }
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
    const next = detail.episodes.map((ep) => ({
      series_id: detail.series_id,
      series_title: detail.series_title,
      episode_index: ep.index,
      vid: ep.vid,
    }));
    await addDownloads(next);
    showToast(`已将全部 ${detail.episodes.length} 集加入下载队列`);
  };

  const handleSendDanmaku = async (e) => {
    e?.preventDefault?.();
    if (!accountSignedIn) {
      showToast('请先登录红果账号后再发送弹幕');
      onOpenAccount?.();
      return;
    }
    const text = String(danmakuDraft || '').trim();
    if (!text || sendingDanmaku || !detail?.series_id || !currentEp?.vid) return;
    if (text.length > 100) {
      showToast('弹幕最多 100 个字');
      return;
    }
    const timeSec = Math.max(0, videoRef.current?.currentTime ?? curTime ?? 0);
    setSendingDanmaku(true);
    try {
      const sent = await sendDanmaku({
        seriesId: detail.series_id,
        vid: currentEp.vid,
        timeSec,
        text,
        color: danmakuColor,
      });
      setDanmakuDraft('');
      setDanmakuList((prev) => [...prev, sent].sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0)));
      // 立即在当前屏幕飞出自己刚发的弹幕（如当前满轨则排队错峰，绝不强制叠字）
      const stageWidth = stageRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 800);
      const stageHeight = stageRef.current?.clientHeight || 360;
      const fontSize = prefs.danmakuFontSize || 16;
      const rowHeight = fontSize + 14;
      const trackCount = Math.max(4, Math.min(8, Math.floor(Math.max(120, stageHeight - 88) / rowHeight)));
      const alloc = allocateDanmakuTrack({
        tracks: danmakuTracksRef.current,
        trackCount,
        text: sent.text,
        fontSize,
        now: danmakuClockRef.current.now(),
        containerWidth: stageWidth,
        gap: 56,
        allowDelay: true,
      });
      firedDanmakuRef.current.add(sent.id);
      if (alloc) {
        setActiveDanmaku((prev) => [
          ...prev.slice(-40),
          {
            ...sent,
            key: `${sent.id}-${Date.now()}`,
            track: alloc.track,
            duration: alloc.duration,
            travelPx: alloc.travelPx,
            delay: alloc.delay,
          },
        ]);
      }
      showToast('弹幕已发送');
    } catch (err) {
      showToast(String(err?.message || err));
    } finally {
      setSendingDanmaku(false);
    }
  };

  const handlePostComment = async (e) => {
    e?.preventDefault?.();
    if (!accountSignedIn) {
      showToast('请先登录红果账号后再发表评论');
      onOpenAccount?.();
      return;
    }
    const text = String(commentDraft || '').trim();
    if (!text || sendingComment || !detail?.series_id) return;
    if (text.length > 1000) {
      showToast('评论最多 1000 个字');
      return;
    }
    const targetReply = replyTarget;
    setSendingComment(true);
    try {
      const posted = await postComment({
        seriesId: detail.series_id,
        vid: currentEp?.vid || detail.series_id,
        text,
        replyToCommentId: targetReply?.id || '',
      });
      setCommentDraft('');
      setReplyTarget(null);
      const displayItem = targetReply
        ? { ...posted, content: `回复 @${targetReply.author}：${posted.content}` }
        : posted;
      setComments((prev) => [displayItem, ...prev.filter((x) => x.id !== displayItem.id)]);
      showToast(targetReply ? '回复已发布' : '评论已发布');
    } catch (err) {
      showToast(String(err?.message || err));
    } finally {
      setSendingComment(false);
    }
  };

  const handleToggleLikeComment = async (c) => {
    if (!accountSignedIn) {
      showToast('请先登录红果账号后再点赞');
      onOpenAccount?.();
      return;
    }
    if (!c?.id || likingCommentId === c.id) return;
    const prevLiked = likedCommentIds.has(c.id);
    const nextLiked = !prevLiked;
    setLikingCommentId(c.id);
    setLikedCommentIds((prev) => {
      const next = new Set(prev);
      if (nextLiked) next.add(c.id);
      else next.delete(c.id);
      return next;
    });
    setComments((prev) =>
      prev.map((item) =>
        item.id === c.id
          ? { ...item, likes: Math.max(0, (Number(item.likes) || 0) + (nextLiked ? 1 : -1)) }
          : item
      )
    );
    try {
      await likeComment({ commentId: c.id, like: nextLiked });
    } catch (err) {
      setLikedCommentIds((prev) => {
        const next = new Set(prev);
        if (prevLiked) next.add(c.id);
        else next.delete(c.id);
        return next;
      });
      setComments((prev) =>
        prev.map((item) =>
          item.id === c.id
            ? { ...item, likes: Math.max(0, (Number(item.likes) || 0) + (prevLiked ? 1 : -1)) }
            : item
        )
      );
      showToast(String(err?.message || err));
    } finally {
      setLikingCommentId('');
    }
  };

  const restoreAudioAfterSeek = useCallback((videoEl, shouldResume = false) => {
    if (!videoEl) return;
    if (!userMutedRef.current) {
      ensureAudioActive(videoEl);
    }
    if (videoEl.playbackRate !== effectiveSpeed) {
      videoEl.playbackRate = effectiveSpeed;
    }
    if (shouldResume && videoEl.paused) {
      videoEl.play().catch(() => {});
    }
  }, [ensureAudioActive, effectiveSpeed]);

  const computeSeekTime = useCallback((clientX) => {
    const bar = progressBarRef.current;
    if (!bar || !duration) return 0;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    return ratio * duration;
  }, [duration]);

  const handleToggleBatchSeason = (seasonId) => {
    setSelectedSeasonIds((prev) => {
      const next = new Set(prev);
      if (next.has(seasonId)) next.delete(seasonId);
      else next.add(seasonId);
      return next;
    });
  };

  const handleBatchDownloadSeasons = async () => {
    const targets = seasons.filter((s) => !s.upcoming && selectedSeasonIds.has(s.series_id));
    if (!targets.length || batchDownloading) return;
    batchAbortRef.current = false;
    setBatchDownloading(true);
    setBatchProgress({ done: 0, total: targets.length, episodes: 0 });
    let doneSeasons = 0;
    let totalEpisodes = 0;

    for (const s of targets) {
      if (batchAbortRef.current) break;
      try {
        const sDetail = s.series_id === detail?.series_id && detail?.episodes?.length
          ? detail
          : await getSeriesDetail(s.series_id);
        if (batchAbortRef.current) break;
        const eps = Array.isArray(sDetail?.episodes) ? sDetail.episodes : [];
        if (eps.length > 0) {
          await addDownloads(eps.map((ep) => ({
            series_id: s.series_id,
            series_title: sDetail?.series_title || s.series_title,
            episode_index: ep.index,
            vid: ep.vid,
          })));
          totalEpisodes += eps.length;
        }
        doneSeasons += 1;
        setBatchProgress({ done: doneSeasons, total: targets.length, episodes: totalEpisodes });
      } catch {}
    }

    const stopped = batchAbortRef.current;
    setBatchDownloading(false);
    showToast(
      stopped
        ? `已停止按季下载（已加入 ${doneSeasons} 季 / ${totalEpisodes} 集）`
        : `已将 ${doneSeasons} 季（共 ${totalEpisodes} 集）加入下载队列`
    );
  };

  const handleStageTouchStart = useCallback((e) => {
    if (minimized || !playUrl || e.touches.length !== 1) return;
    if (e.target?.closest?.('button, input, a, [role="slider"], [data-no-gesture="true"]')) return;
    const t = e.touches[0];
    const rect = e.currentTarget.getBoundingClientRect();
    const v = videoRef.current;
    const startTime = Number(v?.currentTime ?? curTime) || 0;
    const dur = Number.isFinite(v?.duration) && v.duration > 0 ? v.duration : (Number(duration) || 0);
    const sysVol = IS_MOBILE ? getAndroidMediaVolume() : null;
    const useSystemVolume = sysVol !== null;
    touchGestureRef.current = {
      startX: t.clientX,
      startY: t.clientY,
      rect,
      startBrightness: brightnessRef.current,
      startVolume: useSystemVolume ? sysVol : (mutedRef.current ? 0 : volumeRef.current),
      useSystemVolume,
      startTime,
      duration: dur,
      mode: null,
      lastSeekTarget: startTime,
    };
  }, [minimized, playUrl, curTime, duration]);

  const handleStageTouchMove = useCallback((e) => {
    const g = touchGestureRef.current;
    if (!g || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - g.startX;
    const dy = t.clientY - g.startY;
    if (!g.mode) {
      if (Math.hypot(dx, dy) < 12) return;
      if (Math.abs(dx) >= Math.abs(dy) && g.duration > 0) {
        g.mode = 'seek';
        wasPlayingBeforeSeekRef.current = Boolean(videoRef.current && !videoRef.current.paused);
        setSeeking(true);
      } else if (Math.abs(dy) > Math.abs(dx)) {
        const relX = (g.startX - g.rect.left) / Math.max(1, g.rect.width);
        g.mode = relX < 0.5 ? 'brightness' : 'volume';
      } else {
        return;
      }
    }
    if (touchHudTimerRef.current) {
      clearTimeout(touchHudTimerRef.current);
      touchHudTimerRef.current = null;
    }
    if (g.mode === 'brightness') {
      const range = Math.max(180, g.rect.height * 0.65);
      const next = Math.min(1, Math.max(0.15, g.startBrightness - dy / range));
      const applied = applyBrightness(next);
      setTouchGestureHud({ type: 'brightness', value: applied });
    } else if (g.mode === 'volume') {
      const range = Math.max(180, g.rect.height * 0.65);
      const next = Math.min(1, Math.max(0, g.startVolume - dy / range));
      if (g.useSystemVolume) {
        const rounded = Math.round(next * 100) / 100;
        setAndroidMediaVolume(rounded);
        setTouchGestureHud({ type: 'volume', value: rounded });
      } else if (!IS_IOS) {
        const applied = applyVolume(next, { toast: false, persist: false });
        setTouchGestureHud({ type: 'volume', value: applied });
      }
    } else if (g.mode === 'seek') {
      const seekSpan = Math.min(Math.max(g.duration * 0.55, 45), 180);
      const delta = (dx / Math.max(240, g.rect.width)) * seekSpan;
      const target = Math.min(g.duration, Math.max(0, g.startTime + delta));
      g.lastSeekTarget = target;
      setSeekPreviewTime(target);
      setTouchGestureHud({
        type: 'seek',
        target,
        delta: target - g.startTime,
        duration: g.duration,
      });
    }
  }, [applyBrightness, applyVolume]);

  const handleStageTouchEnd = useCallback(() => {
    const g = touchGestureRef.current;
    touchGestureRef.current = null;
    if (!g || !g.mode) return;
    lastTouchGestureAtRef.current = Date.now();
    if (g.mode === 'seek') {
      const v = videoRef.current;
      if (v) {
        v.currentTime = g.lastSeekTarget;
        lastUiTimeRef.current = g.lastSeekTarget;
        setCurTime(g.lastSeekTarget);
        restoreAudioAfterSeek(v, wasPlayingBeforeSeekRef.current);
      }
      setSeeking(false);
    } else if (g.mode === 'volume' && !g.useSystemVolume && !IS_IOS) {
      if (!IS_MOBILE || volumeRef.current > 0) {
        savePrefs({ volume: volumeRef.current });
      }
    }
    scheduleHideTouchHud();
  }, [restoreAudioAfterSeek, scheduleHideTouchHud]);

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !currentEp || !detail) return;
    const t = video.currentTime || 0;
    const d = Number.isFinite(video.duration) ? video.duration : 0;
    if (d > 0 && d !== duration) setDuration(d);
    if (Math.abs(t - lastUiTimeRef.current) >= 0.25) {
      lastUiTimeRef.current = t;
      setCurTime(t);
    }
    if (video.buffered?.length > 0) {
      setBufferedEnd(video.buffered.end(video.buffered.length - 1));
    }
    const dur = video.duration || 0;

    // 75% 进度后台静默预热下一集（提前完成 CENC 512 KiB 探测）
    if (dur > 0 && t / dur >= 0.75 && detail.episodes?.length) {
      const curIdx = detail.episodes.findIndex((x) => x.vid === currentEp.vid);
      const nextEp = curIdx >= 0 ? detail.episodes[curIdx + 1] : null;
      if (nextEp?.vid && prewarmedVidRef.current !== nextEp.vid) {
        prewarmedVidRef.current = nextEp.vid;
        getPlayUrl(detail.series_id, nextEp.vid, videoQuality).catch(() => {});
      }
    }

    // 拖动回退或循环播放时重置已发射弹幕与轨道占用状态，防止内存累积
    if (t + 2 < lastTimeRef.current) {
      firedDanmakuRef.current = new Set();
      danmakuTracksRef.current = [];
      danmakuClockRef.current.reset(!video.paused);
      setActiveDanmaku([]);
    }
    lastTimeRef.current = t;

    // 发射当前时间轴弹幕（基于暂停感知墙钟与恒定像素速度，彻底消除倍速/长短不一导致的重叠）
    if (!video.paused && video.readyState >= 2) {
      danmakuClockRef.current.resume();
    }
    if (prefs.danmakuEnabled && filteredDanmaku.length > 0 && !video.paused) {
      const stageWidth = stageRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 800);
      const stageHeight = stageRef.current?.clientHeight || 360;
      const fontSize = prefs.danmakuFontSize || 16;
      const rowHeight = fontSize + 14;
      const trackCount = Math.max(4, Math.min(8, Math.floor(Math.max(120, stageHeight - 88) / rowHeight)));
      const clockNow = danmakuClockRef.current.now();
      const newly = [];
      for (const item of filteredDanmaku) {
        if (item.time <= t && t - item.time < 4.0 && !firedDanmakuRef.current.has(item.id)) {
          firedDanmakuRef.current.add(item.id);
          const alloc = allocateDanmakuTrack({
            tracks: danmakuTracksRef.current,
            trackCount,
            text: item.text,
            fontSize,
            now: clockNow,
            containerWidth: stageWidth,
            gap: 56,
          });
          if (!alloc) continue;
          newly.push({
            ...item,
            key: `${item.id}-${Date.now()}-${newly.length}`,
            track: alloc.track,
            duration: alloc.duration,
            travelPx: alloc.travelPx,
            delay: alloc.delay,
          });
          if (newly.length >= 4) break;
        }
      }
      if (newly.length > 0) {
        setActiveDanmaku((prev) => [...prev.slice(-40), ...newly]);
      }
    }

    const now = Date.now();
    if (now - lastSaveRef.current < 5000) return;
    lastSaveRef.current = now;
    saveWatchProgress({
      series_id: detail.series_id,
      series_title: detail.series_title,
      cover: detail.cover || drama.cover || '',
      episode_count: detail.episode_count,
      episode_index: currentEp.index,
      vid: currentEp.vid,
      position: Math.floor(t),
      source: drama.source || undefined,
    });
  };

  const handleSwitchTargetDrama = useCallback((target) => {
    if (!target?.series_id || target.series_id === drama.series_id) return;
    if (onSwitchDrama) {
      onSwitchDrama({
        ...target,
        source: target.source || 'hongguo',
        episode_index: 1,
      });
    }
  }, [drama.series_id, onSwitchDrama]);

  const handleToggleReserveSeason = useCallback((s) => {
    const { list, reserved } = toggleReservation({
      series_id: s.series_id,
      series_title: s.series_title || `${detail?.series_title || drama.series_title} ${s.label || ''}`,
      cover: s.cover || detail?.cover || drama.cover || '',
      episode_count: s.episode_count || 0,
      expected_text: s.upcoming ? '新季待上线' : '已上线',
      online: !s.upcoming,
      source: 'hongguo',
    });
    setReservedIds(new Set(list.map((r) => r.series_id)));
    showToast(reserved ? '已加入预约提醒' : '已取消预约');
  }, [detail, drama, showToast]);

  const cancelAutoNextDrama = useCallback(() => {
    if (autoNextTimerRef.current) {
      clearInterval(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
    setAutoNextDrama(null);
  }, []);

  const startAutoNextCountdown = useCallback((target, label) => {
    if (!target?.series_id || !onSwitchDrama) return;
    if (autoNextTimerRef.current) {
      clearInterval(autoNextTimerRef.current);
      autoNextTimerRef.current = null;
    }
    setAutoNextDrama({ target, label, seconds: 3 });
    autoNextTimerRef.current = setInterval(() => {
      setAutoNextDrama((cur) => {
        if (!cur) {
          if (autoNextTimerRef.current) {
            clearInterval(autoNextTimerRef.current);
            autoNextTimerRef.current = null;
          }
          return null;
        }
        if (cur.seconds <= 1) {
          if (autoNextTimerRef.current) {
            clearInterval(autoNextTimerRef.current);
            autoNextTimerRef.current = null;
          }
          setTimeout(() => handleSwitchTargetDrama(cur.target), 0);
          return null;
        }
        return { ...cur, seconds: cur.seconds - 1 };
      });
    }, 1000);
  }, [onSwitchDrama, handleSwitchTargetDrama]);

  const handleEnded = async () => {
    if (!autoNext || !detail?.episodes || !currentEp) return;
    const idx = detail.episodes.findIndex((e) => e.vid === currentEp.vid);
    const nextEp = detail.episodes[idx + 1];
    if (nextEp) {
      showToast(`即将播放第 ${nextEp.index} 集`);
      loadEpisode(detail.series_id, nextEp, 0);
      return;
    }
    if (!onSwitchDrama) {
      showToast('全剧已播完');
      return;
    }
    // 1. 播完本季最后一集：优先衔接已上线的下一季第 1 集（3 秒倒计时提醒）
    if (seasons.length > 1) {
      const sIdx = seasons.findIndex((s) => s.series_id === detail.series_id);
      const nextSeason = seasons.slice(sIdx + 1).find((s) => !s.upcoming && s.series_id !== detail.series_id);
      if (nextSeason) {
        startAutoNextCountdown(
          {
            series_id: nextSeason.series_id,
            series_title: nextSeason.series_title,
            cover: nextSeason.cover || detail.cover || drama.cover || '',
            episode_count: nextSeason.episode_count,
            source: 'hongguo',
          },
          `本季已播完，即将连播 ${nextSeason.label || nextSeason.series_title}`
        );
        return;
      }
    }
    // 2. 播完全剧最后一集：优先从相关作品（推荐 / 同作者 / 同原著改编）中随机挑选；无相关作品则随机频道随机页随机抽一部（不按榜单顺序切）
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
    let pickReason = '相关推荐';
    if (relatedPool.length > 0) {
      nextDrama = relatedPool[Math.floor(Math.random() * relatedPool.length)];
    } else {
      showToast('全剧已播完，正在随机挑选下一部剧...');
      pickReason = '随机推荐';
      const channels = ['real-drama', 'comic-drama', 'ai-drama'];
      const randChannel = channels[Math.floor(Math.random() * channels.length)];
      const randPage = Math.floor(Math.random() * 4) + 1;
      try {
        let res = await browseCatalog({ source: 'hongguo', category: randChannel, genre: '', page: randPage });
        let candidates = (res?.results || []).filter((r) => r?.series_id && String(r.series_id) !== String(detail.series_id));
        if (candidates.length === 0 && randPage > 1) {
          res = await browseCatalog({ source: 'hongguo', category: randChannel, genre: '', page: 1 });
          candidates = (res?.results || []).filter((r) => r?.series_id && String(r.series_id) !== String(detail.series_id));
        }
        if (candidates.length > 0) {
          nextDrama = candidates[Math.floor(Math.random() * candidates.length)];
        }
      } catch {
        nextDrama = null;
      }
    }
    if (nextDrama) {
      startAutoNextCountdown(
        {
          series_id: nextDrama.series_id,
          series_title: nextDrama.series_title,
          cover: nextDrama.cover || '',
          episode_count: nextDrama.episode_count || 0,
          source: nextDrama.source || 'hongguo',
        },
        `全剧已播完，${pickReason}：《${nextDrama.series_title}》`
      );
    } else {
      showToast('全剧已播完，暂无更多推荐');
    }
  };

  const launchNativeForCurrent = useCallback((urlOverride, metaOverride, epOverride, seekSec = 0) => {
    const targetUrl = urlOverride || playUrl;
    const ep = epOverride || currentEp;
    if (!isNativePlayerAvailable() || !targetUrl || !detail || !ep) return false;
    const idx = detail.episodes?.findIndex((e) => e.vid === ep.vid) ?? -1;
    const hasPrev = idx > 0;
    const hasNext = idx >= 0 && detail.episodes ? idx < detail.episodes.length - 1 : false;
    const v = videoRef.current;
    const startSec = Number.isFinite(seekSec) ? seekSec : (v?.currentTime || 0);
    nativePlaybackActiveRef.current = true;
    setNativePlaybackActive(true);
    if (v) {
      // 暂停并短暂卸载 src，彻底释放 OMX 硬件解码器与音频焦点，防止与 ExoPlayer 抢占
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    lastNativeVidRef.current = ep.vid;
    const isNowLandscape =
      nativeLandscapeRef.current ||
      mobileLandscapeLock ||
      (typeof window !== 'undefined' && window.innerWidth > window.innerHeight);
    return openNativePlayer({
      url: targetUrl,
      title: detail.series_title || drama.series_title,
      subtitle: `第 ${ep.index} 集`,
      startTime: startSec,
      speed: effectiveSpeed,
      fitMode,
      hasPrev,
      hasNext,
      landscape: isNowLandscape,
    });
  }, [playUrl, currentEp, detail, drama.series_title, effectiveSpeed, fitMode, mobileLandscapeLock]);

  useEffect(() => {
    if (!isNativePlayerAvailable()) return undefined;
    return subscribeNativePlayerEvent((evt) => {
      if (!evt || !detail || !currentEp) return;
      if (typeof evt.landscape === 'boolean') {
        nativeLandscapeRef.current = evt.landscape;
      }
      const pos = Number(evt.positionSec) || 0;
      if (evt.speed && Number(evt.speed) >= 0.75 && Number(evt.speed) <= 3) {
        changeSpeed(Number(evt.speed));
      }
      if (evt.fitMode === 'cover' || evt.fitMode === 'contain') {
        setFitMode(saveSeriesFitMode(drama.series_id, evt.fitMode));
      }
      if (pos > 0) {
        if (videoRef.current) videoRef.current.currentTime = pos;
        lastUiTimeRef.current = pos;
        setCurTime(pos);
        saveWatchProgress({
          series_id: detail.series_id,
          series_title: detail.series_title,
          cover: detail.cover || drama.cover || '',
          episode_count: detail.episode_count,
          episode_index: currentEp.index,
          vid: currentEp.vid,
          position: Math.floor(pos),
          source: drama.source || undefined,
        });
      }
      const idx = detail.episodes?.findIndex((e) => e.vid === currentEp.vid) ?? -1;
      if (evt.action === 'prev' && idx > 0) {
        autoLaunchNativeRef.current = true;
        nativePlaybackActiveRef.current = true;
        setNativePlaybackActive(true);
        loadEpisode(detail.series_id, detail.episodes[idx - 1], 0);
      } else if ((evt.action === 'next' || evt.action === 'ended') && idx >= 0 && idx < (detail.episodes?.length || 0) - 1) {
        autoLaunchNativeRef.current = true;
        nativePlaybackActiveRef.current = true;
        setNativePlaybackActive(true);
        loadEpisode(detail.series_id, detail.episodes[idx + 1], 0);
      } else if (evt.action === 'ended') {
        autoLaunchNativeRef.current = false;
        nativePlaybackActiveRef.current = false;
        setNativePlaybackActive(false);
        setAndroidOrientation('auto');
        handleEnded();
      } else {
        autoLaunchNativeRef.current = false;
        nativePlaybackActiveRef.current = false;
        setNativePlaybackActive(false);
        setAndroidOrientation('auto');
        // 恢复 WebView 视频地址（不自动抢播，避免再次冲突）
        if (videoRef.current && playUrl && !videoRef.current.getAttribute('src')) {
          videoRef.current.setAttribute('src', playUrl);
          if (pos > 0) pendingSeekRef.current = pos;
        }
        if (evt.action === 'error' && evt.error) {
          // 如果底层视频已经在正常出画面，不弹错误遮罩
          const vw = videoRef.current?.videoWidth || 0;
          if (vw > 0 && videoRef.current && !videoRef.current.paused) {
            showToast('原生硬解未成功，已继续使用内置播放');
          } else {
            setVideoError(`原生硬解播放失败：${evt.error}`);
          }
        }
      }
    });
  }, [detail, currentEp, drama, playUrl, changeSpeed, loadEpisode, handleEnded, showToast]);

  // 仅当用户已在原生硬解连播模式中（上一集/下一集/播完）才自动续拉 ExoPlayer；
  // 首次打开优先使用内置播放器（支持弹幕/选集/增强），仅在内置解码失败(code 3/4)时自动切换 ExoPlayer。
  useEffect(() => {
    if (!isNativePlayerAvailable() || !playUrl || !currentEp || !detail || loadingPlay) return;
    if (!autoLaunchNativeRef.current) return;
    autoLaunchNativeRef.current = false;
    launchNativeForCurrent(playUrl, playMeta, currentEp, pendingSeekRef.current || 0);
  }, [playUrl, playMeta, currentEp, detail, loadingPlay, launchNativeForCurrent]);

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
    <div
      className={
        desktopPip
          ? 'fixed inset-0 z-50 flex flex-col overflow-hidden bg-black text-zinc-100 select-none'
          : minimized
          ? 'fixed bottom-[calc(env(safe-area-inset-bottom,0px)+72px)] right-3 z-50 w-[308px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-white/15 bg-zinc-950/95 shadow-2xl shadow-black/80 backdrop-blur-md transition-all sm:w-[348px] md:bottom-5 md:right-5'
          : 'fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-0 backdrop-blur-xl sm:p-4'
      }
    >
      <div
        className={
          desktopPip
            ? 'relative flex h-full w-full flex-col overflow-hidden bg-black text-zinc-100'
            : minimized
            ? 'flex aspect-video w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100'
            : 'safe-pt safe-pb flex h-full w-full max-w-[1280px] flex-col overflow-hidden border-0 border-white/10 bg-zinc-950 text-zinc-100 shadow-2xl shadow-black/80 sm:h-[92vh] sm:rounded-2xl sm:border md:flex-row'
        }
      >
        {/* 左侧沉浸式播放舞台 */}
        <div
          ref={stageRef}
          onMouseEnter={() => {
            if (desktopPip) {
              pipHoverRef.current = true;
              clearPipHideTimer();
              setPipControlsVisible(true);
            }
          }}
          onMouseLeave={() => {
            if (desktopPip) {
              pipHoverRef.current = false;
              scheduleHidePipControls(300);
            }
          }}
          onMouseMove={() => {
            if (desktopPip) {
              pipHoverRef.current = true;
              clearPipHideTimer();
              if (!pipControlsVisible) setPipControlsVisible(true);
              return;
            }
            if ((effectiveFullscreen || cleanScreen) && !minimized) revealControls();
          }}
          onPointerDown={() => {
            if ((effectiveFullscreen || cleanScreen) && !minimized && !desktopPip) revealControls();
          }}
          onContextMenu={(e) => {
            if (minimized) return;
            e.preventDefault();
            e.stopPropagation();
            if ((effectiveFullscreen || cleanScreen) && !desktopPip) revealControls();
            setVideoMenu({ x: e.clientX, y: e.clientY });
          }}
          className={`flex flex-col overflow-hidden ${desktopPip ? 'relative flex-1 bg-black' : 'bg-zinc-950'} ${
            !desktopPip && pseudoFullscreen ? 'fixed inset-0 z-[90] h-[100dvh] w-screen bg-black' : 'relative flex-1'
          } ${
            !desktopPip && effectiveFullscreen && !cleanScreen && !controlsVisible ? 'cursor-none' : ''
          }`}
        >
          {/* 柔和封面环境光底图：消除竖屏短剧左右纯黑死边 */}
          {!desktopPip && (drama.cover || detail?.cover) && (
            <img
              src={drama.cover || detail?.cover}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl"
            />
          )}
          {!desktopPip && (
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/70 via-black/35 to-black/80" />
          )}

          {!cleanScreen && !minimized && !desktopPip && (
          <div
            onMouseEnter={() => {
              hoveringControlsRef.current = true;
              setControlsVisible(true);
              clearHideControlsTimer();
            }}
            onMouseLeave={() => {
              hoveringControlsRef.current = false;
              scheduleHideControls();
            }}
            className={`z-40 flex shrink-0 flex-col gap-1.5 border-b border-white/10 bg-black/75 px-3 py-2 text-white transition-opacity duration-300 sm:h-12 sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between sm:gap-3 sm:px-4 sm:py-0 ${
              effectiveFullscreen ? 'absolute inset-x-0 top-0 backdrop-blur-md' : 'relative'
            } ${
              effectiveFullscreen && !controlsVisible ? 'pointer-events-none opacity-0' : 'pointer-events-auto opacity-100'
            }`}
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <h3 className="truncate text-sm font-medium">
                {detail?.series_title || drama.series_title}
                {currentEp ? ` · 第 ${currentEp.index} 集` : ''}
              </h3>
              {playMeta && (
                <span className="hidden shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/75 md:inline-flex">
                  {playMeta.transcoded
                    ? '兼容播放'
                    : playMeta.source === 'app'
                    ? `智能${playMeta.qualityLabel ? ` · ${playMeta.qualityLabel.toUpperCase()}` : playMeta.height ? ` · ${Math.min(playMeta.width || 9999, playMeta.height)}P` : ''}`
                    : playMeta.source === 'xifan'
                    ? '西饭'
                    : playMeta.source === 'hema'
                    ? '河马'
                    : '网页明文'}
                  {playMeta.codec && !playMeta.transcoded ? ` · ${playMeta.codec.toUpperCase()}` : ''}
                </span>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 max-w-full sm:flex-nowrap sm:max-w-none">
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
                onClick={() => setCleanScreen(true)}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20"
                title="清屏模式 (H)，不影响弹幕显示"
              >
                <EyeOff className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => updatePref({ danmakuEnabled: !prefs.danmakuEnabled })}
                className={`inline-flex h-7 items-center justify-center gap-1 rounded px-1.5 text-[11px] leading-none sm:px-2 ${
                  prefs.danmakuEnabled ? 'bg-primary/25 text-rose-200' : 'bg-white/10 text-white/60'
                }`}
                title="开关弹幕"
              >
                <MessageSquare className="h-3 w-3" />
                <span className="hidden sm:inline">弹幕</span>
              </button>
              <button
                onClick={toggleFitMode}
                className="inline-flex h-7 items-center justify-center gap-1 rounded bg-white/10 px-1.5 text-[11px] leading-none text-white/80 hover:bg-white/20 sm:px-2"
                title="切换画面模式（按剧记忆）"
              >
                <Monitor className="h-3 w-3" />
                <span className="hidden sm:inline">{fitMode === 'cover' ? '铺满' : '适应'}</span>
              </button>
              {IS_MOBILE && isNativePlayerAvailable() && (
                <button
                  type="button"
                  onClick={() => {
                    const next = !mobileLandscapeLock;
                    setMobileLandscapeLock(next);
                    nativeLandscapeRef.current = next;
                    setAndroidOrientation(next ? 'landscape' : 'portrait');
                    showToast(next ? '已锁定横屏' : '已切换竖屏');
                  }}
                  className={`inline-flex h-7 items-center justify-center rounded px-2 text-[11px] leading-none transition-colors ${
                    mobileLandscapeLock ? 'bg-primary/35 text-rose-100' : 'bg-white/10 text-white/80 hover:bg-white/20'
                  }`}
                  title={mobileLandscapeLock ? '切换竖屏' : '锁定横屏'}
                >
                  {mobileLandscapeLock ? '竖屏' : '横屏'}
                </button>
              )}
              <button
                onClick={() => setCastModalOpen(true)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors ${
                  castSession ? 'bg-emerald-500/30 text-emerald-300' : 'bg-white/10 text-white/80 hover:bg-white/20'
                }`}
                title={castSession ? `正在投屏至 ${castSession.deviceName}` : 'DLNA 投屏到电视'}
              >
                <Cast className="h-3.5 w-3.5" />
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
              <button
                onClick={() => {
                  setCleanScreen(false);
                  setMinimized(true);
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20 md:hidden"
                title="小屏悬浮播放"
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleClosePlayer}
                className="inline-flex h-7 w-7 items-center justify-center rounded bg-white/10 text-white/80 hover:bg-white/20 md:hidden"
                title="关闭"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          )}

          {cleanScreen && !minimized && !desktopPip && (
            <button
              type="button"
              onClick={() => {
                setCleanScreen(false);
                setControlsVisible(true);
              }}
              onMouseEnter={() => {
                hoveringControlsRef.current = true;
                setControlsVisible(true);
                clearHideControlsTimer();
              }}
              onMouseLeave={() => {
                hoveringControlsRef.current = false;
                scheduleHideControls();
              }}
              className={`absolute right-3 top-3 z-40 inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-black/65 px-3 text-[11px] text-white/90 backdrop-blur-md transition-opacity duration-300 hover:bg-black/85 hover:opacity-100 ${
                controlsVisible ? 'pointer-events-auto opacity-85' : 'pointer-events-none opacity-0'
              }`}
              title="退出清屏 (H)"
            >
              <Eye className="h-3.5 w-3.5" />
              退出清屏
            </button>
          )}

          {tempSpeed && (
            <div className="pointer-events-none absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full bg-primary/90 px-3.5 py-1 text-xs font-semibold text-white shadow-lg">
              ▶▶ {tempSpeed}x 倍速中
            </div>
          )}

          {toast && !tempSpeed && !autoNextDrama && (
            <div className="pointer-events-none absolute left-1/2 top-14 z-30 -translate-x-1/2 rounded-full border border-white/10 bg-zinc-900/90 px-4 py-1.5 text-xs text-white shadow-lg">
              {toast}
            </div>
          )}

          {castSession && !minimized && !desktopPip && (
            <div className="absolute inset-x-3 top-14 z-30 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-zinc-950/90 px-3 py-2 text-xs text-white shadow-xl backdrop-blur-md">
              <div className="flex min-w-0 items-center gap-2">
                <Cast className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span className="truncate font-medium text-emerald-200">
                  正在投屏至 {castSession.deviceName}
                </span>
                <span className="hidden text-[11px] tabular-nums text-white/60 sm:inline">
                  {formatClock(castSession.positionSec)} / {castSession.durationSec > 0 ? formatClock(castSession.durationSec) : '--:--'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={castBusy}
                  onClick={() => handleCastControl(String(castSession.transportState || '').toUpperCase() === 'PLAYING' ? 'pause' : 'play')}
                  className="inline-flex h-6 items-center gap-1 rounded bg-emerald-500/25 px-2 text-[11px] text-emerald-200 hover:bg-emerald-500/40"
                >
                  {String(castSession.transportState || '').toUpperCase() === 'PLAYING' ? '暂停' : '播放'}
                </button>
                <button
                  type="button"
                  disabled={castBusy}
                  onClick={handlePlayNextEp}
                  className="inline-flex h-6 items-center rounded bg-white/10 px-2 text-[11px] text-white/85 hover:bg-white/20"
                >
                  下集
                </button>
                <button
                  type="button"
                  onClick={() => setCastModalOpen(true)}
                  className="inline-flex h-6 items-center rounded bg-white/10 px-2 text-[11px] text-white/85 hover:bg-white/20"
                >
                  遥控
                </button>
                <button
                  type="button"
                  onClick={handleStopCast}
                  className="inline-flex h-6 items-center rounded bg-red-500/20 px-2 text-[11px] text-red-200 hover:bg-red-500/35"
                >
                  退出
                </button>
              </div>
            </div>
          )}

          {autoNextDrama && !minimized && !desktopPip && (
            <div className="absolute bottom-16 left-1/2 z-40 flex max-w-[92%] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/15 bg-zinc-900/95 px-4 py-2.5 text-xs text-white shadow-2xl backdrop-blur-md">
              <div className="min-w-0">
                <p className="truncate font-medium text-white">{autoNextDrama.label}</p>
                <p className="text-[11px] text-zinc-400 tabular-nums">{autoNextDrama.seconds} 秒后自动切换下一部剧</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const t = autoNextDrama.target;
                  cancelAutoNextDrama();
                  handleSwitchTargetDrama(t);
                }}
                className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
              >
                立即播放
              </button>
              <button
                type="button"
                onClick={cancelAutoNextDrama}
                className="shrink-0 rounded-md border border-white/15 bg-white/10 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/20"
              >
                取消
              </button>
            </div>
          )}

          <div
            onTouchStart={handleStageTouchStart}
            onTouchMove={handleStageTouchMove}
            onTouchEnd={handleStageTouchEnd}
            onTouchCancel={handleStageTouchEnd}
            className="relative flex flex-1 touch-none items-center justify-center overflow-hidden"
          >
            <EnhanceSvgFilters />
            {/* 常驻 <video> 元素（桌面端 key 恒为 0 保证全屏与画中画跨集不断开；移动端每 8 集定期重建回收旧音轨与解码器） */}
            <video
              key={videoInstanceKey}
              ref={videoRef}
              src={nativePlaybackActive ? undefined : (playUrl || undefined)}
              crossOrigin="anonymous"
              preload="auto"
              autoPlay
              loop={loopSingle}
              playsInline
              style={videoCssFilter !== 'none' ? { filter: videoCssFilter } : undefined}
              onMouseDown={(e) => {
                if (!desktopPip || e.button !== 0) return;
                pipDragStartRef.current = { x: e.clientX, y: e.clientY };
                pipDraggedRef.current = false;
              }}
              onMouseMove={(e) => {
                if (!desktopPip || !pipDragStartRef.current) return;
                if ((e.buttons & 1) === 0) {
                  pipDragStartRef.current = null;
                  return;
                }
                const dx = Math.abs(e.clientX - pipDragStartRef.current.x);
                const dy = Math.abs(e.clientY - pipDragStartRef.current.y);
                if (dx > 4 || dy > 4) {
                  pipDragStartRef.current = null;
                  pipDraggedRef.current = true;
                  startDesktopWindowDrag();
                }
              }}
              onMouseUp={() => {
                if (desktopPip) pipDragStartRef.current = null;
              }}
              onClick={() => {
                if (desktopPip && pipDraggedRef.current) {
                  pipDraggedRef.current = false;
                  return;
                }
                if (Date.now() - lastTouchGestureAtRef.current < 300) return;
                if (minimized || desktopPip) {
                  togglePlayPause();
                  return;
                }
                if (effectiveFullscreen || cleanScreen) revealControls();
                if (clickPlayTimerRef.current) clearTimeout(clickPlayTimerRef.current);
                clickPlayTimerRef.current = setTimeout(() => {
                  clickPlayTimerRef.current = null;
                  togglePlayPause();
                }, 210);
              }}
              onDoubleClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (clickPlayTimerRef.current) {
                  clearTimeout(clickPlayTimerRef.current);
                  clickPlayTimerRef.current = null;
                }
                if (desktopPip) exitDesktopPipMode();
                else if (minimized) setMinimized(false);
                else toggleFullscreen();
              }}
              onVolumeChange={(e) => {
                const v = e.currentTarget;
                if (userMutedRef.current) return;
                if (v.muted || v.volume === 0) {
                  if (!v.paused) {
                    const now = Date.now();
                    if (now > audioHealMetaRef.current.resetAt) {
                      audioHealMetaRef.current = { count: 0, resetAt: now + 2000 };
                    }
                    if (audioHealMetaRef.current.count < 3) {
                      audioHealMetaRef.current.count += 1;
                      ensureAudioActive(v);
                    }
                  }
                  return;
                }
                setVolume(v.volume);
                setMuted(false);
              }}
              onProgress={(e) => {
                const v = e.currentTarget;
                if (v.buffered?.length > 0) {
                  setBufferedEnd(v.buffered.end(v.buffered.length - 1));
                }
              }}
              onPlay={() => {
                setIsPlaying(true);
                setVideoError('');
                danmakuClockRef.current.resume();
              }}
              onPlaying={(e) => {
                danmakuClockRef.current.resume();
                ensureAudioActive(e.currentTarget);
                const vEl = e.currentTarget;
                const target = effectiveSpeedRef.current;
                if (vEl.defaultPlaybackRate !== target) vEl.defaultPlaybackRate = target;
                if (vEl.playbackRate !== target) vEl.playbackRate = target;
                if (speedRecheckTimerRef.current) clearTimeout(speedRecheckTimerRef.current);
                speedRecheckTimerRef.current = setTimeout(() => {
                  speedRecheckTimerRef.current = null;
                  const cur = videoRef.current;
                  const expected = effectiveSpeedRef.current;
                  if (cur && !cur.paused && Math.abs(cur.playbackRate - expected) > 0.01) {
                    cur.defaultPlaybackRate = expected;
                    cur.playbackRate = expected;
                  }
                }, 400);
              }}
              onWaiting={() => {
                danmakuClockRef.current.pause();
              }}
              onPause={() => {
                setIsPlaying(false);
                danmakuClockRef.current.pause();
              }}
              onLoadedMetadata={(e) => {
                setVideoError('');
                const dur = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
                setDuration(dur);
                setCurTime(e.currentTarget.currentTime || 0);
                lastUiTimeRef.current = e.currentTarget.currentTime || 0;
                const savedVol = userMutedRef.current ? 0 : (volumeRef.current > 0 ? volumeRef.current : (lastVolumeRef.current || 1));
                e.currentTarget.volume = savedVol;
                e.currentTarget.muted = userMutedRef.current;
                setVolume(savedVol);
                setMuted(userMutedRef.current);
                if (!userMutedRef.current) {
                  ensureAudioActive(e.currentTarget);
                }
                if (pendingSeekTailRef.current && dur > 6) {
                  e.currentTarget.currentTime = Math.max(0, dur - 5);
                  pendingSeekTailRef.current = false;
                  pendingSeekRef.current = 0;
                } else if (pendingSeekRef.current > 2 && dur > pendingSeekRef.current + 2) {
                  e.currentTarget.currentTime = pendingSeekRef.current;
                  pendingSeekRef.current = 0;
                }
                if (e.currentTarget.defaultPlaybackRate !== effectiveSpeed) {
                  e.currentTarget.defaultPlaybackRate = effectiveSpeed;
                }
                if (e.currentTarget.playbackRate !== effectiveSpeed) {
                  e.currentTarget.playbackRate = effectiveSpeed;
                }
                scheduleHevcCheck();
              }}
              onCanPlay={(e) => {
                ensureAudioActive(e.currentTarget);
                scheduleHevcCheck();
              }}
              onError={(e) => {
                if (!e.currentTarget.getAttribute('src')) return;
                const code = e.currentTarget.error?.code;
                // 安卓端遇到解码错误（code 3 / 4）直接自动切换原生 ExoPlayer 硬解，不再提示升级 WebView
                if (isNativePlayerAvailable() && (code === 3 || code === 4) && lastNativeVidRef.current !== currentEp?.vid) {
                  showToast('正在切换至原生硬件解码播放...');
                  if (launchNativeForCurrent(playUrl, playMeta, currentEp, e.currentTarget.currentTime || 0)) {
                    return;
                  }
                }
                const msgMap = {
                  1: '视频加载已中止',
                  2: '网络中断，视频流读取失败',
                  3: playMeta?.codec === 'hevc'
                    ? (IS_MOBILE
                      ? '当前播放层无法解码该 HEVC 片源，请点击「原生硬解播放」或使用外部播放器打开'
                      : '当前系统无法解码 HEVC 视频，请点击「转码」为 H.264 播放')
                    : '视频解码失败，请尝试切换集数或重试播放',
                  4: playMeta?.codec === 'hevc'
                    ? (IS_MOBILE
                      ? '当前播放层不支持该 HEVC 片源，请点击「原生硬解播放」或使用外部播放器打开'
                      : '当前设备不支持该 HEVC 片源，请转码为 H.264 后播放')
                    : '视频格式暂不支持或片源已失效',
                };
                setVideoError(msgMap[code] || '视频播放失败，请稍后重试');
                if (playMeta?.codec === 'hevc' && !playMeta?.transcoded) {
                  scheduleHevcCheck();
                }
              }}
              onSeeked={(e) => {
                restoreAudioAfterSeek(e.currentTarget, false);
              }}
              onTimeUpdate={handleTimeUpdate}
              onEnded={handleEnded}
              className={`relative z-10 h-full w-full bg-transparent ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
            />
            <VideoEnhanceCanvas
              videoRef={videoRef}
              mode={effectiveEnhanceMode}
              strength={enhanceStrength}
              fitMode={fitMode}
              active={Boolean(playUrl) && !loadingPlay && !transcoding && !videoError && !error}
              onFallback={handleWebglFallback}
            />

            {(loadingDetail || loadingPlay || transcoding) ? (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/70 text-zinc-300 backdrop-blur-[2px]">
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
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 p-4">
                <div className="relative z-10 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-white/10 bg-zinc-950/90 px-6 py-6 text-center">
                  <AlertCircle className="h-7 w-7 text-red-400" />
                  <p className="text-sm text-red-300">{error}</p>
                  <p className="text-[11px] leading-relaxed text-white/60">
                    可能是片源链接临时失效或节点短暂受限，请先点击「重试」重新拉取；若仍失败，再尝试切换设备指纹或切换网络/代理。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {currentEp && detail && (
                      <button
                        type="button"
                        onClick={() => loadEpisode(detail.series_id, currentEp, 0)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        重试
                      </button>
                    )}
                    {currentEp && detail && (
                      <button
                        type="button"
                        onClick={handleRotateAndRetry}
                        disabled={rotatingFp}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3 text-xs text-white hover:bg-white/20 disabled:opacity-50"
                      >
                        {rotatingFp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Fingerprint className="h-3.5 w-3.5" />}
                        切换设备指纹
                      </button>
                    )}
                    {onOpenDiagnostics && (
                      <button
                        type="button"
                        onClick={async () => {
                          await handleClosePlayer();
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
              </div>
            ) : playUrl ? (
              <>
                {/* HEVC 缺少系统解码器时的引导卡片（Windows 优先推荐一键安装微软官方免费扩展） */}
                {!IS_MOBILE && hevcNeedTranscode && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/85 p-6">
                    <div className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-white/10 bg-zinc-900/95 p-5 text-white shadow-2xl">
                      <div className="flex items-start gap-2.5">
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-amber-500/15 text-amber-400">
                          <Sparkles className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-sm font-semibold">
                            {hevcSysStatus?.paid_installed
                              ? '检测到付费版 HEVC 扩展冲突'
                              : hevcSysStatus?.supported_os
                              ? '需要安装微软免费高清解码扩展'
                              : '需要兼容转码'}
                          </h4>
                          <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                            {hevcSysStatus?.paid_installed
                              ? '系统已安装的付费版扩展可能触发授权校验失败，建议一键修复换装微软官方免费版扩展。'
                              : hevcSysStatus?.supported_os
                              ? '该集为 HEVC (H.265) 编码，安装微软官方免费扩展后即可直接流畅硬解，无需等待转码。'
                              : '该集为 HEVC (H.265) 编码，当前系统缺少对应解码器，直接播放会出现黑屏。'}
                          </p>
                        </div>
                      </div>
                      {(hevcInstalling || hevcInstallState.error || hevcInstallState.status) && (
                        <div className="space-y-1.5 rounded-md border border-white/10 bg-black/40 p-2.5 text-[11px]">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                            <div
                              className="h-full bg-emerald-500 transition-all"
                              style={{ width: `${hevcInstallState.progress || 0}%` }}
                            />
                          </div>
                          <p className={hevcInstallState.error ? 'text-red-400' : 'text-zinc-300'}>
                            {hevcInstallState.error || hevcInstallState.status}
                          </p>
                        </div>
                      )}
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
                      <div className="flex flex-col gap-2 pt-1">
                        {hevcSysStatus?.supported_os && (
                          <button
                            type="button"
                            onClick={() => handleInstallSystemHevc(Boolean(hevcSysStatus?.paid_installed))}
                            disabled={hevcInstalling}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {hevcInstalling ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Wrench className="h-3.5 w-3.5" />
                            )}
                            {hevcInstalling
                              ? '正在安装微软免费扩展...'
                              : hevcSysStatus?.paid_installed
                              ? '一键修复并换装免费 HEVC 扩展'
                              : '一键安装微软免费 HEVC 扩展'}
                          </button>
                        )}
                        <div className="flex items-center gap-2">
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
                            {ffmpegDownloading ? '正在下载组件...' : '下载转码组件并播放'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setHevcNeedTranscode(false)}
                            className="rounded-md border border-white/15 px-3 py-2 text-xs text-zinc-300 hover:bg-white/10"
                          >
                            稍后
                          </button>
                        </div>
                        {hevcSysStatus?.store_url && hevcInstallState.error && (
                          <button
                            type="button"
                            onClick={() => openExternalUrl(hevcSysStatus.store_url).catch(() => {})}
                            className="text-center text-[11px] text-emerald-400 underline underline-offset-2"
                          >
                            手动打开微软商店页面安装
                          </button>
                        )}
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
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {isNativePlayerAvailable() && playUrl && (
                          <button
                            type="button"
                            onClick={() => launchNativeForCurrent(playUrl, playMeta, currentEp, videoRef.current?.currentTime || 0)}
                            className="rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-emerald-500"
                          >
                            原生硬解播放
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            lastNativeVidRef.current = '';
                            if (detail && currentEp) loadEpisode(detail.series_id, currentEp, 0);
                          }}
                          className="rounded-md border border-white/15 px-3 py-1.5 text-[11px] text-white hover:bg-white/10"
                        >
                          重试本集
                        </button>
                        {playUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(playUrl).then(
                                () => showToast('已复制播放链接，可粘贴至 VLC / MX Player 打开'),
                                () => showToast('复制失败，请重试')
                              );
                            }}
                            className="rounded-md border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] text-zinc-100 hover:bg-white/20"
                          >
                            复制播放链接
                          </button>
                        )}
                        {playUrl && (
                          <button
                            type="button"
                            onClick={() => {
                              if (IS_MOBILE) {
                                window.open(playUrl, '_blank', 'noopener,noreferrer');
                              } else {
                                openExternalUrl(playUrl).catch(() => {
                                  window.open(playUrl, '_blank', 'noopener,noreferrer');
                                });
                              }
                            }}
                            className="rounded-md bg-primary px-3 py-1.5 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                          >
                            外部打开
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                {/* 软件亮度暗幕（仅非原生窗口亮度环境启用，避免双重变暗） */}
                {!nativeBrightnessTouchedRef.current && brightness < 0.99 && (
                  <div
                    className="pointer-events-none absolute inset-0 z-[15] bg-black"
                    style={{ opacity: Math.min(0.82, Math.max(0, 1 - brightness) * 0.85) }}
                  />
                )}
                {/* 手机端滑动手势居中 HUD */}
                {touchGestureHud && (
                  <div className="pointer-events-none absolute left-1/2 top-1/2 z-[35] flex min-w-[148px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-2xl border border-white/15 bg-zinc-950/88 px-4 py-3 text-white shadow-2xl backdrop-blur-md">
                    {touchGestureHud.type === 'brightness' && (
                      <>
                        <div className="flex items-center gap-2 text-xs font-medium">
                          <Sun className="h-4 w-4 text-amber-300" />
                          <span className="tabular-nums">亮度 {Math.round(touchGestureHud.value * 100)}%</span>
                        </div>
                        <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/20">
                          <div
                            className="h-full rounded-full bg-amber-300"
                            style={{ width: `${Math.round(touchGestureHud.value * 100)}%` }}
                          />
                        </div>
                      </>
                    )}
                    {touchGestureHud.type === 'volume' && (
                      <>
                        <div className="flex items-center gap-2 text-xs font-medium">
                          {touchGestureHud.value <= 0.01 ? (
                            <VolumeX className="h-4 w-4 text-rose-400" />
                          ) : (
                            <Volume2 className="h-4 w-4 text-primary" />
                          )}
                          <span className="tabular-nums">
                            {touchGestureHud.value <= 0.01 ? '静音' : `音量 ${Math.round(touchGestureHud.value * 100)}%`}
                          </span>
                        </div>
                        <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/20">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{ width: `${Math.round(touchGestureHud.value * 100)}%` }}
                          />
                        </div>
                      </>
                    )}
                    {touchGestureHud.type === 'seek' && (
                      <>
                        <div className="flex items-center gap-1.5 text-xs font-medium tabular-nums">
                          <span>{formatClock(touchGestureHud.target)}</span>
                          <span className="text-white/50">/</span>
                          <span className="text-white/70">{formatClock(touchGestureHud.duration)}</span>
                        </div>
                        <span className="text-[11px] font-medium tabular-nums text-primary">
                          {touchGestureHud.delta >= 0 ? '+' : ''}
                          {Math.round(touchGestureHud.delta)} 秒
                        </span>
                        <div className="h-1.5 w-32 overflow-hidden rounded-full bg-white/20">
                          <div
                            className="h-full rounded-full bg-primary"
                            style={{
                              width: `${
                                touchGestureHud.duration > 0
                                  ? Math.min(100, (touchGestureHud.target / touchGestureHud.duration) * 100)
                                  : 0
                              }%`,
                            }}
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
                {/* 时间轴弹幕层（Web Animations API 硬件合成，避免 CSS 变量兼容异常） */}
                {prefs.danmakuEnabled && activeDanmaku.length > 0 && (
                  <DanmakuLayer
                    items={activeDanmaku}
                    isPlaying={isPlaying}
                    opacity={prefs.danmakuOpacity}
                    fontSize={prefs.danmakuFontSize || 16}
                    rowGap={14}
                    topOffset={6}
                    className="absolute inset-x-0 top-3 bottom-16 z-20"
                    onFinish={(finishedKey) => {
                      setActiveDanmaku((prev) => prev.filter((x) => (x.key ?? x.id) !== finishedKey));
                    }}
                  />
                )}
              </>
            ) : null}
          </div>

          {desktopPip && (
            <>
              {/* 顶部极简悬浮标题栏：真实剧名集数 + 应用图标 + 最小化/返回主窗口/关闭 */}
              <div
                className={`absolute inset-x-0 top-0 z-40 flex items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/55 to-transparent px-2.5 pb-4 pt-2 text-white transition-opacity duration-200 ${
                  pipControlsVisible || seeking || !isPlaying
                    ? 'pointer-events-auto opacity-100'
                    : 'pointer-events-none opacity-0'
                }`}
              >
                <div
                  data-tauri-drag-region
                  onMouseDown={(e) => {
                    if (e.button === 0) startDesktopWindowDrag();
                  }}
                  onDoubleClick={() => exitDesktopPipMode()}
                  className="flex min-w-0 flex-1 cursor-grab items-center gap-1.5 active:cursor-grabbing"
                  title={pipTitleText}
                >
                  <img
                    src="/favicon.svg"
                    alt=""
                    draggable={false}
                    className="pointer-events-none h-4 w-4 shrink-0 rounded"
                  />
                  <span className="pointer-events-none truncate text-[12px] font-medium drop-shadow">
                    {pipTitleText}
                  </span>
                </div>
                <div
                  className="flex shrink-0 items-center gap-0.5"
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={minimizeDesktopWindow}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 transition-colors hover:bg-white/20 hover:text-white"
                    title="最小化"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={exitDesktopPipMode}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 transition-colors hover:bg-white/20 hover:text-white"
                    title="返回主窗口 (Esc)"
                  >
                    <Maximize2 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={handleClosePlayer}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 transition-colors hover:bg-red-500/85 hover:text-white"
                    title="关闭播放"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* 中央悬浮播控：快退 10s / 播放暂停 / 快进 10s */}
              <div
                className={`pointer-events-none absolute inset-0 z-30 flex items-center justify-center gap-4 transition-opacity duration-200 ${
                  pipControlsVisible || (!isPlaying && !prefs.hidePauseCenterIcon) ? 'opacity-100' : 'opacity-0'
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (videoRef.current) {
                      videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10);
                    }
                  }}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-colors hover:bg-black/75 ${
                    pipControlsVisible || (!isPlaying && !prefs.hidePauseCenterIcon) ? 'pointer-events-auto' : 'pointer-events-none'
                  }`}
                  title="快退 10 秒"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlayPause();
                  }}
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-colors hover:bg-black/80 ${
                    pipControlsVisible || (!isPlaying && !prefs.hidePauseCenterIcon) ? 'pointer-events-auto' : 'pointer-events-none'
                  }`}
                  title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
                >
                  {isPlaying ? (
                    <Pause className="h-5 w-5" />
                  ) : (
                    <Play className="h-5 w-5 translate-x-0.5 fill-current" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (videoRef.current) {
                      videoRef.current.currentTime = Math.min(
                        videoRef.current.duration || 99999,
                        videoRef.current.currentTime + 10
                      );
                    }
                  }}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-colors hover:bg-black/75 ${
                    pipControlsVisible || (!isPlaying && !prefs.hidePauseCenterIcon) ? 'pointer-events-auto' : 'pointer-events-none'
                  }`}
                  title="快进 10 秒"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
              </div>

              {/* 底部极简悬浮进度与常用控制 */}
              <div
                className={`absolute inset-x-0 bottom-0 z-40 flex flex-col bg-gradient-to-t from-black/85 via-black/55 to-transparent px-2.5 pb-2 pt-5 text-[10px] text-white/85 transition-opacity duration-200 ${
                  pipControlsVisible || seeking || !isPlaying
                    ? 'pointer-events-auto opacity-100'
                    : 'pointer-events-none opacity-0'
                }`}
              >
                <div
                  ref={progressBarRef}
                  className="group relative flex h-3 w-full cursor-pointer touch-none items-center"
                  onPointerDown={(e) => {
                    const v = videoRef.current;
                    if (!v || !duration) return;
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                    wasPlayingBeforeSeekRef.current = !v.paused;
                    const nextTime = computeSeekTime(e.clientX);
                    setSeeking(true);
                    setSeekPreviewTime(nextTime);
                  }}
                  onPointerMove={(e) => {
                    if (!seeking || !duration) return;
                    setSeekPreviewTime(computeSeekTime(e.clientX));
                  }}
                  onPointerUp={(e) => {
                    const v = videoRef.current;
                    if (!seeking || !v || !duration) return;
                    const nextTime = computeSeekTime(e.clientX);
                    v.currentTime = nextTime;
                    lastUiTimeRef.current = nextTime;
                    setCurTime(nextTime);
                    setSeeking(false);
                    restoreAudioAfterSeek(v, wasPlayingBeforeSeekRef.current);
                    e.currentTarget.releasePointerCapture?.(e.pointerId);
                  }}
                  onPointerCancel={() => {
                    setSeeking(false);
                  }}
                >
                  <div className="relative h-1 w-full overflow-visible rounded-full bg-white/25 transition-all group-hover:h-1.5">
                    <div
                      className="absolute inset-y-0 left-0 rounded-full bg-white/35"
                      style={{ width: `${duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0}%` }}
                    />
                    <div
                      className="absolute inset-y-0 left-0 rounded-full bg-primary"
                      style={{
                        width: `${duration > 0 ? Math.min(100, ((seeking ? seekPreviewTime : curTime) / duration) * 100) : 0}%`,
                      }}
                    >
                      <span
                        className={`absolute right-0 top-1/2 h-2.5 w-2.5 -translate-y-1/2 translate-x-1/2 rounded-full bg-white shadow transition-opacity ${
                          seeking ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                      />
                    </div>
                  </div>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="shrink-0 tabular-nums text-[10.5px] text-white/90 drop-shadow">
                    {formatClock(seeking ? seekPreviewTime : curTime)} / {formatClock(duration)}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={handlePlayPrevEp}
                      disabled={!hasPrevEp}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 hover:bg-white/20 disabled:opacity-35"
                      title="上一集 ([)"
                    >
                      <SkipBack className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handlePlayNextEp}
                      disabled={!hasNextEp}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 hover:bg-white/20 disabled:opacity-35"
                      title="下一集 (])"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={toggleFitMode}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 hover:bg-white/20"
                      title={fitMode === 'cover' ? '切换为适应窗口' : '切换为画面铺满'}
                    >
                      <Monitor className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (muted || volume === 0) {
                          applyVolume(lastVolumeRef.current > 0 ? lastVolumeRef.current : 0.8);
                        } else {
                          applyVolume(0);
                        }
                      }}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-white/85 hover:bg-white/20"
                      title={muted || volume === 0 ? '取消静音' : '静音'}
                    >
                      {muted || volume === 0 ? (
                        <VolumeX className="h-3.5 w-3.5" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* 四边与四角隐形拉伸手柄：支持无边框迷你小窗自由缩放 */}
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('North'); }}
                className="fixed inset-x-2.5 top-0 z-50 h-1 cursor-n-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('South'); }}
                className="fixed inset-x-2.5 bottom-0 z-50 h-1 cursor-s-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('West'); }}
                className="fixed inset-y-2.5 left-0 z-50 w-1 cursor-w-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('East'); }}
                className="fixed inset-y-2.5 right-0 z-50 w-1 cursor-e-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('NorthWest'); }}
                className="fixed left-0 top-0 z-50 h-2.5 w-2.5 cursor-nw-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('NorthEast'); }}
                className="fixed right-0 top-0 z-50 h-2.5 w-2.5 cursor-ne-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('SouthWest'); }}
                className="fixed bottom-0 left-0 z-50 h-2.5 w-2.5 cursor-sw-resize"
              />
              <div
                onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); startDesktopWindowResize('SouthEast'); }}
                className="fixed bottom-0 right-0 z-50 h-2.5 w-2.5 cursor-se-resize"
              />
            </>
          )}

          {minimized && !desktopPip && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/10 bg-zinc-950/95 px-2.5 py-2 text-white">
              <div
                onClick={() => setMinimized(false)}
                className="min-w-0 flex-1 cursor-pointer"
                title="点击展开播放器"
              >
                <p className="truncate text-xs font-medium text-zinc-100">
                  {detail?.series_title || drama.series_title}
                </p>
                <p className="truncate text-[10px] text-zinc-400">
                  {currentEp ? `第 ${currentEp.index} 集` : '加载中...'} · 点击还原大屏
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1 overflow-x-auto no-scrollbar max-w-[68%] sm:max-w-none">
                <button
                  type="button"
                  onClick={() => {
                    togglePlayPause();
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 sm:h-7 sm:w-7"
                  title={isPlaying ? '暂停' : '播放'}
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                </button>
                <button
                  type="button"
                  onClick={handlePlayPrevEp}
                  disabled={!hasPrevEp}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-35 sm:h-7 sm:w-7"
                  title="上一集 ([)"
                >
                  <SkipBack className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handlePlayNextEp}
                  disabled={!hasNextEp}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-35 sm:h-7 sm:w-7"
                  title="下一集 (])"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setMinimized(false)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20"
                  title="还原大屏"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleClosePlayer}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/10 text-zinc-300 hover:bg-red-500/80 hover:text-white"
                  title="关闭播放"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {!cleanScreen && !minimized && !desktopPip && (
            <div
              onMouseEnter={() => {
                hoveringControlsRef.current = true;
                setControlsVisible(true);
                clearHideControlsTimer();
              }}
              onMouseLeave={() => {
                hoveringControlsRef.current = false;
                scheduleHideControls();
              }}
              className={`z-40 flex shrink-0 flex-col border-t border-white/10 bg-black/80 text-[10px] text-white/80 transition-opacity duration-300 ${
                effectiveFullscreen ? 'absolute inset-x-0 bottom-0 backdrop-blur-md' : 'relative'
              } ${
                effectiveFullscreen && !controlsVisible ? 'pointer-events-none opacity-0' : 'pointer-events-auto opacity-100'
              }`}
            >
              {/* 自定义可拖拽进度条（替代原生 controls，松手后自动校准音量防无声） */}
              <div
                ref={progressBarRef}
                className="group relative flex h-3 w-full cursor-pointer touch-none items-center px-3 sm:px-4"
                onPointerDown={(e) => {
                  const v = videoRef.current;
                  if (!v || !duration) return;
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  wasPlayingBeforeSeekRef.current = !v.paused;
                  const nextTime = computeSeekTime(e.clientX);
                  setSeeking(true);
                  setSeekPreviewTime(nextTime);
                }}
                onPointerMove={(e) => {
                  if (!seeking || !duration) return;
                  setSeekPreviewTime(computeSeekTime(e.clientX));
                }}
                onPointerUp={(e) => {
                  const v = videoRef.current;
                  if (!seeking || !v || !duration) return;
                  const nextTime = computeSeekTime(e.clientX);
                  v.currentTime = nextTime;
                  lastUiTimeRef.current = nextTime;
                  setCurTime(nextTime);
                  setSeeking(false);
                  restoreAudioAfterSeek(v, wasPlayingBeforeSeekRef.current);
                  e.currentTarget.releasePointerCapture?.(e.pointerId);
                }}
                onPointerCancel={() => {
                  setSeeking(false);
                }}
              >
                <div className="relative h-1 w-full overflow-visible rounded-full bg-white/20 transition-all group-hover:h-1.5">
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-white/30"
                    style={{ width: `${duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0}%` }}
                  />
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-primary"
                    style={{
                      width: `${duration > 0 ? Math.min(100, ((seeking ? seekPreviewTime : curTime) / duration) * 100) : 0}%`,
                    }}
                  >
                    <span
                      className={`absolute right-0 top-1/2 h-2.5 w-2.5 -translate-y-1/2 translate-x-1/2 rounded-full bg-white shadow transition-opacity ${
                        seeking ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-2.5 pb-1.5 pt-0.5 sm:flex-nowrap sm:px-4">
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={togglePlayPause}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/10 text-white hover:bg-white/20 sm:h-6 sm:w-6"
                    title={isPlaying ? '暂停 (Space)' : '播放 (Space)'}
                  >
                    {isPlaying ? <Pause className="h-3.5 w-3.5 sm:h-3 sm:w-3" /> : <Play className="h-3.5 w-3.5 fill-current sm:h-3 sm:w-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={handlePlayPrevEp}
                    disabled={!hasPrevEp}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-35 sm:h-6 sm:w-6"
                    title="上一集 (P / [ / Shift+←)"
                  >
                    <SkipBack className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={handlePlayNextEp}
                    disabled={!hasNextEp}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 disabled:opacity-35 sm:h-6 sm:w-6"
                    title="下一集 (N / ] / Shift+→)"
                  >
                    <SkipForward className="h-3.5 w-3.5 sm:h-3 sm:w-3" />
                  </button>
                  <span className="ml-0.5 shrink-0 tabular-nums text-[10px] text-white/75 sm:ml-1 sm:text-[10.5px]">
                    {formatClock(curTime)} / {formatClock(duration)}
                  </span>
                </div>

                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 sm:flex-nowrap sm:gap-1.5">
                  <form
                    onSubmit={handleSendDanmaku}
                    className="hidden w-52 items-center gap-1 rounded-full border border-white/15 bg-white/10 py-0.5 pl-2.5 pr-0.5 md:flex lg:w-64 xl:w-72"
                  >
                    <input
                      type="text"
                      value={danmakuDraft}
                      onChange={(e) => setDanmakuDraft(e.target.value)}
                      maxLength={100}
                      placeholder={accountSignedIn ? '发条弹幕一起聊...' : '登录后可发弹幕...'}
                      className="min-w-0 flex-1 bg-transparent text-[11px] text-white outline-none placeholder:text-white/45"
                    />
                    <button
                      type="submit"
                      disabled={sendingDanmaku || (accountSignedIn && !danmakuDraft.trim())}
                      className="inline-flex h-5 shrink-0 items-center justify-center rounded-full bg-primary px-2.5 text-[10px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-45"
                      title={accountSignedIn ? '发送弹幕' : '登录发弹幕'}
                    >
                      {sendingDanmaku ? <Loader2 className="h-3 w-3 animate-spin" /> : '发送'}
                    </button>
                  </form>
                  <div ref={volumeBoxRef} className="relative flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setShortcutHelpOpen(false);
                        setVolumePopoverOpen((v) => !v);
                      }}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/20 sm:h-6 sm:w-6 ${
                        volumePopoverOpen ? 'bg-white/25' : 'bg-white/10'
                      }`}
                      title={`点击调节音量 (${Math.round((muted ? 0 : volume) * 100)}%)`}
                    >
                      {muted || volume === 0 ? <VolumeX className="h-3.5 w-3.5 sm:h-3 sm:w-3" /> : <Volume2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />}
                    </button>
                    {volumePopoverOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute bottom-full left-1/2 z-50 mb-2 flex w-11 -translate-x-1/2 flex-col items-center gap-2 rounded-xl border border-white/15 bg-zinc-900/95 px-2 py-2.5 shadow-2xl backdrop-blur-md"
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
                  <Select
                    value={videoQuality}
                    onChange={handleQualityChange}
                    theme="dark"
                    align="right"
                    placement="top"
                    iconOnly
                    activeDot={videoQuality !== 'auto'}
                    icon={<Monitor className="h-3.5 w-3.5 sm:h-3 sm:w-3" />}
                    title="分辨率"
                    className="h-7 w-7 border-transparent bg-white/10 p-0 text-white/90 hover:bg-white/20 sm:h-6 sm:w-6"
                    options={VIDEO_QUALITY_OPTIONS}
                  />
                  <Select
                    value={enhanceMode}
                    onChange={handleEnhanceModeChange}
                    theme="dark"
                    align="right"
                    placement="top"
                    iconOnly
                    activeDot={enhanceMode !== 'off'}
                    icon={<Wand2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />}
                    title="画质优化"
                    className="inline-flex h-7 w-7 border-transparent bg-white/10 p-0 text-white/90 hover:bg-white/20 sm:h-6 sm:w-6"
                    options={ENHANCE_MODE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                  />
                  <Select
                    value={speed}
                    onChange={(v) => changeSpeed(Number(v))}
                    theme="dark"
                    align="right"
                    placement="top"
                    iconOnly
                    activeDot={speed !== 1}
                    icon={<Gauge className="h-3.5 w-3.5 sm:h-3 sm:w-3" />}
                    title="倍速 (S/D)"
                    className="h-7 w-7 border-transparent bg-white/10 p-0 text-white/90 hover:bg-white/20 sm:h-6 sm:w-6"
                    options={SPEEDS.map((s) => ({ value: s, label: `${s}x` }))}
                  />
                  <div ref={shortcutBoxRef} className="relative hidden md:inline-flex">
                    <button
                      type="button"
                      onClick={() => {
                        setVolumePopoverOpen(false);
                        setShortcutHelpOpen((v) => !v);
                      }}
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-md text-white/90 hover:bg-white/20 ${
                        shortcutHelpOpen ? 'bg-white/25' : 'bg-white/10'
                      }`}
                      title="快捷键指南 (?)"
                    >
                      <Info className="h-3 w-3" />
                    </button>
                    {shortcutHelpOpen && (
                      <div
                        data-allow-scroll="true"
                        onClick={(e) => e.stopPropagation()}
                        className="absolute bottom-full right-0 z-50 mb-2 w-72 rounded-xl border border-white/15 bg-zinc-900/95 p-3.5 text-[11px] text-white/85 shadow-2xl backdrop-blur-md"
                      >
                        <div className="mb-2.5 flex items-center justify-between border-b border-white/10 pb-2">
                          <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
                            <Info className="h-3.5 w-3.5 text-primary" />
                            播放器快捷键指南
                          </span>
                          <button
                            type="button"
                            onClick={() => setShortcutHelpOpen(false)}
                            className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between"><span>播放 / 暂停</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">Space</kbd></div>
                          <div className="flex items-center justify-between"><span>快退 / 快进 5 秒</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">← / →</kbd></div>
                          <div className="flex items-center justify-between"><span>长按临时倍速</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">长按 →</kbd></div>
                          <div className="flex items-center justify-between"><span>调节音量 (±5%)</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">↑ / ↓ / 滚轮</kbd></div>
                          <div className="flex items-center justify-between"><span>上一集 / 下一集</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">P/N · [/] · Shift+←/→</kbd></div>
                          <div className="flex items-center justify-between"><span>减速 / 加速</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">S / D</kbd></div>
                          <div className="flex items-center justify-between"><span>全屏播放</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">F / Enter / 双击</kbd></div>
                          <div className="flex items-center justify-between"><span>清屏模式</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">H</kbd></div>
                          <div className="flex items-center justify-between"><span>快捷键指南</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">?</kbd></div>
                          <div className="flex items-center justify-between"><span>退出全屏 / 关闭</span><kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">Esc</kbd></div>
                        </div>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={toggleFullscreen}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/10 text-white/90 hover:bg-white/20 sm:h-6 sm:w-6"
                    title={effectiveFullscreen ? '退出全屏 (F / 双击)' : '全屏 (F / 双击)'}
                  >
                    {effectiveFullscreen ? <Minimize2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" /> : <Maximize2 className="h-3.5 w-3.5 sm:h-3 sm:w-3" />}
                  </button>
                </div>
              </div>
            </div>
          )}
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
              label: desktopPip ? '退出画中画' : '画中画',
              icon: PictureInPicture2,
              disabled: !playUrl && !desktopPip,
              onClick: togglePiP,
            },
            {
              label: pinned ? '取消窗口置顶' : '窗口置顶',
              icon: pinned ? PinOff : Pin,
              onClick: togglePin,
            },
            {
              label: effectiveFullscreen ? '退出全屏' : '全屏播放',
              icon: effectiveFullscreen ? Minimize2 : Maximize2,
              shortcut: 'F',
              onClick: toggleFullscreen,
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

        {/* 右侧栏：统一深色影院主题（选集 / 简介 / 评论 / 弹幕） */}
        {!cleanScreen && !minimized && !desktopPip && (
        <aside className="flex h-[44%] w-full shrink-0 flex-col border-t border-white/10 bg-zinc-900/95 text-zinc-100 md:h-auto md:w-[280px] md:border-l md:border-t-0 lg:w-[320px]">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-2.5">
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/40 p-0.5">
              {[
                { id: 'episodes', label: `选集${detail?.total ? ` ${detail.total}` : ''}` },
                { id: 'info', label: '简介' },
                { id: 'comments', label: '评论' },
                { id: 'danmaku', label: '弹幕' },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setSideTab(t.id)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium transition-all ${
                    sideTab === t.id
                      ? 'bg-zinc-800 text-white shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="hidden items-center gap-0.5 md:inline-flex">
              <button
                type="button"
                onClick={() => {
                  setCleanScreen(false);
                  setMinimized(true);
                }}
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                title="小屏悬浮播放（右下角继续播）"
              >
                <Minimize2 className="h-4 w-4" />
              </button>
              <button
                onClick={handleClosePlayer}
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                title="关闭 (Esc)"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {sideTab === 'episodes' && (
            <>
              {seasons.length > 1 && (
                <div className="space-y-2 border-b border-white/10 px-3 py-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-medium text-zinc-400">多季切换</span>
                    {seasons.some((s) => !s.upcoming) && (
                      <button
                        type="button"
                        onClick={() => {
                          setSeasonBatchOpen((open) => {
                            const next = !open;
                            if (next && selectedSeasonIds.size === 0) {
                              setSelectedSeasonIds(new Set(seasons.filter((s) => !s.upcoming).map((s) => s.series_id)));
                            }
                            return next;
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                      >
                        <Download className="h-3 w-3" />
                        {seasonBatchOpen ? '收起批量' : '按季批量下载'}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {seasons.map((s) => {
                      const isCurrent = s.series_id === detail?.series_id;
                      const reserved = reservedIds.has(s.series_id);
                      const checked = selectedSeasonIds.has(s.series_id);
                      return (
                        <button
                          key={s.series_id}
                          type="button"
                          onClick={() => {
                            if (seasonBatchOpen) {
                              if (!s.upcoming) handleToggleBatchSeason(s.series_id);
                              return;
                            }
                            if (s.upcoming) handleToggleReserveSeason(s);
                            else handleSwitchTargetDrama(s);
                          }}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium transition-colors ${
                            seasonBatchOpen
                              ? s.upcoming
                                ? 'cursor-not-allowed border border-dashed border-white/15 bg-white/5 text-zinc-500'
                                : checked
                                ? 'bg-primary text-white ring-1 ring-primary'
                                : 'bg-white/8 text-zinc-300 hover:bg-white/15'
                              : isCurrent
                              ? 'bg-primary text-white'
                              : s.upcoming
                              ? reserved
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'border border-dashed border-white/20 bg-white/5 text-zinc-300 hover:bg-white/10'
                              : 'bg-white/8 text-zinc-200 hover:bg-white/15'
                          }`}
                        >
                          <span>{s.label || s.series_title}</span>
                          {s.upcoming && <span className="text-[9.5px] opacity-80">{reserved ? '已约' : '待上线'}</span>}
                        </button>
                      );
                    })}
                  </div>
                  {seasonBatchOpen && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/5 px-2.5 py-2 text-[10.5px]">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={batchDownloading}
                          onClick={() => setSelectedSeasonIds(new Set(seasons.filter((s) => !s.upcoming).map((s) => s.series_id)))}
                          className="text-zinc-300 hover:text-white disabled:opacity-40"
                        >
                          全选已上线
                        </button>
                        <button
                          type="button"
                          disabled={batchDownloading}
                          onClick={() => setSelectedSeasonIds(new Set())}
                          className="text-zinc-400 hover:text-white disabled:opacity-40"
                        >
                          清空
                        </button>
                      </div>
                      {batchDownloading ? (
                        <button
                          type="button"
                          onClick={() => { batchAbortRef.current = true; }}
                          className="inline-flex items-center gap-1 rounded bg-red-500/80 px-2.5 py-1 font-medium text-white hover:bg-red-500"
                        >
                          <Loader2 className="h-3 w-3 animate-spin" />
                          停止 ({batchProgress.done}/{batchProgress.total})
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={selectedSeasonIds.size === 0}
                          onClick={handleBatchDownloadSeasons}
                          className="rounded bg-primary px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-40"
                        >
                          加入队列（{selectedSeasonIds.size} 季）
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              {detail?.intro && (
                <div className="border-b border-white/10 px-3.5 py-2.5">
                  <p className="line-clamp-2 text-[11.5px] leading-relaxed text-zinc-400">{detail.intro}</p>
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
                <div className="grid grid-cols-5 gap-2 sm:grid-cols-6 md:grid-cols-4">
                  {(detail?.episodes || []).map((ep) => {
                    const active = currentEp?.vid === ep.vid;
                    const locked = ep.web_available === false;
                    return (
                      <button
                        key={ep.vid}
                        ref={(el) => {
                          if (el) epBtnRefs.current.set(ep.vid, el);
                          else epBtnRefs.current.delete(ep.vid);
                        }}
                        onClick={() => loadEpisode(detail.series_id, ep, 0)}
                        title={locked ? `第 ${ep.index} 集需官方端解锁` : `第 ${ep.index} 集`}
                        className={`relative inline-flex h-10 items-center justify-center gap-0.5 rounded-lg text-xs font-medium tabular-nums transition-all md:h-9 ${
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

          {sideTab === 'info' && (
            <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
              <div className="space-y-1.5">
                <h4 className="text-sm font-semibold text-white">{detail?.series_title || drama.series_title}</h4>
                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-zinc-400">
                  {detail?.score && <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-medium text-amber-300">{detail.score} 分</span>}
                  {detail?.status_text && <span className="rounded bg-white/10 px-1.5 py-0.5 text-zinc-200">{detail.status_text}</span>}
                  {(detail?.tags || drama.tags || []).slice(0, 4).map((t) => (
                    <span key={t} className="rounded bg-white/8 px-1.5 py-0.5">{t}</span>
                  ))}
                </div>
                {detail?.intro && (
                  <p className="pt-1 leading-relaxed text-zinc-300">{detail.intro}</p>
                )}
              </div>

              {detail?.actors?.length > 0 && (
                <div className="space-y-1 border-t border-white/10 pt-3">
                  <div className="text-[11px] font-medium text-zinc-400">主演 / 阵容</div>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.actors.map((a) => (
                      <span key={a} className="rounded bg-white/8 px-2 py-0.5 text-[11px] text-zinc-200">{a}</span>
                    ))}
                  </div>
                </div>
              )}

              {(detail?.author || related?.author_works?.length > 0) && (
                <div className="space-y-2 border-t border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => setShowAuthorWorks((v) => !v)}
                    className="flex w-full items-center justify-between text-left text-[11px] font-medium text-zinc-300 hover:text-white"
                  >
                    <span>作者：{detail?.author || '同作者作品'}</span>
                    {related?.author_works?.length > 0 && (
                      <span className="text-primary">{showAuthorWorks ? '收起' : `查看 ${related.author_works.length} 部`}</span>
                    )}
                  </button>
                  {showAuthorWorks && related?.author_works?.length > 0 && (
                    <div className="space-y-1.5">
                      {related.author_works.map((w) => (
                        <button
                          key={w.series_id}
                          type="button"
                          onClick={() => handleSwitchTargetDrama(w)}
                          className="flex w-full items-center gap-2 rounded-lg bg-white/5 p-1.5 text-left hover:bg-white/10"
                        >
                          {w.cover && <img src={w.cover} alt="" referrerPolicy="no-referrer" className="h-10 w-7 rounded object-cover" />}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] text-zinc-100">{w.series_title}</div>
                            <div className="text-[10px] text-zinc-500">{w.episode_count > 0 ? `${w.episode_count} 集` : w.episode_label}</div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(detail?.related_novel_title || related?.adaptations?.length > 1) && (
                <div className="space-y-2 border-t border-white/10 pt-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                    <BookOpen className="h-3.5 w-3.5 text-primary" />
                    <span>{detail?.related_novel_title ? `原著：《${detail.related_novel_title}》` : '同原著 / 同系列改编'}</span>
                  </div>
                  <div className="space-y-1.5">
                    {(related?.adaptations || []).map((a) => (
                      <button
                        key={a.series_id}
                        type="button"
                        onClick={() => handleSwitchTargetDrama(a)}
                        className={`flex w-full items-center gap-2 rounded-lg border p-2 text-left transition-colors ${
                          a.current
                            ? 'border-primary/60 bg-primary/15'
                            : 'border-white/10 bg-white/5 hover:bg-white/10'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[11px] font-medium text-zinc-100">{a.series_title}</span>
                            {a.current && <span className="shrink-0 rounded bg-primary px-1 py-0.2 text-[9px] text-white">当前</span>}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-400">
                            <span className="rounded bg-white/10 px-1 py-0.2">{a.format_label}</span>
                            {a.episode_count > 0 && <span>{a.episode_count} 集</span>}
                            {a.heat && <span className="text-amber-300">{a.heat}</span>}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {related?.recommends?.length > 0 && (
                <div className="space-y-2 border-t border-white/10 pt-3">
                  <div className="text-[11px] font-medium text-zinc-300">相关推荐</div>
                  <div className="grid grid-cols-2 gap-2">
                    {related.recommends.slice(0, 6).map((r) => (
                      <button
                        key={r.series_id}
                        type="button"
                        onClick={() => handleSwitchTargetDrama(r)}
                        className="flex flex-col gap-1 overflow-hidden rounded-lg bg-white/5 p-1 text-left hover:bg-white/10"
                      >
                        {r.cover && <img src={r.cover} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-[3/4] w-full rounded object-cover" />}
                        <span className="line-clamp-1 px-0.5 text-[10.5px] text-zinc-200">{r.series_title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {sideTab === 'comments' && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex-1 overflow-y-auto p-3">
                {loadingComments ? (
                  <div className="flex items-center justify-center py-10 text-xs text-zinc-400">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin text-primary" />
                    正在加载公开评论...
                  </div>
                ) : comments.length === 0 ? (
                  <div className="py-10 text-center text-xs text-zinc-500">
                    暂无公开剧评或本集评论，来发第一条吧
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {comments.map((c) => {
                      const liked = likedCommentIds.has(c.id);
                      return (
                        <div key={c.id} className="rounded-lg border border-white/10 bg-white/[0.04] p-2.5 text-xs">
                          <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                            <span className="truncate font-medium text-zinc-200">{c.author}</span>
                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setReplyTarget({ id: c.id, author: c.author })}
                                className="inline-flex items-center gap-0.5 text-zinc-400 transition-colors hover:text-white"
                                title="回复这条评论"
                              >
                                <Reply className="h-3 w-3" />
                                回复
                              </button>
                              <button
                                type="button"
                                disabled={likingCommentId === c.id}
                                onClick={() => handleToggleLikeComment(c)}
                                className={`inline-flex items-center gap-0.5 tabular-nums transition-colors ${
                                  liked ? 'text-primary' : 'text-zinc-400 hover:text-white'
                                }`}
                                title={liked ? '取消点赞' : '点赞'}
                              >
                                <ThumbsUp className={`h-3 w-3 ${liked ? 'fill-current' : ''}`} />
                                {c.likes}
                              </button>
                            </div>
                          </div>
                          <p className="leading-relaxed text-zinc-300">{c.content}</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <form onSubmit={handlePostComment} className="shrink-0 space-y-2 border-t border-white/10 bg-zinc-950/60 p-3">
                {replyTarget && (
                  <div className="flex items-center justify-between rounded-md bg-primary/15 px-2 py-1 text-[10.5px] text-primary">
                    <span className="truncate">回复 @{replyTarget.author}</span>
                    <button
                      type="button"
                      onClick={() => setReplyTarget(null)}
                      className="ml-2 shrink-0 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    maxLength={1000}
                    placeholder={
                      accountSignedIn
                        ? replyTarget
                          ? `回复 @${replyTarget.author}...`
                          : '写下你的评论...'
                        : '登录后发表评论与回复...'
                    }
                    className="flex-1 rounded-md border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-zinc-500 focus:border-primary/60"
                  />
                  <button
                    type="submit"
                    disabled={sendingComment || (accountSignedIn && !commentDraft.trim())}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-45"
                  >
                    {sendingComment ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3 w-3" />}
                    {accountSignedIn ? '发布' : '登录'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {sideTab === 'danmaku' && (
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 text-xs">
              <form onSubmit={handleSendDanmaku} className="space-y-2 rounded-lg border border-white/10 bg-white/[0.04] p-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-zinc-200">发送本集弹幕</span>
                  <span className="font-mono text-[10px] text-primary">{formatClock(curTime)}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {DANMAKU_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setDanmakuColor(hex)}
                      title={`颜色 ${hex}`}
                      style={{ backgroundColor: hex }}
                      className={`h-4 w-4 rounded-full transition-transform ${
                        danmakuColor === hex ? 'scale-110 ring-2 ring-primary ring-offset-1 ring-offset-zinc-900' : 'opacity-75 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={danmakuDraft}
                    onChange={(e) => setDanmakuDraft(e.target.value)}
                    maxLength={100}
                    placeholder={accountSignedIn ? '输入弹幕（最多 100 字）...' : '登录后可发送弹幕...'}
                    className="flex-1 rounded-md border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-zinc-500 focus:border-primary/60"
                  />
                  <button
                    type="submit"
                    disabled={sendingDanmaku || (accountSignedIn && !danmakuDraft.trim())}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-45"
                  >
                    {sendingDanmaku ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3 w-3" />}
                    {accountSignedIn ? '发送' : '登录发弹幕'}
                  </button>
                </div>
              </form>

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

              <div className="space-y-2 border-t border-white/10 pt-3">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span className="font-medium text-zinc-200">弹幕时间轴（点击跳转）</span>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums">
                      {danmakuLoading
                        ? '加载中...'
                        : filteredDanmaku.length > 0
                        ? `已加载 ${filteredDanmaku.length} 条`
                        : danmakuSource === 'error'
                        ? '加载失败'
                        : '本集暂无弹幕'}
                    </span>
                    <button
                      type="button"
                      disabled={danmakuLoading || !detail?.series_id || !currentEp?.vid}
                      onClick={() => fetchEpisodeDanmaku(detail?.series_id, currentEp?.vid)}
                      className="inline-flex h-5 w-5 items-center justify-center rounded bg-white/10 text-zinc-300 hover:bg-white/20 hover:text-white disabled:opacity-40"
                      title="刷新本集弹幕"
                    >
                      <RefreshCw className={`h-3 w-3 ${danmakuLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>
                {filteredDanmaku.length > 0 && (
                  <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                    {filteredDanmaku.slice(0, 120).map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          if (videoRef.current) {
                            videoRef.current.currentTime = Math.max(0, Number(d.time) || 0);
                            showToast(`已跳转至 ${formatClock(d.time)}`);
                          }
                        }}
                        className="flex w-full items-start gap-2 rounded-md bg-white/[0.04] px-2 py-1.5 text-left text-[11px] hover:bg-white/[0.1]"
                      >
                        <span className="shrink-0 font-mono text-[10px] text-primary">{formatClock(d.time)}</span>
                        <span className="line-clamp-2 text-zinc-300">{d.text}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </aside>
        )}
      </div>

      <DlnaCastModal
        open={castModalOpen}
        onClose={() => setCastModalOpen(false)}
        title={detail?.series_title || drama.series_title}
        episodeIndex={currentEp?.index}
        hasPrev={Boolean(detail?.episodes?.length && currentEp && detail.episodes.findIndex((e) => e.vid === currentEp.vid) > 0)}
        hasNext={Boolean(detail?.episodes?.length && currentEp && detail.episodes.findIndex((e) => e.vid === currentEp.vid) < detail.episodes.length - 1)}
        canCast={Boolean(playUrl)}
        castSession={castSession}
        castBusy={castBusy}
        onSelectDevice={(dev) => handleCastToDevice(dev)}
        onControl={handleCastControl}
        onPrevEp={handlePlayPrevEp}
        onNextEp={handlePlayNextEp}
        onStopCast={handleStopCast}
      />
    </div>
  );
}
