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

export function openNativePlayer({
  url,
  title = '',
  subtitle = '',
  startTime = 0,
  speed = 1,
  fitMode = 'contain',
  hasPrev = false,
  hasNext = false,
}) {
  if (!isNativePlayerAvailable() || !url) return false;
  try {
    window.HongguoNativePlayer.play(
      String(url),
      String(title || ''),
      String(subtitle || ''),
      Math.max(0, Math.floor((Number(startTime) || 0) * 1000)),
      Math.min(3, Math.max(0.75, Number(speed) || 1)),
      fitMode === 'cover' ? 'cover' : 'contain',
      Boolean(hasPrev),
      Boolean(hasNext)
    );
    return true;
  } catch {
    return false;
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
