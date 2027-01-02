import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Trash2,
  Merge,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Download,
  RotateCw,
  FolderOpen,
  Pause,
  Play,
  ChevronDown,
  ChevronRight,
  CheckSquare,
  Square,
  X,
} from 'lucide-react';
import {
  getAppSettings,
  listDownloads,
  mergeSeries,
  openDownloadFolder,
  pauseDownloads,
  removeDownloadsBatch,
  resumeDownloads,
  saveAppSettings,
} from '../lib/api';
import Select from '../components/Select.jsx';

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 MB';
  return `${(v / 1048576).toFixed(1)} MB`;
}

function parentDirOf(filePath) {
  const p = String(filePath || '');
  const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return idx > 0 ? p.slice(0, idx) : '';
}

export default function DownloadsPage() {
  const [tasks, setTasks] = useState([]);
  const [mergingId, setMergingId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [quality, setQuality] = useState('auto');
  const [allowLower, setAllowLower] = useState(true);
  const [downloadThreads, setDownloadThreads] = useState(4);

  // 折叠控制：默认收起剧集，用户点击下拉展开
  const [expandedSeries, setExpandedSeries] = useState(() => new Set());
  // 批量选择：保存 task.id
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  // 删除确认弹窗：{ ids: string[], label: string } | null
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleteLocalFiles, setDeleteLocalFiles] = useState(false);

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
        setDownloadThreads(Math.min(8, Math.max(1, Number(cfg?.downloadThreads) || 4)));
      })
      .catch(() => {});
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
      g.activeCount = g.items.filter((x) => x.status === 'downloading' || x.status === 'queued').length;
      g.pausedCount = g.items.filter((x) => x.status === 'paused').length;
      g.failedCount = g.items.filter((x) => x.status === 'failed').length;
      g.totalProgress =
        g.items.length > 0
          ? Math.round(g.items.reduce((acc, x) => acc + (x.status === 'completed' ? 100 : Number(x.progress) || 0), 0) / g.items.length)
          : 0;
      g.folderPath = parentDirOf(g.items[0]?.file_path || '');
      g.allIds = g.items.map((x) => x.id);
    }
    return [...map.values()];
  }, [tasks]);

  const allTaskIds = useMemo(() => tasks.map((t) => t.id), [tasks]);
  const allSelected = allTaskIds.length > 0 && allTaskIds.every((id) => selectedIds.has(id));
  const selectedValidCount = useMemo(
    () => allTaskIds.filter((id) => selectedIds.has(id)).length,
    [allTaskIds, selectedIds]
  );

  const toggleExpand = (seriesId) => {
    setExpandedSeries((prev) => {
      const next = new Set(prev);
      if (next.has(seriesId)) next.delete(seriesId);
      else next.add(seriesId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(allTaskIds));
    }
  };

  const toggleSelectSeries = (g) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const every = g.allIds.every((id) => next.has(id));
      if (every) g.allIds.forEach((id) => next.delete(id));
      else g.allIds.forEach((id) => next.add(id));
      return next;
    });
  };

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const updatePolicy = async (nextQuality, nextAllow, nextThreads = downloadThreads) => {
    setQuality(nextQuality);
    setAllowLower(nextAllow);
    setDownloadThreads(nextThreads);
    try {
      await saveAppSettings({
        downloadQuality: nextQuality,
        allowLowerQuality: nextAllow,
        downloadThreads: nextThreads,
      });
    } catch {}
  };

  const handleOpenFolder = async (path = '') => {
    setError('');
    try {
      await openDownloadFolder(path);
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

  const handlePauseIds = async (ids) => {
    if (!ids.length) return;
    await pauseDownloads(ids);
    refresh();
  };

  const handleResumeIds = async (ids) => {
    if (!ids.length) return;
    await resumeDownloads(ids);
    refresh();
  };

  const openDeleteConfirm = (ids, label) => {
    if (!ids.length) return;
    setDeleteLocalFiles(false);
    setConfirmDelete({ ids, label });
  };

  const executeDelete = async () => {
    if (!confirmDelete) return;
    const { ids } = confirmDelete;
    setConfirmDelete(null);
    try {
      const count = await removeDownloadsBatch(ids, deleteLocalFiles);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setMessage(
        deleteLocalFiles
          ? `已删除 ${count} 个任务并清理对应本地文件`
          : `已移除 ${count} 个下载任务（保留本地文件）`
      );
      refresh();
    } catch (err) {
      setError(String(err?.message || err));
    }
  };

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

  const activeAllIds = tasks.filter((t) => t.status === 'downloading' || t.status === 'queued').map((t) => t.id);
  const resumableAllIds = tasks
    .filter((t) => t.status === 'paused' || t.status === 'failed' || t.status === 'cancelled')
    .map((t) => t.id);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">下载管理</h2>
          <p className="text-xs text-muted-foreground">按剧集折叠管理，支持批量暂停、继续、删除与一键合并</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={quality}
            onChange={(v) => updatePolicy(v, allowLower)}
            className="h-8 px-2.5"
            title="下载清晰度"
            options={[
              { value: 'auto', label: '自动最高' },
              { value: '1080p', label: '1080p' },
              { value: '720p', label: '720p' },
              { value: '540p', label: '540p' },
              { value: '360p', label: '360p' },
            ]}
          />
          <Select
            value={String(downloadThreads)}
            onChange={(v) => updatePolicy(quality, allowLower, Number(v) || 4)}
            className="h-8 px-2.5"
            title="单文件分块下载线程数"
            options={[
              { value: '1', label: '1 线程' },
              { value: '2', label: '2 线程' },
              { value: '4', label: '4 线程' },
              { value: '6', label: '6 线程' },
              { value: '8', label: '8 线程' },
            ]}
          />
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
            onClick={() => handleOpenFolder('')}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs hover:bg-accent"
            title="打开下载根目录"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            打开文件夹
          </button>
          <button
            onClick={refresh}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs hover:bg-accent"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>
      </div>

      {/* 全局批量工具栏 */}
      {tasks.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/70 px-3.5 py-2.5 text-xs backdrop-blur-md">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-background px-2.5 hover:bg-accent"
            >
              {allSelected ? <CheckSquare className="h-3.5 w-3.5 text-primary" /> : <Square className="h-3.5 w-3.5" />}
              {allSelected ? '取消全选' : '全选'}
              {selectedValidCount > 0 && <span className="tabular-nums text-primary">({selectedValidCount})</span>}
            </button>
            <button
              type="button"
              onClick={() => handlePauseIds(activeAllIds)}
              disabled={activeAllIds.length === 0}
              className="inline-flex h-7 items-center gap-1 rounded-md border bg-background px-2.5 hover:bg-accent disabled:opacity-40"
            >
              <Pause className="h-3 w-3" />
              全部暂停
            </button>
            <button
              type="button"
              onClick={() => handleResumeIds(resumableAllIds)}
              disabled={resumableAllIds.length === 0}
              className="inline-flex h-7 items-center gap-1 rounded-md border bg-background px-2.5 hover:bg-accent disabled:opacity-40"
            >
              <Play className="h-3 w-3" />
              全部开始
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const targetIds = selectedValidCount > 0 ? allTaskIds.filter((id) => selectedIds.has(id)) : allTaskIds;
                const label = selectedValidCount > 0 ? `选中的 ${targetIds.length} 个任务` : `全部 ${targetIds.length} 个任务`;
                openDeleteConfirm(targetIds, label);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 text-red-400 hover:bg-red-500/20"
            >
              <Trash2 className="h-3 w-3" />
              {selectedValidCount > 0 ? `删除选中 (${selectedValidCount})` : '全部删除'}
            </button>
          </div>
        </div>
      )}

      {message && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-500">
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
        <div className="flex flex-col gap-3">
          {grouped.map((g) => {
            const expanded = expandedSeries.has(g.series_id);
            const seriesSelected = g.allIds.every((id) => selectedIds.has(id));
            const seriesActiveIds = g.items
              .filter((x) => x.status === 'downloading' || x.status === 'queued')
              .map((x) => x.id);
            const seriesResumableIds = g.items
              .filter((x) => x.status === 'paused' || x.status === 'failed' || x.status === 'cancelled')
              .map((x) => x.id);

            return (
              <div
                key={g.series_id}
                className="overflow-hidden rounded-xl border border-border/70 bg-card/75 backdrop-blur-md"
              >
                <div
                  onClick={() => toggleExpand(g.series_id)}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-3 bg-muted/25 px-4 py-3 transition-colors hover:bg-muted/40"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelectSeries(g);
                      }}
                      className="text-muted-foreground hover:text-primary"
                      title={seriesSelected ? '取消选中整剧' : '选中整剧'}
                    >
                      {seriesSelected ? <CheckSquare className="h-4 w-4 text-primary" /> : <Square className="h-4 w-4" />}
                    </button>
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-medium">{g.series_title}</h3>
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                          {g.completedCount}/{g.items.length} 集
                        </span>
                        {g.activeCount > 0 && (
                          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] text-primary">
                            进行中 {g.activeCount}
                          </span>
                        )}
                        {g.pausedCount > 0 && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-500">
                            已暂停 {g.pausedCount}
                          </span>
                        )}
                        {g.failedCount > 0 && (
                          <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] text-red-400">
                            失败 {g.failedCount}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div className="h-1 w-40 overflow-hidden rounded-full bg-muted sm:w-56">
                          <div className="h-full bg-primary transition-all" style={{ width: `${g.totalProgress}%` }} />
                        </div>
                        <span className="text-[10px] tabular-nums text-muted-foreground">{g.totalProgress}%</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                    {seriesActiveIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handlePauseIds(seriesActiveIds)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border bg-background px-2 text-[11px] hover:bg-accent"
                        title="暂停整剧"
                      >
                        <Pause className="h-3 w-3" />
                        暂停
                      </button>
                    )}
                    {seriesResumableIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleResumeIds(seriesResumableIds)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border bg-background px-2 text-[11px] hover:bg-accent"
                        title="继续整剧"
                      >
                        <Play className="h-3 w-3" />
                        继续
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenFolder(g.folderPath)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                      title="打开剧集文件夹"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={g.completedCount < 2 || mergingId === g.series_id}
                      onClick={() => handleMerge(g.series_id)}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                    >
                      {mergingId === g.series_id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Merge className="h-3 w-3" />
                      )}
                      合并 MP4
                    </button>
                    <button
                      type="button"
                      onClick={() => openDeleteConfirm(g.allIds, `《${g.series_title}》的全部 ${g.items.length} 集任务`)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border bg-background text-muted-foreground hover:bg-red-500/15 hover:text-red-400"
                      title="删除整剧任务"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="divide-y border-t border-border/60">
                    {g.items.map((t) => {
                      const checked = selectedIds.has(t.id);
                      const isActive = t.status === 'downloading' || t.status === 'queued';
                      const isResumable = t.status === 'paused' || t.status === 'failed' || t.status === 'cancelled';

                      return (
                        <div key={t.id} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                          <button
                            type="button"
                            onClick={() => toggleSelectOne(t.id)}
                            className="text-muted-foreground hover:text-primary"
                          >
                            {checked ? <CheckSquare className="h-3.5 w-3.5 text-primary" /> : <Square className="h-3.5 w-3.5" />}
                          </button>
                          <span className="w-16 shrink-0 font-medium tabular-nums">第 {t.episode_index} 集</span>
                          <div className="flex-1">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={`h-full transition-all ${
                                  t.status === 'failed'
                                    ? 'bg-red-500'
                                    : t.status === 'completed'
                                    ? 'bg-emerald-500'
                                    : t.status === 'paused'
                                    ? 'bg-amber-500'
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
                                  : t.status === 'paused'
                                  ? '已暂停'
                                  : t.status === 'failed'
                                  ? `失败：${t.error}`
                                  : '已取消'}
                              </span>
                              <span className="tabular-nums">
                                {formatBytes(t.bytes)}
                                {t.total_bytes > 0 ? ` / ${formatBytes(t.total_bytes)}` : ''}
                              </span>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {isActive && (
                              <button
                                onClick={() => handlePauseIds([t.id])}
                                className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                                title="暂停下载"
                              >
                                <Pause className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {isResumable && (
                              <button
                                onClick={() => handleResumeIds([t.id])}
                                className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-primary"
                                title={t.status === 'failed' ? '重试下载' : '继续下载'}
                              >
                                {t.status === 'failed' ? <RotateCw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                              </button>
                            )}
                            {t.status === 'completed' && (
                              <button
                                onClick={() => handleOpenFolder(t.file_path)}
                                className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                                title="打开所在文件夹"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              onClick={() => openDeleteConfirm([t.id], `《${g.series_title}》第 ${t.episode_index} 集`)}
                              className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-red-400"
                              title="删除任务"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 删除确认弹窗 */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm overflow-hidden rounded-2xl border border-border bg-card p-5 text-foreground shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">确认删除下载任务</h3>
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="rounded p-1 text-muted-foreground hover:bg-accent"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
              即将移除 <span className="font-medium text-foreground">{confirmDelete.label}</span>。
            </p>
            <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-lg border bg-background/60 px-3 py-2 text-xs">
              <input
                type="checkbox"
                checked={deleteLocalFiles}
                onChange={(e) => setDeleteLocalFiles(e.target.checked)}
                className="accent-red-500"
              />
              <span>同时删除本地已下载的视频文件</span>
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="h-8 rounded-md border px-3 text-xs hover:bg-accent"
              >
                取消
              </button>
              <button
                type="button"
                onClick={executeDelete}
                className="h-8 rounded-md bg-red-500 px-3 text-xs font-medium text-white hover:opacity-90"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
