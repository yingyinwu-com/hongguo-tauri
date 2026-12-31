import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check } from 'lucide-react';

/**
 * 统一自定义毛玻璃下拉选择框（替代原生白底 select）：
 * - 自动适配深色/浅色/护眼墨水主题
 * - 支持播放器深色影院模式（theme="dark"）
 * - 支持点击外部 / Esc 关闭
 */
export default function Select({
  value,
  onChange,
  options = [],
  className = '',
  menuClassName = '',
  theme = 'auto',
  title,
  align = 'left', // left | right
  placement = 'bottom', // bottom | top
  fullWidth = false,
  icon = null,
  iconOnly = false,
  activeDot = false,
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  const selected = options.find((o) => String(o.value) === String(value)) || options[0];
  const isDark = theme === 'dark';
  const resolvedTitle = iconOnly && title ? `${title}：${selected?.label ?? value}` : title;

  useEffect(() => {
    if (!open) return undefined;
    const handleDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handleDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative ${fullWidth ? 'flex w-full' : 'inline-flex'}`} title={resolvedTitle}>
      <button
        type="button"
        aria-label={resolvedTitle}
        onClick={() => setOpen((v) => !v)}
        className={`relative inline-flex items-center rounded-md border text-xs transition-colors outline-none focus:ring-2 focus:ring-primary/40 ${
          iconOnly ? 'justify-center' : 'justify-between gap-1.5'
        } ${
          fullWidth ? 'w-full' : ''
        } ${
          isDark
            ? 'border-white/10 bg-white/10 text-white hover:bg-white/20'
            : 'border-border bg-card text-foreground hover:bg-accent'
        } ${className}`}
      >
        {iconOnly ? (
          <>
            {icon}
            {activeDot && (
              <span className="pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-primary" />
            )}
          </>
        ) : (
          <>
            {icon}
            <span className="truncate">{selected?.label ?? value}</span>
            <ChevronDown className={`h-3 w-3 shrink-0 opacity-70 transition-transform ${open ? 'rotate-180' : ''}`} />
          </>
        )}
      </button>

      {open && (
        <div
          className={`absolute z-[60] max-h-64 overflow-y-auto rounded-xl border p-1 shadow-2xl animate-page-in ${
            iconOnly ? 'min-w-[108px]' : 'min-w-full'
          } ${
            placement === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${
            isDark
              ? 'border-white/15 bg-zinc-900/95 text-zinc-100 shadow-black/70 backdrop-blur-xl'
              : 'border-border/80 bg-card/95 text-foreground shadow-black/25 backdrop-blur-xl'
          } ${menuClassName}`}
        >
          {options.map((opt) => {
            const active = String(opt.value) === String(value);
            return (
              <button
                key={String(opt.value)}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between gap-3 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                  active
                    ? isDark
                      ? 'bg-primary/25 font-medium text-white'
                      : 'bg-primary/12 font-medium text-primary'
                    : isDark
                    ? 'text-zinc-200 hover:bg-white/10'
                    : 'text-foreground hover:bg-accent'
                }`}
              >
                <span>{opt.label}</span>
                {active && <Check className="h-3 w-3 shrink-0 text-primary" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
