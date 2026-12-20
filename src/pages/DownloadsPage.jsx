import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Trash2, Merge, RefreshCw, CheckCircle2, AlertCircle, Loader2, Download } from 'lucide-react';
import { listDownloads, mergeSeries, removeDownload } from '../lib/api';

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

  const refresh = useCallback(async () => {
    try {
      const res = await listDownloads();
      setTasks(res.tasks || []);
    } catch {}
  }, []);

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
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">下载管理</h2>
          <p className="text-xs text-muted-foreground">批量下载分集，并使用 FFmpeg 一键无损合并整剧 MP4</p>
        </div>
        <button
          onClick={refresh}
          className="inline-flex items-center gap-1.5 rounded-md border bg-card px-3 py-1.5 text-xs hover:bg-accent"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </button>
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
