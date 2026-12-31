// 轻量封面 URL LRU 状态缓存（上限 160 条），避免滚动列表反复请求已失败封面并限制内存。

const MAX_ENTRIES = 160;
const stateMap = new Map();

function touch(url, status) {
  if (!url) return;
  if (stateMap.has(url)) stateMap.delete(url);
  stateMap.set(url, status);
  while (stateMap.size > MAX_ENTRIES) {
    const oldest = stateMap.keys().next().value;
    if (oldest !== undefined) stateMap.delete(oldest);
    else break;
  }
}

export function isCoverBroken(url) {
  return Boolean(url) && stateMap.get(url) === 'broken';
}

export function markCoverBroken(url) {
  touch(url, 'broken');
}

export function markCoverLoaded(url) {
  touch(url, 'ok');
}

export function clearCoverCache() {
  stateMap.clear();
}

export function getCoverFallbackUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.includes('~tplv-') && /\.(?:webp|heic|heif)(\?|$)/i.test(s)) {
    const next = s.replace(/\.(?:webp|heic|heif)(\?|$)/i, '.jpeg$1');
    return next !== s ? next : '';
  }
  if (/\.webp(\?|$)/i.test(s)) {
    const next = s.replace(/\.webp(\?|$)/i, '.jpeg$1');
    return next !== s ? next : '';
  }
  return '';
}
