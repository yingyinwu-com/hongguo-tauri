// FFmpeg 管理器 + 下载队列 + 无损合并 + HEVC → H.264 兼容转码
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const execFileAsync = promisify(execFile);
const ROOT_DIR = process.cwd();
const DATA_DIR = path.join(ROOT_DIR, '.data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const TOOLS_FFMPEG_DIR = path.join(ROOT_DIR, '.tools', 'ffmpeg');
const MANAGED_FFMPEG_BIN = path.join(TOOLS_FFMPEG_DIR, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const TRANSCODE_CACHE_DIR = path.join(DATA_DIR, 'transcode-cache');
const DEFAULT_DOWNLOAD_DIR = path.join(ROOT_DIR, 'downloads');

const FFMPEG_WIN_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';

const DEFAULT_SETTINGS = {
  ffmpegPath: '',
  downloadDir: DEFAULT_DOWNLOAD_DIR,
  autoTranscodeHevc: false,
};

let downloadState = {
  downloading: false,
  progress: 0,
  status: '',
  error: '',
};

const queueTasks = [];
let activeDownloads = 0;
const MAX_CONCURRENT_DOWNLOADS = 2;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export function loadSettings() {
  ensureDir(DATA_DIR);
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch = {}) {
  const next = { ...loadSettings(), ...patch };
  ensureDir(DATA_DIR);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

async function probeFfmpegBinary(bin) {
  if (!bin) return null;
  try {
    const { stdout } = await execFileAsync(bin, ['-version'], { timeout: 4000, windowsHide: true });
    const firstLine = String(stdout || '').split(/\r?\n/)[0] || '';
    const m = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
    return { path: bin, version: m ? m[1] : firstLine.slice(0, 48) };
  } catch {
    return null;
  }
}

/** 按优先级检测可用 FFmpeg：自定义路径 > 按需下载目录 > 系统 PATH */
export async function getFfmpegStatus() {
  const settings = loadSettings();
  let found = null;
  let source = 'none';

  if (settings.ffmpegPath) {
    found = await probeFfmpegBinary(settings.ffmpegPath);
    if (found) source = 'custom';
  }
  if (!found && fs.existsSync(MANAGED_FFMPEG_BIN)) {
    found = await probeFfmpegBinary(MANAGED_FFMPEG_BIN);
    if (found) source = 'managed';
  }
  if (!found) {
    found = await probeFfmpegBinary('ffmpeg');
    if (found) source = 'system';
  }

  return {
    available: Boolean(found),
    source,
    path: found?.path || '',
    version: found?.version || '',
    customPath: settings.ffmpegPath || '',
    managedPath: MANAGED_FFMPEG_BIN,
    downloadState,
  };
}

export async function validateAndSaveFfmpegPath(customPath) {
  const trimmed = String(customPath || '').trim().replace(/^["']|["']$/g, '');
  if (!trimmed) {
    saveSettings({ ffmpegPath: '' });
    return getFfmpegStatus();
  }
  const probe = await probeFfmpegBinary(trimmed);
  if (!probe) {
    throw new Error('指定路径不是有效的 FFmpeg 可执行文件，请检查路径是否正确');
  }
  saveSettings({ ffmpegPath: trimmed });
  return getFfmpegStatus();
}

/** 按需下载官方静态 FFmpeg（Windows Essentials）并解压到 .tools/ffmpeg */
export function startFfmpegDownload() {
  if (downloadState.downloading) return downloadState;
  if (process.platform !== 'win32') {
    downloadState = { downloading: false, progress: 0, status: '', error: '当前自动下载仅支持 Windows，请手动指定本地 FFmpeg 路径' };
    return downloadState;
  }
  downloadState = { downloading: true, progress: 0, status: '正在连接 FFmpeg 下载源...', error: '' };
  void (async () => {
    const tmpZip = path.join(DATA_DIR, 'ffmpeg-download.zip');
    const tmpExtract = path.join(DATA_DIR, 'ffmpeg-extract');
    try {
      ensureDir(DATA_DIR);
      ensureDir(TOOLS_FFMPEG_DIR);
      const resp = await fetch(FFMPEG_WIN_URL, { redirect: 'follow' });
      if (!resp.ok || !resp.body) throw new Error(`下载失败: HTTP ${resp.status}`);
      const total = Number(resp.headers.get('content-length')) || 0;
      let received = 0;
      const out = fs.createWriteStream(tmpZip);
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        out.write(Buffer.from(value));
        if (total > 0) {
          downloadState = {
            downloading: true,
            progress: Math.min(90, Math.round((received / total) * 90)),
            status: `正在下载 ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`,
            error: '',
          };
        }
      }
      await new Promise((res, rej) => { out.end((err) => (err ? rej(err) : res())); });

      downloadState = { downloading: true, progress: 92, status: '正在解压 ffmpeg.exe...', error: '' };
      if (fs.existsSync(tmpExtract)) await fsp.rm(tmpExtract, { recursive: true, force: true });
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', `Expand-Archive -Path '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${tmpExtract.replace(/'/g, "''")}' -Force`],
        { windowsHide: true, timeout: 120000 }
      );
      const findExe = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            const hit = findExe(full);
            if (hit) return hit;
          } else if (ent.name.toLowerCase() === 'ffmpeg.exe') return full;
        }
        return null;
      };
      const exePath = findExe(tmpExtract);
      if (!exePath) throw new Error('解压后未找到 ffmpeg.exe');
      await fsp.copyFile(exePath, MANAGED_FFMPEG_BIN);
      await fsp.rm(tmpZip, { force: true }).catch(() => {});
      await fsp.rm(tmpExtract, { recursive: true, force: true }).catch(() => {});
      downloadState = { downloading: false, progress: 100, status: 'FFmpeg 下载并就绪', error: '' };
    } catch (err) {
      downloadState = { downloading: false, progress: 0, status: '', error: String(err?.message || err) };
      await fsp.rm(tmpZip, { force: true }).catch(() => {});
      await fsp.rm(tmpExtract, { recursive: true, force: true }).catch(() => {});
    }
  })();
  return downloadState;
}

function safeName(name) {
  return String(name || '未命名').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 80) || '未命名';
}

export function listDownloads() {
  return queueTasks.map((t) => ({
    id: t.id,
    series_id: t.series_id,
    series_title: t.series_title,
    episode_index: t.episode_index,
    vid: t.vid,
    status: t.status,
    progress: t.progress,
    bytes: t.bytes,
    total_bytes: t.total_bytes,
    file_path: t.file_path,
    error: t.error,
  }));
}

export function enqueueDownloads(items, resolvePlayUrl) {
  const settings = loadSettings();
  const baseDir = settings.downloadDir || DEFAULT_DOWNLOAD_DIR;
  ensureDir(baseDir);

  const added = [];
  for (const item of items) {
    const exists = queueTasks.find(
      (t) => t.series_id === item.series_id && t.vid === item.vid && ['queued', 'downloading', 'completed'].includes(t.status)
    );
    if (exists) continue;
    const seriesDir = path.join(baseDir, safeName(item.series_title));
    const fileName = `第${String(item.episode_index).padStart(3, '0')}集.mp4`;
    const task = {
      id: crypto.randomUUID(),
      series_id: String(item.series_id),
      series_title: String(item.series_title || '未命名短剧'),
      episode_index: Number(item.episode_index) || 1,
      vid: String(item.vid),
      status: 'queued',
      progress: 0,
      bytes: 0,
      total_bytes: 0,
      file_path: path.join(seriesDir, fileName),
      error: '',
      _abort: null,
    };
    queueTasks.unshift(task);
    added.push(task);
  }
  drainQueue(resolvePlayUrl);
  return added.map(({ _abort, ...rest }) => rest);
}

export function cancelOrRemoveDownload(id) {
  const idx = queueTasks.findIndex((t) => t.id === id);
  if (idx < 0) return false;
  const task = queueTasks[idx];
  if (task._abort) task._abort.abort();
  queueTasks.splice(idx, 1);
  return true;
}

function drainQueue(resolvePlayUrl) {
  while (activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    const next = queueTasks.find((t) => t.status === 'queued');
    if (!next) break;
    activeDownloads += 1;
    next.status = 'downloading';
    const controller = new AbortController();
    next._abort = controller;

    void (async () => {
      try {
        const play = await resolvePlayUrl(next.series_id, next.vid);
        const mediaUrl = play.raw_url || play.url;
        ensureDir(path.dirname(next.file_path));
        const resp = await fetch(mediaUrl, {
          headers: { Referer: play.referer || 'https://novelquickapp.com/' },
          signal: controller.signal,
          redirect: 'follow',
        });
        if (!resp.ok || !resp.body) throw new Error(`下载失败: HTTP ${resp.status}`);
        next.total_bytes = Number(resp.headers.get('content-length')) || 0;
        const tmpFile = `${next.file_path}.part`;
        const out = fs.createWriteStream(tmpFile);
        const reader = resp.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          next.bytes += value.byteLength;
          out.write(Buffer.from(value));
          if (next.total_bytes > 0) {
            next.progress = Math.min(99, Math.round((next.bytes / next.total_bytes) * 100));
          }
        }
        await new Promise((res, rej) => { out.end((err) => (err ? rej(err) : res())); });
        await fsp.rename(tmpFile, next.file_path);
        next.status = 'completed';
        next.progress = 100;
      } catch (err) {
        if (controller.signal.aborted) {
          next.status = 'cancelled';
          next.error = '已取消';
        } else {
          next.status = 'failed';
          next.error = String(err?.message || err);
        }
        await fsp.rm(`${next.file_path}.part`, { force: true }).catch(() => {});
      } finally {
        next._abort = null;
        activeDownloads -= 1;
        drainQueue(resolvePlayUrl);
      }
    })();
  }
}

/** 使用 FFmpeg 将同一部剧已下载的分集无损合并为一个 MP4 */
export async function mergeSeriesDownloads(seriesId) {
  const status = await getFfmpegStatus();
  if (!status.available) {
    throw new Error('未检测到可用 FFmpeg，请先到「设置」中按需下载或指定本地路径');
  }
  const done = queueTasks
    .filter((t) => t.series_id === String(seriesId) && t.status === 'completed' && fs.existsSync(t.file_path))
    .sort((a, b) => a.episode_index - b.episode_index);
  if (done.length < 2) {
    throw new Error('至少需要 2 集已下载完成的分集才能合并');
  }
  const seriesDir = path.dirname(done[0].file_path);
  const listFile = path.join(seriesDir, '.concat-list.txt');
  const outFile = path.join(seriesDir, `${safeName(done[0].series_title)}_全集打包.mp4`);
  const lines = done.map((t) => `file '${t.file_path.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
  await fsp.writeFile(listFile, lines, 'utf8');
  try {
    await execFileAsync(
      status.path,
      ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', outFile],
      { windowsHide: true, timeout: 600000 }
    );
  } finally {
    await fsp.rm(listFile, { force: true }).catch(() => {});
  }
  return { success: true, output_path: outFile, merged_count: done.length };
}

/** 将 HEVC / H.265 分集转码为兼容 H.264 MP4 并本地缓存 */
export async function transcodeToH264({ vid, mediaUrl, referer }) {
  const status = await getFfmpegStatus();
  if (!status.available) {
    throw new Error('未检测到可用 FFmpeg，请先到「设置」中按需下载或指定本地路径');
  }
  ensureDir(TRANSCODE_CACHE_DIR);
  const outPath = path.join(TRANSCODE_CACHE_DIR, `${safeName(vid)}_h264.mp4`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 10240) {
    return { success: true, cached: true, file_path: outPath };
  }
  const tmpPath = `${outPath}.part.mp4`;
  await new Promise((resolve, reject) => {
    const args = [
      '-y',
      '-headers', `Referer: ${referer || 'https://novelquickapp.com/'}\r\n`,
      '-i', mediaUrl,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      tmpPath,
    ];
    const proc = spawn(status.path, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => { stderr += String(chunk); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(tmpPath)) resolve();
      else reject(new Error(`FFmpeg 转码失败 (${code}): ${stderr.slice(-240)}`));
    });
  });
  await fsp.rename(tmpPath, outPath);
  return { success: true, cached: false, file_path: outPath };
}

export function getTranscodeCacheStats() {
  ensureDir(TRANSCODE_CACHE_DIR);
  let files = 0;
  let bytes = 0;
  try {
    for (const ent of fs.readdirSync(TRANSCODE_CACHE_DIR, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const st = fs.statSync(path.join(TRANSCODE_CACHE_DIR, ent.name));
      files += 1;
      bytes += st.size;
    }
  } catch {}
  return { files, bytes };
}

export async function clearTranscodeCache() {
  const before = getTranscodeCacheStats();
  try {
    for (const ent of fs.readdirSync(TRANSCODE_CACHE_DIR, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      await fsp.rm(path.join(TRANSCODE_CACHE_DIR, ent.name), { force: true });
    }
  } catch {}
  return before;
}
