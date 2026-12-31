import { useEffect } from 'react';

const FOCUSABLE_SELECTOR = '[data-tv-focusable="true"]:not([disabled]):not([aria-disabled="true"])';

function isElementVisible(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
}

export function getFocusableElements(container) {
  const root = container || document;
  return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
}

export function focusFirstIn(container) {
  if (!container) return false;
  const preferred = container.querySelector('[data-tv-autofocus="true"]:not([disabled])');
  if (preferred && isElementVisible(preferred)) {
    preferred.focus({ preventScroll: true });
    preferred.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    return true;
  }
  const items = getFocusableElements(container);
  if (items.length > 0) {
    items[0].focus({ preventScroll: true });
    items[0].scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    return true;
  }
  return false;
}

function findNextElement(current, direction, candidates) {
  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === current) continue;
    const rect = el.getBoundingClientRect();
    const tx = rect.left + rect.width / 2;
    const ty = rect.top + rect.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;

    let primary = 0;
    let secondary = 0;
    let inDirection = false;

    if (direction === 'ArrowRight') {
      inDirection = dx > 6 && (Math.abs(dy) <= Math.max(curRect.height, rect.height) * 1.4 || dx > Math.abs(dy) * 0.65);
      primary = dx;
      secondary = Math.abs(dy);
    } else if (direction === 'ArrowLeft') {
      inDirection = dx < -6 && (Math.abs(dy) <= Math.max(curRect.height, rect.height) * 1.4 || -dx > Math.abs(dy) * 0.65);
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (direction === 'ArrowDown') {
      inDirection = dy > 6 && (Math.abs(dx) <= Math.max(curRect.width, rect.width) * 1.4 || dy > Math.abs(dx) * 0.45);
      primary = dy;
      secondary = Math.abs(dx);
    } else if (direction === 'ArrowUp') {
      inDirection = dy < -6 && (Math.abs(dx) <= Math.max(curRect.width, rect.width) * 1.4 || -dy > Math.abs(dx) * 0.45);
      primary = -dy;
      secondary = Math.abs(dx);
    }

    if (!inDirection) continue;
    const score = primary + secondary * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

/**
 * TV 遥控器方向键焦点导航 hook。
 * - 支持 ArrowUp / ArrowDown / ArrowLeft / ArrowRight 空间就近寻焦
 * - 支持 Escape / Backspace（非输入框） / BrowserBack 触发返回回调
 * - 正在输入框中时，允许 ArrowUp / ArrowDown 移出输入框，保留 ArrowLeft / ArrowRight 编辑文本
 */
export function useTvNavigation({ containerRef, onBack, enabled = true }) {
  useEffect(() => {
    if (!enabled) return undefined;
    let lastBackAt = 0;

    const triggerBackOnce = () => {
      if (!onBack) return;
      const now = Date.now();
      if (now - lastBackAt < 260) return;
      lastBackAt = now;
      onBack();
    };

    const isBackKey = (key, isTextInput) =>
      key === 'Escape' ||
      key === 'BrowserBack' ||
      key === 'GoBack' ||
      (key === 'Backspace' && !isTextInput);

    const handleKeyDown = (e) => {
      const container = containerRef?.current || document.body;
      const active = document.activeElement;
      const tag = String(active?.tagName || '').toLowerCase();
      const isTextInput = tag === 'input' || tag === 'textarea';

      if (isBackKey(e.key, isTextInput)) {
        if (e.repeat) return;
        e.preventDefault();
        triggerBackOnce();
        return;
      }

      const isArrow =
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight';
      if (!isArrow) return;

      if (isTextInput && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        return;
      }

      const candidates = getFocusableElements(container);
      if (candidates.length === 0) return;

      if (!active || !container.contains(active) || !candidates.includes(active)) {
        e.preventDefault();
        focusFirstIn(container);
        return;
      }

      const next = findNextElement(active, e.key, candidates);
      if (next) {
        e.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      }
    };

    const handleKeyUp = (e) => {
      // 兼容部分电视遥控器仅在松开时派发返回键事件
      if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack') {
        if (Date.now() - lastBackAt < 260) return;
        e.preventDefault();
        triggerBackOnce();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [containerRef, onBack, enabled]);
}
