//! 纯 Rust 流式 ISO-BMFF CENC（AES-128-CTR）Range 解密索引与实时转换模块。
//! 首轮仅拉取 512 KiB 探测并解析 `moov`，零落盘实现视频秒开与任意拖动 Range 解密。

use aes::cipher::{generic_array::GenericArray, BlockEncrypt, KeyInit};
use aes::Aes128;
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

use crate::mp4_decrypt::{lower_hevc_level, HevcSample, HevcSampleCursor};

const CENC_PROBE_SIZE: u64 = 512 * 1024;
const CENC_MAX_MOOV_BYTES: u64 = 64 * 1024 * 1024;
const MAX_CENC_SESSIONS: usize = 24;
const CENC_SESSION_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone)]
pub struct BytePatch {
    pub offset: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
pub struct CencSpan {
    pub file_start: u64,
    pub file_end: u64,
    pub iv: [u8; 16],
    pub enc_offset_in_sample: u64,
}

#[derive(Debug, Clone)]
pub struct CachedBlock {
    pub offset: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
struct Mp4Box {
    typ: [u8; 4],
    offset: u64,
    size: u64,
    hdr: u64,
}

impl Mp4Box {
    fn payload_offset(self) -> u64 {
        self.offset + self.hdr
    }
    fn end(self) -> u64 {
        self.offset + self.size
    }
}

#[derive(Debug, Clone, Copy)]
struct TrackEncInfo {
    protected: bool,
    per_sample_iv_size: u8,
    has_const_iv: bool,
    const_iv: [u8; 16],
    hevc_len_bytes: Option<usize>,
}

impl Default for TrackEncInfo {
    fn default() -> Self {
        Self {
            protected: false,
            per_sample_iv_size: 8,
            has_const_iv: false,
            const_iv: [0u8; 16],
            hevc_len_bytes: None,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct SampleLoc {
    offset: u64,
    size: u64,
    desc_idx: u32,
}

#[derive(Debug, Clone, Copy)]
struct SubsampleEntry {
    clear_bytes: u32,
    protected_bytes: u32,
}

#[derive(Debug, Clone)]
struct SencEntry {
    iv: [u8; 16],
    subsamples: Vec<SubsampleEntry>,
}

pub struct CencPlan {
    pub source_url: String,
    pub referer: String,
    pub ua: String,
    pub total_size: u64,
    pub codec: String,
    cipher: Aes128,
    cached: Vec<CachedBlock>,
    patches: Vec<BytePatch>,
    spans: Vec<CencSpan>,
    hevc_samples: Vec<HevcSample>,
}

struct SessionEntry {
    created_at: Instant,
    plan: Arc<CencPlan>,
}

fn sessions() -> &'static RwLock<HashMap<String, SessionEntry>> {
    static MAP: OnceLock<RwLock<HashMap<String, SessionEntry>>> = OnceLock::new();
    MAP.get_or_init(|| RwLock::new(HashMap::new()))
}

pub fn get_cenc_plan(id: &str) -> Option<Arc<CencPlan>> {
    let g = sessions().read().ok()?;
    let entry = g.get(id)?;
    if entry.created_at.elapsed() > CENC_SESSION_TTL {
        return None;
    }
    Some(entry.plan.clone())
}

pub async fn register_cenc_stream(
    source_url: String,
    referer: String,
    ua: String,
    key: [u8; 16],
    client: &Client,
) -> Result<(String, String), String> {
    let plan = CencPlan::init(source_url, referer, ua, key, client).await?;
    let detected_codec = plan.codec.clone();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let arc_plan = Arc::new(plan);

    if let Ok(mut map) = sessions().write() {
        map.retain(|_, v| v.created_at.elapsed() <= CENC_SESSION_TTL);
        if map.len() >= MAX_CENC_SESSIONS {
            if let Some(oldest_key) = map
                .iter()
                .min_by_key(|(_, v)| v.created_at)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest_key);
            }
        }
        map.insert(
            token.clone(),
            SessionEntry {
                created_at: Instant::now(),
                plan: arc_plan,
            },
        );
    }

    let port = crate::ffmpeg::ensure_local_stream_server();
    if port == 0 {
        return Err("本地流媒体服务未启动".to_string());
    }
    Ok((format!("http://127.0.0.1:{port}/cenc?id={token}"), detected_codec))
}

fn read_u16_be(data: &[u8], off: usize) -> Option<u16> {
    let s = data.get(off..off + 2)?;
    Some(u16::from_be_bytes([s[0], s[1]]))
}

fn read_u32_be(data: &[u8], off: usize) -> Option<u32> {
    let s = data.get(off..off + 4)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn read_u64_be(data: &[u8], off: usize) -> Option<u64> {
    let s = data.get(off..off + 8)?;
    Some(u64::from_be_bytes(s.try_into().ok()?))
}

fn parse_box_header(buf: &[u8], file_offset: u64, parent_end: u64) -> Result<Mp4Box, String> {
    if buf.len() < 8 {
        return Err("box 头部数据不足".to_string());
    }
    let size32 = read_u32_be(buf, 0).ok_or("box size 越界")? as u64;
    let typ: [u8; 4] = buf[4..8].try_into().map_err(|_| "box type 越界")?;
    let (size, hdr) = if size32 == 1 {
        if buf.len() < 16 {
            return Err("64-bit box 头部不足".to_string());
        }
        (read_u64_be(buf, 8).ok_or("size64 越界")?, 16u64)
    } else if size32 == 0 {
        (parent_end.saturating_sub(file_offset), 8u64)
    } else {
        (size32, 8u64)
    };
    if size < hdr {
        return Err("无效的 box 长度".to_string());
    }
    Ok(Mp4Box {
        typ,
        offset: file_offset,
        size,
        hdr,
    })
}

fn parse_boxes(buf: &[u8], base_offset: u64) -> Vec<Mp4Box> {
    let mut out = Vec::new();
    let end = base_offset + buf.len() as u64;
    let mut rel = 0usize;
    while rel + 8 <= buf.len() {
        let Ok(b) = parse_box_header(&buf[rel..], base_offset + rel as u64, end) else {
            break;
        };
        if b.size == 0 || b.end() > end {
            break;
        }
        out.push(b);
        rel += b.size as usize;
    }
    out
}

fn parse_content_range_total(cr: &str) -> Option<u64> {
    let (_, total_part) = cr.split_once('/')?;
    let t = total_part.trim();
    if t == "*" || t.is_empty() {
        return None;
    }
    t.parse::<u64>().ok().filter(|&n| n > 0)
}

async fn fetch_range(
    client: &Client,
    url: &str,
    referer: &str,
    ua: &str,
    start: u64,
    end: u64,
) -> Result<(Vec<u8>, u64), String> {
    let mut req = client
        .get(url)
        .header("User-Agent", ua)
        .header("Accept-Encoding", "identity")
        .header("Range", format!("bytes={start}-{end}"));
    if !referer.trim().is_empty() {
        req = req.header("Referer", referer.trim());
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Range 探测请求失败: {e}"))?;
    let status = resp.status().as_u16();
    if status != 206 {
        return Err(format!("上游未返回 206 Partial Content（HTTP {status}）"));
    }
    let cr = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let total = parse_content_range_total(cr).ok_or("缺少有效的 Content-Range 总长度")?;
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取 Range 探测数据失败: {e}"))?;
    if bytes.is_empty() {
        return Err("上游返回空 206 响应".to_string());
    }
    Ok((bytes.to_vec(), total))
}

impl CencPlan {
    pub async fn init(
        source_url: String,
        referer: String,
        ua: String,
        key: [u8; 16],
        client: &Client,
    ) -> Result<Self, String> {
        let cipher = Aes128::new_from_slice(&key).map_err(|e| format!("初始化 AES 失败: {e}"))?;
        let (probe, total_size) =
            fetch_range(client, &source_url, &referer, &ua, 0, CENC_PROBE_SIZE - 1).await?;

        let mut plan = Self {
            source_url,
            referer,
            ua,
            total_size,
            codec: String::new(),
            cipher,
            cached: Vec::new(),
            patches: Vec::new(),
            spans: Vec::new(),
            hevc_samples: Vec::new(),
        };
        plan.add_cached(0, probe);

        let mut pos = 0u64;
        let mut moov_box: Option<Mp4Box> = None;
        let mut moov_buf: Vec<u8> = Vec::new();
        while pos < total_size {
            let hdr_bytes = plan.read_bytes(client, pos, 16.min(total_size - pos)).await?;
            let b = parse_box_header(&hdr_bytes, pos, total_size)?;
            if b.size == 0 || b.end() > total_size {
                return Err("MP4 顶层 box 长度非法".to_string());
            }
            if &b.typ == b"moov" {
                if b.size > CENC_MAX_MOOV_BYTES {
                    return Err("moov box 过大".to_string());
                }
                moov_buf = plan.read_bytes(client, b.offset, b.size).await?;
                plan.add_cached(b.offset, moov_buf.clone());
                moov_box = Some(b);
                break;
            }
            if &b.typ == b"moof" {
                // 分片 fMP4（mvex/moof）交由离线回退路径处理
                return Err("分片 fMP4 走离线解密回退".to_string());
            }
            pos = b.end();
        }

        let Some(moov) = moov_box else {
            return Err("未找到 moov box".to_string());
        };
        plan.parse_moov(&moov_buf, moov)?;
        plan.patches.sort_by_key(|p| p.offset);
        plan.spans.sort_by_key(|s| s.file_start);
        plan.hevc_samples.sort_by_key(|s| s.start);
        Ok(plan)
    }

    fn add_cached(&mut self, offset: u64, data: Vec<u8>) {
        if data.is_empty() {
            return;
        }
        let end = offset + data.len() as u64;
        if self
            .cached
            .iter()
            .any(|b| b.offset <= offset && b.offset + b.data.len() as u64 >= end)
        {
            return;
        }
        self.cached.push(CachedBlock { offset, data });
    }

    pub fn lookup_cached_prefix(&self, offset: u64, max_len: u64) -> Option<&[u8]> {
        if max_len == 0 {
            return None;
        }
        for b in &self.cached {
            let b_end = b.offset + b.data.len() as u64;
            if b.offset <= offset && offset < b_end {
                let rel = (offset - b.offset) as usize;
                let avail = (b_end - offset).min(max_len) as usize;
                return Some(&b.data[rel..rel + avail]);
            }
        }
        None
    }

    async fn read_bytes(&self, client: &Client, offset: u64, len: u64) -> Result<Vec<u8>, String> {
        if len == 0 {
            return Ok(Vec::new());
        }
        if let Some(slice) = self.lookup_cached_prefix(offset, len) {
            if slice.len() as u64 == len {
                return Ok(slice.to_vec());
            }
        }
        let end = offset + len - 1;
        let (data, _) =
            fetch_range(client, &self.source_url, &self.referer, &self.ua, offset, end).await?;
        if (data.len() as u64) < len {
            return Err("上游返回 Range 数据不足".to_string());
        }
        Ok(data[..len as usize].to_vec())
    }

    fn make_free_patch(&mut self, b: Mp4Box) {
        self.patches.push(BytePatch {
            offset: b.offset + 4,
            data: b"free".to_vec(),
        });
    }

    fn parse_moov(&mut self, moov_buf: &[u8], moov: Mp4Box) -> Result<(), String> {
        let moov_off = moov.offset;
        let payload_rel = (moov.payload_offset() - moov_off) as usize;
        let children = parse_boxes(&moov_buf[payload_rel..], moov.payload_offset());
        for child in &children {
            if &child.typ == b"mvex" {
                return Err("检测到 mvex 分片 MP4，走离线解密回退".to_string());
            }
        }
        let mut total_samples = 0usize;
        for child in children {
            if &child.typ == b"trak" {
                total_samples += self.parse_trak(moov_buf, moov_off, child)?;
            }
        }
        if total_samples == 0 {
            return Err("moov 中未解析到有效样本".to_string());
        }
        Ok(())
    }

    fn parse_trak(&mut self, moov_buf: &[u8], moov_off: u64, trak: Mp4Box) -> Result<usize, String> {
        let trak_children = parse_boxes(
            &moov_buf[(trak.payload_offset() - moov_off) as usize..(trak.end() - moov_off) as usize],
            trak.payload_offset(),
        );
        let Some(mdia) = trak_children.into_iter().find(|b| &b.typ == b"mdia") else {
            return Ok(0);
        };
        let mdia_children = parse_boxes(
            &moov_buf[(mdia.payload_offset() - moov_off) as usize..(mdia.end() - moov_off) as usize],
            mdia.payload_offset(),
        );
        let Some(minf) = mdia_children.into_iter().find(|b| &b.typ == b"minf") else {
            return Ok(0);
        };
        let minf_children = parse_boxes(
            &moov_buf[(minf.payload_offset() - moov_off) as usize..(minf.end() - moov_off) as usize],
            minf.payload_offset(),
        );
        let Some(stbl) = minf_children.into_iter().find(|b| &b.typ == b"stbl") else {
            return Ok(0);
        };
        let stbl_children = parse_boxes(
            &moov_buf[(stbl.payload_offset() - moov_off) as usize..(stbl.end() - moov_off) as usize],
            stbl.payload_offset(),
        );

        let mut enc_entries: Vec<TrackEncInfo> = Vec::new();
        let mut stsz_data: Option<&[u8]> = None;
        let mut stsc_data: Option<&[u8]> = None;
        let mut stco_data: Option<&[u8]> = None;
        let mut co64_data: Option<&[u8]> = None;
        let mut senc_data: Option<&[u8]> = None;

        for b in stbl_children {
            let start = (b.payload_offset() - moov_off) as usize;
            let end = (b.end() - moov_off) as usize;
            let payload = &moov_buf[start..end];
            match &b.typ {
                b"stsd" => {
                    enc_entries = self.parse_stsd(moov_buf, moov_off, b)?;
                }
                b"stsz" => stsz_data = Some(payload),
                b"stsc" => stsc_data = Some(payload),
                b"stco" => stco_data = Some(payload),
                b"co64" => co64_data = Some(payload),
                b"senc" => {
                    senc_data = Some(payload);
                    self.make_free_patch(b);
                }
                b"saio" | b"saiz" | b"sgpd" | b"sbgp" => {
                    self.make_free_patch(b);
                }
                _ => {}
            }
        }

        let (Some(stsz), Some(stsc)) = (stsz_data, stsc_data) else {
            return Ok(0);
        };
        let chunk_offs = if let Some(co) = stco_data {
            parse_stco(co)?
        } else if let Some(co64) = co64_data {
            parse_co64(co64)?
        } else {
            return Ok(0);
        };
        let sizes = parse_stsz(stsz)?;
        let stsc_entries = parse_stsc(stsc)?;
        let samples = build_progressive_samples(&sizes, &chunk_offs, &stsc_entries);

        // 收集需要降级 Level 的 HEVC 视频样本
        for s in &samples {
            if let Some(enc) = enc_entries.get(s.desc_idx.saturating_sub(1) as usize) {
                if let Some(len_bytes) = enc.hevc_len_bytes {
                    self.hevc_samples.push(HevcSample {
                        start: s.offset,
                        end: s.offset + s.size,
                        length_bytes: len_bytes,
                    });
                }
            }
        }

        let has_protected = enc_entries.iter().any(|e| e.protected);
        if has_protected {
            let default_enc = enc_entries
                .iter()
                .find(|e| e.protected)
                .copied()
                .unwrap_or_default();
            let senc_entries = if let Some(sd) = senc_data {
                parse_senc(sd, default_enc)?
            } else if default_enc.has_const_iv {
                vec![
                    SencEntry {
                        iv: default_enc.const_iv,
                        subsamples: Vec::new(),
                    };
                    samples.len()
                ]
            } else {
                return Err("加密轨道缺少 senc 且无 constant IV".to_string());
            };
            self.append_sample_spans(&enc_entries, &samples, &senc_entries);
        }

        Ok(samples.len())
    }

    fn parse_stsd(
        &mut self,
        moov_buf: &[u8],
        moov_off: u64,
        stsd: Mp4Box,
    ) -> Result<Vec<TrackEncInfo>, String> {
        let mut out = Vec::new();
        let start = (stsd.payload_offset() - moov_off) as usize;
        let end = (stsd.end() - moov_off) as usize;
        let data = &moov_buf[start..end];
        if data.len() < 8 {
            return Ok(out);
        }
        let count = read_u32_be(data, 4).unwrap_or(0) as usize;
        let mut rel = 8usize;
        for _ in 0..count {
            if rel + 8 > data.len() {
                break;
            }
            let esize = read_u32_be(data, rel).unwrap_or(0) as usize;
            if esize < 8 || rel + esize > data.len() {
                break;
            }
            let entry_file_off = stsd.payload_offset() + rel as u64;
            let etyp: [u8; 4] = data[rel + 4..rel + 8].try_into().unwrap();
            let mut info = TrackEncInfo::default();
            let hdr_size = match &etyp {
                b"encv" | b"hvc1" | b"hev1" | b"avc1" | b"avc3" => 78usize,
                b"enca" | b"mp4a" => 28usize,
                _ => 0usize,
            };
            if hdr_size > 0 && rel + 8 + hdr_size <= rel + esize {
                let child_base = entry_file_off + 8 + hdr_size as u64;
                let children = parse_boxes(
                    &data[rel + 8 + hdr_size..rel + esize],
                    child_base,
                );
                let mut orig_typ = etyp;
                if &etyp == b"encv" || &etyp == b"enca" {
                    let mut sinf_found = false;
                    for c in &children {
                        if &c.typ == b"sinf" {
                            sinf_found = true;
                            let cs = (c.payload_offset() - moov_off) as usize;
                            let ce = (c.end() - moov_off) as usize;
                            let (frma_typ, sinf_info) =
                                parse_sinf(&moov_buf[cs..ce], c.payload_offset())?;
                            info = sinf_info;
                            if frma_typ != [0u8; 4] {
                                orig_typ = frma_typ;
                            } else if &etyp == b"enca" {
                                orig_typ = *b"mp4a";
                            }
                            self.make_free_patch(*c);
                        }
                    }
                    if !sinf_found {
                        if &etyp == b"enca" {
                            orig_typ = *b"mp4a";
                        } else if children.iter().any(|c| &c.typ == b"avcC") {
                            orig_typ = *b"avc1";
                        } else if children.iter().any(|c| &c.typ == b"hvcC") {
                            orig_typ = *b"hvc1";
                        }
                        info.protected = true;
                    }
                    if orig_typ == [0u8; 4] || orig_typ == etyp {
                        if children.iter().any(|c| &c.typ == b"avcC") {
                            orig_typ = *b"avc1";
                        } else if children.iter().any(|c| &c.typ == b"hvcC") {
                            orig_typ = *b"hvc1";
                        } else if &etyp == b"enca" {
                            orig_typ = *b"mp4a";
                        }
                    }
                    // 原地覆盖 encv/enca -> 原始编码类型
                    self.patches.push(BytePatch {
                        offset: entry_file_off + 4,
                        data: orig_typ.to_vec(),
                    });
                }

                if matches!(&orig_typ, b"avc1" | b"avc3") {
                    self.codec = "h264".to_string();
                } else if matches!(&orig_typ, b"hvc1" | b"hev1") {
                    self.codec = "hevc".to_string();
                    let entry_w = read_u16_be(data, rel + 32).unwrap_or(0) as u32;
                    let entry_h = read_u16_be(data, rel + 34).unwrap_or(0) as u32;
                    for c in &children {
                        if &c.typ == b"hvcC" {
                            let ps = (c.payload_offset() - moov_off) as usize;
                            let pe = (c.end() - moov_off) as usize;
                            let mut cfg = moov_buf[ps..pe].to_vec();
                            if let Some(len_bytes) = lower_hevc_level(&mut cfg, entry_w, entry_h) {
                                info.hevc_len_bytes = Some(len_bytes);
                                self.patches.push(BytePatch {
                                    offset: c.payload_offset(),
                                    data: cfg,
                                });
                            }
                        }
                    }
                }
            }
            out.push(info);
            rel += esize;
        }
        Ok(out)
    }

    fn append_sample_spans(
        &mut self,
        enc_entries: &[TrackEncInfo],
        samples: &[SampleLoc],
        senc_entries: &[SencEntry],
    ) {
        for (i, s) in samples.iter().enumerate() {
            let Some(enc) = enc_entries.get(s.desc_idx.saturating_sub(1) as usize) else {
                continue;
            };
            if !enc.protected {
                continue;
            }
            let Some(se) = senc_entries.get(i) else {
                continue;
            };
            if se.subsamples.is_empty() {
                if s.size > 0 {
                    self.spans.push(CencSpan {
                        file_start: s.offset,
                        file_end: s.offset + s.size,
                        iv: se.iv,
                        enc_offset_in_sample: 0,
                    });
                }
            } else {
                let mut cur = s.offset;
                let mut enc_off = 0u64;
                for sub in &se.subsamples {
                    cur += sub.clear_bytes as u64;
                    if sub.protected_bytes > 0 {
                        let pend = (cur + sub.protected_bytes as u64).min(s.offset + s.size);
                        if pend > cur {
                            self.spans.push(CencSpan {
                                file_start: cur,
                                file_end: pend,
                                iv: se.iv,
                                enc_offset_in_sample: enc_off,
                            });
                            enc_off += pend - cur;
                        }
                        cur = pend;
                    }
                }
            }
        }
    }

    /// 创建覆盖 `[start, end)` 的 HEVC 内嵌 VPS/SPS 降级游标。
    pub fn hevc_cursor(&self, start: u64, end: u64) -> (HevcSampleCursor, u64) {
        if self.hevc_samples.is_empty() {
            return (HevcSampleCursor::new(Vec::new()), start);
        }
        let first = self.hevc_samples.partition_point(|s| s.end <= start);
        let mut selected = Vec::new();
        let mut align_start = start;
        for s in &self.hevc_samples[first..] {
            if s.start >= end {
                break;
            }
            if selected.is_empty() && s.start < align_start {
                align_start = s.start;
            }
            selected.push(*s);
        }
        (HevcSampleCursor::new(selected), align_start)
    }

    /// 对位于文件偏移 `file_offset` 的缓冲块原地执行头部补丁与 AES-128-CTR 解密。
    pub fn transform_chunk(&self, buf: &mut [u8], file_offset: u64) {
        if buf.is_empty() {
            return;
        }
        apply_byte_patches(buf, file_offset, &self.patches);
        decrypt_cenc_spans(&self.cipher, buf, file_offset, &self.spans);
    }
}

fn parse_sinf(sinf_payload: &[u8], base_off: u64) -> Result<([u8; 4], TrackEncInfo), String> {
    let mut frma = [0u8; 4];
    let mut info = TrackEncInfo {
        protected: true,
        ..Default::default()
    };
    let children = parse_boxes(sinf_payload, base_off);
    for b in children {
        let s = (b.payload_offset() - base_off) as usize;
        let e = (b.end() - base_off) as usize;
        let data = &sinf_payload[s..e];
        match &b.typ {
            b"frma" if data.len() >= 4 => {
                frma.copy_from_slice(&data[0..4]);
            }
            b"schi" => {
                let schi_ch = parse_boxes(data, b.payload_offset());
                for sb in schi_ch {
                    if &sb.typ == b"tenc" {
                        let ts = (sb.payload_offset() - b.payload_offset()) as usize;
                        let te = (sb.end() - b.payload_offset()) as usize;
                        let td = &data[ts..te];
                        if td.len() >= 24 {
                            // version(1) flags(3) reserved(1) crypt_byte_block/skip(1) isProtected(1) perSampleIVSize(1) KID(16)
                            info.protected = td[6] != 0;
                            info.per_sample_iv_size = td[7];
                            if info.per_sample_iv_size == 0 && td.len() >= 25 {
                                let const_len = td[24] as usize;
                                if const_len > 0 && td.len() >= 25 + const_len {
                                    let copy_len = const_len.min(16);
                                    info.const_iv[..copy_len]
                                        .copy_from_slice(&td[25..25 + copy_len]);
                                    info.has_const_iv = true;
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok((frma, info))
}

fn parse_stsz(data: &[u8]) -> Result<Vec<u32>, String> {
    if data.len() < 12 {
        return Err("stsz 过短".to_string());
    }
    let sample_size = read_u32_be(data, 4).unwrap_or(0);
    let count = read_u32_be(data, 8).unwrap_or(0) as usize;
    if sample_size != 0 {
        return Ok(vec![sample_size; count]);
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let Some(v) = read_u32_be(data, 12 + i * 4) else {
            break;
        };
        out.push(v);
    }
    Ok(out)
}

fn parse_stco(data: &[u8]) -> Result<Vec<u64>, String> {
    if data.len() < 8 {
        return Err("stco 过短".to_string());
    }
    let count = read_u32_be(data, 4).unwrap_or(0) as usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let Some(v) = read_u32_be(data, 8 + i * 4) else {
            break;
        };
        out.push(v as u64);
    }
    Ok(out)
}

fn parse_co64(data: &[u8]) -> Result<Vec<u64>, String> {
    if data.len() < 8 {
        return Err("co64 过短".to_string());
    }
    let count = read_u32_be(data, 4).unwrap_or(0) as usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let Some(v) = read_u64_be(data, 8 + i * 8) else {
            break;
        };
        out.push(v);
    }
    Ok(out)
}

fn parse_stsc(data: &[u8]) -> Result<Vec<(u32, u32, u32)>, String> {
    if data.len() < 8 {
        return Err("stsc 过短".to_string());
    }
    let count = read_u32_be(data, 4).unwrap_or(0) as usize;
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let base = 8 + i * 12;
        let (Some(fc), Some(spc), Some(desc)) = (
            read_u32_be(data, base),
            read_u32_be(data, base + 4),
            read_u32_be(data, base + 8),
        ) else {
            break;
        };
        out.push((fc, spc, desc));
    }
    Ok(out)
}

fn build_progressive_samples(
    sizes: &[u32],
    chunk_offs: &[u64],
    stsc: &[(u32, u32, u32)],
) -> Vec<SampleLoc> {
    let mut out = Vec::with_capacity(sizes.len());
    let mut si = 0usize;
    for (ci, &c_off) in chunk_offs.iter().enumerate() {
        let chunk_num = (ci + 1) as u32;
        let mut spc = 1u32;
        let mut desc = 1u32;
        for &(fc, s, d) in stsc {
            if fc <= chunk_num {
                spc = s;
                desc = d;
            } else {
                break;
            }
        }
        let mut off = c_off;
        for _ in 0..spc {
            if si >= sizes.len() {
                return out;
            }
            let sz = sizes[si] as u64;
            out.push(SampleLoc {
                offset: off,
                size: sz,
                desc_idx: desc,
            });
            off = off.saturating_add(sz);
            si += 1;
        }
    }
    out
}

fn parse_senc(data: &[u8], enc: TrackEncInfo) -> Result<Vec<SencEntry>, String> {
    if data.len() < 8 {
        return Err("senc 过短".to_string());
    }
    let flags = u32::from_be_bytes([0, data[1], data[2], data[3]]);
    let use_subsamples = (flags & 0x02) != 0;
    let count = read_u32_be(data, 4).unwrap_or(0) as usize;
    let iv_size = if enc.per_sample_iv_size == 0 && enc.has_const_iv {
        0usize
    } else if enc.per_sample_iv_size == 16 {
        16usize
    } else {
        8usize
    };
    let mut p = 8usize;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let mut iv = if enc.has_const_iv {
            enc.const_iv
        } else {
            [0u8; 16]
        };
        if iv_size > 0 {
            if p + iv_size > data.len() {
                break;
            }
            iv[..iv_size].copy_from_slice(&data[p..p + iv_size]);
            p += iv_size;
        }
        let mut subsamples = Vec::new();
        if use_subsamples {
            let Some(sub_cnt) = read_u16_be(data, p) else {
                break;
            };
            p += 2;
            subsamples.reserve(sub_cnt as usize);
            for _ in 0..sub_cnt {
                let (Some(clear), Some(prot)) = (read_u16_be(data, p), read_u32_be(data, p + 2))
                else {
                    break;
                };
                p += 6;
                subsamples.push(SubsampleEntry {
                    clear_bytes: clear as u32,
                    protected_bytes: prot,
                });
            }
        }
        out.push(SencEntry { iv, subsamples });
    }
    Ok(out)
}

fn apply_byte_patches(buf: &mut [u8], file_offset: u64, patches: &[BytePatch]) {
    if patches.is_empty() || buf.is_empty() {
        return;
    }
    let buf_end = file_offset + buf.len() as u64;
    let start_idx = patches.partition_point(|pt| pt.offset + pt.data.len() as u64 <= file_offset);
    for pt in &patches[start_idx..] {
        if pt.offset >= buf_end {
            break;
        }
        let pt_end = pt.offset + pt.data.len() as u64;
        let ov_start = file_offset.max(pt.offset);
        let ov_end = buf_end.min(pt_end);
        let dst_s = (ov_start - file_offset) as usize;
        let dst_e = (ov_end - file_offset) as usize;
        let src_s = (ov_start - pt.offset) as usize;
        let src_e = (ov_end - pt.offset) as usize;
        buf[dst_s..dst_e].copy_from_slice(&pt.data[src_s..src_e]);
    }
}

fn add_counter_128(mut iv: [u8; 16], blocks: u64) -> [u8; 16] {
    let lo = u64::from_be_bytes(iv[8..16].try_into().unwrap());
    let (new_lo, overflow) = lo.overflowing_add(blocks);
    iv[8..16].copy_from_slice(&new_lo.to_be_bytes());
    if overflow {
        let hi = u64::from_be_bytes(iv[0..8].try_into().unwrap());
        iv[0..8].copy_from_slice(&hi.wrapping_add(1).to_be_bytes());
    }
    iv
}

fn xor_ctr_at(cipher: &Aes128, data: &mut [u8], iv: [u8; 16], enc_pos: u64) {
    if data.is_empty() {
        return;
    }
    let mut ctr = add_counter_128(iv, enc_pos >> 4);
    let mut pos = 0usize;
    let off = (enc_pos & 15) as usize;
    if off != 0 {
        let mut ks = ctr;
        cipher.encrypt_block(GenericArray::from_mut_slice(&mut ks));
        let take = (16 - off).min(data.len());
        for i in 0..take {
            data[i] ^= ks[off + i];
        }
        pos += take;
        ctr = add_counter_128(ctr, 1);
    }
    while pos < data.len() {
        let mut ks = ctr;
        cipher.encrypt_block(GenericArray::from_mut_slice(&mut ks));
        let take = (data.len() - pos).min(16);
        for i in 0..take {
            data[pos + i] ^= ks[i];
        }
        pos += take;
        ctr = add_counter_128(ctr, 1);
    }
}

fn decrypt_cenc_spans(cipher: &Aes128, buf: &mut [u8], file_offset: u64, spans: &[CencSpan]) {
    if spans.is_empty() || buf.is_empty() {
        return;
    }
    let buf_end = file_offset + buf.len() as u64;
    let start_idx = spans.partition_point(|sp| sp.file_end <= file_offset);
    for sp in &spans[start_idx..] {
        if sp.file_start >= buf_end {
            break;
        }
        let ov_start = file_offset.max(sp.file_start);
        let ov_end = buf_end.min(sp.file_end);
        let enc_pos = sp.enc_offset_in_sample + (ov_start - sp.file_start);
        let s = (ov_start - file_offset) as usize;
        let e = (ov_end - file_offset) as usize;
        xor_ctr_at(cipher, &mut buf[s..e], sp.iv, enc_pos);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_transform_chunk_matches_full_ctr_decrypt_at_unaligned_offsets() {
        let key = [0x11u8; 16];
        let mut iv = [0u8; 16];
        iv[0..8].copy_from_slice(&[0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04]);
        let cipher = Aes128::new_from_slice(&key).unwrap();

        let plaintext: Vec<u8> = (0..100).map(|i| (i * 7 + 3) as u8).collect();
        let mut encrypted = plaintext.clone();
        xor_ctr_at(&cipher, &mut encrypted, iv, 0);

        // 模拟头部 4 字节 patch（把 encv 改成 hvc1）+ 非 16 字节对齐跨块切片解密
        let mut raw = b"XXXXencvYYYY".to_vec();
        raw.extend_from_slice(&encrypted);

        let plan = CencPlan {
            source_url: String::new(),
            referer: String::new(),
            ua: String::new(),
            total_size: raw.len() as u64,
            codec: "hevc".to_string(),
            cipher,
            cached: Vec::new(),
            patches: vec![BytePatch {
                offset: 4,
                data: b"hvc1".to_vec(),
            }],
            spans: vec![CencSpan {
                file_start: 12,
                file_end: 12 + plaintext.len() as u64,
                iv,
                enc_offset_in_sample: 0,
            }],
            hevc_samples: Vec::new(),
        };

        let mut rebuilt = Vec::new();
        let chunk_sizes = [3usize, 4, 10, 7, 13, 19, 5, 51];
        let mut off = 0usize;
        for cs in chunk_sizes {
            if off >= raw.len() {
                break;
            }
            let end = (off + cs).min(raw.len());
            let mut chunk = raw[off..end].to_vec();
            plan.transform_chunk(&mut chunk, off as u64);
            rebuilt.extend_from_slice(&chunk);
            off = end;
        }

        let mut expected = b"XXXXhvc1YYYY".to_vec();
        expected.extend_from_slice(&plaintext);
        assert_eq!(rebuilt, expected);
    }
}
