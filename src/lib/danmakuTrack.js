/**
 * 防重叠弹幕轨道调度器（基于暂停感知墙钟与恒定像素速度，数学级消除同轨重叠与追尾）。
 * 核心原则：
 * 1. 使用离屏 Canvas 实测文本渲染宽度（无 DOM 环境回退保守字宽估算），并预留安全余量。
 * 2. 同一容器内所有弹幕使用相同的恒定像素速度 speed（px/s），避免“长弹幕更快导致追尾”。
 * 3. 使用 createDanmakuClock() 与 CSS animation-play-state 同步，完全不受视频倍速（playbackRate）影响。
 * 4. 行程按精确像素距离 travelPx = containerWidth + width + 48 驱动（--dm-to），不依赖 100vw。
 * 5. 常规弹幕无空闲轨道时直接丢弃（严禁强制叠字）；用户自发弹幕可传入 allowDelay: true 排队错峰显示。
 */

let measureCtx = null;

function getMeasureContext() {
  if (measureCtx) return measureCtx;
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    measureCtx = canvas.getContext('2d');
    return measureCtx;
  } catch {
    return null;
  }
}

export function estimateDanmakuWidth(text, fontSize = 16) {
  const s = String(text || '');
  if (!s) return Math.ceil(fontSize * 1.5);
  const ctx = getMeasureContext();
  if (ctx) {
    ctx.font = `500 ${fontSize}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    const measured = ctx.measureText(s).width;
    // 预留 28px 描边/字体回退安全余量
    return Math.max(fontSize * 1.5, Math.ceil(measured + 28));
  }
  let units = 0;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    // CJK 与全角字符按 1.15 保守字宽估算，ASCII/半角按 0.68 估算
    units += code > 0x7f ? 1.15 : 0.68;
  }
  return Math.max(fontSize * 1.5, Math.ceil(units * fontSize + 28));
}

/**
 * 暂停感知的墙钟计时器（单位：秒）。
 * 与 CSS animation-play-state: running/paused 一一对应，不受 video.playbackRate 影响。
 */
export function createDanmakuClock(initialRunning = true) {
  let elapsedMs = 0;
  let running = Boolean(initialRunning);
  let lastResumeAt = running ? Date.now() : 0;

  return {
    now() {
      if (running) {
        return (elapsedMs + Math.max(0, Date.now() - lastResumeAt)) / 1000;
      }
      return elapsedMs / 1000;
    },
    pause() {
      if (!running) return;
      elapsedMs += Math.max(0, Date.now() - lastResumeAt);
      running = false;
    },
    resume() {
      if (running) return;
      lastResumeAt = Date.now();
      running = true;
    },
    reset(nextRunning = true) {
      elapsedMs = 0;
      running = Boolean(nextRunning);
      lastResumeAt = running ? Date.now() : 0;
    },
  };
}

export function allocateDanmakuTrack({
  tracks,
  trackCount,
  text,
  fontSize = 16,
  now,
  containerWidth,
  gap = 56,
  allowDelay = false,
}) {
  const safeWidth = Math.max(280, Number(containerWidth) || (typeof window !== 'undefined' ? window.innerWidth : 800));
  const width = estimateDanmakuWidth(text, fontSize);
  // 恒定像素速度（px/s）：确保同屏弹幕匀速移动，彻底消除追尾
  const speed = Math.max(96, Math.min(165, safeWidth / 6.5));
  const travelPx = Math.ceil(safeWidth + width + 48);
  const duration = Number((travelPx / speed).toFixed(3));
  const count = Math.max(1, Math.floor(trackCount) || 1);
  const curNow = Number.isFinite(now) ? now : 0;

  let bestIdx = 0;
  let bestSafeAt = Infinity;

  for (let i = 0; i < count; i += 1) {
    const prev = tracks[i];
    if (!prev) {
      tracks[i] = { startTime: curNow, width, speed, duration };
      return { track: i, duration, travelPx, width, delay: 0 };
    }
    // 1. 右边界间距约束：prev 尾部完全进入舞台 + gap
    const entrySafeTime = prev.startTime + (prev.width + gap) / prev.speed;
    // 2. 左边界防追尾约束：即使容器宽度突变，new 头部抵达左边界前 prev 也已完全离开
    const exitSafeTime = prev.startTime + prev.duration - (safeWidth + 24) / speed;
    const safeAt = Math.max(entrySafeTime, exitSafeTime);

    if (curNow >= safeAt) {
      tracks[i] = { startTime: curNow, width, speed, duration };
      return { track: i, duration, travelPx, width, delay: 0 };
    }
    if (safeAt < bestSafeAt) {
      bestSafeAt = safeAt;
      bestIdx = i;
    }
  }

  if (!allowDelay) {
    return null;
  }

  const delay = Number(Math.max(0, bestSafeAt - curNow).toFixed(3));
  tracks[bestIdx] = { startTime: curNow + delay, width, speed, duration };
  return { track: bestIdx, duration, travelPx, width, delay };
}
