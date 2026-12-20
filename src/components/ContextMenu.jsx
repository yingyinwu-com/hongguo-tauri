import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

/**
 * 统一毛玻璃自定义右键菜单：
 * - 自动适应深色/浅色/护眼墨水主题
 * - 自动防溢出视口
 * - 点击外部、滚轮、Esc 自动关闭
 */
export default function ContextMenu({ x, y, items = [], onClose, theme = 'auto' }) {
  const menuRef = useRef(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x;
    let top = y;
    if (left + rect.width + pad > vw) left = Math.max(pad, vw - rect.width - pad);
    if (top + rect.height + pad > vh) top = Math.max(pad, vh - rect.height - pad);
    setPos({ left, top });
  }, [x, y, items.length]);

  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    const handleClose = () => onClose();
    window.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('resize', handleClose);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('resize', handleClose);
    };
  }, [onClose]);

  if (!items.length) return null;

  const isDarkSurface = theme === 'dark';

  return (
    <div
      className="fixed inset-0 z-[100]"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        ref={menuRef}
        style={{ left: pos.left, top: pos.top }}
        onMouseDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        className={`fixed min-w-[184px] overflow-hidden rounded-xl border p-1.5 shadow-2xl backdrop-blur-xl animate-page-in ${
          isDarkSurface
            ? 'border-white/15 bg-zinc-900/95 text-zinc-100 shadow-black/70'
            : 'border-border/80 bg-card/95 text-foreground shadow-black/25'
        }`}
      >
        {items.map((item, idx) => {
          if (item.type === 'divider') {
            return (
              <div
                key={`div-${idx}`}
                className={`my-1 h-px ${isDarkSurface ? 'bg-white/10' : 'bg-border/70'}`}
              />
            );
          }
          const Icon = item.icon;
          return (
            <button
              key={item.key || item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return;
                onClose();
                item.onClick?.();
              }}
              className={`flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                item.danger
                  ? 'text-red-400 hover:bg-red-500/15'
                  : isDarkSurface
                  ? 'text-zinc-100 hover:bg-white/12'
                  : 'text-foreground hover:bg-accent'
              }`}
            >
              <span className="flex items-center gap-2">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {item.checked !== undefined ? (
                    item.checked ? <Check className="h-3.5 w-3.5 text-primary" /> : null
                  ) : Icon ? (
                    <Icon className="h-3.5 w-3.5 opacity-80" />
                  ) : null}
                </span>
                <span className="font-medium">{item.label}</span>
              </span>
              {item.shortcut && (
                <span
                  className={`text-[10px] tabular-nums ${
                    isDarkSurface ? 'text-zinc-400' : 'text-muted-foreground'
                  }`}
                >
                  {item.shortcut}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
