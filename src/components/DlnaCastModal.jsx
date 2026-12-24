import React, { useCallback, useEffect, useState } from 'react';
import {
  X,
  Cast,
  RefreshCw,
  Tv,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  RotateCw,
  Square,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { dlnaDiscover } from '../lib/api';
import {
  acquireAndroidMulticastLock,
  releaseAndroidMulticastLock,
} from '../lib/nativePlayer';

const LAST_DEVICE_KEY = 'hg_dlna_last_device_v1';

function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function getLastDeviceUdn() {
  try {
    return window.localStorage.getItem(LAST_DEVICE_KEY) || '';
  } catch {
    return '';
  }
}

function saveLastDeviceUdn(udn) {
  try {
    if (udn) window.localStorage.setItem(LAST_DEVICE_KEY, String(udn));
  } catch {}
}

export default function DlnaCastModal({
  open,
  onClose,
  title,
  episodeIndex,
  hasPrev,
  hasNext,
  canCast,
  castSession,
  castBusy,
  onSelectDevice,
  onControl,
  onPrevEp,
  onNextEp,
  onStopCast,
}) {
  const [devices, setDevices] = useState([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [lastUdn, setLastUdn] = useState(() => getLastDeviceUdn());

  const scan = useCallback(async () => {
    setScanning(true);
    setScanError('');
    acquireAndroidMulticastLock();
    try {
      const list = await dlnaDiscover();
      const arr = Array.isArray(list) ? list : [];
      arr.sort((a, b) => {
        const aLast = a.udn && a.udn === getLastDeviceUdn() ? -1 : 0;
        const bLast = b.udn && b.udn === getLastDeviceUdn() ? -1 : 0;
        return aLast - bLast;
      });
      setDevices(arr);
    } catch (err) {
      setScanError(String(err?.message || err));
      setDevices([]);
    } finally {
      setScanning(false);
      releaseAndroidMulticastLock();
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    setLastUdn(getLastDeviceUdn());
    scan();
    return () => {
      releaseAndroidMulticastLock();
    };
  }, [open, scan]);

  if (!open) return null;

  const isPlaying = String(castSession?.transportState || '').toUpperCase() === 'PLAYING';
  const pos = Number(castSession?.positionSec) || 0;
  const dur = Number(castSession?.durationSec) || 0;
  const pct = dur > 0 ? Math.min(100, Math.max(0, (pos / dur) * 100)) : 0;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-950/95 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <Cast className={`h-4 w-4 ${castSession ? 'text-emerald-400' : 'text-primary'}`} />
            <h3 className="text-sm font-semibold">DLNA 投屏</h3>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={scan}
              disabled={scanning}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-white/10 px-2.5 text-[11px] text-white/85 hover:bg-white/20 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? '扫描中' : '重新扫描'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 text-white/75 hover:bg-white/20"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-4">
          {castSession && (
            <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                    <Tv className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">正在投屏至 {castSession.deviceName}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-white/70">
                    {title}
                    {episodeIndex ? ` · 第 ${episodeIndex} 集` : ''}
                  </div>
                </div>
                <span className="shrink-0 rounded bg-black/35 px-1.5 py-0.5 text-[10px] text-emerald-200">
                  {isPlaying ? '播放中' : castSession.transportState || '已连接'}
                </span>
              </div>

              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] tabular-nums text-white/60">
                  <span>{formatClock(pos)}</span>
                  <span>{dur > 0 ? formatClock(dur) : '--:--'}</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  disabled={!hasPrev || castBusy}
                  onClick={onPrevEp}
                  className="inline-flex h-8 w-9 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35"
                  title="上一集"
                >
                  <SkipBack className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={castBusy}
                  onClick={() => onControl('seek', Math.max(0, pos - 15))}
                  className="inline-flex h-8 items-center justify-center gap-0.5 rounded-lg bg-white/10 px-2.5 text-[11px] hover:bg-white/20 disabled:opacity-35"
                  title="快退 15 秒"
                >
                  <RotateCcw className="h-3 w-3" />
                  15s
                </button>
                <button
                  type="button"
                  disabled={castBusy}
                  onClick={() => onControl(isPlaying ? 'pause' : 'play')}
                  className="inline-flex h-9 flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-500 text-xs font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                  {isPlaying ? '暂停' : '播放'}
                </button>
                <button
                  type="button"
                  disabled={castBusy}
                  onClick={() => onControl('seek', dur > 0 ? Math.min(dur, pos + 15) : pos + 15)}
                  className="inline-flex h-8 items-center justify-center gap-0.5 rounded-lg bg-white/10 px-2.5 text-[11px] hover:bg-white/20 disabled:opacity-35"
                  title="快进 15 秒"
                >
                  15s
                  <RotateCw className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={!hasNext || castBusy}
                  onClick={onNextEp}
                  className="inline-flex h-8 w-9 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35"
                  title="下一集"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={onStopCast}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-red-400/30 bg-red-500/15 text-xs text-red-200 hover:bg-red-500/25"
              >
                <Square className="h-3 w-3 fill-current" />
                退出投屏
              </button>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-white/55">
              <span>{castSession ? '切换到其他设备' : '选择局域网电视 / 盒子'}</span>
              {!canCast && <span className="text-amber-300">请先等待本集直链就绪</span>}
            </div>

            {scanError && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{scanError}</span>
              </div>
            )}

            {scanning && devices.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-white/10 bg-white/5 py-8 text-xs text-white/60">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                正在扫描局域网 DLNA 设备...
              </div>
            ) : devices.length === 0 ? (
              <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/5 p-4 text-center text-xs text-white/60">
                <p className="font-medium text-white/80">未发现支持 DLNA 投屏的设备</p>
                <p className="text-[11px] leading-relaxed text-white/50">
                  请确保：1）手机/电脑与电视在同一 Wi-Fi；2）路由器未开启 AP 隔离；3）电视已开启投屏接收服务。
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {devices.map((dev) => {
                  const active = castSession?.controlUrl === dev.av_transport_control_url;
                  const isLast = !active && lastUdn && dev.udn === lastUdn;
                  return (
                    <button
                      key={dev.udn || dev.av_transport_control_url}
                      type="button"
                      disabled={!canCast || castBusy}
                      onClick={() => {
                        saveLastDeviceUdn(dev.udn);
                        setLastUdn(dev.udn);
                        onSelectDevice(dev);
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors disabled:opacity-45 ${
                        active
                          ? 'border-emerald-500/50 bg-emerald-500/15'
                          : 'border-white/10 bg-white/5 hover:border-primary/50 hover:bg-white/10'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Tv className={`h-4 w-4 shrink-0 ${active ? 'text-emerald-300' : 'text-white/70'}`} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-white">
                              {dev.friendly_name}
                            </span>
                            {isLast && (
                              <span className="shrink-0 rounded bg-primary/25 px-1.5 py-0.5 text-[10px] text-rose-200">
                                上次
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[10px] text-white/45">
                            {[dev.model_name || dev.manufacturer, dev.host].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                      </div>
                      <span className={`shrink-0 text-[11px] font-medium ${active ? 'text-emerald-300' : 'text-primary'}`}>
                        {castBusy ? '连接中...' : active ? '已连接' : '投屏'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-white/10 bg-black/30 px-4 py-2.5 text-center text-[11px] text-white/55">
          电视端独立全屏播放；平板/手机可放心返回桌面打开其他 App，互不干扰。
        </div>
      </div>
    </div>
  );
}
