import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { searchAppDev } from './app-search.mjs';
import {
  cancelOrRemoveDownload,
  clearTranscodeCache,
  enqueueDownloads,
  getFfmpegStatus,
  getTranscodeCacheStats,
  listDownloads,
  loadSettings,
  mergeSeriesDownloads,
  saveSettings,
  startFfmpegDownload,
  transcodeToH264,
  validateAndSaveFfmpegPath,
} from './ffmpeg-manager.mjs';
import { fetchComments, fetchDanmaku } from './community.mjs';
import {
  browseHema,
  browseXifan,
  getHemaDetail,
  getHemaPlayUrl,
  getXifanDetail,
  getXifanPlayUrl,
  searchHema,
  searchXifan,
} from './multi-source.mjs';

const require = createRequire(import.meta.url);
const vendorApp = require('./vendor-app/index.cjs');

// 开发态 Node 代理：与 src-tauri/src/hongguo.rs + app_search.rs 保持一致的契约，
// 方便在未安装 Rust 工具链时也能直接 npm run dev 调试 UI 与真实全集播放。
const SITE_ORIGIN = 'https://hongguoduanju.com';
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

function normalizeUrl(raw) {
  const cleaned = String(raw || '')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&');
  if (cleaned.startsWith('//')) return `https:${cleaned}`;
  if (cleaned.startsWith('http://') || cleaned.startsWith('https://')) return cleaned;
  return '';
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0?39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function readRouterData(html) {
  const match = String(html).match(/(?:window\.)?_ROUTER_DATA\s*=\s*(\{)/);
  if (!match) throw new Error('来源页面未返回 _ROUTER_DATA');
  const start = match.index + match[0].length - 1;
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  throw new Error('来源目录数据不完整');
}

async function fetchText(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': WEB_UA, Referer: `${SITE_ORIGIN}/`, 'Accept-Language': 'zh-CN,zh;q=0.9' },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

async function browseCatalog({ category = 'hot-drama', genre = '', page = 1 }) {
  const rankings = ['hot-drama', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama'];
  const isRanking = rankings.includes(category);
  const pg = Math.max(1, Number(page) || 1);
  let url = `${SITE_ORIGIN}/${isRanking ? 'rank' : 'category'}/${category}`;
  if (!isRanking && genre && /^[a-z0-9-]+$/.test(genre)) url += `/${genre}`;
  if (pg > 1) url += `?page=${pg}`;
  const html = await fetchText(url);

  if (isRanking) {
    let data = null;
    for (const s of html.matchAll(/<script\b([^>]*)>/gi)) {
      if (!/mergeLoaderData/.test(s[1])) continue;
      const m = s[1].match(/data-fn-args=(?:"([^"]*)"|'([^']*)')/);
      if (!m) continue;
      try {
        const args = JSON.parse(decodeHtml(m[1] ?? m[2]));
        if (args[0] === `rank_${category}/page` && Array.isArray(args[1])) {
          const content = args[1].find((x) => x.key === 'content');
          if (content?.routerDataFnArgs?.[0]) {
            data = JSON.parse(content.routerDataFnArgs[0]);
            break;
          }
        }
      } catch {}
    }
    const seen = new Set();
    let results = (data?.rankList || [])
      .filter((x) => /^\d{6,}$/.test(String(x.seriesId || '')) && x.title && !seen.has(String(x.seriesId)) && seen.add(String(x.seriesId)))
      .map((x) => ({
        series_id: String(x.seriesId),
        series_title: String(x.title).trim(),
        cover: normalizeUrl(x.cover),
        episode_count: Array.isArray(x.episodeVids) ? x.episodeVids.length : 0,
        tags: Array.isArray(x.tags) ? x.tags.slice(0, 4) : [],
        episode_label: String(x.episode_right_text || '').trim(),
        rank: Number(x.rank) || null,
        heat: String(x.heatText || '').trim(),
        url: `${SITE_ORIGIN}/detail?series_id=${x.seriesId}`,
      }));

    // 当流式 SSR 未包含完整 mergeLoaderData 时，直接解析语义化 <article> 卡片
    if (!results.length) {
      let rankCounter = 0;
      for (const m of html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)) {
        const block = m[1];
        const sidMatch = block.match(/series_id=(\d{6,})/);
        if (!sidMatch || seen.has(sidMatch[1])) continue;
        const sid = sidMatch[1];
        seen.add(sid);
        rankCounter += 1;
        const titleMatch =
          block.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i) ||
          block.match(/aria-label="查看([^"]+)"/);
        const coverMatch = block.match(/<img\b[^>]*\bsrc="([^"]+)"/i);
        const heatMatch = block.match(/([\d.,]+\s*[万亿]?\s*热度)/);
        const title = decodeHtml(String(titleMatch?.[1] || '').replace(/<[^>]*>/g, '').trim());
        if (!title) continue;
        results.push({
          series_id: sid,
          series_title: title,
          cover: normalizeUrl(decodeHtml(coverMatch?.[1] || '')),
          episode_count: 0,
          tags: [],
          episode_label: '',
          rank: rankCounter,
          heat: heatMatch ? heatMatch[1].trim() : '',
          url: `${SITE_ORIGIN}/detail?series_id=${sid}`,
        });
      }
    }
    return { success: true, results, page: pg, total: results.length, total_pages: 1, genres: [], source_url: url };
  }

  const router = readRouterData(html);
  const data = Object.values(router.loaderData || {}).find((v) => v?.categoryRoute?.contentType === category);
  if (!data) throw new Error('来源目录暂不可用');
  const seen = new Set();
  const results = (data.recommendList || [])
    .filter((x) => /^\d{6,}$/.test(String(x.series_id || '')) && x.series_name && !seen.has(String(x.series_id)) && seen.add(String(x.series_id)))
    .map((x) => ({
      series_id: String(x.series_id),
      series_title: String(x.series_name).trim(),
      cover: normalizeUrl(x.series_cover),
      episode_count: Number(x.episode_cnt) || 0,
      tags: Array.isArray(x.tags) ? x.tags.slice(0, 4) : [],
      episode_label: String(x.episode_right_text || '').trim(),
      rank: null,
      heat: '',
      url: `${SITE_ORIGIN}/detail?series_id=${x.series_id}`,
    }));
  const genres = (data.selectorList || []).flatMap((r) => r.items || [])
    .filter((g) => g?.selector_item_id && g?.show_name)
    .map((g) => ({ slug: g.selector_item_id, label: g.show_name }));
  return {
    success: true,
    results,
    page: Number(data.pagination?.pageNum) || pg,
    total: Number(data.pagination?.total) || results.length,
    total_pages: Number(data.pagination?.totalPages) || 1,
    genres,
    source_url: url,
  };
}

async function searchDramas({ keyword = '', page = 1 }) {
  const kw = String(keyword || '').trim();
  if (!kw) throw new Error('请输入搜索关键词');
  const pg = Math.max(1, Number(page) || 1);
  const url = `${SITE_ORIGIN}/api/search/result?aid=8662&query=${encodeURIComponent(kw)}&page=${pg}`;
  const r = await fetch(url, {
    headers: { 'User-Agent': WEB_UA, Referer: `${SITE_ORIGIN}/`, Accept: 'application/json' },
  });
  const data = await r.json();
  const list = data?.data?.search_list || data?.data?.list || data?.search_list || data?.list || [];
  const seen = new Set();
  const results = list
    .map((raw) => raw.video_data || raw.series_info || raw)
    .filter((x) => /^\d{6,}$/.test(String(x.series_id || '')) && (x.series_name || x.title) && !seen.has(String(x.series_id)) && seen.add(String(x.series_id)))
    .map((x) => ({
      series_id: String(x.series_id),
      series_title: String(x.series_name || x.title).trim(),
      cover: normalizeUrl(x.series_cover || x.cover),
      episode_count: Number(x.episode_cnt) || 0,
      tags: Array.isArray(x.tags) ? x.tags.slice(0, 4) : [],
      episode_label: String(x.episode_right_text || '').trim(),
      rank: null,
      heat: String(x.heat_text || x.hot_text || ''),
      url: `${SITE_ORIGIN}/detail?series_id=${x.series_id}`,
    }));
  return { success: true, keyword: kw, results, page: pg, has_more: Boolean(data?.data?.has_more || data?.has_more) };
}

async function getSeriesDetail({ series_id = '' }) {
  const sid = String(series_id || '').trim();
  if (!/^\d{6,}$/.test(sid)) throw new Error('无效的剧集 ID');
  // 优先走 App 端拿完整全集列表（突破网页端仅前 5-8 集限制）
  try {
    return await vendorApp.getFullEpisodeList(sid);
  } catch {}
  const html = await fetchText(`${SITE_ORIGIN}/player/${sid}`);
  const router = readRouterData(html);
  const data =
    router.loaderData?.['player_(series_id)/(vid)/page'] ||
    router.loaderData?.['player_(series_id)/page'] ||
    Object.values(router.loaderData || {}).find((v) => v?.seriesDetail);
  if (!data) throw new Error('未找到剧集详情');
  const detail = data.seriesDetail || data;
  const cover = normalizeUrl(detail.series_cover || '');
  const limit = data.webAccessibleEpisodes ?? detail.web_accessible_episodes ?? null;
  const vids = detail.vid_list || data.vidList || detail.episode_vids || [];
  const episodes = vids
    .map((v, i) => ({
      index: i + 1,
      vid: typeof v === 'object' ? String(v.vid || v.item_id || '') : String(v),
      title: `第 ${i + 1} 集`,
      cover,
      web_available: limit == null ? null : i < Number(limit),
    }))
    .filter((e) => e.vid);
  return {
    success: true,
    series_id: sid,
    series_title: String(detail.series_name || detail.series_title || '未命名短剧').trim(),
    cover,
    intro: String(detail.series_intro || detail.abstract || '').trim(),
    episode_count: Number(detail.episode_cnt) || episodes.length,
    total: episodes.length,
    episodes,
    source: 'web',
  };
}

async function getPlayUrl({ series_id = '', vid = '' }) {
  const sid = String(series_id || '').trim();
  const v = String(vid || '').trim();
  if (!v) throw new Error('无效的分集 ID');
  const urls = /^\d{6,}$/.test(sid)
    ? [`${SITE_ORIGIN}/player/${sid}/${v}`, `${SITE_ORIGIN}/player/_/${v}`]
    : [`${SITE_ORIGIN}/player/_/${v}`];
  for (const u of urls) {
    try {
      const html = await fetchText(u);
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (!/application\/ld\+json/i.test(m[1])) continue;
        try {
          const obj = JSON.parse(m[2]);
          if (obj?.['@type'] === 'VideoObject' && obj.contentUrl) {
            return { success: true, url: normalizeUrl(obj.contentUrl), vid: v, source: 'web', codec: 'h264', has_spade_a: false };
          }
        } catch {}
      }
    } catch {}
  }
  // 网页端未开放时自动回退到 App 端全集取源
  const appPlay = await vendorApp.getFullPlayUrl(sid, v);
  const proxiedUrl = `/__hg_api/stream?url=${encodeURIComponent(appPlay.url)}&ref=${encodeURIComponent(appPlay.referer || 'https://novelquickapp.com/')}`;
  return {
    ...appPlay,
    raw_url: appPlay.url,
    url: proxiedUrl,
  };
}

function isAllowedMediaHost(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'hongguoduanju.com' || h.endsWith('.hongguoduanju.com')
      || h.endsWith('.qznovelvod.com') || h.endsWith('.bytevcloudapi.com')
      || h.endsWith('.snssdk.com') || h.endsWith('.toutiaovod.com')
      || h.endsWith('.douyinvod.com') || h.endsWith('.fqnovel.com')
      || h.endsWith('.bytetos.com');
  } catch {
    return false;
  }
}

async function handleStreamProxy(req, res, params) {
  const target = String(params.url || '');
  if (!isAllowedMediaHost(target)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ success: false, error: '不允许的媒体域名' }));
    return;
  }
  const headers = {
    'User-Agent': WEB_UA,
    Referer: String(params.ref || 'https://novelquickapp.com/'),
  };
  if (req.headers?.range) headers.Range = req.headers.range;
  const upstream = await fetch(target, { headers, redirect: 'follow' });
  res.statusCode = upstream.status;
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const val = upstream.headers.get(h);
    if (val) res.setHeader(h, val);
  }
  if (!upstream.body) {
    res.end();
    return;
  }
  Readable.fromWeb(upstream.body).pipe(res);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function serveLocalVideoFile(req, res, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    res.statusCode = 404;
    res.end('File not found');
    return;
  }
  const stat = fs.statSync(filePath);
  const range = req.headers?.range;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', end - start + 1);
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.statusCode = 200;
    res.setHeader('Content-Length', stat.size);
    fs.createReadStream(filePath).pipe(res);
  }
}

export async function handleDevApi(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const action = url.pathname.replace(/^\/+/, '');
  const params = Object.fromEntries(url.searchParams.entries());
  if (action === 'stream') {
    try {
      await handleStreamProxy(req, res, params);
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ success: false, error: String(err?.message || err) }));
      }
    }
    return;
  }
  if (action === 'local-video') {
    serveLocalVideoFile(req, res, params.path ? decodeURIComponent(params.path) : '');
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    let data;
    if (action === 'browse') {
      const src = params.source || 'hongguo';
      if (src === 'xifan') data = await browseXifan(params);
      else if (src === 'hema') data = await browseHema(params);
      else {
        const res = await browseCatalog(params);
        data = { ...res, source: 'hongguo', results: (res.results || []).map((x) => ({ ...x, source: x.source || 'hongguo' })) };
      }
    } else if (action === 'search') {
      const src = params.source || 'hongguo';
      if (src === 'xifan') data = await searchXifan(params.keyword, params.page);
      else if (src === 'hema') data = await searchHema(params.keyword, params.page);
      else {
        const res = await searchAppDev(params);
        data = { ...res, source: 'hongguo', results: (res.results || []).map((x) => ({ ...x, source: x.source || 'hongguo' })) };
      }
    } else if (action === 'detail') {
      const sid = String(params.series_id || '');
      if (sid.startsWith('xifan:')) data = await getXifanDetail(sid);
      else if (sid.startsWith('hema:')) data = await getHemaDetail(sid);
      else data = await getSeriesDetail(params);
    } else if (action === 'play') {
      const sid = String(params.series_id || '');
      const vid = String(params.vid || '');
      if (vid.startsWith('xifan:') || sid.startsWith('xifan:')) data = await getXifanPlayUrl(vid);
      else if (vid.startsWith('hema:') || sid.startsWith('hema:')) data = await getHemaPlayUrl(vid);
      else data = await getPlayUrl(params);
    } else if (action === 'comments') data = await fetchComments(params);
    else if (action === 'danmaku') data = await fetchDanmaku(params);
    else if (action === 'cache/stats') data = getTranscodeCacheStats();
    else if (action === 'cache/clear') data = await clearTranscodeCache();
    else if (action === 'ffmpeg/status') data = await getFfmpegStatus();
    else if (action === 'ffmpeg/set-path') {
      const body = await readJsonBody(req);
      data = await validateAndSaveFfmpegPath(body.path);
    } else if (action === 'ffmpeg/download') data = startFfmpegDownload();
    else if (action === 'settings/get') data = loadSettings();
    else if (action === 'settings/save') {
      const body = await readJsonBody(req);
      data = saveSettings(body);
    } else if (action === 'downloads/list') data = { success: true, tasks: listDownloads() };
    else if (action === 'downloads/add') {
      const body = await readJsonBody(req);
      const added = enqueueDownloads(Array.isArray(body.items) ? body.items : [], async (sid, vid) => getPlayUrl({ series_id: sid, vid }));
      data = { success: true, added };
    } else if (action === 'downloads/remove') {
      const body = await readJsonBody(req);
      data = { success: cancelOrRemoveDownload(body.id) };
    } else if (action === 'downloads/merge') {
      const body = await readJsonBody(req);
      data = await mergeSeriesDownloads(body.series_id);
    } else if (action === 'transcode') {
      const body = await readJsonBody(req);
      const play = await getPlayUrl({ series_id: body.series_id, vid: body.vid });
      const tc = await transcodeToH264({
        vid: body.vid,
        mediaUrl: play.raw_url || play.url,
        referer: play.referer || 'https://novelquickapp.com/',
      });
      data = {
        ...tc,
        url: `/__hg_api/local-video?path=${encodeURIComponent(tc.file_path)}`,
        codec: 'h264',
        source: play.source,
      };
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false, error: 'Unknown endpoint' }));
      return;
    }
    res.end(JSON.stringify(data));
  } catch (err) {
    res.statusCode = 500;
    res.end(JSON.stringify({ success: false, error: String(err?.message || err) }));
  }
}
