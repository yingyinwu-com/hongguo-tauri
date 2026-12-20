//! 红果短剧 App 端全集详情与播放直链获取（纯 Rust 实现）。
//! 移植自原项目 src/native/playback-signature.js 与 src/native/app-source.js。

use aes::cipher::{BlockEncryptMut, KeyIvInit};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use reqwest::Client;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;

use crate::app_search::{get_device_identity, gzip_bytes, md5_bytes, now_ms, python_url_encode, sm3};
use crate::hongguo::{EpisodeItem, PlayUrlResponse, SeriesDetailResponse};

type Aes128CbcNoPad = cbc::Encryptor<aes::Aes128>;

const DETAIL_HOSTS: [&str; 3] = [
    "api5-normal-sinfonlineb.fqnovel.com",
    "api5-normal-sinfonlinea.fqnovel.com",
    "api5-normal-sinfonlinec.fqnovel.com",
];
const VIDEO_API: &str = "https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/v1/";
const VIDEO_TAB_API: &str = "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/";
const PLAYER_API: &str = "https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/player/v1";
const VIDEO_UA: &str = "com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const APP_DETAIL_UA: &str = "com.phoenix.read/74532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const VIDEO_REFERER: &str = "https://novelquickapp.com/";

const LICENSE_ID: u64 = 1611921764;
const SIGN_KEY_HEX: &str = "fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304";
const AES_KEY_HEX: &str = "d31e3718288a1027baab59f146a09a9c";
const AES_IV_HEX: &str = "ea180a0336ed352fcd24e4d50018ae54";
const MAGIC8: [u8; 8] = [0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff];
const TAIL9: [u8; 9] = [0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54];

fn media_dl_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .expect("failed to build media download client")
    })
}

fn playback_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(Duration::from_secs(12))
            .gzip(true)
            .build()
            .expect("failed to build playback http client")
    })
}

fn put_varint(out: &mut Vec<u8>, mut n: u64) {
    while n >= 128 {
        out.push(((n & 127) | 128) as u8);
        n >>= 7;
    }
    out.push(n as u8);
}

fn pb_varint(out: &mut Vec<u8>, tag: u64, val: u64) {
    put_varint(out, tag << 3);
    put_varint(out, val);
}

fn pb_bytes(out: &mut Vec<u8>, tag: u64, data: &[u8]) {
    put_varint(out, (tag << 3) | 2);
    put_varint(out, data.len() as u64);
    out.extend_from_slice(data);
}

fn pb_utf8(out: &mut Vec<u8>, tag: u64, s: &str) {
    pb_bytes(out, tag, s.as_bytes());
}

fn pad16_pkcs7(data: &[u8]) -> Vec<u8> {
    let pad = 16 - (data.len() % 16);
    let mut out = Vec::with_capacity(data.len() + pad);
    out.extend_from_slice(data);
    out.resize(data.len() + pad, pad as u8);
    out
}

fn simon_key_expansion(key: [u64; 4]) -> [u64; 72] {
    let mut expanded = [0u64; 72];
    expanded[..4].copy_from_slice(&key);
    for i in 4..72 {
        let mut tmp = expanded[i - 1].rotate_right(3) ^ expanded[i - 3];
        tmp ^= tmp.rotate_right(1);
        let bit = (0x3dc94c3a046d678bu64 >> ((i - 4) % 62)) & 1;
        expanded[i] = !expanded[i - 4] ^ tmp ^ bit ^ 3;
    }
    expanded
}

fn simon_encrypt(mut x: u64, mut y: u64, keys: &[u64; 72]) -> (u64, u64) {
    for &rk in keys {
        let prev = y;
        y = x ^ (y.rotate_left(1) & y.rotate_left(8)) ^ y.rotate_left(2) ^ rk;
        x = prev;
    }
    (x, y)
}

fn query_param(query: &str, name: &str) -> String {
    for part in query.split('&') {
        if let Some((k, v)) = part.split_once('=') {
            if k == name {
                return v.to_string();
            }
        }
    }
    String::new()
}

fn sign_argus(
    query: &str,
    stub_hex: &str,
    ts: u64,
    aid: u64,
    device_id: &str,
    install_id: &str,
) -> Result<String, String> {
    let mut sub15 = Vec::new();
    pb_varint(&mut sub15, 1, 1);
    pb_varint(&mut sub15, 2, 1);
    pb_varint(&mut sub15, 3, 1);
    pb_varint(&mut sub15, 7, 0xc792eccc);

    let mut sub23 = Vec::new();
    pb_utf8(&mut sub23, 1, "NX551J");
    pb_varint(&mut sub23, 2, 8196);
    pb_varint(&mut sub23, 4, 0x80e0d800);

    let body_hash = if stub_hex.is_empty() {
        sm3(&[0u8; 16])
    } else {
        let bytes = hex::decode(stub_hex).unwrap_or_default();
        sm3(&bytes)
    };
    let query_hash = if query.is_empty() {
        sm3(&[0u8; 16])
    } else {
        sm3(query.as_bytes())
    };
    let rand_field = rand::thread_rng().next_u32() as u64;

    let mut bean = Vec::new();
    pb_varint(&mut bean, 1, 1077940818);
    pb_varint(&mut bean, 2, 2);
    pb_varint(&mut bean, 3, rand_field);
    pb_utf8(&mut bean, 4, &aid.to_string());
    pb_utf8(&mut bean, 5, device_id);
    pb_utf8(&mut bean, 6, &LICENSE_ID.to_string());
    pb_utf8(&mut bean, 7, &query_param(query, "version_name"));
    pb_utf8(&mut bean, 8, "v04.04.05-ov-android");
    pb_varint(&mut bean, 9, 134744640);
    pb_bytes(&mut bean, 10, &[0u8; 8]);
    pb_varint(&mut bean, 11, 0);
    pb_varint(&mut bean, 12, ts << 1);
    pb_bytes(&mut bean, 13, &body_hash[..6]);
    pb_bytes(&mut bean, 14, &query_hash[..6]);
    pb_bytes(&mut bean, 15, &sub15);
    pb_utf8(&mut bean, 16, install_id);
    pb_utf8(&mut bean, 20, "none");
    pb_varint(&mut bean, 21, 738);
    pb_bytes(&mut bean, 23, &sub23);
    pb_varint(&mut bean, 25, 2);

    let protobuf = pad16_pkcs7(&bean);
    let sign_key_raw = hex::decode(SIGN_KEY_HEX).map_err(|e| e.to_string())?;
    let key_words: [u64; 4] = std::array::from_fn(|i| {
        u64::from_le_bytes(sign_key_raw[i * 8..i * 8 + 8].try_into().unwrap())
    });
    let round_keys = simon_key_expansion(key_words);

    let mut framed = Vec::with_capacity(8 + protobuf.len() + 9);
    framed.extend_from_slice(&MAGIC8);
    for chunk in protobuf.chunks_exact(16) {
        let l = u64::from_le_bytes(chunk[..8].try_into().unwrap());
        let r = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        let (x, y) = simon_encrypt(l, r, &round_keys);
        framed.extend_from_slice(&x.to_le_bytes());
        framed.extend_from_slice(&y.to_le_bytes());
    }
    framed.extend_from_slice(&TAIL9);
    for i in 8..framed.len() {
        framed[i] ^= MAGIC8[i % 8];
    }
    framed.reverse();
    framed.extend_from_slice(b"ao");
    let mut padded = pad16_pkcs7(&framed);
    let padded_len = padded.len();

    let aes_key = hex::decode(AES_KEY_HEX).map_err(|e| e.to_string())?;
    let aes_iv = hex::decode(AES_IV_HEX).map_err(|e| e.to_string())?;
    let cipher = Aes128CbcNoPad::new_from_slices(&aes_key, &aes_iv).map_err(|e| e.to_string())?;
    let encrypted = cipher
        .encrypt_padded_mut::<aes::cipher::block_padding::NoPadding>(&mut padded, padded_len)
        .map_err(|e| format!("Argus AES 加密失败: {e:?}"))?;

    let mut out = Vec::with_capacity(2 + encrypted.len());
    out.extend_from_slice(&[0xf2, 0x81]);
    out.extend_from_slice(encrypted);
    Ok(BASE64.encode(out))
}

fn sign_ladon(ts: u64, aid: u64) -> String {
    let mut rnd = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut rnd);
    let aid_str = aid.to_string();
    let mut md5_in = Vec::with_capacity(4 + aid_str.len());
    md5_in.extend_from_slice(&rnd);
    md5_in.extend_from_slice(aid_str.as_bytes());
    let hex_str = hex::encode(md5_bytes(&md5_in));
    let ab = hex_str.as_bytes();
    let mut queue: Vec<u64> = (0..4)
        .map(|i| u64::from_le_bytes(ab[i * 8..i * 8 + 8].try_into().unwrap()))
        .collect();
    let mut table = Vec::with_capacity(35);
    table.push(queue[0]);
    let mut b0 = queue[0];
    let mut b8 = queue[1];
    queue.drain(0..2);
    for i in 0..34u64 {
        let mut x8 = b8.rotate_right(8).wrapping_add(b0) ^ i;
        queue.push(x8);
        x8 ^= b0.rotate_left(3);
        table.push(x8);
        b0 = x8;
        b8 = queue.remove(0);
    }

    let plain = pad16_pkcs7(format!("{ts}-{LICENSE_ID}-{aid_str}").as_bytes());
    let mut out = Vec::with_capacity(4 + plain.len());
    out.extend_from_slice(&rnd);
    for chunk in plain.chunks_exact(16) {
        let mut a = u64::from_le_bytes(chunk[..8].try_into().unwrap());
        let mut b = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        for &t in &table[..34] {
            b = t ^ (a.wrapping_add(b.rotate_right(8)));
            a = b ^ a.rotate_left(3);
        }
        out.extend_from_slice(&a.to_le_bytes());
        out.extend_from_slice(&b.to_le_bytes());
    }
    BASE64.encode(out)
}

fn normalize_url(raw: &str) -> String {
    let cleaned = raw
        .replace("\\u002F", "/")
        .replace("\\/", "/")
        .replace("\\u0026", "&")
        .replace("&amp;", "&");
    if cleaned.starts_with("//") {
        format!("https:{cleaned}")
    } else if cleaned.starts_with("http://") || cleaned.starts_with("https://") {
        cleaned
    } else {
        String::new()
    }
}

fn preserve_large_ids(raw: &str) -> String {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(r#"("(?:series_id|vid)"\s*:\s*)(-?\d{16,})(\s*[,}\]])"#)
            .expect("valid preserve_large_ids regex")
    });
    re.replace_all(raw, r#"$1"$2"$3"#).into_owned()
}

pub async fn fetch_app_episode_list(series_id: &str) -> Result<SeriesDetailResponse, String> {
    let sid = series_id.trim();
    if sid.is_empty() || !sid.chars().all(|c| c.is_ascii_digit()) {
        return Err("无效的剧集 ID".to_string());
    }
    let identity = get_device_identity().await?;
    let payload = serde_json::to_vec(&json!({
        "series_id": sid,
        "biz_param": {
            "caller_scene": "single_col",
            "detail_page_version": 0,
            "from_video_id": "",
            "need_all_video_definition": false,
            "need_mp4_align": false,
            "source": 4,
            "video_id_type": 1
        }
    }))
    .map_err(|e| e.to_string())?;
    let body = gzip_bytes(&payload)?;
    let stub = hex::encode_upper(md5_bytes(&body));

    let mut last_err = String::from("App 详情接口暂不可用");
    for host in DETAIL_HOSTS {
        let ticket = now_ms();
        let ts = ticket / 1000;
        let query = python_url_encode(&[
            ("aid", "8662".into()),
            ("app_name", "novelread".into()),
            ("version_code", "74532".into()),
            ("version_name", "7.4.5.32".into()),
            ("update_version_code", "74532".into()),
            ("manifest_version_code", "74532".into()),
            ("os", "android".into()),
            ("ssmix", "a".into()),
            ("channel", "update_64".into()),
            ("device_platform", "android".into()),
            ("device_type", "25053RT47C".into()),
            ("device_brand", "Redmi".into()),
            ("os_version", "16".into()),
            ("os_api", "36".into()),
            ("ac", "wifi".into()),
            ("language", "zh".into()),
            ("host_abi", "arm64-v8a".into()),
            ("iid", identity.iid.clone()),
            ("cdid", identity.cdid.clone()),
            ("device_id", identity.device_id.clone()),
            ("ts", ts.to_string()),
            ("_rticket", ticket.to_string()),
        ]);
        let argus = sign_argus(&query, &stub, ts, 8662, &identity.device_id, &identity.iid)?;
        let ladon = sign_ladon(ts, 8662);
        let url = format!("https://{host}/novel/player/video_detail/v1/?{query}");

        let resp = match playback_client()
            .post(&url)
            .header("User-Agent", APP_DETAIL_UA)
            .header("Accept", "application/json; charset=utf-8,application/x-protobuf")
            .header("Content-Type", "application/json; charset=UTF-8")
            .header("Content-Encoding", "gzip")
            .header("x-ss-req-ticket", ticket.to_string())
            .header("sdk-version", "2")
            .header("x-xs-from-web", "0")
            .header("passport-sdk-version", "5051452")
            .header("x-ss-dp", "8662")
            .header("x-khronos", ts.to_string())
            .header("x-ladon", ladon)
            .header("x-argus", argus)
            .header("x-ss-stub", &stub)
            .body(body.clone())
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("App 详情请求失败: {e}");
                continue;
            }
        };
        let raw_text = match resp.text().await {
            Ok(t) => t,
            Err(e) => {
                last_err = format!("读取 App 详情失败: {e}");
                continue;
            }
        };
        let parsed: Value = match serde_json::from_str(&preserve_large_ids(&raw_text)) {
            Ok(v) => v,
            Err(e) => {
                last_err = format!("解析 App 详情 JSON 失败: {e}");
                continue;
            }
        };
        if parsed.get("code").and_then(|v| v.as_i64()).unwrap_or(-1) != 0 {
            last_err = "App 详情接口拒绝请求".to_string();
            continue;
        }
        let vd = match parsed.pointer("/data/video_data") {
            Some(v) => v,
            None => continue,
        };
        let title = vd
            .get("series_title")
            .and_then(|v| v.as_str())
            .unwrap_or("未命名短剧")
            .trim()
            .to_string();
        let cover = vd
            .get("series_cover")
            .or_else(|| vd.get("cover_url"))
            .and_then(|v| v.as_str())
            .map(normalize_url)
            .unwrap_or_default();
        let intro = vd
            .get("series_intro")
            .or_else(|| vd.get("abstract"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let rows = match vd.get("video_list").and_then(|v| v.as_array()) {
            Some(a) if !a.is_empty() => a,
            _ => continue,
        };
        let mut episodes = Vec::with_capacity(rows.len());
        for (idx, item) in rows.iter().enumerate() {
            let vid = match item.get("vid") {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => n.to_string(),
                _ => continue,
            };
            let ep_index = item
                .get("vid_index")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32)
                .unwrap_or((idx + 1) as u32);
            let ep_cover = item
                .get("cover_url")
                .or_else(|| item.get("series_cover"))
                .and_then(|v| v.as_str())
                .map(normalize_url)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| cover.clone());
            episodes.push(EpisodeItem {
                index: ep_index,
                vid,
                title: format!("第 {ep_index} 集"),
                cover: ep_cover,
                web_available: Some(true),
            });
        }
        if !episodes.is_empty() {
            let total = episodes.len();
            return Ok(SeriesDetailResponse {
                success: true,
                series_id: sid.to_string(),
                series_title: title,
                cover,
                intro,
                episode_count: total as u32,
                total,
                episodes,
            });
        }
    }
    Err(last_err)
}

fn extract_fallback_url(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    if let Some(u) = parsed.get("fallback_api").and_then(|v| v.as_str()) {
                        let clean = normalize_url(u);
                        if !clean.is_empty() {
                            return Some(clean);
                        }
                    }
                }
            }
            let clean = normalize_url(trimmed);
            if clean.is_empty() {
                None
            } else {
                Some(clean)
            }
        }
        Value::Object(map) => map
            .get("fallback_api")
            .and_then(|v| v.as_str())
            .map(normalize_url)
            .filter(|s| !s.is_empty()),
        Value::Array(arr) => arr
            .first()
            .and_then(|v| v.as_str())
            .map(normalize_url)
            .filter(|s| !s.is_empty()),
        _ => None,
    }
}

fn replace_query_params(raw_url: &str, updates: &[(&str, &str)]) -> Option<String> {
    let mut parsed = url::Url::parse(raw_url).ok()?;
    let update_keys: std::collections::HashSet<&str> = updates.iter().map(|(k, _)| *k).collect();
    let kept: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| !update_keys.contains(k.as_ref()))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    {
        let mut qp = parsed.query_pairs_mut();
        qp.clear();
        for (k, v) in kept {
            qp.append_pair(&k, &v);
        }
        for (k, v) in updates {
            qp.append_pair(k, v);
        }
    }
    Some(parsed.to_string())
}

fn is_truthy_encrypt(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_i64().unwrap_or(0) != 0,
        Value::String(s) => matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"),
        _ => false,
    }
}

fn pick_video_from_model(model: &Value, vid: &str) -> Option<PlayUrlResponse> {
    let vlist_val = model.get("video_list")?;
    let items: Vec<&Value> = if let Some(arr) = vlist_val.as_array() {
        arr.iter().collect()
    } else if let Some(obj) = vlist_val.as_object() {
        obj.values().collect()
    } else {
        return None;
    };
    let key_seed = model
        .get("key_seed")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let mut best_url = String::new();
    let mut best_codec = String::new();
    let mut best_spade: Option<String> = None;
    let mut best_rank: i32 = -1;

    for item in items {
        let codec_raw = item
            .get("codec_type")
            .or_else(|| item.pointer("/video_meta/codec_type"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
        // 桌面端不支持 bytevc2
        if codec_raw.contains("bytevc2") {
            continue;
        }
        let is_h264 = codec_raw.contains("h264") || codec_raw.contains("avc");
        let is_hevc = codec_raw.contains("bytevc1")
            || codec_raw.contains("hevc")
            || codec_raw.contains("h265")
            || codec_raw.contains("hvc1")
            || codec_raw.contains("hev1");
        if !is_h264 && !is_hevc && !codec_raw.is_empty() {
            continue;
        }

        let spade_a = item
            .get("spade_a")
            .or_else(|| item.pointer("/encrypt_info/spade_a"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        let encrypt_flag = item
            .pointer("/encrypt_info/encrypt")
            .or_else(|| item.get("encrypt"));
        if let Some(flag) = encrypt_flag {
            if is_truthy_encrypt(flag) && spade_a.is_none() {
                continue;
            }
        }

        let mut candidates: Vec<&str> = Vec::new();
        for k in ["main_url", "backup_url", "backup_url_1"] {
            if let Some(s) = item.get(k).and_then(|v| v.as_str()) {
                if !s.trim().is_empty() {
                    candidates.push(s.trim());
                }
            }
        }
        if let Some(arr) = item.get("backup_url_list").and_then(|v| v.as_array()) {
            for v in arr {
                if let Some(s) = v.as_str() {
                    if !s.trim().is_empty() {
                        candidates.push(s.trim());
                    }
                }
            }
        }

        let mut resolved_url = String::new();
        for cand in candidates {
            let decoded = if !key_seed.is_empty() {
                match crate::mp4_decrypt::decrypt_spade_url(cand, key_seed) {
                    Ok(u) => u,
                    Err(_) => {
                        if cand.starts_with("http") {
                            cand.to_string()
                        } else if let Ok(bytes) = BASE64.decode(cand) {
                            String::from_utf8(bytes).unwrap_or_default()
                        } else {
                            String::new()
                        }
                    }
                }
            } else if cand.starts_with("http") {
                cand.to_string()
            } else if let Ok(bytes) = BASE64.decode(cand) {
                String::from_utf8(bytes).unwrap_or_default()
            } else {
                String::new()
            };
            let clean = normalize_url(&decoded);
            if !clean.is_empty() {
                resolved_url = clean;
                break;
            }
        }
        if resolved_url.is_empty() {
            continue;
        }

        let height = item
            .get("vheight")
            .or_else(|| item.get("height"))
            .or_else(|| item.pointer("/video_meta/vheight"))
            .or_else(|| item.pointer("/video_meta/height"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as i32;

        // 优先级：明文 H.264 > 加密 H.264 > 明文 HEVC > 加密 HEVC，同档位优先较高分辨率
        let tier = match (is_h264, spade_a.is_none()) {
            (true, true) => 40_000,
            (true, false) => 30_000,
            (false, true) => 20_000,
            (false, false) => 10_000,
        };
        let rank = tier + height.clamp(0, 9999);
        if rank > best_rank {
            best_rank = rank;
            best_url = resolved_url;
            best_codec = if is_h264 {
                "h264".to_string()
            } else if is_hevc {
                "hevc".to_string()
            } else {
                codec_raw
            };
            best_spade = spade_a;
        }
    }

    if best_url.is_empty() {
        None
    } else {
        let has_spade = best_spade.is_some();
        Some(PlayUrlResponse {
            success: true,
            url: best_url,
            vid: vid.to_string(),
            source: "app".to_string(),
            codec: best_codec,
            has_spade_a: has_spade,
            referer: VIDEO_REFERER.to_string(),
            spade_a: best_spade,
            local_path: None,
        })
    }
}

pub async fn fetch_app_play_url(vid: &str) -> Result<PlayUrlResponse, String> {
    let vid = vid.trim();
    if vid.is_empty() || !vid.chars().all(|c| c.is_ascii_digit()) {
        return Err("无效的分集 ID".to_string());
    }

    // 最多 2 轮：第 1 轮使用当前设备身份；若全部域名/接口失败（常见于单设备频控），
    // 自动清空并轮换全新匿名设备指纹后重试第 2 轮。
    let mut last_err = String::from("App 端未获取到该集播放直链");
    for attempt in 0..2 {
        if attempt == 1 {
            crate::app_search::clear_device_identity();
            tokio::time::sleep(Duration::from_millis(260)).await;
        }
        match fetch_app_play_url_once(vid).await {
            Ok(res) => return Ok(res),
            Err(e) => {
                last_err = e;
            }
        }
    }
    Err(last_err)
}

async fn fetch_app_play_url_once(vid: &str) -> Result<PlayUrlResponse, String> {
    let identity = get_device_identity().await?;

    // 1. 优先走 video_tab GET 接口（player 签名族，可稳定获取全集直链）
    for host in DETAIL_HOSTS {
        let ticket = now_ms();
        let ts = ticket / 1000;
        let query = python_url_encode(&[
            ("aid", "8662".into()),
            ("app_name", "novelread".into()),
            ("version_code", "74332".into()),
            ("version_name", "7.4.3.32".into()),
            ("channel", "vivo_8662_64".into()),
            ("device_platform", "android".into()),
            ("device_type", "PGT-AN10".into()),
            ("os_version", "12".into()),
            ("update_version_code", "74332".into()),
            ("iid", identity.iid.clone()),
            ("cdid", identity.cdid.clone()),
            ("device_id", identity.device_id.clone()),
            ("video_id", vid.to_string()),
            ("video_id_type", "0".into()),
            ("device_level", "1".into()),
            ("need_all_video_definition", "1".into()),
            ("need_mp4_align", "0".into()),
            ("use_os_player", "0".into()),
            ("video_platform", "1024".into()),
            ("source", "0".into()),
            ("from_video_id", "".into()),
            ("ts", ts.to_string()),
            ("_rticket", ticket.to_string()),
        ]);
        let argus = sign_argus(&query, "", ts, 8662, &identity.device_id, &identity.iid)?;
        let ladon = sign_ladon(ts, 8662);
        let api_url = VIDEO_TAB_API.replace("api5-normal-sinfonlineb.fqnovel.com", host);
        let url = format!("{api_url}?{query}");

        let resp = match playback_client()
            .get(&url)
            .header("User-Agent", VIDEO_UA)
            .header("Accept", "application/json; charset=utf-8,application/x-protobuf")
            .header("x-ss-req-ticket", ticket.to_string())
            .header("sdk-version", "2")
            .header("x-xs-from-web", "0")
            .header("passport-sdk-version", "5051452")
            .header("x-ss-dp", "8662")
            .header("x-khronos", ts.to_string())
            .header("x-ladon", ladon)
            .header("x-argus", argus)
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => continue,
        };
        let outer: Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(res) = extract_play_from_outer(&outer, vid).await {
            return Ok(res);
        }
    }

    // 2. 回退到 POST player / video_model 接口
    let payload = serde_json::to_vec(&json!({
        "biz_param": {
            "detail_page_version": 0,
            "device_level": 1,
            "disable_digg_stat": false,
            "disable_video_relate_book": false,
            "need_all_video_definition": true,
            "need_mp4_align": false,
            "use_os_player": false,
            "use_server_dns": false,
            "video_platform": 1024
        },
        "mixed_video_id_map": { "1004": [vid] },
        "dr_scene": "player"
    }))
    .map_err(|e| e.to_string())?;
    let body = gzip_bytes(&payload)?;
    let stub = hex::encode_upper(md5_bytes(&body));

    for api_base in [PLAYER_API, VIDEO_API] {
        let ticket = now_ms();
        let ts = ticket / 1000;
        let query = python_url_encode(&[
            ("aid", "8662".into()),
            ("app_name", "novelread".into()),
            ("version_code", "74332".into()),
            ("version_name", "7.4.3.32".into()),
            ("channel", "vivo_8662_64".into()),
            ("device_platform", "android".into()),
            ("device_type", "PGT-AN10".into()),
            ("os_version", "12".into()),
            ("update_version_code", "74332".into()),
            ("iid", identity.iid.clone()),
            ("cdid", identity.cdid.clone()),
            ("device_id", identity.device_id.clone()),
            ("ts", ts.to_string()),
            ("_rticket", ticket.to_string()),
        ]);
        let argus = sign_argus(&query, &stub, ts, 8662, &identity.device_id, &identity.iid)?;
        let ladon = sign_ladon(ts, 8662);
        let url = format!("{api_base}?{query}");

        let resp = match playback_client()
            .post(&url)
            .header("User-Agent", VIDEO_UA)
            .header("Accept", "application/json; charset=utf-8,application/x-protobuf")
            .header("Content-Type", "application/json; charset=UTF-8")
            .header("Content-Encoding", "gzip")
            .header("x-ss-req-ticket", ticket.to_string())
            .header("sdk-version", "2")
            .header("x-xs-from-web", "0")
            .header("passport-sdk-version", "5051452")
            .header("x-ss-dp", "8662")
            .header("x-khronos", ts.to_string())
            .header("x-ladon", ladon)
            .header("x-argus", argus)
            .header("x-ss-stub", &stub)
            .body(body.clone())
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => continue,
        };
        let outer: Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(res) = extract_play_from_outer(&outer, vid).await {
            return Ok(res);
        }
    }

    Err("App 端未获取到该集播放直链".to_string())
}

async fn extract_play_from_outer(outer: &Value, vid: &str) -> Option<PlayUrlResponse> {
    let model_val = outer
        .pointer(&format!("/data/video_model_data/{vid}/video_model"))
        .or_else(|| outer.pointer(&format!("/data/{vid}/video_model")))
        .or_else(|| outer.pointer(&format!("/data/video_model/{vid}")))
        .or_else(|| outer.pointer("/data/video_data/video_model"))
        .or_else(|| outer.pointer("/data/0/video_model"));

    let model_obj: Option<Value> = match model_val {
        Some(Value::String(s)) => serde_json::from_str(s).ok(),
        Some(v) => Some(v.clone()),
        None => None,
    };
    let m = model_obj?;
    let inline_res = pick_video_from_model(&m, vid);
    if let Some(ref res) = inline_res {
        if res.codec == "h264" && res.spade_a.is_none() {
            return Some(res.clone());
        }
    }
    if let Some(fb_url) = m.get("fallback_api").and_then(extract_fallback_url) {
        // 先尝试 H.264，再尝试 codec_type=1，确保无重复 query 参数
        let mut candidates = Vec::new();
        if let Some(u) = replace_query_params(&fb_url, &[("codec_type", "0"), ("force_codec", "h264")]) {
            candidates.push(u);
        }
        if let Some(u) = replace_query_params(&fb_url, &[("codec_type", "1")]) {
            candidates.push(u);
        }
        candidates.push(fb_url);
        for cand in candidates {
            if let Ok(fb_resp) = playback_client()
                .get(&cand)
                .header("User-Agent", VIDEO_UA)
                .send()
                .await
            {
                if let Ok(fb_json) = fb_resp.json::<Value>().await {
                    if let Some(info) = fb_json.pointer("/video_info/data") {
                        if let Some(res) = pick_video_from_model(info, vid) {
                            if res.codec == "h264" || inline_res.is_none() {
                                return Some(res);
                            }
                        }
                    }
                }
            }
        }
    }
    inline_res
}

fn decrypted_cache_dir() -> std::path::PathBuf {
    let base = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let dir = base.join(".data").join("decrypted-cache");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn safe_vid_name(raw: &str) -> String {
    let s: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(80)
        .collect();
    if s.is_empty() {
        "video".to_string()
    } else {
        s
    }
}

/// 将任意 `PlayUrlResponse` 转化为 WebView 可直接播放的地址：
/// - 若携带 `spade_a`（CENC-AES-CTR 加密 MP4）：下载 → 解密 → 缓存落盘 → 返回本地 `/local` Range 流地址。
/// - 若为普通远程 HTTP/HTTPS URL：包装为本地 `/proxy` 流地址，透传正确 `Referer` 与 `Range`。
pub async fn prepare_playable_response(mut resp: PlayUrlResponse) -> Result<PlayUrlResponse, String> {
    if let Some(spade) = resp.spade_a.clone().filter(|s| !s.trim().is_empty()) {
        let out_path = decrypted_cache_dir().join(format!("{}.mp4", safe_vid_name(&resp.vid)));
        let out_str = out_path.to_string_lossy().to_string();

        let cached_ok = std::fs::metadata(&out_path)
            .map(|m| m.len() > 10_240)
            .unwrap_or(false);

        if cached_ok {
            if let Ok(mut f) = std::fs::File::open(&out_path) {
                use std::io::Read;
                let mut head = vec![0u8; 65_536];
                if let Ok(n) = f.read(&mut head) {
                    if let Some(detected) = crate::mp4_decrypt::detect_mp4_codec(&head[..n]) {
                        resp.codec = detected.to_string();
                    }
                }
            }
            resp.url = crate::ffmpeg::local_stream_url(&out_str);
            resp.has_spade_a = false;
            resp.spade_a = None;
            resp.local_path = Some(out_str);
            return Ok(resp);
        }

        let key = crate::mp4_decrypt::derive_key(&spade)?;
        let referer = if resp.referer.trim().is_empty() {
            VIDEO_REFERER
        } else {
            resp.referer.trim()
        };
        let mut dl_resp_opt = None;
        let mut last_status = None;
        for ref_opt in [Some(referer), None] {
            let mut req = media_dl_client()
                .get(&resp.url)
                .header("User-Agent", VIDEO_UA)
                .header("Accept-Encoding", "identity");
            if let Some(r) = ref_opt {
                req = req.header("Referer", r);
            }
            let dl_resp = req
                .send()
                .await
                .map_err(|e| format!("下载加密片源失败: {e}"))?;
            if dl_resp.status().is_success() {
                dl_resp_opt = Some(dl_resp);
                break;
            }
            last_status = Some(dl_resp.status());
            if dl_resp.status().as_u16() != 403 {
                break;
            }
        }
        let Some(dl_resp) = dl_resp_opt else {
            let st = last_status
                .map(|s| s.to_string())
                .unwrap_or_else(|| "未知错误".to_string());
            return Err(format!("拉取片源失败: HTTP {st}"));
        };
        let enc_bytes = dl_resp
            .bytes()
            .await
            .map_err(|e| format!("读取片源数据失败: {e}"))?
            .to_vec();
        if enc_bytes.len() < 1024 {
            return Err("片源数据过短或为空".to_string());
        }

        let decrypted = tokio::task::spawn_blocking(move || {
            crate::mp4_decrypt::decrypt_mp4_buffer(enc_bytes, &key)
        })
        .await
        .map_err(|e| format!("解密任务异常: {e}"))??;

        if let Some(detected) = crate::mp4_decrypt::detect_mp4_codec(&decrypted) {
            resp.codec = detected.to_string();
        }

        let tmp_path = out_path.with_extension("mp4.part");
        tokio::fs::write(&tmp_path, &decrypted)
            .await
            .map_err(|e| format!("写入解密缓存失败: {e}"))?;
        tokio::fs::rename(&tmp_path, &out_path)
            .await
            .map_err(|e| format!("提交解密缓存失败: {e}"))?;

        resp.url = crate::ffmpeg::local_stream_url(&out_str);
        resp.has_spade_a = false;
        resp.spade_a = None;
        resp.local_path = Some(out_str);
        return Ok(resp);
    }

    if resp.url.starts_with("http://") || resp.url.starts_with("https://") {
        let loopback = resp.url.starts_with("http://127.0.0.1:")
            || resp.url.starts_with("http://localhost:");
        if !loopback {
            resp.url = crate::ffmpeg::proxy_stream_url(&resp.url, &resp.referer);
        }
    }
    Ok(resp)
}
