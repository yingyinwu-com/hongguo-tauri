//! 纯 Rust 实现的 CENC-AES-CTR MP4 解密与 spade URL 解密。
//! 1:1 移植自源项目 jackotom/hongguo-drama 的 hongguo.js 与 app-source.js。

use aes::cipher::{block_padding::NoPadding, BlockDecryptMut, BlockEncrypt, KeyInit, KeyIvInit};
use aes::Aes128;
use base64::engine::general_purpose::{STANDARD as B64_STD, STANDARD_NO_PAD as B64_STD_NOPAD};
use base64::Engine as _;
use sha2::{Digest as _, Sha512};

type Aes128CbcDec = cbc::Decryptor<Aes128>;

const SPADE_URL_CONSTANTS_HEX: &str = "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58";

fn decode_b64_flexible(raw: &str) -> Result<Vec<u8>, String> {
    let cleaned = raw
        .trim()
        .replace('-', "+")
        .replace('_', "/")
        .replace('\n', "")
        .replace('\r', "");
    if cleaned.is_empty() {
        return Err("Base64 输入为空".to_string());
    }
    let no_pad = cleaned.trim_end_matches('=');
    let pad_len = (4 - (no_pad.len() % 4)) % 4;
    let mut padded = String::with_capacity(no_pad.len() + pad_len);
    padded.push_str(no_pad);
    for _ in 0..pad_len {
        padded.push('=');
    }
    B64_STD
        .decode(&padded)
        .or_else(|_| B64_STD_NOPAD.decode(no_pad))
        .map_err(|e| format!("Base64 解码失败: {e}"))
}

/// 将 `spade_a` 派生为 16 字节 AES-128 解密密钥。
pub fn derive_key(spade_a: &str) -> Result<[u8; 16], String> {
    if spade_a.trim().is_empty() {
        return Err("spade_a 为空".to_string());
    }
    let buf = decode_b64_flexible(spade_a)?;
    let len = buf.len();
    if len < 3 {
        return Err("spade_a 长度过短".to_string());
    }

    let key0 = (buf[0] ^ buf[1] ^ buf[2]) as isize;
    let mut w22 = (len as isize) - key0 + 0x2f;
    let max_w22 = (len - 1) as isize;
    if w22 > max_w22 {
        w22 = max_w22;
    }
    if w22 < 33 {
        return Err("spade_a 密钥长度无效".to_string());
    }
    let w22_usize = w22 as usize;

    let mut x21 = buf[1..1 + w22_usize].to_vec();
    let mut w11: u8 = 0x55;
    let mut w12: u8 = 0xfa;
    let w10: u8 = 0xeb;
    for (i, byte) in x21.iter_mut().enumerate() {
        let w13 = *byte;
        let pc = i.count_ones() as u8;
        let w14 = if (i & 1) == 0 { w12 } else { w11 };
        if (i & 1) == 1 {
            w11 = w13;
        } else {
            w12 = w13;
        }
        let w13_xor = w14 ^ w13;
        let w14_sub = w10.wrapping_sub(pc);
        *byte = w14_sub.wrapping_add(w13_xor);
    }

    let mut key_hex_bytes: Option<&[u8]> = None;
    let c0 = x21[0];
    let hval_opt = if (0x30..=0x39).contains(&c0) {
        Some((c0 - 0x30) as isize)
    } else if (0x61..=0x7a).contains(&c0) {
        Some((c0 - 0x57) as isize)
    } else {
        None
    };
    if let Some(hval) = hval_opt {
        let w9 = (w22_usize as isize) - hval;
        if w9 >= 2 {
            let end = 1 + (w9 as usize) - 1;
            if end <= x21.len() {
                let slice = &x21[1..end];
                if slice.len() == 32 && slice.iter().all(|b| b.is_ascii_hexdigit()) {
                    key_hex_bytes = Some(slice);
                }
            }
        }
    }

    let hex_slice = match key_hex_bytes {
        Some(s) => s,
        None => {
            if x21.len() < 33 {
                return Err("spade_a 派生数据不足".to_string());
            }
            let fallback = &x21[1..33];
            if !fallback.iter().all(|b| b.is_ascii_hexdigit()) {
                return Err("spade_a 派生密钥格式无效".to_string());
            }
            fallback
        }
    };

    let hex_str = std::str::from_utf8(hex_slice).map_err(|_| "密钥非 ASCII 十六进制".to_string())?;
    let decoded = hex::decode(hex_str).map_err(|e| format!("密钥十六进制解码失败: {e}"))?;
    decoded
        .try_into()
        .map_err(|_| "派生密钥长度不是 16 字节".to_string())
}

/// 解密 `fallback_api` 返回的 `key_seed` 加密播放 URL。
pub fn decrypt_spade_url(encoded: &str, key_seed_b64: &str) -> Result<String, String> {
    let trimmed = encoded.trim();
    if trimmed.is_empty() {
        return Err("加密 URL 为空".to_string());
    }
    let raw = decode_b64_flexible(trimmed)?;
    if raw.len() < 20 {
        return Err("spade URL 密文过短".to_string());
    }
    if raw[0] != 0xa8 || raw[2] != 0x01 || raw[3] != 0x00 {
        return Err("spade URL 头部格式不匹配".to_string());
    }
    let cipher_len = ((raw.len() - 4) / 16) * 16;
    if cipher_len == 0 {
        return Err("spade URL 密文无完整 AES 块".to_string());
    }

    let seed = decode_b64_flexible(key_seed_b64)?;
    let constants = hex::decode(SPADE_URL_CONSTANTS_HEX).map_err(|e| e.to_string())?;

    let h1 = Sha512::digest(&seed);
    let mut hasher2 = Sha512::new();
    hasher2.update(h1);
    hasher2.update(&constants);
    let h2 = hasher2.finalize();

    let key = &h2[0..16];
    let iv = &h2[16..32];

    let mut buf = raw[4..4 + cipher_len].to_vec();
    let decipher = Aes128CbcDec::new_from_slices(key, iv).map_err(|e| e.to_string())?;
    let plain_slice = decipher
        .decrypt_padded_mut::<NoPadding>(&mut buf)
        .map_err(|e| format!("spade URL AES 解密失败: {e}"))?;

    let mut end = plain_slice.len();
    if end > 0 {
        let padding = plain_slice[end - 1] as usize;
        if (1..=16).contains(&padding) && padding <= end {
            end -= padding;
        }
    }
    while end > 0 && plain_slice[end - 1] == 0 {
        end -= 1;
    }

    String::from_utf8(plain_slice[..end].to_vec()).map_err(|e| format!("解密后 URL 非法 UTF-8: {e}"))
}

fn read_u32_be(data: &[u8], off: usize) -> Option<u32> {
    let slice = data.get(off..off + 4)?;
    Some(u32::from_be_bytes(slice.try_into().ok()?))
}

fn read_u64_be(data: &[u8], off: usize) -> Option<u64> {
    let slice = data.get(off..off + 8)?;
    Some(u64::from_be_bytes(slice.try_into().ok()?))
}

fn decrypt_sample_in_place(cipher: &Aes128, nonce8: &[u8], target: &mut [u8]) {
    if target.is_empty() || nonce8.len() < 8 {
        return;
    }
    let mut k: u64 = 0;
    let mut pos = 0usize;
    while pos < target.len() {
        let mut blk = [0u8; 16];
        blk[0..8].copy_from_slice(&nonce8[0..8]);
        blk[8..16].copy_from_slice(&k.to_be_bytes());
        let block = aes::cipher::generic_array::GenericArray::from_mut_slice(&mut blk);
        cipher.encrypt_block(block);
        let take = (target.len() - pos).min(16);
        for i in 0..take {
            target[pos + i] ^= blk[i];
        }
        pos += take;
        k += 1;
    }
}

#[derive(Clone)]
struct Mp4Box {
    typ: [u8; 4],
    off: usize,
    size: usize,
    hdr: usize,
    children: Option<Vec<Mp4Box>>,
}

fn is_container(typ: &[u8; 4]) -> bool {
    matches!(
        typ,
        b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" | b"edts" | b"dinf" | b"udta" | b"meta"
    )
}

fn parse_boxes(data: &[u8], start: usize, end: usize) -> Vec<Mp4Box> {
    let mut boxes = Vec::new();
    let mut off = start;
    while off + 8 <= end && off + 8 <= data.len() {
        let Some(size32) = read_u32_be(data, off) else {
            break;
        };
        let Ok(typ) = <[u8; 4]>::try_from(&data[off + 4..off + 8]) else {
            break;
        };
        let (size, hdr) = if size32 == 1 {
            let Some(size64) = read_u64_be(data, off + 8) else {
                break;
            };
            (size64 as usize, 16usize)
        } else if size32 == 0 {
            (end.saturating_sub(off), 8usize)
        } else {
            (size32 as usize, 8usize)
        };
        if size < hdr || off.checked_add(size).map(|e| e > end || e > data.len()).unwrap_or(true) {
            break;
        }
        let children = if is_container(&typ) {
            Some(parse_boxes(data, off + hdr, off + size))
        } else {
            None
        };
        boxes.push(Mp4Box {
            typ,
            off,
            size,
            hdr,
            children,
        });
        off += size;
    }
    boxes
}

fn collect_boxes_by_type<'a>(boxes: &'a [Mp4Box], target: &[u8; 4], out: &mut Vec<&'a Mp4Box>) {
    for b in boxes {
        if &b.typ == target {
            out.push(b);
        }
        if let Some(ref ch) = b.children {
            collect_boxes_by_type(ch, target, out);
        }
    }
}

fn find_child<'a>(boxes: &'a [Mp4Box], target: &[u8; 4]) -> Option<&'a Mp4Box> {
    boxes.iter().find(|b| &b.typ == target)
}

fn prune_box(b: &Mp4Box) -> Mp4Box {
    let children = b.children.as_ref().map(|ch| {
        ch.iter()
            .filter(|c| !matches!(&c.typ, b"senc" | b"saio" | b"saiz" | b"sgpd" | b"sbgp"))
            .map(prune_box)
            .collect()
    });
    Mp4Box {
        typ: b.typ,
        off: b.off,
        size: b.size,
        hdr: b.hdr,
        children,
    }
}

fn patch_stsd(data: &[u8], b: &Mp4Box) -> Result<Vec<u8>, String> {
    let content = b.off + 8;
    let count = read_u32_be(data, content + 4).ok_or("stsd count 越界")? as usize;
    let box_end = b.off + b.size;
    let mut p = content + 8;
    let mut entries: Vec<Vec<u8>> = Vec::with_capacity(count);

    for _ in 0..count {
        if p + 8 > box_end || p + 8 > data.len() {
            break;
        }
        let esize = read_u32_be(data, p).ok_or("stsd entry size 越界")? as usize;
        if esize < 8 || p + esize > box_end || p + esize > data.len() {
            break;
        }
        let etyp = &data[p + 4..p + 8];
        if etyp == b"encv" || etyp == b"enca" {
            let hdr_size = if etyp == b"encv" { 78usize } else { 28usize };
            if p + 8 + hdr_size > p + esize {
                entries.push(data[p..p + esize].to_vec());
                p += esize;
                continue;
            }
            let children = parse_boxes(data, p + 8 + hdr_size, p + esize);
            let new_type: [u8; 4] = if etyp == b"encv" {
                let mut original: Option<[u8; 4]> = None;
                if let Some(sinf) = find_child(&children, b"sinf") {
                    let sinf_ch = parse_boxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size);
                    if let Some(frma) = find_child(&sinf_ch, b"frma") {
                        if frma.size == frma.hdr + 4 && frma.off + frma.size <= data.len() {
                            if let Ok(arr) = <[u8; 4]>::try_from(&data[frma.off + frma.hdr..frma.off + frma.size]) {
                                original = Some(arr);
                            }
                        }
                    }
                }
                let has_avc = children.iter().any(|c| &c.typ == b"avcC");
                let has_hevc = children.iter().any(|c| &c.typ == b"hvcC");
                let picked = original.or_else(|| {
                    if has_avc && !has_hevc {
                        Some(*b"avc1")
                    } else if has_hevc && !has_avc {
                        Some(*b"hvc1")
                    } else {
                        None
                    }
                });
                let Some(t) = picked else {
                    return Err("无法确定加密视频的原始编码格式".to_string());
                };
                if !matches!(&t, b"avc1" | b"avc3" | b"hvc1" | b"hev1") {
                    return Err("不支持的加密视频原始编码格式".to_string());
                }
                if (t.starts_with(b"avc") && (!has_avc || has_hevc))
                    || (t.starts_with(b"h") && (!has_hevc || has_avc))
                {
                    return Err("视频编码盒与原始格式标识不一致".to_string());
                }
                t
            } else {
                *b"mp4a"
            };

            let mut full_entry = Vec::with_capacity(esize);
            full_entry.extend_from_slice(&0u32.to_be_bytes());
            full_entry.extend_from_slice(&new_type);
            full_entry.extend_from_slice(&data[p + 8..p + 8 + hdr_size]);
            for child in children {
                if &child.typ != b"sinf" && child.off + child.size <= data.len() {
                    full_entry.extend_from_slice(&data[child.off..child.off + child.size]);
                }
            }
            let total_len = full_entry.len() as u32;
            full_entry[0..4].copy_from_slice(&total_len.to_be_bytes());
            entries.push(full_entry);
        } else {
            entries.push(data[p..p + esize].to_vec());
        }
        p += esize;
    }

    let mut full_stsd = Vec::with_capacity(b.size);
    if b.off + 16 > data.len() {
        return Err("stsd 头部越界".to_string());
    }
    full_stsd.extend_from_slice(&data[b.off..content + 8]);
    full_stsd[12..16].copy_from_slice(&(entries.len() as u32).to_be_bytes());
    for entry in entries {
        full_stsd.extend_from_slice(&entry);
    }
    let stsd_len = full_stsd.len() as u32;
    full_stsd[0..4].copy_from_slice(&stsd_len.to_be_bytes());
    Ok(full_stsd)
}

fn serialize_box(
    data: &[u8],
    b: &Mp4Box,
    patches: &std::collections::HashMap<usize, Vec<u8>>,
) -> Vec<u8> {
    if let Some(patched) = patches.get(&b.off) {
        return patched.clone();
    }
    match b.children {
        None => data[b.off..b.off + b.size].to_vec(),
        Some(ref children) => {
            let mut body = Vec::new();
            for c in children {
                body.extend_from_slice(&serialize_box(data, c, patches));
            }
            let mut out = Vec::with_capacity(b.hdr + body.len());
            out.extend_from_slice(&data[b.off..b.off + b.hdr]);
            if b.hdr == 8 {
                let total = (8 + body.len()) as u32;
                out[0..4].copy_from_slice(&total.to_be_bytes());
            } else {
                let total = (16 + body.len()) as u64;
                out[0..4].copy_from_slice(&1u32.to_be_bytes());
                out[8..16].copy_from_slice(&total.to_be_bytes());
            }
            out.extend_from_slice(&body);
            out
        }
    }
}

fn rebuild_moov(data: &mut [u8], moov: &Mp4Box) -> Result<Vec<u8>, String> {
    let tree = prune_box(moov);
    let mut patches = std::collections::HashMap::new();

    let mut stsd_boxes = Vec::new();
    if let Some(ref ch) = tree.children {
        collect_boxes_by_type(ch, b"stsd", &mut stsd_boxes);
    }
    for stsd in stsd_boxes {
        let patched = patch_stsd(data, stsd)?;
        patches.insert(stsd.off, patched);
    }

    let first = serialize_box(data, &tree, &patches);
    let delta = moov.size as i64 - first.len() as i64;
    let threshold = (moov.off + moov.size) as u64;

    if delta != 0 {
        let mut stco_list = Vec::new();
        let mut co64_list = Vec::new();
        if let Some(ref ch) = tree.children {
            collect_boxes_by_type(ch, b"stco", &mut stco_list);
            collect_boxes_by_type(ch, b"co64", &mut co64_list);
        }
        for stco in stco_list {
            if let Some(nc) = read_u32_be(data, stco.off + 12) {
                for i in 0..nc as usize {
                    let pos = stco.off + 16 + i * 4;
                    if pos + 4 > stco.off + stco.size || pos + 4 > data.len() {
                        break;
                    }
                    if let Some(v) = read_u32_be(data, pos) {
                        if (v as u64) >= threshold {
                            let adjusted = (v as i64 - delta).max(0) as u32;
                            data[pos..pos + 4].copy_from_slice(&adjusted.to_be_bytes());
                        }
                    }
                }
            }
        }
        for co64 in co64_list {
            if let Some(nc) = read_u32_be(data, co64.off + 12) {
                for i in 0..nc as usize {
                    let pos = co64.off + 16 + i * 8;
                    if pos + 8 > co64.off + co64.size || pos + 8 > data.len() {
                        break;
                    }
                    if let Some(v) = read_u64_be(data, pos) {
                        if v >= threshold {
                            let adjusted = (v as i128 - delta as i128).max(0) as u64;
                            data[pos..pos + 8].copy_from_slice(&adjusted.to_be_bytes());
                        }
                    }
                }
            }
        }
        return Ok(serialize_box(data, &tree, &patches));
    }

    Ok(first)
}

/// 解密 CENC-AES-CTR 加密的 MP4 字节流，返回重建 `moov` 后的标准明文 MP4。
pub fn decrypt_mp4_buffer(mut data: Vec<u8>, key: &[u8; 16]) -> Result<Vec<u8>, String> {
    let total = data.len();
    let top = parse_boxes(&data, 0, total);
    let moov = top
        .iter()
        .find(|b| &b.typ == b"moov")
        .cloned()
        .ok_or_else(|| "MP4 中未找到 moov box".to_string())?;

    let mut stbls = Vec::new();
    collect_boxes_by_type(&top, b"stbl", &mut stbls);

    struct TrackDec {
        sizes: Vec<usize>,
        offs: Vec<usize>,
        ivs: Vec<[u8; 8]>,
    }

    let mut tracks: Vec<TrackDec> = Vec::new();
    for stbl in stbls {
        let Some(ref ch) = stbl.children else {
            continue;
        };
        let Some(stsz) = find_child(ch, b"stsz") else {
            continue;
        };
        let Some(stsc) = find_child(ch, b"stsc") else {
            continue;
        };
        let stco = find_child(ch, b"stco");
        let co64 = find_child(ch, b"co64");
        if stco.is_none() && co64.is_none() {
            continue;
        }
        let senc = find_child(ch, b"senc");

        let (Some(ss), Some(n)) = (
            read_u32_be(&data, stsz.off + 12),
            read_u32_be(&data, stsz.off + 16),
        ) else {
            continue;
        };
        let n = n as usize;
        let mut sizes = Vec::with_capacity(n);
        if ss == 0 {
            for i in 0..n {
                let pos = stsz.off + 20 + i * 4;
                let Some(s) = read_u32_be(&data, pos) else {
                    break;
                };
                sizes.push(s as usize);
            }
        } else {
            sizes.resize(n, ss as usize);
        }

        let mut chunk_offs: Vec<usize> = Vec::new();
        if let Some(stco_b) = stco {
            if let Some(nc) = read_u32_be(&data, stco_b.off + 12) {
                for i in 0..nc as usize {
                    let pos = stco_b.off + 16 + i * 4;
                    let Some(v) = read_u32_be(&data, pos) else {
                        break;
                    };
                    chunk_offs.push(v as usize);
                }
            }
        } else if let Some(co64_b) = co64 {
            if let Some(nc) = read_u32_be(&data, co64_b.off + 12) {
                for i in 0..nc as usize {
                    let pos = co64_b.off + 16 + i * 8;
                    let Some(v) = read_u64_be(&data, pos) else {
                        break;
                    };
                    chunk_offs.push(v as usize);
                }
            }
        }
        let nc = chunk_offs.len();

        let ns = read_u32_be(&data, stsc.off + 12).unwrap_or(0) as usize;
        let mut stsc_tab: Vec<(usize, usize)> = Vec::with_capacity(ns);
        for i in 0..ns {
            let base = stsc.off + 16 + i * 12;
            let (Some(fc), Some(spc)) = (read_u32_be(&data, base), read_u32_be(&data, base + 4)) else {
                break;
            };
            stsc_tab.push((fc as usize, spc as usize));
        }

        let mut ivs: Vec<[u8; 8]> = Vec::new();
        if let Some(senc_b) = senc {
            let sc = read_u32_be(&data, senc_b.off + 12).unwrap_or(0) as usize;
            let senc_end = (senc_b.off + senc_b.size).min(data.len());
            for i in 0..sc {
                let pos = senc_b.off + 16 + i * 8;
                if pos + 8 > senc_end {
                    break;
                }
                if let Ok(iv) = <[u8; 8]>::try_from(&data[pos..pos + 8]) {
                    ivs.push(iv);
                }
            }
        }

        let mut chunk_spc = vec![1usize; nc];
        for i in 0..stsc_tab.len() {
            let (fc, spc) = stsc_tab[i];
            let nxt = if i + 1 < stsc_tab.len() {
                stsc_tab[i + 1].0
            } else {
                nc + 1
            };
            let start_ci = fc.saturating_sub(1);
            let end_ci = nxt.saturating_sub(1).min(nc);
            for slot in chunk_spc.iter_mut().take(end_ci).skip(start_ci) {
                *slot = spc;
            }
        }

        let mut sample_offs = Vec::with_capacity(sizes.len());
        let mut si = 0usize;
        for (ci, &c_off) in chunk_offs.iter().enumerate() {
            let mut off = c_off;
            let spc = chunk_spc[ci];
            for _ in 0..spc {
                if si >= sizes.len() {
                    break;
                }
                sample_offs.push(off);
                off = off.saturating_add(sizes[si]);
                si += 1;
            }
        }

        tracks.push(TrackDec {
            sizes,
            offs: sample_offs,
            ivs,
        });
    }

    let cipher = Aes128::new_from_slice(key).map_err(|e| e.to_string())?;
    for track in &tracks {
        for (i, &off) in track.offs.iter().enumerate() {
            if i >= track.ivs.len() || i >= track.sizes.len() {
                break;
            }
            let sz = track.sizes[i];
            if off.checked_add(sz).map(|e| e <= total).unwrap_or(false) {
                decrypt_sample_in_place(&cipher, &track.ivs[i], &mut data[off..off + sz]);
            }
        }
    }

    let new_moov = rebuild_moov(&mut data, &moov)?;

    let mut out = Vec::with_capacity(total);
    let mut off = 0usize;
    while off + 8 <= total {
        let Some(size32) = read_u32_be(&data, off) else {
            break;
        };
        let typ = &data[off + 4..off + 8];
        let (size, hdr) = if size32 == 1 {
            let Some(size64) = read_u64_be(&data, off + 8) else {
                break;
            };
            (size64 as usize, 16usize)
        } else if size32 == 0 {
            (total - off, 8usize)
        } else {
            (size32 as usize, 8usize)
        };
        if size < hdr || off.checked_add(size).map(|e| e > total).unwrap_or(true) {
            break;
        }
        if typ == b"moov" {
            out.extend_from_slice(&new_moov);
        } else {
            out.extend_from_slice(&data[off..off + size]);
        }
        off += size;
    }

    Ok(out)
}

/// 扫描 MP4 字节流识别视频编码格式。
pub fn detect_mp4_codec(data: &[u8]) -> Option<&'static str> {
    if data.windows(4).any(|w| w == b"avc1" || w == b"avc3") {
        Some("h264")
    } else if data.windows(4).any(|w| w == b"hvc1" || w == b"hev1") {
        Some("hevc")
    } else {
        None
    }
}
