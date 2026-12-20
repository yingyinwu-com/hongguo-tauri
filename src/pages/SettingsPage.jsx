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
} from 'lucide-react';
import {
  clearTranscodeCache,
  downloadFfmpeg,
  getAppSettings,
  getCacheStats,
  getFfmpegStatus,
  saveAppSettings,
  setCustomFfmpegPath,
} from '../lib/api';
import { clearSearchHistory, clearWatchHistory, getPrefs, savePrefs } from '../lib/storage';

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
  { id: 'search', label: '搜索短剧' },
  { id: 'downloads', label: '下载管理' },
  { id: 'history', label: '观看记录' },
  { id: 'favorites', label: '我的收藏' },
];

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 MB';
  return `${(v / 1048576).toFixed(1)} MB`;
}

export default function SettingsPage({ prefs: propPrefs, onUpdatePrefs }) {
  const [localPrefs, setLocalPrefs] = useState(() => propPrefs || getPrefs());
  const prefs = propPrefs || localPrefs;

  const [status, setStatus] = useState(null);
  const [cacheStats, setCacheStats] = useState({ files: 0, bytes: 0 });
  const [customPath, setCustomPath] = useState('');
  const [downloadDir, setDownloadDir] = useState('');
  const [autoTranscodeHevc, setAutoTranscodeHevc] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const updatePref = (patch) => {
    if (onUpdatePrefs) {
      onUpdatePrefs(patch);
    } else {
      setLocalPrefs(savePrefs(patch));
    }
  };

  const refresh = useCallback(async () => {
    try {
      const [st, cfg, cache] = await Promise.all([
        getFfmpegStatus(),
        getAppSettings(),
        getCacheStats().catch(() => ({ files: 0, bytes: 0 })),
      ]);
      setStatus(st);
      setCustomPath(st.customPath || '');
      setDownloadDir(cfg.downloadDir || '');
      setAutoTranscodeHevc(Boolean(cfg.autoTranscodeHevc));
      setCacheStats(cache || { files: 0, bytes: 0 });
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
      await saveAppSettings({ downloadDir, autoTranscodeHevc });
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

  const dl = status?.downloadState || {};

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">设置</h2>
        <p className="text-xs text-muted-foreground">外观主题、侧边栏定制、组件管理与本地缓存清理</p>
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

      {/* FFmpeg 管理卡片 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <FolderCog className="h-4 w-4 text-primary" />
              FFmpeg 组件（合并整剧 / HEVC 转码 H.264）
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
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {dl.downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {dl.downloading ? '正在下载...' : '按需下载 FFmpeg'}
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
          <label className="text-xs font-medium">指定本地已有 FFmpeg 路径（可选，留空则自动探测）</label>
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

      {/* 下载与播放兼容性 */}
      <section className="space-y-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <h3 className="text-sm font-semibold">下载与兼容播放</h3>
        <div className="space-y-2">
          <label className="text-xs font-medium">默认下载目录</label>
          <input
            type="text"
            value={downloadDir}
            onChange={(e) => setDownloadDir(e.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
        <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 hover:bg-accent/30">
          <input
            type="checkbox"
            checked={autoTranscodeHevc}
            onChange={(e) => setAutoTranscodeHevc(e.target.checked)}
            className="mt-0.5 accent-primary"
          />
          <div>
            <p className="text-xs font-medium">HEVC (H.265) 自动兼容转码 H.264</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              开启后，遇到 HEVC 全集片源时自动调用 FFmpeg 转码为通用 H.264 缓存播放（首次转码需等待数秒）。
            </p>
          </div>
        </label>
        <div className="flex justify-end">
          <button
            onClick={handleSaveSettings}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            保存设置
          </button>
        </div>
      </section>

      {/* 缓存与本地记录清理 */}
      <section className="space-y-3 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Trash2 className="h-4 w-4 text-primary" />
          缓存与数据清理
        </h3>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleClearTranscode}
            className="inline-flex items-center gap-1.5 rounded-md border bg-background px-3 py-2 text-xs hover:bg-accent"
          >
            清理转码缓存（{cacheStats.files} 个 / {formatBytes(cacheStats.bytes)}）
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
