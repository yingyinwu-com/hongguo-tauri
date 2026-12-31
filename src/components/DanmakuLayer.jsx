import React, { useEffect, useLayoutEffect, useRef } from 'react';

const DanmakuBullet = React.memo(function DanmakuBullet({
  item,
  isPlaying,
  fontSize,
  rowGap,
  topOffset,
  onFinish,
}) {
  const elRef = useRef(null);
  const animRef = useRef(null);
  const isPlayingRef = useRef(isPlaying);
  const onFinishRef = useRef(onFinish);
  isPlayingRef.current = isPlaying;
  onFinishRef.current = onFinish;

  const itemKey = item.key ?? item.id;
  const track = Number(item.track ?? item.row) || 0;
  const rowHeight = Number(item.rowHeight) || fontSize + rowGap;
  const durationSec = Math.max(1, Number(item.duration) || 8);
  const delaySec = Math.max(0, Number(item.delay) || 0);
  const travelPx = Math.max(320, Math.ceil(Number(item.travelPx) || 1200));
  const useWAA = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el || typeof el.animate !== 'function') return undefined;
    const anim = el.animate(
      [
        { transform: 'translate3d(0, 0, 0)' },
        { transform: `translate3d(-${travelPx}px, 0, 0)` },
      ],
      {
        duration: Math.round(durationSec * 1000),
        delay: Math.round(delaySec * 1000),
        easing: 'linear',
        fill: 'forwards',
      }
    );
    animRef.current = anim;
    if (!isPlayingRef.current) {
      try {
        anim.pause();
      } catch {}
    }
    anim.onfinish = () => {
      onFinishRef.current?.(itemKey);
    };
    return () => {
      anim.onfinish = null;
      try {
        anim.cancel();
      } catch {}
      animRef.current = null;
    };
  }, [itemKey, travelPx, durationSec, delaySec]);

  useEffect(() => {
    const anim = animRef.current;
    if (!anim) return;
    try {
      if (isPlaying) anim.play();
      else anim.pause();
    } catch {}
  }, [isPlaying]);

  return (
    <div
      ref={elRef}
      onAnimationEnd={useWAA ? undefined : () => onFinishRef.current?.(itemKey)}
      className={useWAA ? 'absolute font-medium text-white' : 'danmaku-track-item absolute font-medium text-white'}
      style={{
        left: '100%',
        top: `${track * rowHeight + topOffset}px`,
        fontSize: `${fontSize}px`,
        color: item.color || '#FFFFFF',
        whiteSpace: 'nowrap',
        willChange: 'transform',
        textShadow: '0 1px 3px rgba(0, 0, 0, 0.9), 0 0 6px rgba(0, 0, 0, 0.65)',
        ...(useWAA
          ? null
          : {
              '--dm-to': `-${travelPx}px`,
              animationDuration: `${durationSec}s`,
              animationDelay: delaySec ? `${delaySec}s` : undefined,
              animationPlayState: isPlaying ? 'running' : 'paused',
            }),
      }}
    >
      {item.text}
    </div>
  );
});

export default function DanmakuLayer({
  items = [],
  isPlaying = true,
  opacity = 0.85,
  fontSize = 16,
  rowGap = 14,
  topOffset = 6,
  className = '',
  onFinish,
}) {
  if (!items || items.length === 0) return null;
  return (
    <div
      className={`pointer-events-none overflow-hidden ${className}`}
      style={{ opacity }}
    >
      {items.map((item) => (
        <DanmakuBullet
          key={item.key ?? item.id}
          item={item}
          isPlaying={isPlaying}
          fontSize={fontSize}
          rowGap={rowGap}
          topOffset={topOffset}
          onFinish={onFinish}
        />
      ))}
    </div>
  );
}
