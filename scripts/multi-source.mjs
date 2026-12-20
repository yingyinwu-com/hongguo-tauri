// 多源聚合：西饭短剧（xifan）与河马短剧（hema）目录 / 搜索 / 详情 / 免费分集播放
const XIFAN_API = 'https://xifan-api-cn.youlishipin.com';
const HEMA_ORIGIN = 'https://www.kuaikaw.cn';
const ID_RE = /^[a-zA-Z0-9_-]{1,200}$/;
const NUM_ID_RE = /^\d{1,30}$/;

let xifanGenreCache = null;
let hemaGenreCache = null;

function plainText(v) {
  return String(v || '').replace(/<[^>]*>/g, '').trim();
}

function safeHttps(v) {
  try {
    const u = new URL(String(v || ''));
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch {
    return '';
  }
}

async function fetchJson(url, opts = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHtml(url, opts = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

// ==================== 西饭短剧 ====================
async function xifanRequest(apiPath, params = {}) {
  const qs = new URLSearchParams({
    ...params,
    version: '2001001',
    androidVersionCode: '28',
  });
  const data = await fetchJson(`${XIFAN_API}${apiPath}?${qs.toString()}`, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
  });
  if (data?.ret !== 0 || !data.result || typeof data.result !== 'object') {
    throw new Error('西饭返回数据异常');
  }
  return data.result;
}

function xifanContents(result) {
  return (Array.isArray(result.elements) ? result.elements : []).flatMap((el) =>
    Array.isArray(el?.contents) ? el.contents : []
  );
}

async function xifanGenres(forceRefresh = false) {
  if (!forceRefresh && xifanGenreCache && xifanGenreCache.expires > Date.now()) {
    return xifanGenreCache.items;
  }
  const result = await xifanRequest('/xifan/drama/portalPage', { reqType: 'duanjuCategory' });
  const seen = new Set();
  const items = xifanContents(result)
    .flatMap((item) => {
      const cat = item.categoryItemVo;
      return cat ? (Array.isArray(cat.subCategories) ? cat.subCategories : [cat]) : [];
    })
    .filter((c) => Number.isSafeInteger(c?.categoryId) && c.categoryId > 0 && plainText(c.oppoCategory))
    .map((c) => ({
      slug: `${c.categoryId}-${Buffer.from(c.oppoCategory).toString('hex')}`,
      label: plainText(c.oppoCategory),
      categoryId: c.categoryId,
      version: Number(c.version) || 1,
    }))
    .filter((c) => {
      if (seen.has(c.slug)) return false;
      seen.add(c.slug);
      return true;
    });
  if (!items.length) throw new Error('西饭暂无可用分类');
  xifanGenreCache = { expires: Date.now() + 300000, items };
  return items;
}

function normalizeXifanList(result, page, genres = []) {
  const seen = new Set();
  const results = xifanContents(result)
    .map((item) => item?.duanjuVo)
    .filter((item) => item && ID_RE.test(String(item.source || '')) && ID_RE.test(String(item.duanjuId || '')) && plainText(item.title))
    .map((item) => ({
      series_id: `xifan:${item.source}:${item.duanjuId}`,
      series_title: plainText(item.title),
      cover: safeHttps(item.coverImageUrl),
      episode_count: Number(item.total) || 0,
      tags: Array.isArray(item.categories) ? item.categories.map(plainText).filter(Boolean).slice(0, 4) : [],
      episode_label: item.total ? `共 ${Number(item.total)} 集` : '',
      rank: null,
      heat: '',
      source: 'xifan',
      url: '',
    }))
    .filter((item) => {
      if (seen.has(item.series_id)) return false;
      seen.add(item.series_id);
      return true;
    });
  const hasMore = result.hasMore === true && results.length > 0;
  return {
    success: true,
    results,
    page,
    total: results.length,
    total_pages: hasMore ? page + 1 : page,
    has_more: hasMore,
    genres: genres.map(({ slug, label }) => ({ slug, label })),
    source: 'xifan',
    source_url: '',
  };
}

export async function browseXifan({ genre = '', page = 1 } = {}) {
  const pg = Math.max(1, Number(page) || 1);
  const items = await xifanGenres(false);
  const selected = (genre && items.find((i) => i.slug === genre)) || items.find((i) => i.label === '都市') || items[0];
  const result = await xifanRequest('/xifan/drama/portalPage', {
    reqType: 'aggregationPage',
    offset: String((pg - 1) * 30),
    categoryId: String(selected.categoryId),
    categoryNames: selected.label,
    categoryVersion: String(selected.version),
  });
  return normalizeXifanList(result, pg, items);
}

export async function searchXifan(keyword, page = 1) {
  const kw = String(keyword || '').trim();
  if (!kw) throw new Error('请输入搜索关键词');
  const pg = Math.max(1, Number(page) || 1);
  const result = await xifanRequest('/xifan/search/getSearchList', { keyword: kw, pageIndex: String(pg) });
  return {
    ...normalizeXifanList(result, pg),
    keyword: kw,
    cursor: null,
  };
}

function parseXifanId(raw, isEp = false) {
  const parts = String(raw || '').split(':');
  if (parts[0] !== 'xifan' || parts.length !== (isEp ? 4 : 3) || !parts.slice(1).every((p) => ID_RE.test(p))) {
    throw new Error('西饭剧集编号无效');
  }
  return { source: parts[1], duanjuId: parts[2], episodeId: parts[3], seriesId: parts.slice(0, 3).join(':') };
}

export async function getXifanDetail(seriesId) {
  const { source, duanjuId } = parseXifanId(seriesId);
  const result = await xifanRequest('/xifan/drama/getDuanjuInfo', { source, duanjuId });
  if (!Array.isArray(result.episodeList)) throw new Error('西饭分集数据异常');
  const title = plainText(result.title) || '未命名短剧';
  const cover = safeHttps(result.coverImageUrl);
  const episodes = result.episodeList
    .filter((ep) => ID_RE.test(String(ep?.episodeId || '')))
    .map((ep, idx) => ({
      index: Number(ep.index) || idx + 1,
      vid: `${seriesId}:${ep.episodeId}`,
      title: plainText(ep.title) || `第 ${Number(ep.index) || idx + 1} 集`,
      cover,
      web_available: ep.unlock === true,
      locked: ep.unlock !== true,
      source: 'xifan',
    }))
    .sort((a, b) => a.index - b.index);
  return {
    success: true,
    series_id: seriesId,
    series_title: title,
    cover,
    intro: plainText(result.summary || result.intro || ''),
    episode_count: episodes.length,
    total: episodes.length,
    episodes,
    source: 'xifan',
  };
}

export async function getXifanPlayUrl(vid) {
  const id = parseXifanId(vid, true);
  const result = await xifanRequest('/xifan/drama/getDuanjuInfo', { source: id.source, duanjuId: id.duanjuId });
  const ep = (result.episodeList || []).find((x) => String(x?.episodeId) === id.episodeId);
  if (!ep) throw new Error('未找到该分集');
  if (ep.unlock !== true) {
    throw new Error(`第 ${Number(ep.index) || ''} 集暂需解锁，请在西饭官方端观看`);
  }
  const url = safeHttps(ep.playUrl);
  if (!url) throw new Error('西饭未返回有效播放地址');
  return { success: true, url, vid, source: 'xifan', codec: 'h264', has_spade_a: false, referer: '' };
}

// ==================== 河马短剧 ====================
function parseNextData(html) {
  const m = String(html || '').match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) throw new Error('河马页面数据异常');
  const parsed = JSON.parse(m[1]);
  const props = parsed?.props?.pageProps;
  if (!props || typeof props !== 'object') throw new Error('河马目录数据异常');
  return props;
}

function normalizeHemaBooks(books) {
  const seen = new Set();
  return (Array.isArray(books) ? books : [])
    .filter((b) => b && NUM_ID_RE.test(String(b.bookId || '')) && plainText(b.bookName))
    .map((b) => ({
      series_id: `hema:${b.bookId}`,
      series_title: plainText(b.bookName),
      cover: safeHttps(b.coverWap),
      episode_count: Number(b.totalChapterNum) || 0,
      tags: Array.isArray(b.bookTypeThree) ? b.bookTypeThree.map((t) => plainText(t?.name)).filter(Boolean).slice(0, 4) : [],
      episode_label: b.totalChapterNum ? `共 ${Number(b.totalChapterNum)} 集` : '',
      rank: null,
      heat: '',
      source: 'hema',
      url: `${HEMA_ORIGIN}/drama/${b.bookId}`,
    }))
    .filter((b) => {
      if (seen.has(b.series_id)) return false;
      seen.add(b.series_id);
      return true;
    });
}

const HEMA_HEADERS = {
  'User-Agent': 'Mozilla/5.0',
  pname: 'www.kuaikaw.cn',
  Origin: HEMA_ORIGIN,
  Referer: `${HEMA_ORIGIN}/`,
};

export async function browseHema({ genre = '', page = 1 } = {}) {
  const pg = Math.max(1, Number(page) || 1);
  const slug = String(genre || '0');
  if (!/^\d{1,30}(?:-\d{1,30}){0,15}$/.test(slug)) throw new Error('河马题材无效');
  let firstHtml = null;
  if (!hemaGenreCache || hemaGenreCache.expires <= Date.now()) {
    firstHtml = await fetchHtml(`${HEMA_ORIGIN}/browse`, { headers: { ...HEMA_HEADERS, Accept: 'text/html' } });
    const dir = parseNextData(firstHtml);
    const seen = new Set();
    const items = (dir.typeThreeList || [])
      .filter((t) => Array.isArray(t?.typeThreeIds) && t.typeThreeIds.length > 0 && plainText(t.name))
      .map((t) => ({ slug: t.typeThreeIds.join('-'), label: plainText(t.name) }))
      .filter((t) => {
        if (t.slug === '0' || seen.has(t.slug)) return false;
        seen.add(t.slug);
        return true;
      });
    hemaGenreCache = { items, expires: Date.now() + 300000 };
  }
  const apiPath = slug === '0' && pg === 1 ? '/browse' : `/browse/${slug}${pg > 1 ? `/${pg}` : ''}`;
  const html = apiPath === '/browse' && firstHtml
    ? firstHtml
    : await fetchHtml(`${HEMA_ORIGIN}${apiPath}`, { headers: { ...HEMA_HEADERS, Accept: 'text/html' } });
  const data = parseNextData(html);
  const results = normalizeHemaBooks(data.bookList);
  const hasMore = results.length > 0 && new RegExp(`<a\\b[^>]*\\shref=["']/browse/${slug}/${pg + 1}["']`).test(html);
  return {
    success: true,
    results,
    page: pg,
    total: results.length,
    total_pages: hasMore ? pg + 1 : pg,
    has_more: hasMore,
    genres: hemaGenreCache.items,
    source: 'hema',
    source_url: `${HEMA_ORIGIN}${apiPath}`,
  };
}

export async function searchHema(keyword, page = 1) {
  const kw = String(keyword || '').trim();
  if (!kw) throw new Error('请输入搜索关键词');
  const pg = Math.max(1, Number(page) || 1);
  const resp = await fetchJson(`${HEMA_ORIGIN}/seo/video/6007`, {
    method: 'POST',
    headers: { ...HEMA_HEADERS, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceType: 1, keyword: kw, index: pg }),
  });
  if (resp?.retCode !== 0 || !Array.isArray(resp.data?.bookList)) {
    throw new Error('河马搜索返回异常');
  }
  const results = normalizeHemaBooks(resp.data.bookList);
  const hasMore = resp.data.isMore === 1 && results.length > 0;
  return {
    success: true,
    keyword: kw,
    results,
    page: pg,
    has_more: hasMore,
    cursor: null,
    source: 'hema',
  };
}

function parseHemaId(raw, isEp = false) {
  const parts = String(raw || '').split(':');
  if (parts[0] !== 'hema' || parts.length !== (isEp ? 3 : 2) || !parts.slice(1).every((p) => NUM_ID_RE.test(p))) {
    throw new Error('河马剧集编号无效');
  }
  return { bookId: parts[1], chapterId: parts[2], seriesId: parts.slice(0, 2).join(':') };
}

export async function getHemaDetail(seriesId) {
  const { bookId } = parseHemaId(seriesId);
  const html = await fetchHtml(`${HEMA_ORIGIN}/drama/${bookId}`, {
    headers: { ...HEMA_HEADERS, Accept: 'text/html' },
  });
  const data = parseNextData(html);
  const info = data.bookInfoVo || {};
  const list = Array.isArray(data.chapterList) ? data.chapterList : [];
  const title = plainText(info.bookName) || '未命名短剧';
  const cover = safeHttps(info.coverWap);
  const episodes = list
    .map((ep, idx) => ({
      index: Number(ep.chapterIndex) || idx + 1,
      vid: `${seriesId}:${ep.chapterId}`,
      title: plainText(ep.chapterName) || `第 ${Number(ep.chapterIndex) || idx + 1} 集`,
      cover,
      web_available: ep.isCharge === '0',
      locked: ep.isCharge !== '0',
      source: 'hema',
    }))
    .sort((a, b) => a.index - b.index);
  return {
    success: true,
    series_id: seriesId,
    series_title: title,
    cover,
    intro: plainText(info.introduction || info.abstract || ''),
    episode_count: episodes.length,
    total: episodes.length,
    episodes,
    source: 'hema',
  };
}

export async function getHemaPlayUrl(vid) {
  const id = parseHemaId(vid, true);
  const html = await fetchHtml(`${HEMA_ORIGIN}/drama/${id.bookId}`, {
    headers: { ...HEMA_HEADERS, Accept: 'text/html' },
  });
  const data = parseNextData(html);
  const ep = (data.chapterList || []).find((c) => String(c?.chapterId) === id.chapterId);
  if (!ep) throw new Error('未找到该分集');
  if (ep.isCharge !== '0') {
    throw new Error(`第 ${Number(ep.chapterIndex) || ''} 集暂需解锁，请在河马官方端观看`);
  }
  const url = safeHttps(ep.chapterVideoVo?.mp4720p) || safeHttps(ep.chapterVideoVo?.mp4);
  if (!url) throw new Error('河马未返回有效播放地址');
  return { success: true, url, vid, source: 'hema', codec: 'h264', has_spade_a: false, referer: `${HEMA_ORIGIN}/` };
}
