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
  saveAppSettings,
  setCustomFfmpegPath,
  startHotUpdate,
} from '../lib/api';
import {
  clearSearchHistory,
  clearWatchHistory,
  exportWatchBackup,
  getPrefs,
  importWatchBackup,
  savePrefs,
} from '../lib/storage';
import Select from '../components/Select.jsx';

const SOURCE_LABEL = {
  custom: '已指定本地路径',
  managed: '已按需下载',
  system: '系统环境可用',
  none: '未检测到可用 FFmpeg',
};

const THEME_OPTIONS = [
  { id: 'dark', label: '默认深色', desc: '低亮度沉浸观影', icon: Moon },
  { id: 'light', label: '极简浅色', desc: '清爽明亮日间配色', icon: Sun },
  { id: 'ink', label: '护眼墨水', desc: '暖纸色调柔和护眼', icon: BookOpen },
  { id: 'system', label: '跟随系统', desc: '自动匹配操作系统', icon: Monitor },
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
  const [hevcStatus, setHevcStatus] = useState(null);
  const [hevcInstalling, setHevcInstalling] = useState(false);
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
                打开更新包目录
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
            {!updateInfo.can_hot_update && updateInfo.release_url && (
              <button
                type="button"
                onClick={() => openExternalUrl(updateInfo.release_url).catch(() => {})}
                className="mt-2 inline-block text-primary underline underline-offset-2"
              >
                打开发布页面手动下载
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

      {/* 下载与播放兼容性 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <h3 className="text-sm font-semibold">下载画质与兼容播放</h3>
        <div className="space-y-2">
          <label className="text-xs font-medium">默认下载目录</label>
          <input
            type="text"
            value={downloadDir}
            onChange={(e) => setDownloadDir(e.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
        <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2">
          <div className="flex flex-col justify-center gap-2 rounded-lg border border-border/70 bg-background/40 p-3.5">
            <label className="text-xs font-medium">默认下载清晰度</label>
            <Select
              value={downloadQuality}
              onChange={(v) => setDownloadQuality(v)}
              fullWidth
              className="h-9 px-3 bg-background"
              options={QUALITY_OPTIONS}
            />
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-background/40 p-3.5 transition-colors hover:bg-accent/30">
            <input
              type="checkbox"
              checked={allowLowerQuality}
              onChange={(e) => setAllowLowerQuality(e.target.checked)}
              className="mt-0.5 accent-primary"
            />
            <div>
              <p className="text-xs font-medium">允许自动降级下载低画质</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                关闭后会严格按所选清晰度下载，未获取到目标画质时直接报错，不会自动落盘低画质文件。
              </p>
            </div>
          </label>
        </div>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/70 bg-background/40 p-3.5 transition-colors hover:bg-accent/30">
          <input
            type="checkbox"
            checked={bypassProxyDirect}
            onChange={(e) => setBypassProxyDirect(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <div>
            <p className="text-xs font-medium">绕过系统代理直连片源（推荐开启）</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              直接连接国内片源服务，避免系统代理导致加载超时、地区限制或风控拦截；保存后立即生效。
            </p>
          </div>
        </label>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/70 bg-background/40 p-3.5 transition-colors hover:bg-accent/30">
          <input
            type="checkbox"
            checked={autoTranscodeHevc}
            onChange={(e) => setAutoTranscodeHevc(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <div>
            <p className="text-xs font-medium">高清兼容编码自动转码</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              开启后，遇到仅高清兼容编码片源时自动转码为通用格式缓存播放（首次转码需等待数秒）。
            </p>
          </div>
        </label>
        <div className="flex justify-end">
          <button
            onClick={handleSaveSettings}
            disabled={saving}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            保存设置
          </button>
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
        </div>
      </section>
    </div>
  );
}
