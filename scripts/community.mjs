// 对齐源项目 jackotom/hongguo-drama 的 danmaku.js + public-details.js（真实 App 评论/分时弹幕接口）
import { randomBytes } from 'node:crypto';
import { buildQuery, newDeviceId, NONCE_BYTES, signCommentHeaders } from './danmaku-sign.mjs';

const APP_BASE = 'https://api5-normal-sinfonlineb.fqnovel.com';
const APP_UA =
  'com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; ' +
  'Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';

let cachedIdentity = null;
function getIdentity() {
  if (!cachedIdentity) {
    cachedIdentity = { deviceId: newDeviceId(), installId: newDeviceId() };
  }
  return cachedIdentity;
}

function cleanText(text) {
  return String(text || '')
    .replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ')
    .trim();
}

function normalizeColor(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return `#${(value & 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if (/^#[0-9a-f]{6}$/i.test(t)) return t.toUpperCase();
    if (/^#[0-9a-f]{3}$/i.test(t)) return '#' + [...t.slice(1)].map((c) => c + c).join('').toUpperCase();
  }
  return '#FFFFFF';
}

async function postCommentApi({ groupId, commentSource, serverChannel, body, timeoutMs = 12000 }) {
  const stampMs = Date.now();
  const stamp = Math.floor(stampMs / 1000);
  const nonce = randomBytes(NONCE_BYTES);
  const { deviceId, installId } = getIdentity();
  const rawQuery = buildQuery({ stampMs, deviceId, installId });
  const url = `${APP_BASE}/novel/commentapi/comment/list/${encodeURIComponent(groupId)}/v1/?${rawQuery}`;
  const headers = {
    'User-Agent': APP_UA,
    Accept: 'application/json',
    'X-XS-From-Web': '0',
    'Sdk-Version': '2',
    'Content-Type': 'application/json; charset=utf-8',
    'Comment-Source': String(commentSource),
    'Server-Channel': String(serverChannel),
    ...signCommentHeaders({ rawQuery, stamp, nonce }),
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const payload = await resp.json();
    if (payload?.code !== 0 && payload?.code !== '0' && payload?.code !== undefined) {
      throw new Error(`上游返回错误码 ${payload.code}`);
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchComments({ series_id = '', vid = '', limit = 50 } = {}) {
  const sid = String(series_id || '').trim();
  const v = String(vid || '').trim();
  if (!/^\d{6,}$/.test(sid)) {
    return { success: true, series_id: sid, vid: v, comments: [], source: 'none' };
  }
  const groupId = /^\d{6,}$/.test(v) ? v : sid;
  try {
    const payload = await postCommentApi({
      groupId,
      commentSource: 4,
      serverChannel: 18,
      body: {
        comment_source: 4,
        server_channel: 18,
        group_id: groupId,
        group_type: 30,
        comment_type: 4,
        sort: 1,
        count: Math.max(10, Math.min(50, Number(limit) || 30)),
        cursor: '',
        aid: 8662,
        compliance_status: 0,
        business_param: { book_id: sid, need_count: true, req_type: 0, insert_comment_ids: [] },
      },
    });
    const rows = Array.isArray(payload?.data?.data_list) ? payload.data.data_list : [];
    const comments = [];
    for (const row of rows) {
      const comment = row?.comment;
      if (!comment || typeof comment !== 'object') continue;
      const common = comment.common || {};
      if (common.status !== undefined && String(common.status) !== '1') continue;
      const text = cleanText(common.content?.text);
      if (!text) continue;
      const base = common.user_info?.base_info || {};
      const stat = comment.stat || {};
      const created = Number(common.create_timestamp ?? common.create_time) || 0;
      comments.push({
        id: String(comment.comment_id || `${comments.length}-${text.slice(0, 12)}`),
        author: cleanText(base.user_name) || '热心观众',
        avatar: String(base.user_avatar || base.expand_user_avatar || ''),
        content: text,
        likes: Number(stat.digg_count) || 0,
        created_at: created ? created * (created < 1e12 ? 1000 : 1) : 0,
        time_sec: 0,
      });
      if (comments.length >= limit) break;
    }
    return {
      success: true,
      series_id: sid,
      vid: v,
      comments,
      total: Number(payload?.data?.common_list_info?.total) || comments.length,
      source: comments.length ? 'official' : 'empty',
    };
  } catch (err) {
    return { success: true, series_id: sid, vid: v, comments: [], source: 'error', error: String(err?.message || err) };
  }
}

export async function fetchDanmaku({ series_id = '', vid = '', limit = 300 } = {}) {
  const sid = String(series_id || '').trim();
  const v = String(vid || '').trim();
  if (!/^\d{6,}$/.test(sid) || !/^\d{6,}$/.test(v)) {
    return { success: true, series_id: sid, vid: v, items: [], source: 'none' };
  }
  try {
    const payload = await postCommentApi({
      groupId: v,
      commentSource: 601,
      serverChannel: 1000,
      body: {
        comment_source: 601,
        server_channel: 1000,
        group_id: v,
        group_type: 30,
        comment_type: 20,
        sort: 1,
        count: 90,
        cursor: '',
        aid: 8662,
        compliance_status: 0,
        business_param: {
          book_id: sid,
          start_offset_time: 0,
          playlet_item_duration: 3600000,
          need_danmaku_guide_type: [1, 3, 4, 2],
        },
      },
    });
    const rows = Array.isArray(payload?.data?.data_list) ? payload.data.data_list : [];
    const items = [];
    for (const row of rows) {
      const comment = row?.comment;
      if (!comment || typeof comment !== 'object') continue;
      const common = comment.common || {};
      const groupId = String(common.group_id || '');
      if (groupId && groupId !== v) continue;
      if (String(common.status) !== '1') continue;
      const text = cleanText(common.content?.text);
      if (!text || text.length > 200) continue;
      const expand = comment.expand || {};
      const rawMs = expand.offset_time ?? comment.offset_time;
      const ms = Number(rawMs);
      if (!Number.isFinite(ms) || ms < 0) continue;
      const sec = ms / 1000;
      if (sec > 604800) continue;
      const colorRaw = common.content?.color ?? common.color ?? expand.color ?? comment.color;
      items.push({
        id: String(comment.comment_id || `${items.length}-${ms}`),
        text,
        time: sec,
        color: normalizeColor(colorRaw),
        mode: 'scroll',
      });
      if (items.length >= limit) break;
    }
    items.sort((a, b) => a.time - b.time);
    return {
      success: true,
      series_id: sid,
      vid: v,
      items,
      total: items.length,
      source: items.length ? 'official' : 'empty',
    };
  } catch (err) {
    return { success: true, series_id: sid, vid: v, items: [], source: 'error', error: String(err?.message || err) };
  }
}
