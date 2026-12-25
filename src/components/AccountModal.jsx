import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  QrCode,
  Smartphone,
  RefreshCw,
  LogOut,
  CheckCircle2,
  AlertCircle,
  Loader2,
  CloudDownload,
  UserCircle2,
} from 'lucide-react';
import {
  loginWithSms,
  logoutAccount,
  pollQrLogin,
  pullCloudFavorites,
  pullCloudHistory,
  sendSmsCode,
  startQrLogin,
  verifySmsMfa,
} from '../lib/api';
import { mergeCloudFavorites, mergeCloudHistory } from '../lib/storage';
import Select from './Select.jsx';

const REGION_OPTIONS = [
  { code: '86', label: '+86 中国大陆' },
  { code: '852', label: '+852 中国香港' },
  { code: '853', label: '+853 中国澳门' },
  { code: '886', label: '+886 中国台湾' },
  { code: '65', label: '+65 新加坡' },
  { code: '60', label: '+60 马来西亚' },
  { code: '81', label: '+81 日本' },
  { code: '82', label: '+82 韩国' },
];

const IS_MOBILE =
  typeof navigator !== 'undefined' &&
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

export default function AccountModal({ open, status, onClose, onStatusChange, onDataSynced }) {
  const [tab, setTab] = useState(() => (IS_MOBILE ? 'sms' : 'qr')); // qr | sms
  const [qrState, setQrState] = useState({ loading: false, loginId: '', image: '', message: '点击刷新获取二维码', expired: false });
  const [regionCode, setRegionCode] = useState('86');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mfa, setMfa] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pollRef = useRef(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  const loadQr = useCallback(async () => {
    stopPolling();
    setError('');
    setNotice('');
    setQrState({ loading: true, loginId: '', image: '', message: '正在生成登录二维码...', expired: false });
    try {
      const res = await startQrLogin();
      setQrState({
        loading: false,
        loginId: res.login_id,
        image: res.image,
        message: '请使用手机红果短剧 App 扫码确认登录',
        expired: false,
      });
      pollRef.current = setInterval(async () => {
        try {
          const p = await pollQrLogin(res.login_id);
          if (p.status === 'signed-in' && p.signed_in) {
            stopPolling();
            onStatusChange({ signed_in: true, account: p.account, auth_source: 'web_qr' });
            setNotice('登录成功，现在可以从账号拉取收藏与观看记录');
          } else if (p.status === 'expired') {
            stopPolling();
            setQrState((prev) => ({ ...prev, expired: true, message: p.message || '二维码已过期，请刷新' }));
          } else if (p.message) {
            setQrState((prev) => ({ ...prev, message: p.message }));
          }
        } catch {}
      }, 2200);
    } catch (err) {
      setQrState({ loading: false, loginId: '', image: '', message: '', expired: true });
      setError(String(err?.message || err));
    }
  }, [onStatusChange, stopPolling]);

  useEffect(() => {
    if (!open) {
      stopPolling();
      return undefined;
    }
    if (!status?.signed_in && tab === 'qr') {
      loadQr();
    } else {
      stopPolling();
    }
    return () => stopPolling();
  }, [open, tab, status?.signed_in, loadQr, stopPolling]);

  useEffect(() => {
    if (countdown <= 0) return undefined;
    const t = setTimeout(() => setCountdown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  if (!open) return null;

  const handleSendSms = async () => {
    setError('');
    setNotice('');
    setSendingCode(true);
    try {
      const res = await sendSmsCode(regionCode, phone);
      if (res.success) {
        setCountdown(res.retry_after || 60);
        setNotice('验证码已发送，请查收短信');
      } else {
        setCountdown(Math.min(60, Number(res.retry_after) || 0));
        setError(res.error || '发送验证码失败，可切换为扫码登录');
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setSendingCode(false);
    }
  };

  const handleSmsSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setSubmitting(true);
    try {
      const res = await loginWithSms(regionCode, phone, code);
      if (res.signed_in) {
        setMfa(null);
        onStatusChange({ signed_in: true, account: res.account, auth_source: 'sms' });
        setNotice('登录成功');
      } else if (res.status === 'mfa_required' && res.verification) {
        setMfa(res.verification);
        setNotice('需要额外短信确认，请按下方提示操作');
      } else {
        setError(res.error || '登录未完成，请重试');
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyMfa = async () => {
    setError('');
    setSubmitting(true);
    try {
      const res = await verifySmsMfa();
      if (res.signed_in) {
        setMfa(null);
        onStatusChange({ signed_in: true, account: res.account, auth_source: 'sms' });
        setNotice('验证并登录成功');
      } else if (res.status === 'expired') {
        setMfa(null);
        setError(res.error || '验证已过期，请重新登录');
      } else {
        setError(res.error || '尚未确认短信，请稍后重试');
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncCloud = async () => {
    setSyncing(true);
    setError('');
    setNotice('');
    try {
      const [favRes, histRes] = await Promise.allSettled([pullCloudFavorites(), pullCloudHistory()]);
      let favAdded = 0;
      let histAdded = 0;
      let histUpdated = 0;
      const errs = [];
      if (favRes.status === 'fulfilled') {
        const mergedFav = mergeCloudFavorites(favRes.value || []);
        favAdded = mergedFav.added;
      } else {
        errs.push(`收藏：${favRes.reason?.message || favRes.reason}`);
      }
      if (histRes.status === 'fulfilled') {
        const mergedHist = mergeCloudHistory(histRes.value || []);
        histAdded = mergedHist.added;
        histUpdated = mergedHist.updated;
      } else {
        errs.push(`观看记录：${histRes.reason?.message || histRes.reason}`);
      }
      if (onDataSynced) onDataSynced();
      if (errs.length === 2) {
        setError(`拉取失败：${errs.join('；')}`);
      } else {
        const warn = errs.length ? `（部分失败：${errs.join('；')}）` : '';
        setNotice(`同步完成：新增收藏 ${favAdded} 部，新增观看记录 ${histAdded} 条，更新进度 ${histUpdated} 条${warn}`);
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleLogout = async () => {
    const next = await logoutAccount();
    onStatusChange(next);
    setNotice('已退出当前账号');
    setError('');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="relative w-full max-w-md overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-2xl">
        <div className="flex items-center justify-between border-b border-border/70 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <UserCircle2 className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold">红果账号</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {notice && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-500">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{notice}</span>
            </div>
          )}
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {status?.signed_in && status.account ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-xl border border-border/70 bg-background/60 p-4">
                {status.account.avatar_url ? (
                  <img
                    src={status.account.avatar_url}
                    alt={status.account.nickname}
                    referrerPolicy="no-referrer"
                    className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-border"
                  />
                ) : (
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/15 text-base font-semibold text-primary">
                    {String(status.account.nickname || '红').slice(0, 1)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{status.account.nickname}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    ID：{status.account.id} · {status.auth_source === 'sms' ? '手机号登录' : '扫码登录'}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleSyncCloud}
                disabled={syncing}
                className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-primary text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
                {syncing ? '正在拉取云端数据...' : '从账号拉取收藏与观看记录'}
              </button>

              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border bg-background text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <LogOut className="h-3.5 w-3.5" />
                退出登录
              </button>
              <p className="text-center text-[11px] text-muted-foreground">
                凭据仅保存在本机，用于同步你的云端追剧与观看进度。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/60 p-1">
                {IS_MOBILE ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('sms');
                        setError('');
                        setNotice('');
                      }}
                      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors ${
                        tab === 'sms' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      手机号登录
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('qr');
                        setError('');
                        setNotice('');
                      }}
                      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors ${
                        tab === 'qr' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      扫码登录
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('qr');
                        setError('');
                        setNotice('');
                      }}
                      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors ${
                        tab === 'qr' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      扫码登录
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('sms');
                        setError('');
                        setNotice('');
                      }}
                      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors ${
                        tab === 'sms' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      手机号登录
                    </button>
                  </>
                )}
              </div>

              {tab === 'qr' ? (
                <div className="flex flex-col items-center gap-3 py-2">
                  <div className="relative flex h-44 w-44 items-center justify-center overflow-hidden rounded-xl border border-border bg-white p-2">
                    {qrState.loading ? (
                      <Loader2 className="h-6 w-6 animate-spin text-primary" />
                    ) : qrState.image ? (
                      <img
                        src={qrState.image}
                        alt="登录二维码"
                        className={`h-full w-full object-contain ${qrState.expired ? 'opacity-25' : ''}`}
                      />
                    ) : (
                      <span className="text-xs text-zinc-500">二维码加载失败</span>
                    )}
                    {qrState.expired && !qrState.loading && (
                      <button
                        type="button"
                        onClick={loadQr}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/45 text-xs font-medium text-white"
                      >
                        <RefreshCw className="h-5 w-5" />
                        点击刷新
                      </button>
                    )}
                  </div>
                  <p className="text-center text-xs text-muted-foreground">{qrState.message}</p>
                  {IS_MOBILE && (
                    <div className="w-full rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200/90">
                      手机端本机打开扫码页受官方限制（常只显示红果 Logo 提示页）。推荐优先使用「手机号登录」、用另一台设备扫码，或在「偏好设置」免登录导入/导出 JSON 备份迁移追剧记录。
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={loadQr}
                    className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[11px] hover:bg-accent"
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新二维码
                  </button>
                </div>
              ) : mfa ? (
                <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs">
                  <p className="font-medium text-amber-500">安全二次验证</p>
                  <p className="text-muted-foreground">
                    请使用登录手机向 <span className="font-semibold text-foreground">{mfa.destination}</span> 发送短信：
                  </p>
                  <div className="select-all rounded-md border bg-background px-3 py-2 font-mono text-xs text-foreground">
                    {mfa.content}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleVerifyMfa}
                      disabled={submitting}
                      className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-primary text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                    >
                      {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      我已发送，确认登录
                    </button>
                    <button
                      type="button"
                      onClick={() => setMfa(null)}
                      className="h-8 rounded-md border px-3 text-xs hover:bg-accent"
                    >
                      返回
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSmsSubmit} className="space-y-3">
                  <div className="flex gap-2">
                    <Select
                      value={regionCode}
                      onChange={(v) => setRegionCode(v)}
                      className="h-9 px-2.5 bg-background min-w-[126px]"
                      options={REGION_OPTIONS.map((r) => ({ value: r.code, label: r.label }))}
                    />
                    <input
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="输入手机号"
                      className="h-9 flex-1 rounded-lg border bg-background px-3 text-xs outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="短信验证码"
                      maxLength={8}
                      className="h-9 flex-1 rounded-lg border bg-background px-3 text-xs outline-none focus:ring-2 focus:ring-primary/40"
                    />
                    <button
                      type="button"
                      onClick={handleSendSms}
                      disabled={sendingCode || countdown > 0 || !phone.trim()}
                      className="h-9 shrink-0 rounded-lg border bg-secondary px-3 text-xs font-medium hover:bg-accent disabled:opacity-50"
                    >
                      {countdown > 0 ? `${countdown}s 后重试` : sendingCode ? '发送中...' : '获取验证码'}
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={submitting || !phone.trim() || !code.trim()}
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-primary text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    登录并同步
                  </button>
                  <p className="text-[11px] text-muted-foreground">
                    提示：若发码触发安全校验，可直接改用「扫码登录」，或在手机红果 App 获取验证码后填回登录。
                  </p>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
