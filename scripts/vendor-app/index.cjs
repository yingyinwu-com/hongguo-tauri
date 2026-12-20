// SPDX-License-Identifier: GPL-3.0-only
// 统一封装：使用 Node 原生 fetch 适配 app-source.js，零 axios / 零 Electron 依赖。
const Module = require('node:module');

const fetchAxios = (() => {
  const fn = async (cfg = {}) => {
    const controller = cfg.signal ? null : new AbortController();
    const timeoutMs = Number(cfg.timeout) || 12000;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const r = await fetch(cfg.url, {
        method: cfg.method || 'GET',
        headers: cfg.headers || {},
        body: cfg.data || undefined,
        signal: cfg.signal || controller.signal,
        redirect: 'follow',
      });
      const buf = Buffer.from(await r.arrayBuffer());
      const rt = cfg.responseType || 'json';
      let data;
      if (rt === 'arraybuffer') data = buf;
      else if (rt === 'text') data = buf.toString('utf8');
      else {
        const text = buf.toString('utf8');
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = text;
        }
      }
      const headers = {};
      r.headers.forEach((v, k) => { headers[k] = v; });
      if (r.status >= 400) {
        const err = new Error(`HTTP ${r.status}`);
        err.response = { status: r.status, headers, data };
        throw err;
      }
      return { status: r.status, headers, data };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  fn.get = (url, opts = {}) => fn({ ...opts, url, method: 'GET' });
  fn.post = (url, data, opts = {}) => fn({ ...opts, url, data, method: 'POST' });
  return fn;
})();

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'axios') return fetchAxios;
  return origLoad.apply(this, arguments);
};

const { fetchAppEpisodeList, fetchAppPlayUrl } = require('./app-source');

async function getFullEpisodeList(seriesId) {
  const detail = await fetchAppEpisodeList(String(seriesId));
  if (!detail || !Array.isArray(detail.episodes) || !detail.episodes.length) {
    throw new Error('App 端未返回有效分集列表');
  }
  const cover = detail.cover || detail.episodes[0]?.cover || '';
  const episodes = detail.episodes.map((ep, i) => ({
    index: i + 1,
    vid: String(ep.vid || ep.item_id || ''),
    title: ep.title || `第 ${i + 1} 集`,
    cover: ep.cover || cover,
    web_available: true,
  })).filter((e) => e.vid);

  return {
    success: true,
    series_id: String(detail.series_id || seriesId),
    series_title: String(detail.series_title || '未命名短剧').trim(),
    cover,
    intro: String(detail.intro || detail.description || '').trim(),
    episode_count: Number(detail.episode_count) || episodes.length,
    total: episodes.length,
    episodes,
    source: 'app',
  };
}

async function getFullPlayUrl(seriesId, vid) {
  const res = await fetchAppPlayUrl(String(vid), { seriesId: String(seriesId || '') });
  if (!res?.url) {
    throw new Error('App 端未返回播放直链');
  }
  return {
    success: true,
    url: res.url,
    vid: String(vid),
    source: 'app',
    codec: res.codec || '',
    has_spade_a: Boolean(res.spadeA),
    referer: res.referer || 'https://novelquickapp.com/',
    user_agent: res.userAgent || '',
  };
}

module.exports = { getFullEpisodeList, getFullPlayUrl };
