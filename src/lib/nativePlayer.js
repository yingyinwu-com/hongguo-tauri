/**
 * Android 原生 Media3 / ExoPlayer 硬解播放层桥接。
 * - 在 Android App 内调用原生 MediaCodec 硬件解码（天玑/骁龙/麒麟/Exynos 全处理器通用）。
 * - 桌面端、iOS 与浏览器端 isNativePlayerAvailable() 恒为 false，零副作用。
 */

export function isNativePlayerAvailable() {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.HongguoNativePlayer?.isAvailable?.());
  } catch {
    return false;
  }
}

const TV_MODE_KEY = 'hg_tv_mode_v1';
const TV_UA_RE = /Android TV|GoogleTV|SMART-TV|SmartTV|AFT[A-Z0-9]|MIBOX|Dangbei|Himedia|Skyworth/i;

export function isAndroidTvNative() {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.HongguoNativePlayer?.isAndroidTv?.());
  } catch {
    return false;
  }
}

export function isTvMode() {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search || '');
    const q = params.get('tv');
    if (q === '1') return true;
    if (q === '0') return false;
  } catch {}
  try {
    const stored = window.localStorage.getItem(TV_MODE_KEY);
    if (stored === '1') return true;
    if (stored === '0') return false;
  } catch {}
  if (isAndroidTvNative()) return true;
  const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '';
  return TV_UA_RE.test(ua);
}

export function setManualTvMode(enabled) {
  if (typeof window === 'undefined') return;
  try {
    if (enabled === true) {
      window.localStorage.setItem(TV_MODE_KEY, '1');
    } else if (enabled === false) {
      window.localStorage.setItem(TV_MODE_KEY, '0');
    } else {
      window.localStorage.removeItem(TV_MODE_KEY);
    }
    // 无刷新内存态切换，避免 Android WebView 反复 location.replace/reload 导致白屏
    const next = isTvMode();
    window.dispatchEvent(new CustomEvent('hg-tv-mode-change', { detail: next }));
  } catch {
    try {
      window.dispatchEvent(new CustomEvent('hg-tv-mode-change', { detail: Boolean(enabled) }));
    } catch {}
  }
}

export function setAndroidImmersiveFullscreen(enabled) {
  if (typeof window === 'undefined') return;
  try {
    window.HongguoNativePlayer?.setImmersiveFullscreen?.(Boolean(enabled));
  } catch {}
}

export function setAndroidScreenBrightness(level) {
  if (typeof window === 'undefined') return false;
  try {
    const fn = window.HongguoNativePlayer?.setScreenBrightness;
    if (typeof fn !== 'function') return false;
    fn.call(window.HongguoNativePlayer, Number(level));
    return true;
  } catch {
    return false;
  }
}

export function getAndroidScreenBrightness() {
  if (typeof window === 'undefined') return null;
  try {
    const fn = window.HongguoNativePlayer?.getScreenBrightness;
    if (typeof fn !== 'function') return null;
    const raw = Number(fn.call(window.HongguoNativePlayer));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
    return null;
  } catch {
    return null;
  }
}

export function getAndroidMediaVolume() {
  if (typeof window === 'undefined') return null;
  try {
    const fn = window.HongguoNativePlayer?.getMediaVolume;
    if (typeof fn !== 'function') return null;
    const raw = Number(fn.call(window.HongguoNativePlayer));
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
    return null;
  } catch {
    return null;
  }
}

export function setAndroidMediaVolume(level) {
  if (typeof window === 'undefined') return false;
  try {
    const fn = window.HongguoNativePlayer?.setMediaVolume;
    if (typeof fn !== 'function') return false;
    fn.call(window.HongguoNativePlayer, Number(level));
    return true;
  } catch {
    return false;
  }
}

export function requestAndroidAudioFocus() {
  if (typeof window === 'undefined') return false;
  try {
    const fn = window.HongguoNativePlayer?.requestAudioFocus;
    if (typeof fn !== 'function') return false;
    return Boolean(fn.call(window.HongguoNativePlayer));
  } catch {
    return false;
  }
}

export function setAndroidKeepScreenOn(enabled) {
  if (typeof window === 'undefined') return;
  try {
    window.HongguoNativePlayer?.setKeepScreenOn?.(Boolean(enabled));
  } catch {}
}

export function setAndroidOrientation(mode = 'auto') {
  if (typeof window === 'undefined') return;
  try {
    window.HongguoNativePlayer?.setScreenOrientation?.(String(mode || 'auto'));
  } catch {}
}

export function installAndroidApk(apkPath) {
  if (typeof window === 'undefined' || !apkPath) return 'error:不支持当前环境';
  try {
    const fn = window.HongguoNativePlayer?.installApk;
    if (typeof fn !== 'function') return 'error:当前版本不支持应用内安装，请手动下载';
    return String(fn.call(window.HongguoNativePlayer, String(apkPath)) || 'ok');
  } catch (err) {
    return `error:${err?.message || err}`;
  }
}

export function openNativePlayer({
  url,
  title = '',
  subtitle = '',
  startTime = 0,
  speed = 1,
  fitMode = 'contain',
  hasPrev = false,
  hasNext = false,
  hideControls = true,
  landscape = false,
}) {
  if (!isNativePlayerAvailable() || !url) return false;
  const posMs = Math.max(0, Math.floor((Number(startTime) || 0) * 1000));
  const safeSpeed = Math.min(3, Math.max(0.75, Number(speed) || 1));
  const safeFit = fitMode === 'cover' ? 'cover' : 'contain';
  try {
    window.HongguoNativePlayer.play(
      String(url),
      String(title || ''),
      String(subtitle || ''),
      posMs,
      safeSpeed,
      safeFit,
      Boolean(hasPrev),
      Boolean(hasNext),
      Boolean(hideControls),
      Boolean(landscape)
    );
    return true;
  } catch {
    try {
      window.HongguoNativePlayer.play(
        String(url),
        String(title || ''),
        String(subtitle || ''),
        posMs,
        safeSpeed,
        safeFit,
        Boolean(hasPrev),
        Boolean(hasNext),
        Boolean(hideControls)
      );
      return true;
    } catch {
      return false;
    }
  }
}

const listeners = new Set();

function ensureGlobalCallback() {
  if (typeof window === 'undefined') return;
  if (window.__HONGGUO_NATIVE_PLAYER_EVENT__) return;
  window.__HONGGUO_NATIVE_PLAYER_EVENT__ = (payload) => {
    listeners.forEach((fn) => {
      try {
        fn(payload);
      } catch {}
    });
  };
}

export function subscribeNativePlayerEvent(handler) {
  if (typeof handler !== 'function') return () => {};
  ensureGlobalCallback();
  listeners.add(handler);
  return () => {
    listeners.delete(handler);
  };
}

export function acquireAndroidMulticastLock() {
  try {
    window.HongguoNativePlayer?.acquireMulticastLock?.();
  } catch {}
}

export function releaseAndroidMulticastLock() {
  try {
    window.HongguoNativePlayer?.releaseMulticastLock?.();
  } catch {}
}

export function startAndroidCastKeepAlive(title = '', deviceName = '') {
  try {
    window.HongguoNativePlayer?.startCastKeepAlive?.(String(title || ''), String(deviceName || ''));
  } catch {}
}

export function stopAndroidCastKeepAlive() {
  try {
    window.HongguoNativePlayer?.stopCastKeepAlive?.();
  } catch {}
}
