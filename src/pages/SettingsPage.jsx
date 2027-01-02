import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  Download,
  FolderCog,
  Loader2,
  Save,
  Palette,
  LayoutList,
  Trash2,
  Moon,
  Sun,
  BookOpen,
  Monitor,
  ArrowUpCircle,
  RefreshCw,
  RotateCcw,
  Wrench,
  Upload,
  Sparkles,
  SlidersHorizontal,
  Eye,
  Wand2,
  Zap,
  Contrast,
  Check,
  HardDrive,
  Fingerprint,
} from 'lucide-react';
import {
  APP_VERSION,
  applyHotUpdate,
  checkForUpdates,
  clearTranscodeCache,
  downloadFfmpeg,
  getAppSettings,
  getCacheStats,
  getFfmpegStatus,
  getHevcInstallState,
  getHevcStatus,
  getHotUpdateState,
  installHevcExtension,
  openExternalUrl,
  rotateDeviceFingerprint,
  saveAppSettings,
  setCustomFfmpegPath,
  startHotUpdate,
} from '../lib/api';
import { clearCoverCache } from '../lib/coverCache';
import { installAndroidApk, isNativePlayerAvailable } from '../lib/nativePlayer';
import {
  clearSearchHistory,
  clearWatchHistory,
  exportWatchBackup,
  getPrefs,
  importWatchBackup,
  savePrefs,
} from '../lib/storage';
import Select from '../components/Select.jsx';
import { ENHANCE_MODE_OPTIONS, VIDEO_QUALITY_OPTIONS } from '../components/VideoEnhance.jsx';

const SOURCE_LABEL = {
  custom: '已指定本地路径',
  managed: '已按需下载',
  system: '系统环境可用',
  none: '未检测到可用 FFmpeg',
};

const THEME_OPTIONS = [
  { id: 'system', label: '跟随系统', desc: '默认匹配操作系统', icon: Monitor },
  { id: 'dark', label: '沉浸深色', desc: '低亮度沉浸观影', icon: Moon },
  { id: 'light', label: '极简浅色', desc: '清爽明亮日间配色', icon: Sun },
  { id: 'ink', label: '护眼墨水', desc: '暖纸色调柔和护眼', icon: BookOpen },
];

const SIDEBAR_MODULES = [
  { id: 'browse', label: '发现热播' },
  { id: 'recommend', label: '热播推荐' },
  { id: 'immersive', label: '沉浸刷剧' },
  { id: 'search', label: '搜索短剧' },
  { id: 'downloads', label: '下载管理' },
  { id: 'history', label: '观看记录' },
  { id: 'favorites', label: '我的收藏' },
  { id: 'diagnostics', label: '播放诊断' },
];

const QUALITY_OPTIONS = [
  { value: 'auto', label: '自动最高画质' },
  { value: '1080p', label: '1080p 超清' },
  { value: '720p', label: '720p 高清' },
  { value: '540p', label: '540p 标清' },
  { value: '360p', label: '360p 流畅' },
];

const ENHANCE_ICON_MAP = {
  off: Eye,
  cas: Sparkles,
  anime4k: Wand2,
  'css-sharp': Zap,
  'css-vivid': Contrast,
};

function ToggleSwitch({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onChange(!checked);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
        checked ? 'bg-primary' : 'bg-muted-foreground/25'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 MB';
  return `${(v / 1048576).toFixed(1)} MB`;
}

export default function SettingsPage({ prefs: propPrefs, onUpdatePrefs, initialUpdateInfo, onUpdateInfo }) {
  const [localPrefs, setLocalPrefs] = useState(() => propPrefs || getPrefs());
  const prefs = propPrefs || localPrefs;

  const [status, setStatus] = useState(null);
  const [cacheStats, setCacheStats] = useState({ files: 0, bytes: 0 });
  const [customPath, setCustomPath] = useState('');
  const [downloadDir, setDownloadDir] = useState('');
  const [autoTranscodeHevc, setAutoTranscodeHevc] = useState(false);
  const [downloadQuality, setDownloadQuality] = useState('auto');
  const [allowLowerQuality, setAllowLowerQuality] = useState(true);
  const [bypassProxyDirect, setBypassProxyDirect] = useState(true);
  const [downloadThreads, setDownloadThreads] = useState(4);
  const [generateNfo, setGenerateNfo] = useState(false);
  const [hevcStatus, setHevcStatus] = useState(null);
  const [hevcInstalling, setHevcInstalling] = useState(false);
  const [resettingDevice, setResettingDevice] = useState(false);
  const [hevcState, setHevcState] = useState({ progress: 0, status: '', error: '' });
  const backupInputRef = React.useRef(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // 热更新状态
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState(initialUpdateInfo || null);
  const [hotState, setHotState] = useState({ status: 'idle', percent: 0, received_bytes: 0, total_bytes: 0, message: '', error: '' });

  const updatePref = (patch) => {
    if (onUpdatePrefs) {
      onUpdatePrefs(patch);
    } else {
      setLocalPrefs(savePrefs(patch));
    }
  };

  const refresh = useCallback(async () => {
    try {
      const [st, cfg, cache, uState, sysHevc] = await Promise.all([
        getFfmpegStatus(),
        getAppSettings(),
        getCacheStats().catch(() => ({ files: 0, bytes: 0 })),
        getHotUpdateState().catch(() => ({ status: 'idle', percent: 0 })),
        getHevcStatus().catch(() => null),
      ]);
      setStatus(st);
      setCustomPath(st.customPath || '');
      setDownloadDir(cfg.downloadDir || '');
      setAutoTranscodeHevc(Boolean(cfg.autoTranscodeHevc));
      setDownloadQuality(cfg.downloadQuality || 'auto');
      setAllowLowerQuality(cfg.allowLowerQuality !== false);
      setBypassProxyDirect(cfg.bypassProxyDirect !== false);
      setDownloadThreads(Math.min(8, Math.max(1, Number(cfg.downloadThreads) || 4)));
      setGenerateNfo(Boolean(cfg.generateNfo));
      setCacheStats(cache || { files: 0, bytes: 0 });
      if (uState?.status) setHotState(uState);
      if (sysHevc) setHevcStatus(sysHevc);
    } catch (err) {
      setError(String(err?.message || err));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!status?.downloadState?.downloading) return;
    const t = setInterval(refresh, 1000);
    return () => clearInterval(t);
  }, [status?.downloadState?.downloading, refresh]);

  useEffect(() => {
    if (hotState?.status !== 'downloading') return undefined;
    const t = setInterval(async () => {
      try {
        const next = await getHotUpdateState();
        setHotState(next);
      } catch {}
    }, 600);
    return () => clearInterval(t);
  }, [hotState?.status]);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setError('');
    setNotice('');
    try {
      const res = await checkForUpdates();
      setUpdateInfo(res);
      if (onUpdateInfo) onUpdateInfo(res);
      if (res.has_update) {
        setNotice(`发现新版本 v${res.latest_version}`);
      } else if (res.hit_source) {
        setNotice(`当前已是最新版本 v${res.current_version}`);
      } else {
        setError('检查更新失败，请稍后重试');
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleStartHotUpdate = async () => {
    setError('');
    setNotice('');
    try {
      const st = await startHotUpdate();
      setHotState(st);
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const handleApplyUpdate = async () => {
    setError('');
    setNotice('');
    if (isNativePlayerAvailable() && hotState?.staged_path) {
      const res = installAndroidApk(hotState.staged_path);
      if (res === 'permission_required') {
        setNotice('请在系统设置中允许安装未知应用，授权后返回再点「立即安装」');
      } else if (res === 'ok') {
        setNotice('已调起系统安装界面，请按提示完成更新');
      } else {
        setError(String(res || '无法调起系统安装器').replace(/^error:/, ''));
      }
      return;
    }
    try {
      await applyHotUpdate();
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const handleSaveFfmpeg = async () => {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const next = await setCustomFfmpegPath(customPath);
      setStatus(next);
      setNotice(next.available ? `已生效：${next.path} (${next.version})` : '已清空自定义路径');
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setSaving(false);
    }
  };

  const handleDownloadFfmpeg = async () => {
    setError('');
    setNotice('');
    try {
      await downloadFfmpeg();
      refresh();
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const handleSaveSettings = async () => {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await saveAppSettings({
        downloadDir,
        autoTranscodeHevc,
        downloadQuality,
        allowLowerQuality,
        bypassProxyDirect,
        downloadThreads: Math.min(8, Math.max(1, Number(downloadThreads) || 4)),
        generateNfo: Boolean(generateNfo),
      });
      setNotice('设置已保存');
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setSaving(false);
    }
  };

  const handleClearTranscode = async () => {
    try {
      const cleared = await clearTranscodeCache();
      setCacheStats({ files: 0, bytes: 0 });
      setNotice(`已清理转码缓存（${cleared?.files || 0} 个文件，释放 ${formatBytes(cleared?.bytes)}）`);
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const handleInstallHevc = async (replace = false) => {
    if (hevcInstalling) return;
    setHevcInstalling(true);
    setError('');
    setNotice('');
    setHevcState({ progress: 5, status: replace ? '正在清理旧扩展...' : '正在请求微软免费 HEVC 扩展...', error: '' });
    try {
      await installHevcExtension(replace);
      const timer = setInterval(async () => {
        try {
          const next = await getHevcInstallState();
          setHevcState({ progress: next.progress || 0, status: next.status || '', error: next.error || '' });
          if (!next.installing) {
            clearInterval(timer);
            setHevcInstalling(false);
            if (next.done) {
              setNotice('微软免费 HEVC 视频扩展已安装');
              refresh();
            } else if (next.error) {
              setError(next.error);
            }
          }
        } catch (err) {
          clearInterval(timer);
          setHevcInstalling(false);
          setError(String(err?.message || err));
        }
      }, 900);
    } catch (err) {
      setHevcInstalling(false);
      setError(String(err?.message || err));
    }
  };

  const handleExportBackup = () => {
    try {
      const json = exportWatchBackup();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hongguo-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice('已导出追剧、观看进度与预约备份 JSON');
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const handleImportBackup = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setNotice('');
    try {
      const text = await file.text();
      const res = importWatchBackup(text);
      setNotice(`导入完成：收藏 +${res.favAdded} · 进度新增 ${res.added} / 更新 ${res.updated} · 跳过 ${res.skipped}`);
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const dl = status?.downloadState || {};

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">偏好设置</h2>
        <p className="text-xs text-muted-foreground">版本更新、外观主题、下载画质策略与本地缓存管理</p>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-500">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span className="break-all">{notice}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 版本与热更新 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <ArrowUpCircle className="h-4 w-4 text-primary" />
              版本与热更新
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              当前版本：v{updateInfo?.current_version || APP_VERSION}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              自动检测新版本并提示更新。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCheckUpdate}
              disabled={checkingUpdate || hotState?.status === 'downloading'}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-background px-3 text-xs font-medium hover:bg-accent disabled:opacity-50"
            >
              {checkingUpdate ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              {checkingUpdate ? '检查中...' : '检查更新'}
            </button>
            {updateInfo?.has_update && updateInfo.can_hot_update && hotState?.status !== 'ready' && (
              <button
                type="button"
                onClick={handleStartHotUpdate}
                disabled={hotState?.status === 'downloading'}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {hotState?.status === 'downloading' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                {hotState?.status === 'downloading' ? '下载更新中...' : `下载 v${updateInfo.latest_version}`}
              </button>
            )}
            {hotState?.status === 'ready' && (
              <button
                type="button"
                onClick={handleApplyUpdate}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-xs font-medium text-white hover:opacity-90"
              >
                <FolderCog className="h-3.5 w-3.5" />
                {isNativePlayerAvailable() ? '立即安装' : '立即替换并重启'}
              </button>
            )}
          </div>
        </div>

        {(hotState?.status === 'downloading' || hotState?.status === 'ready' || hotState?.error) && (
          <div className="space-y-1.5 rounded-md bg-muted/40 p-3 text-xs">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${hotState.percent || 0}%` }} />
            </div>
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span className={hotState.error ? 'text-red-400' : ''}>
                {hotState.error || hotState.message}
              </span>
              {hotState.total_bytes > 0 && (
                <span className="tabular-nums">
                  {formatBytes(hotState.received_bytes)} / {formatBytes(hotState.total_bytes)}
                </span>
              )}
            </div>
          </div>
        )}

        {updateInfo?.has_update && updateInfo.release_notes && (
          <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs">
            <div className="font-medium text-primary">新版本 v{updateInfo.latest_version} 更新说明</div>
            <p className="mt-1 whitespace-pre-wrap leading-relaxed text-muted-foreground">{updateInfo.release_notes}</p>
            {updateInfo.release_url && (
              <button
                type="button"
                onClick={() => openExternalUrl(updateInfo.release_url).catch(() => {})}
                className="mt-2 inline-block text-primary underline underline-offset-2"
              >
                {updateInfo.can_hot_update ? '手动下载' : '打开发布页面手动下载'}
              </button>
            )}
          </div>
        )}
      </section>

      {/* 主题配色预设 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Palette className="h-4 w-4 text-primary" />
          主题配色预设
        </h3>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {THEME_OPTIONS.map(({ id, label, desc, icon: Icon }) => {
            const active = prefs.theme === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => updatePref({ theme: id })}
                className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors ${
                  active
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'bg-background/60 hover:bg-accent'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="text-xs font-medium text-foreground">{label}</span>
                <span className="text-[10px] text-muted-foreground">{desc}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 侧边栏模块自定义显隐 */}
      <section className="space-y-3 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <LayoutList className="h-4 w-4 text-primary" />
          侧边栏模块显隐
        </h3>
        <div className="flex flex-wrap gap-2">
          {SIDEBAR_MODULES.map((m) => {
            const visible = prefs.sidebarVisible?.[m.id] !== false;
            return (
              <label
                key={m.id}
                className="flex cursor-pointer items-center gap-2 rounded-md border bg-background/60 px-3 py-1.5 text-xs hover:bg-accent"
              >
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) =>
                    updatePref({
                      sidebarVisible: {
                        ...prefs.sidebarVisible,
                        [m.id]: e.target.checked,
                      },
                    })
                  }
                  className="accent-primary"
                />
                {m.label}
              </label>
            );
          })}
        </div>
      </section>

      {/* 画质与渲染增强 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="h-4 w-4 text-primary" />
            画质与渲染增强
          </h3>
          <span className="rounded-full border border-border/70 bg-background/60 px-2.5 py-0.5 text-[10.5px] text-muted-foreground">
            全平台实时生效
          </span>
        </div>

        {/* 默认清晰度分段选择 + 锐化强度细轨滑块 */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/70 bg-background/45 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">默认播放清晰度</span>
              <span className="text-[10.5px] text-muted-foreground">无目标档位自动降级</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {VIDEO_QUALITY_OPTIONS.map((opt) => {
                const active = (prefs.videoQuality || 'auto') === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      updatePref({ videoQuality: opt.value });
                      setNotice(`默认播放清晰度已设为：${opt.label}`);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-all ${
                      active
                        ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/25'
                        : 'border border-border/70 bg-card/70 text-muted-foreground hover:bg-secondary hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/70 bg-background/45 p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-foreground">锐化增强强度</span>
              <span className="rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
                {Math.round((Number(prefs.videoEnhanceStrength) || 0.6) * 100)}%
              </span>
            </div>
            <div className="space-y-1.5">
              <div
                role="slider"
                aria-label="锐化增强强度"
                aria-valuemin={20}
                aria-valuemax={100}
                aria-valuenow={Math.round((Number(prefs.videoEnhanceStrength) || 0.6) * 100)}
                tabIndex={0}
                onPointerDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                  const val = Math.round((0.2 + ratio * 0.8) * 20) / 20;
                  updatePref({ videoEnhanceStrength: Number(val.toFixed(2)) });
                }}
                onPointerMove={(e) => {
                  if (e.buttons !== 1) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                  const val = Math.round((0.2 + ratio * 0.8) * 20) / 20;
                  updatePref({ videoEnhanceStrength: Number(val.toFixed(2)) });
                }}
                className="group relative flex h-5 cursor-pointer touch-none items-center rounded-full"
              >
                <div className="relative h-1.5 w-full rounded-full bg-secondary">
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-primary"
                    style={{
                      width: `${Math.round((((Number(prefs.videoEnhanceStrength) || 0.6) - 0.2) / 0.8) * 100)}%`,
                    }}
                  >
                    <span className="absolute right-0 top-1/2 h-3 w-3 -translate-y-1/2 translate-x-1/2 rounded-full border-2 border-primary bg-background shadow-sm transition-transform group-hover:scale-110" />
                  </div>
                </div>
              </div>
              <div className="flex justify-between text-[10px] text-muted-foreground">
                <span>柔和 20%</span>
                <span>推荐 50%–75%</span>
                <span>强效 100%</span>
              </div>
            </div>
          </div>
        </div>

        {/* 渲染增强模式卡片 */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {ENHANCE_MODE_OPTIONS.map((opt) => {
            const active = (prefs.videoEnhanceMode || 'off') === opt.value;
            const Icon = ENHANCE_ICON_MAP[opt.value] || Sparkles;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  updatePref({ videoEnhanceMode: opt.value });
                  setNotice(`画面渲染增强已切换为：${opt.fullLabel}`);
                }}
                className={`relative flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-all ${
                  active
                    ? 'border-primary/60 bg-primary/10 shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.25)]'
                    : 'border-border/70 bg-background/45 hover:bg-secondary/60'
                }`}
              >
                <div className="flex w-full items-center justify-between">
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-lg ${
                      active ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  {active && <Check className="h-3.5 w-3.5 text-primary" />}
                </div>
                <span className="mt-0.5 text-xs font-semibold text-foreground">{opt.label}</span>
                <span className="line-clamp-2 text-[10.5px] leading-snug text-muted-foreground">{opt.desc}</span>
              </button>
            );
          })}
        </div>

        {/* 沉浸刷剧同步开关 */}
        <div
          onClick={() => updatePref({ immersiveEnhanceEnabled: !prefs.immersiveEnhanceEnabled })}
          className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border/70 bg-background/45 px-4 py-3 transition-colors hover:bg-secondary/40"
        >
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">沉浸刷剧同步启用画质增强</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              默认仅在影院播放器启用以节省电量；开启后沉浸刷剧将自动同步上方预设。
            </p>
          </div>
          <ToggleSwitch
            checked={Boolean(prefs.immersiveEnhanceEnabled)}
            onChange={(val) => updatePref({ immersiveEnhanceEnabled: val })}
            label="沉浸刷剧同步启用画质增强"
          />
        </div>

        {/* 暂停时隐藏居中播放图标 */}
        <div
          onClick={() => updatePref({ hidePauseCenterIcon: !prefs.hidePauseCenterIcon })}
          className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border/70 bg-background/45 px-4 py-3 transition-colors hover:bg-secondary/40"
        >
          <div className="min-w-0">
            <div className="text-xs font-medium text-foreground">暂停时隐藏居中播放图标</div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              开启后在沉浸刷剧与迷你画中画暂停时不常驻显示居中大播放按钮，方便干净截屏。
            </p>
          </div>
          <ToggleSwitch
            checked={Boolean(prefs.hidePauseCenterIcon)}
            onChange={(val) => updatePref({ hidePauseCenterIcon: val })}
            label="暂停时隐藏居中播放图标"
          />
        </div>
      </section>

      {/* 下载与播放兼容性 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <SlidersHorizontal className="h-4 w-4 text-primary" />
            下载画质与兼容播放
          </h3>
          <button
            onClick={handleSaveSettings}
            disabled={saving}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            保存设置
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-background/45 p-3.5">
            <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <HardDrive className="h-3.5 w-3.5 text-muted-foreground" />
              默认下载目录
            </label>
            <input
              type="text"
              value={downloadDir}
              onChange={(e) => setDownloadDir(e.target.value)}
              className="h-9 w-full rounded-lg border border-border/80 bg-card/80 px-3 text-xs outline-none transition-colors focus:border-primary/60"
            />
          </div>
          <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-background/45 p-3.5">
            <label className="text-xs font-medium text-foreground">默认下载清晰度</label>
            <Select
              value={downloadQuality}
              onChange={(v) => setDownloadQuality(v)}
              fullWidth
              className="h-9 rounded-lg px-3"
              options={QUALITY_OPTIONS}
            />
          </div>
          <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-background/45 p-3.5">
            <label className="text-xs font-medium text-foreground">单文件分块下载线程数</label>
            <Select
              value={String(downloadThreads)}
              onChange={(v) => setDownloadThreads(Number(v) || 4)}
              fullWidth
              className="h-9 rounded-lg px-3"
              options={[
                { value: '1', label: '1 线程（单流顺序）' },
                { value: '2', label: '2 线程' },
                { value: '4', label: '4 线程（推荐）' },
                { value: '6', label: '6 线程' },
                { value: '8', label: '8 线程（高速）' },
              ]}
            />
          </div>
        </div>

        <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-background/45">
          <div
            onClick={() => setAllowLowerQuality((v) => !v)}
            className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-secondary/35"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">允许自动降级下载低画质</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                关闭后严格按所选清晰度下载，未获取到目标画质时直接报错，不会落盘低画质文件。
              </p>
            </div>
            <ToggleSwitch
              checked={allowLowerQuality}
              onChange={setAllowLowerQuality}
              label="允许自动降级下载低画质"
            />
          </div>
          <div
            onClick={() => setGenerateNfo((v) => !v)}
            className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-secondary/35"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">下载/合并时生成 NFO 与封面</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                在剧集目录自动写入 tvshow.nfo / movie.nfo 与 poster.jpg，方便 Emby / Jellyfin / Kodi 刮削识别。
              </p>
            </div>
            <ToggleSwitch
              checked={generateNfo}
              onChange={setGenerateNfo}
              label="下载/合并时生成 NFO 与封面"
            />
          </div>
          <div
            onClick={() => setBypassProxyDirect((v) => !v)}
            className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-secondary/35"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">绕过系统代理直连片源（推荐开启）</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                直接连接国内片源服务，避免系统代理导致加载超时、地区限制或风控拦截；保存后立即生效。
              </p>
            </div>
            <ToggleSwitch
              checked={bypassProxyDirect}
              onChange={setBypassProxyDirect}
              label="绕过系统代理直连片源"
            />
          </div>
          <div
            onClick={() => setAutoTranscodeHevc((v) => !v)}
            className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-secondary/35"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">高清兼容编码自动转码</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                开启后，遇到仅高清兼容编码片源时自动转码为通用格式缓存播放（首次转码需等待数秒）。
              </p>
            </div>
            <ToggleSwitch
              checked={autoTranscodeHevc}
              onChange={setAutoTranscodeHevc}
              label="高清兼容编码自动转码"
            />
          </div>
        </div>
      </section>

      {/* Windows 免费 HEVC 扩展管理 */}
      {hevcStatus?.supported_os && (
        <section className="space-y-3 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold">
                <Wrench className="h-4 w-4 text-emerald-500" />
                系统高清解码扩展（HEVC / H.265）
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">{hevcStatus.status_label}</p>
              {hevcStatus.gpu_info && (
                <p className="mt-0.5 text-[11px] text-muted-foreground">显卡：{hevcStatus.gpu_info}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!hevcStatus.free_installed && (
                <button
                  type="button"
                  onClick={() => handleInstallHevc(Boolean(hevcStatus.paid_installed))}
                  disabled={hevcInstalling}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {hevcInstalling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wrench className="h-3.5 w-3.5" />}
                  {hevcInstalling ? '安装中...' : hevcStatus.paid_installed ? '一键修复免费版' : '一键安装免费版'}
                </button>
              )}
              <button
                type="button"
                onClick={() => openExternalUrl(hevcStatus.store_url).catch(() => {})}
                className="inline-flex h-8 items-center rounded-md border bg-background px-3 text-xs hover:bg-accent"
              >
                微软商店页面
              </button>
            </div>
          </div>
          {(hevcInstalling || hevcState.error || hevcState.status) && (
            <div className="space-y-1.5 rounded-md bg-muted/40 p-3 text-xs">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-emerald-500 transition-all" style={{ width: `${hevcState.progress || 0}%` }} />
              </div>
              <p className={hevcState.error ? 'text-red-400' : 'text-muted-foreground'}>{hevcState.error || hevcState.status}</p>
            </div>
          )}
        </section>
      )}

      {/* 视频组件管理卡片 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <FolderCog className="h-4 w-4 text-primary" />
              转码与合并组件（整剧无损合并 / 兼容转码）
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              当前状态：
              <span className={status?.available ? 'ml-1 font-medium text-emerald-500' : 'ml-1 font-medium text-amber-500'}>
                {SOURCE_LABEL[status?.source || 'none']}
              </span>
              {status?.version ? ` · v${status.version}` : ''}
            </p>
            {status?.path && (
              <p className="mt-1 break-all text-[11px] text-muted-foreground">位置：{status.path}</p>
            )}
          </div>
          <button
            onClick={handleDownloadFfmpeg}
            disabled={dl.downloading}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {dl.downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {dl.downloading ? '正在下载...' : '按需下载组件'}
          </button>
        </div>

        {(dl.downloading || dl.error || dl.status) && (
          <div className="space-y-1.5 rounded-md bg-muted/40 p-3 text-xs">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${dl.progress || 0}%` }} />
            </div>
            <p className={dl.error ? 'text-red-400' : 'text-muted-foreground'}>
              {dl.error || dl.status}
            </p>
          </div>
        )}

        <div className="space-y-2 border-t pt-4">
          <label className="text-xs font-medium">指定本地已有组件路径（可选，留空则自动探测）</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="例如：D:\Tools\ffmpeg\bin\ffmpeg.exe"
              className="flex-1 rounded-md border bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-primary/40"
            />
            <button
              onClick={handleSaveFfmpeg}
              disabled={saving}
              className="rounded-md border bg-secondary px-4 py-2 text-xs font-medium hover:bg-accent disabled:opacity-50"
            >
              校验并保存
            </button>
          </div>
        </div>
      </section>

      {/* 缓存与本地记录清理 */}
      <section className="space-y-3 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <input ref={backupInputRef} type="file" accept=".json,application/json" onChange={handleImportBackup} className="hidden" />
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Trash2 className="h-4 w-4 text-primary" />
          数据备份与缓存清理
        </h3>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleExportBackup}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent"
          >
            <Download className="h-3.5 w-3.5 text-primary" />
            导出追剧与进度备份
          </button>
          <button
            type="button"
            onClick={() => backupInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent"
          >
            <Upload className="h-3.5 w-3.5 text-primary" />
            导入备份（最靠前进度优先）
          </button>
          <button
            type="button"
            onClick={handleClearTranscode}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent"
          >
            清理媒体缓存（{cacheStats.files} 个 / {formatBytes(cacheStats.bytes)}）
          </button>
          <button
            type="button"
            onClick={() => {
              clearWatchHistory();
              setNotice('已清空观看记录');
            }}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent"
          >
            清空观看记录
          </button>
          <button
            type="button"
            onClick={() => {
              clearSearchHistory();
              setNotice('已清空搜索历史');
            }}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent"
          >
            清空搜索历史
          </button>
          <button
            type="button"
            disabled={resettingDevice}
            onClick={async () => {
              setResettingDevice(true);
              setError('');
              try {
                const info = await rotateDeviceFingerprint();
                clearCoverCache();
                setNotice(`已重置匿名设备身份${info?.device_model ? `（当前机型：${info.device_model}）` : ''}，遇风控或加载异常时生效`);
              } catch (err) {
                setError(String(err?.message || err));
              } finally {
                setResettingDevice(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent disabled:opacity-50"
          >
            {resettingDevice ? <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> : <Fingerprint className="h-3.5 w-3.5 text-primary" />}
            重置匿名设备身份
          </button>
        </div>
      </section>
    </div>
  );
}
