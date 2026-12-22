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
