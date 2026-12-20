import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Trash2, Merge, RefreshCw, CheckCircle2, AlertCircle, Loader2, Download, RotateCw } from 'lucide-react';
import { addDownloads, getAppSettings, listDownloads, mergeSeries, removeDownload, saveAppSettings } from '../lib/api';

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 MB';
  return `${(v / 1048576).toFixed(1)} MB`;
}

export default function DownloadsPage() {
  const [tasks, setTasks] = useState([]);
  const [mergingId, setMergingId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [quality, setQuality] = useState('auto');
  const [allowLower, setAllowLower] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await listDownloads();
      setTasks(res.tasks || []);
    } catch {}
  }, []);

  useEffect(() => {
    getAppSettings()
      .then((cfg) => {
        setQuality(cfg?.downloadQuality || 'auto');
        setAllowLower(cfg?.allowLowerQuality !== false);
      })
      .catch(() => {});
  }, []);

  const updatePolicy = async (nextQuality, nextAllow) => {
    setQuality(nextQuality);
    setAllowLower(nextAllow);
    try {
      await saveAppSettings({ downloadQuality: nextQuality, allowLowerQuality: nextAllow });
    } catch {}
  };

  const handleRetryTask = async (task) => {
    await removeDownload(task.id);
    await addDownloads([
      {
        series_id: task.series_id,
        series_title: task.series_title,
        episode_index: task.episode_index,
        vid: task.vid,
      },
    ]);
    refresh();
  };

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 1500);
    return () => clearInterval(timer);
  }, [refresh]);

  const grouped = useMemo(() => {
    const map = new Map();
    for (const t of tasks) {
      if (!map.has(t.series_id)) {
        map.set(t.series_id, { series_id: t.series_id, series_title: t.series_title, items: [] });
      }
      map.get(t.series_id).items.push(t);
    }
    for (const g of map.values()) {
      g.items.sort((a, b) => a.episode_index - b.episode_index);
      g.completedCount = g.items.filter((x) => x.status === 'completed').length;
    }
    return [...map.values()];
  }, [tasks]);

  const handleMerge = async (seriesId) => {
    setMergingId(seriesId);
    setError('');
    setMessage('');
    try {
      const res = await mergeSeries(seriesId);
      setMessage(`已无损合并 ${res.merged_count} 集 → ${res.output_path}`);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setMergingId('');
    }
  };

  const handleRemove = async (id) => {
    await removeDownload(id);
    refresh();
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">下载管理</h2>
          <p className="text-xs text-muted-foreground">批量下载分集，并一键无损合并整剧 MP4</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={quality}
            onChange={(e) => updatePolicy(e.target.value, allowLower)}
            className="h-8 rounded-md border bg-card px-2.5 text-xs outline-none"
            title="下载清晰度"
          >
            <option value="auto">自动最高</option>
            <option value="1080p">1080p</option>
            <option value="720p">720p</option>
            <option value="540p">540p</option>
            <option value="360p">360p</option>
          </select>
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border bg-card px-2.5 text-xs">
            <input
              type="checkbox"
              checked={allowLower}
              onChange={(e) => updatePolicy(quality, e.target.checked)}
              className="accent-primary"
            />
            <span>允许自动降级</span>
          </label>
          <button
            onClick={refresh}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs hover:bg-accent"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>
      </div>

      {message && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-400">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span className="break-all">{message}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {grouped.length === 0 ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-sm text-muted-foreground">
          <Download className="h-6 w-6 opacity-50" />
          <span>暂无下载任务，可在播放弹窗右侧选集点击「下载」</span>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {grouped.map((g) => (
            <div key={g.series_id} className="overflow-hidden rounded-xl border border-border/70 bg-card/75 backdrop-blur-md">
              <div className="flex items-center justify-between border-b bg-muted/30 px-4 py-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-medium">{g.series_title}</h3>
                  <p className="text-[11px] text-muted-foreground">
                    已完成 {g.completedCount} / {g.items.length} 集
                  </p>
                </div>
                <button
                  disabled={g.completedCount < 2 || mergingId === g.series_id}
                  onClick={() => handleMerge(g.series_id)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {mergingId === g.series_id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Merge className="h-3.5 w-3.5" />
                  )}
                  合并整剧 MP4
                </button>
              </div>
              <div className="divide-y">
                {g.items.map((t) => (
                  <div key={t.id} className="flex items-center gap-4 px-4 py-2.5 text-xs">
                    <span className="w-16 shrink-0 font-medium">第 {t.episode_index} 集</span>
                    <div className="flex-1">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full transition-all ${
                            t.status === 'failed'
                              ? 'bg-red-500'
                              : t.status === 'completed'
                              ? 'bg-emerald-500'
                              : 'bg-primary'
                          }`}
                          style={{ width: `${t.progress || 0}%` }}
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>
                          {t.status === 'completed'
                            ? '已完成'
                            : t.status === 'downloading'
                            ? `下载中 ${t.progress}%`
                            : t.status === 'queued'
                            ? '排队等待'
                            : t.status === 'failed'
                            ? `失败：${t.error}`
                            : '已取消'}
                        </span>
                        <span>
                          {formatBytes(t.bytes)}
                          {t.total_bytes > 0 ? ` / ${formatBytes(t.total_bytes)}` : ''}
                        </span>
                      </div>
                    </div>
                    {t.status === 'failed' && (
                      <button
                        onClick={() => handleRetryTask(t)}
                        className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-primary"
                        title="重试下载"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => handleRemove(t.id)}
                      className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-red-400"
                      title="取消/删除任务"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
