import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Fingerprint,
  Trash2,
  Loader2,
  Wifi,
  ShieldAlert,
} from 'lucide-react';
import { clearAllMediaCache, rotateDeviceFingerprint, runPlaybackDiagnostics } from '../lib/api';

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 MB';
  return `${(v / 1048576).toFixed(1)} MB`;
}

const STATUS_STYLE = {
  ok: {
    icon: CheckCircle2,
    badge: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
    label: '正常',
  },
  warn: {
    icon: AlertTriangle,
    badge: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
    label: '提醒',
  },
  error: {
    icon: XCircle,
    badge: 'bg-red-500/15 text-red-400 border-red-500/30',
    label: '异常',
  },
};

export default function DiagnosticsPage() {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const runCheck = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await runPlaybackDiagnostics();
      setReport(res);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    runCheck();
  }, [runCheck]);

  const handleRotate = async () => {
    setRotating(true);
    setError('');
    setNotice('');
    try {
      const next = await rotateDeviceFingerprint();
      setNotice(
        `已切换至新设备指纹：${next.brand} ${next.model}（${next.os_version} · ${next.device_id_masked}），并同步清空受限缓存`
      );
      await runCheck();
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setRotating(false);
    }
  };

  const handleClearCache = async () => {
    setClearing(true);
    setError('');
    setNotice('');
    try {
      const cleared = await clearAllMediaCache();
      setNotice(`已清理媒体缓存（${cleared?.files || 0} 个文件，释放 ${formatBytes(cleared?.bytes)}）`);
      await runCheck();
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setClearing(false);
    }
  };

  const overallMeta = STATUS_STYLE[report?.overall || 'warn'] || STATUS_STYLE.warn;
  const OverallIcon = overallMeta.icon;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">播放诊断</h2>
          <p className="text-xs text-muted-foreground">
            一键排查片源连通性、网络代理、设备指纹与缓存状态
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRotate}
            disabled={rotating || loading}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {rotating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Fingerprint className="h-3.5 w-3.5" />}
            切换设备指纹
          </button>
          <button
            type="button"
            onClick={handleClearCache}
            disabled={clearing || loading}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium hover:bg-accent disabled:opacity-50"
          >
            {clearing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            清理缓存
          </button>
          <button
            type="button"
            onClick={runCheck}
            disabled={loading}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium hover:bg-accent disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            重新检测
          </button>
        </div>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-500">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-400">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <>
          <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
            <div className="flex items-center gap-3">
              <div className={`flex h-10 w-10 items-center justify-center rounded-xl border ${overallMeta.badge}`}>
                <OverallIcon className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold">{report.summary}</h3>
                <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                  <Wifi className="h-3 w-3" />
                  <span>{report.proxy_summary}</span>
                </p>
              </div>
            </div>
            <div className="text-right text-xs text-muted-foreground">
              <div>媒体缓存：{report.cache_files} 个文件</div>
              <div className="mt-0.5">占用空间：{formatBytes(report.cache_bytes)}</div>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border/70 bg-card/75 p-5 backdrop-blur-md">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Activity className="h-4 w-4 text-primary" />
              检测明细
            </h3>
            <div className="divide-y divide-border/60">
              {(report.items || []).map((item) => {
                const st = STATUS_STYLE[item.status] || STATUS_STYLE.warn;
                const Icon = st.icon;
                return (
                  <div key={item.id} className="flex items-center justify-between gap-3 py-3 text-xs">
                    <div className="flex min-w-0 items-center gap-3">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          item.status === 'ok'
                            ? 'text-emerald-500'
                            : item.status === 'warn'
                            ? 'text-amber-500'
                            : 'text-red-400'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="font-medium text-foreground">{item.label}</div>
                        <div className="mt-0.5 break-all text-[11px] text-muted-foreground">{item.detail}</div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {item.latency_ms > 0 && (
                        <span className="tabular-nums text-[11px] text-muted-foreground">{item.latency_ms} ms</span>
                      )}
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${st.badge}`}>
                        {st.label}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-500">
              <ShieldAlert className="h-4 w-4" />
              排障建议与风控说明
            </h3>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              {(report.advice || []).map((tip, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-500" />
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
            <p className="pt-1 text-[11px] text-muted-foreground/80">
              说明：切换设备指纹会同时轮换机型、系统标识并清空受限缓存；如果当前网络 IP 也同时受限，请稍等片刻或切换网络/代理后再试。
            </p>
          </section>
        </>
      )}
    </div>
  );
}
