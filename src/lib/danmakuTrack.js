/**
 * 防重叠弹幕轨道调度器（基于视频播放时间轴，兼容暂停/倍速与固定线性动画）。
 * 约束：
 * 1. 同一轨道上，后发弹幕进入右边界前，前发弹幕尾部必须已离开右边界 + 安全间距。
 * 2. 若后发弹幕更长（在固定动画时长下速度更快），其在左边界不得追上并覆盖前发弹幕。
 * 3. 若所有轨道当前均拥挤，直接丢弃该条弹幕，严禁强制叠字。
 */

export function estimateDanmakuWidth(text, fontSize = 16) {
  let units = 0;
  for (const ch of String(text || '')) {
    const code = ch.charCodeAt(0);
    // CJK 与全角字符按 1.0 字宽估算，ASCII/半角按 0.6 估算
    units += code > 0x7f ? 1.0 : 0.6;
  }
  return Math.max(fontSize * 1.2, Math.ceil(units * fontSize + 10));
}

export function allocateDanmakuTrack({
  tracks,
  trackCount,
  text,
  fontSize = 16,
  time,
  duration = 9,
  containerWidth,
  gap = 36,
}) {
  const safeWidth = Math.max(320, Number(containerWidth) || (typeof window !== 'undefined' ? window.innerWidth : 800));
  const width = estimateDanmakuWidth(text, fontSize);
  const speed = (width + safeWidth) / duration; // px / s
  const count = Math.max(1, trackCount);

  for (let i = 0; i < count; i += 1) {
    const prev = tracks[i];
    if (!prev) {
      tracks[i] = { startTime: time, width, speed, duration };
      return i;
    }
    // 1. 右边界间距约束：prev 尾部完全进入舞台 + gap
    const entrySafeTime = prev.startTime + (prev.width + gap) / prev.speed;
    // 2. 左边界防追尾约束：new 头部抵达左边界时 prev 必须已完全退出
    const exitSafeTime = prev.startTime + prev.duration - safeWidth / speed;
    if (time >= entrySafeTime && time >= exitSafeTime) {
      tracks[i] = { startTime: time, width, speed, duration };
      return i;
    }
  }
  // 所有轨道都被占用，丢弃避免重叠
  return -1;
}
