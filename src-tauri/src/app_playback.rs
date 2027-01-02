//! 红果短剧 App 端全集详情与播放直链获取（纯 Rust 实现）。
//! 移植自原项目 src/native/playback-signature.js 与 src/native/app-source.js。

use aes::cipher::{BlockEncryptMut, KeyIvInit};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use reqwest::Client;
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;

use crate::app_search::{
    build_app_ua, get_device_identity, gzip_bytes, md5_bytes, now_ms, python_url_encode, sm3,
    DeviceIdentity,
};
use crate::hongguo::{
    AdaptationItem, DramaItem, EpisodeItem, NewReleaseItem, NewReleaseResponse, PlayUrlResponse,
    RelatedWorksResponse, SeasonItem, SeriesDetailResponse,
};
use crate::playback_v5::{sign_playback_v5, DEFAULT_FIELD21};

type Aes128CbcNoPad = cbc::Encryptor<aes::Aes128>;

const DETAIL_HOSTS: [&str; 3] = [
    "api5-normal-sinfonlineb.fqnovel.com",
    "api5-normal-sinfonlinea.fqnovel.com",
    "api5-normal-sinfonlinec.fqnovel.com",
];
const VIDEO_MODEL_V1_PATH: &str = "/novel/player/video_model/v1/";
const MULTI_VIDEO_MODEL_PLAYER_PATH: &str = "/novel/player/multi_video_model/player/v1";
const PLAYER_SINGLE_TAB_URL: &str =
    "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/video_tab/video_model/v1/";
const VIDEO_TAB_API_PATH: &str = "/reading/bookapi/video_tab/multi_video_model/v1/";
const VIDEO_REFERER: &str = "https://novelquickapp.com/";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum PlayRoute {
    None = 0,
    V5SingleReading = 1,
    V5TabB = 2,
    V5SingleLf = 3,
    V5TabHl = 4,
    V5PlayerB = 5,
    LegacyPlayerB = 6,
    PlayerSingleA = 7,
}

impl PlayRoute {
    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::V5SingleReading,
            2 => Self::V5TabB,
            3 => Self::V5SingleLf,
            4 => Self::V5TabHl,
            5 => Self::V5PlayerB,
            6 => Self::LegacyPlayerB,
            7 => Self::PlayerSingleA,
            _ => Self::None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::V5SingleReading => "v5-single(reading)",
            Self::V5TabB => "v5-tab(b)",
            Self::V5SingleLf => "v5-single(lf)",
            Self::V5TabHl => "v5-tab(hl)",
            Self::V5PlayerB => "v5-player(b)",
            Self::LegacyPlayerB => "legacy-player(b)",
            Self::PlayerSingleA => "player-single(a)",
            Self::None => "none",
        }
    }
}

fn preferred_route_store() -> &'static std::sync::atomic::AtomicU8 {
    static STORE: OnceLock<std::sync::atomic::AtomicU8> = OnceLock::new();
    STORE.get_or_init(|| std::sync::atomic::AtomicU8::new(PlayRoute::None as u8))
}

fn get_preferred_route() -> PlayRoute {
    PlayRoute::from_u8(preferred_route_store().load(std::sync::atomic::Ordering::Relaxed))
}

fn set_preferred_route(route: PlayRoute) {
    if route != PlayRoute::None {
        preferred_route_store().store(route as u8, std::sync::atomic::Ordering::Relaxed);
    }
}

#[derive(Debug, Clone)]
pub struct QualityPref {
    pub target: String,
    pub allow_lower: bool,
}

impl Default for QualityPref {
    fn default() -> Self {
        Self {
            target: "auto".to_string(),
            allow_lower: true,
        }
    }
}

pub fn parse_target_quality(raw: &str) -> Option<u32> {
    let t = raw.trim().to_ascii_lowercase();
    match t.as_str() {
        "1080" | "1080p" | "fhd" => Some(1080),
        "720" | "720p" | "hd" => Some(720),
        "540" | "540p" | "sd" => Some(540),
        "480" | "480p" => Some(480),
        "360" | "360p" => Some(360),
        _ => None,
    }
}

fn short_side_height(width: u32, height: u32, definition: &str) -> u32 {
    if width > 0 && height > 0 {
        return width.min(height);
    }
    if height > 0 {
        return height;
    }
    if width > 0 {
        return width;
    }
    let d = definition.to_ascii_lowercase();
    if d.contains("1080") {
        1080
    } else if d.contains("720") {
        720
    } else if d.contains("540") {
        540
    } else if d.contains("480") {
        480
    } else if d.contains("360") {
        360
    } else {
        0
    }
}

fn quality_label_from_height(h: u32) -> String {
    if h >= 1080 {
        "1080p".to_string()
    } else if h >= 720 {
        "720p".to_string()
    } else if h >= 540 {
        "540p".to_string()
    } else if h >= 480 {
        "480p".to_string()
    } else if h >= 360 {
        "360p".to_string()
    } else if h > 0 {
        format!("{h}p")
    } else {
        String::new()
    }
}

const LICENSE_ID: u64 = 1611921764;
const SIGN_KEY_HEX: &str = "fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304";
const AES_KEY_HEX: &str = "d31e3718288a1027baab59f146a09a9c";
const AES_IV_HEX: &str = "ea180a0336ed352fcd24e4d50018ae54";
const MAGIC8: [u8; 8] = [0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff];
const TAIL9: [u8; 9] = [0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54];

fn last_playback_error_store() -> &'static std::sync::RwLock<String> {
    static ERR: OnceLock<std::sync::RwLock<String>> = OnceLock::new();
    ERR.get_or_init(|| std::sync::RwLock::new(String::new()))
}

fn sanitize_error_text(raw: &str) -> String {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r#"https?://[^\s"'<>]+"#).unwrap());
    re.replace_all(raw, |caps: &regex::Captures| {
        if let Ok(u) = url::Url::parse(&caps[0]) {
            if let Some(h) = u.host_str() {
                return format!("{}://{h}/***", u.scheme());
            }
        }
        "***".to_string()
    })
    .chars()
    .take(260)
    .collect()
}

pub(crate) fn record_last_playback_error(msg: &str) {
    let cleaned = sanitize_error_text(msg.trim());
    if let Ok(mut g) = last_playback_error_store().write() {
        *g = cleaned;
    }
}

pub(crate) fn get_last_playback_error() -> String {
    last_playback_error_store()
        .read()
        .ok()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn cenc_probe_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if crate::ffmpeg::is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(5))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(60))
                .timeout(Duration::from_secs(10))
                .build()
                .expect("failed to build direct cenc probe client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(5))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(60))
                .timeout(Duration::from_secs(10))
                .build()
                .expect("failed to build cenc probe client")
        })
    }
}

fn media_dl_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if crate::ffmpeg::is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .timeout(Duration::from_secs(60))
                .build()
                .expect("failed to build direct media download client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .timeout(Duration::from_secs(60))
                .build()
                .expect("failed to build media download client")
        })
    }
}

fn playback_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if crate::ffmpeg::is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build direct playback http client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .tcp_nodelay(true)
                .connect_timeout(Duration::from_secs(6))
                .pool_max_idle_per_host(8)
                .pool_idle_timeout(Duration::from_secs(90))
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build playback http client")
        })
    }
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
    let profile = identity.profile;
    let detail_ua = build_app_ua(&profile, "74532", true);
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
            ("device_type", profile.device_model.into()),
            ("device_brand", profile.device_brand.into()),
            ("os_version", profile.os_version.into()),
            ("os_api", profile.os_api.to_string()),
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
            .header("User-Agent", &detail_ua)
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
        let code = parsed.get("code").and_then(|v| v.as_i64()).unwrap_or(-1);
        if code != 0 {
            last_err = if code == 101104 {
                "当前剧集分集目录暂不可用（错误码 101104）".to_string()
            } else {
                format!("App 详情接口拒绝请求（错误码 {code}）")
            };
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
            .map(crate::account::clean_cover)
            .unwrap_or_default();
        let intro = vd
            .get("series_intro")
            .or_else(|| vd.get("abstract"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let content_type = vd
            .get("content_type")
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as i32;
        let author = vd
            .get("author")
            .or_else(|| vd.pointer("/author_info/name"))
            .or_else(|| vd.pointer("/writer_info/name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let author_id = vd
            .get("author_id")
            .or_else(|| vd.pointer("/author_info/user_id"))
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        let score = vd
            .get("score")
            .or_else(|| vd.get("series_score"))
            .map(|v| match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        let status_text = vd
            .get("episode_right_text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let is_multi_season = vd
            .get("is_multi_season")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let season_index = vd
            .get("season_index")
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let album_id = vd
            .get("album_id")
            .or_else(|| vd.get("related_album_id"))
            .or_else(|| vd.get("album_id_str"))
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        let related_novel_title = vd
            .pointer("/related_book/book_name")
            .or_else(|| vd.pointer("/book_info/book_name"))
            .or_else(|| vd.get("related_book_name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let related_novel_book_id = vd
            .pointer("/related_book/book_id")
            .or_else(|| vd.pointer("/book_info/book_id"))
            .or_else(|| vd.get("related_book_id"))
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            })
            .unwrap_or_default();
        let tags: Vec<String> = vd
            .get("tags")
            .or_else(|| vd.get("category_list"))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| {
                        t.as_str()
                            .or_else(|| t.get("name").and_then(|x| x.as_str()))
                            .map(|s| s.trim().to_string())
                    })
                    .filter(|s| !s.is_empty())
                    .take(6)
                    .collect()
            })
            .unwrap_or_default();
        let actors: Vec<String> = vd
            .get("celebrities")
            .or_else(|| vd.get("actors"))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| {
                        t.as_str()
                            .or_else(|| t.get("name").and_then(|x| x.as_str()))
                            .map(|s| s.trim().to_string())
                    })
                    .filter(|s| !s.is_empty())
                    .take(8)
                    .collect()
            })
            .unwrap_or_default();

        let mut episodes = Vec::new();
        if let Some(rows) = vd.get("video_list").and_then(|v| v.as_array()) {
            episodes.reserve(rows.len());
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
                    .map(crate::account::clean_cover)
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
        }

        // 合集（content_type == 1003）在 video_detail 常返回全 0 集，补调 album_detail/v1/
        if episodes.is_empty() && (content_type == 1003 || !album_id.is_empty()) {
            let target_album = if !album_id.is_empty() && album_id != "0" {
                album_id.as_str()
            } else {
                sid
            };
            if let Ok(album_eps) = fetch_album_detail_episodes(target_album, &title, &cover).await {
                episodes = album_eps;
            }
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
                content_type,
                author,
                author_id,
                score,
                status_text,
                is_multi_season,
                season_index,
                album_id,
                related_novel_title,
                related_novel_book_id,
                tags,
                actors,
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

struct VideoCandidate {
    resp: PlayUrlResponse,
    short_height: u32,
    is_h264: bool,
    is_plain: bool,
}

fn pick_video_from_model_with_pref(model: &Value, vid: &str, pref: &QualityPref) -> Result<Option<PlayUrlResponse>, String> {
    let Some(vlist_val) = model.get("video_list") else {
        return Ok(None);
    };
    let items: Vec<&Value> = if let Some(arr) = vlist_val.as_array() {
        arr.iter().collect()
    } else if let Some(obj) = vlist_val.as_object() {
        obj.values().collect()
    } else {
        return Ok(None);
    };
    let key_seed = model
        .get("key_seed")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let mut candidates_out: Vec<VideoCandidate> = Vec::new();

    for item in items {
        let codec_raw = item
            .get("codec_type")
            .or_else(|| item.pointer("/video_meta/codec_type"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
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

        let mut url_candidates: Vec<&str> = Vec::new();
        for k in ["main_url", "backup_url", "backup_url_1"] {
            if let Some(s) = item.get(k).and_then(|v| v.as_str()) {
                if !s.trim().is_empty() {
                    url_candidates.push(s.trim());
                }
            }
        }
        if let Some(arr) = item.get("backup_url_list").and_then(|v| v.as_array()) {
            for v in arr {
                if let Some(s) = v.as_str() {
                    if !s.trim().is_empty() {
                        url_candidates.push(s.trim());
                    }
                }
            }
        }

        let mut resolved_url = String::new();
        for cand in url_candidates {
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

        let width = item
            .get("vwidth")
            .or_else(|| item.get("width"))
            .or_else(|| item.pointer("/video_meta/vwidth"))
            .or_else(|| item.pointer("/video_meta/width"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let height = item
            .get("vheight")
            .or_else(|| item.get("height"))
            .or_else(|| item.pointer("/video_meta/vheight"))
            .or_else(|| item.pointer("/video_meta/height"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as u32;
        let definition = item
            .get("definition")
            .or_else(|| item.pointer("/video_meta/definition"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let short_h = short_side_height(width, height, &definition);
        let q_label = if width > 0 && height > 0 && short_h > 0 {
            quality_label_from_height(short_h)
        } else if !definition.is_empty() {
            definition.clone()
        } else {
            quality_label_from_height(short_h)
        };
        let is_plain = spade_a.is_none();
        let has_spade = spade_a.is_some();

        candidates_out.push(VideoCandidate {
            resp: PlayUrlResponse {
                success: true,
                url: resolved_url,
                vid: vid.to_string(),
                source: "app".to_string(),
                codec: if is_h264 {
                    "h264".to_string()
                } else if is_hevc {
                    "hevc".to_string()
                } else {
                    codec_raw
                },
                has_spade_a: has_spade,
                referer: VIDEO_REFERER.to_string(),
                spade_a,
                local_path: None,
                width,
                height,
                definition,
                quality_label: q_label,
            },
            short_height: short_h,
            is_h264,
            is_plain,
        });
    }

    if candidates_out.is_empty() {
        return Ok(None);
    }

    let codec_plain_bonus = |c: &VideoCandidate| -> u8 {
        (if c.is_h264 { 2 } else { 0 }) + (if c.is_plain { 1 } else { 0 })
    };

    if let Some(target_h) = parse_target_quality(&pref.target) {
        // 1. 精确档位匹配（允许 40px 容差，覆盖 1088/728 等编码对齐宽高）
        let mut exact: Vec<&VideoCandidate> = candidates_out
            .iter()
            .filter(|c| c.short_height > 0 && c.short_height.abs_diff(target_h) <= 40)
            .collect();
        if !exact.is_empty() {
            exact.sort_by_key(|c| std::cmp::Reverse((codec_plain_bonus(c), c.short_height)));
            return Ok(Some(exact[0].resp.clone()));
        }

        if pref.allow_lower {
            // 2. 不超过目标的最高可用档位（例如选 540P 无 540P 时降到 480P，绝不反向跳 720P/1080P）
            let mut lower_or_eq: Vec<&VideoCandidate> = candidates_out
                .iter()
                .filter(|c| c.short_height > 0 && c.short_height <= target_h)
                .collect();
            if !lower_or_eq.is_empty() {
                lower_or_eq.sort_by_key(|c| std::cmp::Reverse((c.short_height, codec_plain_bonus(c))));
                return Ok(Some(lower_or_eq[0].resp.clone()));
            }
            // 3. 所有可用流均高于目标（如最低仅 540P 而用户选 360P）时，取最接近的最低可用档
            candidates_out.sort_by_key(|c| (if c.short_height > 0 { c.short_height } else { u32::MAX }, std::cmp::Reverse(codec_plain_bonus(c))));
            return Ok(Some(candidates_out[0].resp.clone()));
        }

        // 下载严格画质模式：仅允许 >= target_h 的流
        let mut higher_or_eq: Vec<&VideoCandidate> = candidates_out
            .iter()
            .filter(|c| c.short_height >= target_h)
            .collect();
        if !higher_or_eq.is_empty() {
            higher_or_eq.sort_by_key(|c| (c.short_height, std::cmp::Reverse(codec_plain_bonus(c))));
            return Ok(Some(higher_or_eq[0].resp.clone()));
        }
        let max_h = candidates_out.iter().map(|c| c.short_height).max().unwrap_or(0);
        let max_label = if max_h > 0 {
            quality_label_from_height(max_h)
        } else {
            "未知画质".to_string()
        };
        return Err(format!(
            "STRICT_QUALITY:未获取到 {}p 及以上画质（当前最高 {}），已关闭自动降级，未落盘低画质文件",
            target_h, max_label
        ));
    }

    // 自动最高（auto）：清晰度第一优先（1080P HEVC > 720P H264），同清晰度优先 H264 / 明文
    candidates_out.sort_by_key(|c| std::cmp::Reverse((c.short_height, codec_plain_bonus(c))));
    Ok(Some(candidates_out[0].resp.clone()))
}

pub async fn fetch_app_play_url(vid: &str) -> Result<PlayUrlResponse, String> {
    fetch_app_play_url_with_pref(vid, &QualityPref::default()).await
}

pub async fn fetch_app_play_url_with_pref(vid: &str, pref: &QualityPref) -> Result<PlayUrlResponse, String> {
    let vid = vid.trim();
    if vid.is_empty() || !vid.chars().all(|c| c.is_ascii_digit()) {
        return Err("无效的分集 ID".to_string());
    }

    let mut last_err = String::new();
    for attempt in 0..2 {
        if attempt == 1 {
            match crate::app_search::recover_device_identity_with_cooldown().await {
                Ok(true) => tokio::time::sleep(Duration::from_millis(260)).await,
                _ => break,
            }
        }
        match fetch_app_play_url_once(vid, pref).await {
            Ok(res) => return Ok(res),
            Err(e) => {
                if e.starts_with("STRICT_QUALITY:") {
                    let msg = e.trim_start_matches("STRICT_QUALITY:").to_string();
                    record_last_playback_error(&msg);
                    return Err(msg);
                }
                last_err = e;
            }
        }
    }
    if last_err.starts_with("STRICT_QUALITY:") {
        let msg = last_err.trim_start_matches("STRICT_QUALITY:").to_string();
        record_last_playback_error(&msg);
        Err(msg)
    } else {
        if !last_err.is_empty() {
            record_last_playback_error(&last_err);
        }
        Err("未获取到该集播放直链，可点击「切换设备指纹」重试；若当前 IP 也同时受限，请稍等片刻或切换网络/代理后再试。".to_string())
    }
}

fn build_v5_common_pairs(identity: &DeviceIdentity, version_code: &str, version_name: &str) -> Vec<(&'static str, String)> {
    let profile = identity.profile;
    vec![
        ("aid", "8662".into()),
        ("app_name", "novelread".into()),
        ("version_code", version_code.into()),
        ("version_name", version_name.into()),
        ("update_version_code", version_code.into()),
        ("manifest_version_code", version_code.into()),
        ("os", "android".into()),
        ("ssmix", "a".into()),
        ("channel", "update_64".into()),
        ("device_platform", "android".into()),
        ("device_type", profile.device_model.into()),
        ("device_brand", profile.device_brand.into()),
        ("os_version", profile.os_version.into()),
        ("os_api", profile.os_api.to_string()),
        ("ac", "wifi".into()),
        ("language", "zh".into()),
        ("host_abi", "arm64-v8a".into()),
        ("iid", identity.iid.clone()),
        ("cdid", identity.cdid.clone()),
        ("device_id", identity.device_id.clone()),
    ]
}

async fn try_play_route(
    route: PlayRoute,
    vid: &str,
    identity: &DeviceIdentity,
    pref: &QualityPref,
    video_ua: &str,
) -> Result<PlayUrlResponse, String> {
    let label = route.label();
    let profile = identity.profile;

    let run = async {
        let resp = match route {
            PlayRoute::V5SingleReading | PlayRoute::V5SingleLf => {
                let host = if route == PlayRoute::V5SingleReading {
                    "reading.snssdk.com"
                } else {
                    "api5-normal-lf.fqnovel.com"
                };
                let payload = serde_json::to_vec(&json!({
                    "video_id": vid,
                    "video_id_type": 0,
                    "device_level": 4,
                    "need_all_video_definition": true,
                    "need_mp4_align": false,
                    "use_os_player": false,
                    "video_platform": 1024,
                    "source": 4,
                    "from_video_id": ""
                }))
                .map_err(|e| e.to_string())?;
                let body = gzip_bytes(&payload)?;
                let base_pairs = build_v5_common_pairs(identity, "74732", "7.4.7.32");
                let base_url = format!("https://{host}{VIDEO_MODEL_V1_PATH}");
                let signed = sign_playback_v5(&base_url, &base_pairs, Some(&body), &profile, DEFAULT_FIELD21)?;
                let mut req = playback_client()
                    .post(&signed.url)
                    .header("User-Agent", video_ua)
                    .header("Accept", "application/json")
                    .header("Content-Type", "application/json; charset=utf-8")
                    .header("Content-Encoding", "gzip")
                    .header("x-khronos", signed.khronos)
                    .header("x-helios", signed.helios)
                    .header("x-medusa", signed.medusa);
                if let Some(stub) = signed.ss_stub {
                    req = req.header("x-ss-stub", stub);
                }
                req.body(body)
                    .send()
                    .await
                    .map_err(|e| format!("{label} 网络失败: {e}"))?
            }
            PlayRoute::V5TabB | PlayRoute::V5TabHl => {
                let host = if route == PlayRoute::V5TabB {
                    "api5-normal-sinfonlineb.fqnovel.com"
                } else {
                    "api5-normal-hl.fqnovel.com"
                };
                let mut base_pairs = build_v5_common_pairs(identity, "74732", "7.4.7.32");
                base_pairs.push(("video_id", vid.to_string()));
                base_pairs.push(("video_id_type", "0".into()));
                base_pairs.push(("device_level", "1".into()));
                base_pairs.push(("need_all_video_definition", "1".into()));
                base_pairs.push(("need_mp4_align", "0".into()));
                base_pairs.push(("use_os_player", "0".into()));
                base_pairs.push(("video_platform", "1024".into()));
                base_pairs.push(("source", "0".into()));
                base_pairs.push(("from_video_id", "".into()));
                let base_url = format!("https://{host}{VIDEO_TAB_API_PATH}");
                let signed = sign_playback_v5(&base_url, &base_pairs, None, &profile, DEFAULT_FIELD21)?;
                // GET 请求严禁携带 x-ss-stub / Content-Type / Content-Encoding
                playback_client()
                    .get(&signed.url)
                    .header("User-Agent", video_ua)
                    .header("Accept", "application/json; charset=utf-8")
                    .header("Accept-Language", "zh-CN,zh;q=0.9")
                    .header("x-khronos", signed.khronos)
                    .header("x-helios", signed.helios)
                    .header("x-medusa", signed.medusa)
                    .send()
                    .await
                    .map_err(|e| format!("{label} 网络失败: {e}"))?
            }
            PlayRoute::V5PlayerB => {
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
                let base_pairs = vec![
                    ("aid", "8662".into()),
                    ("app_name", "novelread".into()),
                    ("version_code", "74332".into()),
                    ("version_name", "7.4.3.32".into()),
                    ("channel", "update_64".into()),
                    ("device_platform", "android".into()),
                    ("device_type", profile.device_model.into()),
                    ("device_brand", profile.device_brand.into()),
                    ("os_version", profile.os_version.into()),
                    ("os_api", profile.os_api.to_string()),
                    ("update_version_code", "74332".into()),
                    ("iid", identity.iid.clone()),
                    ("cdid", identity.cdid.clone()),
                    ("device_id", identity.device_id.clone()),
                ];
                let base_url = format!("https://api5-normal-sinfonlineb.fqnovel.com{MULTI_VIDEO_MODEL_PLAYER_PATH}");
                let signed = sign_playback_v5(&base_url, &base_pairs, Some(&body), &profile, DEFAULT_FIELD21)?;
                let mut req = playback_client()
                    .post(&signed.url)
                    .header("User-Agent", video_ua)
                    .header("Accept", "application/json")
                    .header("Content-Type", "application/json; charset=utf-8")
                    .header("Content-Encoding", "gzip")
                    .header("x-khronos", signed.khronos)
                    .header("x-helios", signed.helios)
                    .header("x-medusa", signed.medusa);
                if let Some(stub) = signed.ss_stub {
                    req = req.header("x-ss-stub", stub);
                }
                req.body(body)
                    .send()
                    .await
                    .map_err(|e| format!("{label} 网络失败: {e}"))?
            }
            PlayRoute::PlayerSingleA => {
                // 红果 player 签名族单集 GET 回退：x-argus 的 install_id 必须为空串 ""，x-ss-stub 为空串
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
                    ("need_all_video_definition", "true".into()),
                    ("need_mp4_align", "false".into()),
                    ("use_os_player", "false".into()),
                    ("video_platform", "1024".into()),
                    ("source", "0".into()),
                    ("from_video_id", String::new()),
                    ("ts", ts.to_string()),
                    ("_rticket", ticket.to_string()),
                ]);
                let argus = sign_argus(&query, "", ts, 8662, &identity.device_id, "")?;
                let ladon = sign_ladon(ts, 8662);
                let single_ua = build_app_ua(&profile, "74332", true);
                let url = format!("{PLAYER_SINGLE_TAB_URL}?{query}");
                playback_client()
                    .get(&url)
                    .header("User-Agent", single_ua)
                    .header("Accept", "application/json; charset=utf-8,application/x-protobuf")
                    .header("x-ss-req-ticket", (ts * 1000).to_string())
                    .header("sdk-version", "2")
                    .header("x-xs-from-web", "0")
                    .header("passport-sdk-version", "5051452")
                    .header("x-ss-dp", "8662")
                    .header("x-khronos", ts.to_string())
                    .header("x-ladon", ladon)
                    .header("x-argus", argus)
                    .header("x-ss-stub", "")
                    .header("Content-Type", "application/json; charset=UTF-8")
                    .send()
                    .await
                    .map_err(|e| format!("{label} 网络失败: {e}"))?
            }
            PlayRoute::LegacyPlayerB => {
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
                let ticket = now_ms();
                let ts = ticket / 1000;
                let query = python_url_encode(&[
                    ("aid", "8662".into()),
                    ("app_name", "novelread".into()),
                    ("version_code", "74332".into()),
                    ("version_name", "7.4.3.32".into()),
                    ("channel", "update_64".into()),
                    ("device_platform", "android".into()),
                    ("device_type", profile.device_model.into()),
                    ("device_brand", profile.device_brand.into()),
                    ("os_version", profile.os_version.into()),
                    ("os_api", profile.os_api.to_string()),
                    ("update_version_code", "74332".into()),
                    ("iid", identity.iid.clone()),
                    ("cdid", identity.cdid.clone()),
                    ("device_id", identity.device_id.clone()),
                    ("ts", ts.to_string()),
                    ("_rticket", ticket.to_string()),
                ]);
                let argus = sign_argus(&query, &stub, ts, 8662, &identity.device_id, &identity.iid)?;
                let ladon = sign_ladon(ts, 8662);
                let url = format!("https://api5-normal-sinfonlineb.fqnovel.com{MULTI_VIDEO_MODEL_PLAYER_PATH}?{query}");
                playback_client()
                    .post(&url)
                    .header("User-Agent", video_ua)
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
                    .body(body)
                    .send()
                    .await
                    .map_err(|e| format!("{label} 网络失败: {e}"))?
            }
            PlayRoute::None => return Err("无效路由".to_string()),
        };

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("{label} 读取失败: {e}"))?;
        if text.trim().is_empty() {
            return Err(format!("{label} HTTP {} 空响应", status.as_u16()));
        }
        let outer: Value = serde_json::from_str(&text)
            .map_err(|e| format!("{label} JSON解析失败: {e}"))?;
        if let Some(code) = outer.get("code").and_then(|v| v.as_i64()) {
            if code != 0 {
                return Err(format!("{label} code={code}"));
            }
        }
        match extract_play_from_outer(&outer, vid, pref, video_ua).await? {
            Some(res) => Ok(res),
            None => Err(format!("{label} 无可用播放模型")),
        }
    };

    tokio::time::timeout(Duration::from_secs(6), run)
        .await
        .map_err(|_| format!("{label} 超时"))?
}

async fn race_routes(
    routes: &[PlayRoute],
    vid: &str,
    identity: &DeviceIdentity,
    pref: &QualityPref,
    video_ua: &str,
) -> Result<(PlayRoute, PlayUrlResponse), (Option<String>, Vec<String>)> {
    let mut join_set = tokio::task::JoinSet::new();
    for &route in routes {
        let vid_owned = vid.to_string();
        let id_owned = identity.clone();
        let pref_owned = pref.clone();
        let ua_owned = video_ua.to_string();
        join_set.spawn(async move {
            let res = try_play_route(route, &vid_owned, &id_owned, &pref_owned, &ua_owned).await;
            (route, res)
        });
    }

    let mut strict_err: Option<String> = None;
    let mut errs: Vec<String> = Vec::with_capacity(routes.len());
    while let Some(joined) = join_set.join_next().await {
        match joined {
            Ok((route, Ok(res))) => {
                join_set.abort_all();
                return Ok((route, res));
            }
            Ok((_route, Err(e))) => {
                if e.starts_with("STRICT_QUALITY:") {
                    strict_err = Some(e);
                } else {
                    errs.push(e);
                }
            }
            Err(join_err) => {
                errs.push(format!("竞速任务异常: {join_err}"));
            }
        }
    }
    Err((strict_err, errs))
}

async fn fetch_app_play_url_once(vid: &str, pref: &QualityPref) -> Result<PlayUrlResponse, String> {
    let identity = get_device_identity().await?;
    let profile = identity.profile;
    let video_ua = build_app_ua(&profile, "73932", true);
    let mut all_errs: Vec<String> = Vec::new();
    let mut strict_quality_err: Option<String> = None;

    // Batch 1（极速主通道，并发 2 路，命中记住的首选路线优先并发）
    let preferred = get_preferred_route();
    let mut batch1: Vec<PlayRoute> = Vec::with_capacity(2);
    if preferred != PlayRoute::None && preferred != PlayRoute::LegacyPlayerB {
        batch1.push(preferred);
        let companion = if preferred == PlayRoute::V5SingleReading {
            PlayRoute::V5TabB
        } else {
            PlayRoute::V5SingleReading
        };
        if !batch1.contains(&companion) {
            batch1.push(companion);
        }
    } else {
        batch1.push(PlayRoute::V5SingleReading);
        batch1.push(PlayRoute::V5TabB);
    }

    match race_routes(&batch1, vid, &identity, pref, &video_ua).await {
        Ok((route, res)) => {
            set_preferred_route(route);
            return Ok(res);
        }
        Err((strict, errs)) => {
            if let Some(s) = strict {
                return Err(s);
            }
            all_errs.extend(errs);
        }
    }

    // Batch 2（仅当主通道全失败/全空时触发，并发备用 V5 线路）
    let batch2: Vec<PlayRoute> = [
        PlayRoute::V5SingleLf,
        PlayRoute::V5TabHl,
        PlayRoute::V5PlayerB,
        PlayRoute::V5SingleReading,
        PlayRoute::V5TabB,
    ]
    .into_iter()
    .filter(|r| !batch1.contains(r))
    .take(3)
    .collect();

    if !batch2.is_empty() {
        match race_routes(&batch2, vid, &identity, pref, &video_ua).await {
            Ok((route, res)) => {
                set_preferred_route(route);
                return Ok(res);
            }
            Err((strict, errs)) => {
                if let Some(s) = strict {
                    strict_quality_err = Some(s);
                }
                all_errs.extend(errs);
            }
        }
    }

    // Batch 3（仅当所有 V5 线路均失败时触发：先尝试 player 签名族单集 GET 高清回退，再尝试旧签名兜底）
    match try_play_route(PlayRoute::PlayerSingleA, vid, &identity, pref, &video_ua).await {
        Ok(res) => return Ok(res),
        Err(e) => {
            if e.starts_with("STRICT_QUALITY:") {
                return Err(e);
            }
            all_errs.push(e);
        }
    }

    match try_play_route(PlayRoute::LegacyPlayerB, vid, &identity, pref, &video_ua).await {
        Ok(res) => return Ok(res),
        Err(e) => {
            if e.starts_with("STRICT_QUALITY:") {
                return Err(e);
            }
            all_errs.push(e);
        }
    }

    if let Some(err) = strict_quality_err {
        return Err(err);
    }
    let summary = all_errs.join(" | ");
    if summary.is_empty() {
        Err("App 端未获取到该集播放直链".to_string())
    } else {
        Err(format!("App 端未获取到该集播放直链（{summary}）"))
    }
}

fn resp_short_height(resp: &PlayUrlResponse) -> u32 {
    short_side_height(resp.width, resp.height, &resp.definition)
}

fn resp_codec_plain_bonus(resp: &PlayUrlResponse) -> u8 {
    let is_h264 = resp.codec.eq_ignore_ascii_case("h264") || resp.codec.eq_ignore_ascii_case("avc");
    let is_plain = resp.spade_a.is_none();
    (if is_h264 { 2 } else { 0 }) + (if is_plain { 1 } else { 0 })
}

fn candidate_satisfies_pref(resp: &PlayUrlResponse, pref: &QualityPref) -> bool {
    let h = resp_short_height(resp);
    if let Some(target_h) = parse_target_quality(&pref.target) {
        h > 0 && h.abs_diff(target_h) <= 40
    } else {
        h >= 1080
    }
}

fn is_better_for_pref(cand: &PlayUrlResponse, cur: &PlayUrlResponse, pref: &QualityPref) -> bool {
    let ch = resp_short_height(cand);
    let bh = resp_short_height(cur);
    let cb = resp_codec_plain_bonus(cand);
    let bb = resp_codec_plain_bonus(cur);

    if let Some(target_h) = parse_target_quality(&pref.target) {
        let rank = |h: u32, b: u8| -> (u8, i32, u8) {
            if h > 0 && h.abs_diff(target_h) <= 40 {
                (3, h as i32, b)
            } else if pref.allow_lower {
                if h > 0 && h <= target_h {
                    (2, h as i32, b)
                } else if h > 0 {
                    (1, -(h as i32), b)
                } else {
                    (0, 0, b)
                }
            } else if h >= target_h {
                (2, -(h as i32), b)
            } else {
                (0, h as i32, b)
            }
        };
        rank(ch, cb) > rank(bh, bb)
    } else {
        (ch, cb) > (bh, bb)
    }
}

/// 解析 `video_model`：兼容对象、JSON 字符串与 Base64 编码 JSON 字符串。
fn decode_video_model_value(val: &Value) -> Option<Value> {
    match val {
        Value::Object(_) => Some(val.clone()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            let json_str = if trimmed.starts_with('{') {
                trimmed.to_string()
            } else {
                let bytes = BASE64.decode(trimmed).ok()?;
                String::from_utf8(bytes).ok()?
            };
            serde_json::from_str::<Value>(&preserve_large_ids(&json_str))
                .ok()
                .filter(|v| v.is_object())
        }
        _ => None,
    }
}

fn check_model_identity_and_permission(row: &Value, vid: &str) -> Result<(), String> {
    if let Some(code) = row.get("code").or_else(|| row.get("Code")).and_then(|v| v.as_i64()) {
        if code != 0 {
            return Err(format!("业务错误码 {code}"));
        }
    }
    for flag_key in ["can_play", "has_permission"] {
        if let Some(v) = row.get(flag_key) {
            let blocked = match v {
                Value::Bool(false) => true,
                Value::Number(n) => n.as_i64() == Some(0),
                Value::String(s) => matches!(s.trim().to_ascii_lowercase().as_str(), "false" | "0"),
                _ => false,
            };
            if blocked {
                return Err("上游暂未提供本集播放权限".to_string());
            }
        }
    }
    for id_key in ["vid", "episode_id"] {
        if let Some(v) = row.get(id_key) {
            let id_s = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            if !id_s.is_empty() && id_s != "0" && !vid.is_empty() && id_s != vid {
                return Err(format!("分集编号不符 ({id_s} != {vid})"));
            }
        }
    }
    Ok(())
}

async fn extract_play_from_outer(outer: &Value, vid: &str, pref: &QualityPref, video_ua: &str) -> Result<Option<PlayUrlResponse>, String> {
    let model_val = outer
        .pointer("/data/video_model")
        .or_else(|| outer.pointer(&format!("/data/1004/{vid}/video_model")))
        .or_else(|| outer.pointer(&format!("/data/video_model_data/{vid}/video_model")))
        .or_else(|| outer.pointer(&format!("/data/{vid}/video_model")))
        .or_else(|| outer.pointer(&format!("/data/video_model/{vid}")))
        .or_else(|| outer.pointer("/data/video_data/video_model"))
        .or_else(|| outer.pointer("/data/0/video_model"));

    let Some(m) = model_val.and_then(decode_video_model_value) else {
        return Ok(None);
    };
    if let Some(data) = outer.get("data").filter(|v| v.is_object()) {
        if check_model_identity_and_permission(data, vid).is_err() {
            return Ok(None);
        }
    }
    if check_model_identity_and_permission(&m, vid).is_err() {
        return Ok(None);
    }
    let mut last_strict_err: Option<String> = None;
    let mut best = match pick_video_from_model_with_pref(&m, vid, pref) {
        Ok(r) => r,
        Err(e) => {
            last_strict_err = Some(e);
            None
        }
    };
    if let Some(ref res) = best {
        if candidate_satisfies_pref(res, pref) {
            return Ok(Some(res.clone()));
        }
    }
    if let Some(fb_url) = m.get("fallback_api").and_then(extract_fallback_url) {
        let mut candidates = Vec::new();
        // 优先请求 codec_type=1（通常返回包含 1080P HEVC 的完整阶梯）
        if let Some(u) = replace_query_params(&fb_url, &[("codec_type", "1")]) {
            candidates.push(u);
        }
        if let Some(u) = replace_query_params(&fb_url, &[("codec_type", "0"), ("force_codec", "h264")]) {
            candidates.push(u);
        }
        if let Some(u) = replace_query_params(
            &fb_url,
            &[
                ("codec_type", "0"),
                ("force_codec", "h264"),
                ("device_level", "0"),
                ("use_os_player", "1"),
            ],
        ) {
            candidates.push(u);
        }
        candidates.push(fb_url);
        for cand in candidates {
            if let Ok(fb_resp) = playback_client()
                .get(&cand)
                .header("User-Agent", video_ua)
                .send()
                .await
            {
                if let Ok(fb_json) = fb_resp.json::<Value>().await {
                    if let Some(info) = fb_json.pointer("/video_info/data") {
                        match pick_video_from_model_with_pref(info, vid, pref) {
                            Ok(Some(res)) => {
                                let should_take = match best.as_ref() {
                                    None => true,
                                    Some(cur) => is_better_for_pref(&res, cur, pref),
                                };
                                if should_take {
                                    best = Some(res);
                                    if let Some(ref cur) = best {
                                        if candidate_satisfies_pref(cur, pref) {
                                            return Ok(Some(cur.clone()));
                                        }
                                    }
                                }
                            }
                            Ok(None) => {}
                            Err(e) => {
                                last_strict_err = Some(e);
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(res) = best {
        return Ok(Some(res));
    }
    if let Some(err) = last_strict_err {
        return Err(err);
    }
    Ok(None)
}

fn decrypted_cache_dir() -> std::path::PathBuf {
    crate::ffmpeg::decrypted_cache_dir()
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

/// 并发分片拉取加密片源（文件 >= 1 MiB 且服务端支持 HTTP 206 Range 时自动 4 并发切片下载，否则回退单流读取）。
async fn download_bytes_fast(
    url: &str,
    ua: &str,
    referer: Option<&str>,
) -> Result<Vec<u8>, reqwest::StatusCode> {
    let client = media_dl_client();
    // 1. 探测 Range 支持与文件总长度
    let mut probe_req = client
        .get(url)
        .header("User-Agent", ua)
        .header("Accept-Encoding", "identity")
        .header("Range", "bytes=0-0");
    if let Some(r) = referer {
        probe_req = probe_req.header("Referer", r);
    }
    if let Ok(probe_resp) = probe_req.send().await {
        if probe_resp.status().as_u16() == 206 {
            let total_opt = probe_resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split('/').nth(1))
                .and_then(|n| n.trim().parse::<usize>().ok());
            if let Some(total) = total_opt {
                if total >= 1_048_576 && total <= 128 * 1024 * 1024 {
                    let chunks: usize = 4;
                    let part_size = (total + chunks - 1) / chunks;
                    let mut handles = Vec::with_capacity(chunks);
                    for i in 0..chunks {
                        let start = i * part_size;
                        if start >= total {
                            break;
                        }
                        let end = (start + part_size - 1).min(total - 1);
                        let u = url.to_string();
                        let ua_s = ua.to_string();
                        let ref_s = referer.map(|s| s.to_string());
                        handles.push(tokio::spawn(async move {
                            let mut req = media_dl_client()
                                .get(&u)
                                .header("User-Agent", &ua_s)
                                .header("Accept-Encoding", "identity")
                                .header("Range", format!("bytes={start}-{end}"));
                            if let Some(r) = ref_s.as_deref() {
                                req = req.header("Referer", r);
                            }
                            let resp = req.send().await.ok()?;
                            if !resp.status().is_success() {
                                return None;
                            }
                            let bytes = resp.bytes().await.ok()?;
                            if bytes.len() != (end - start + 1) {
                                return None;
                            }
                            Some((start, bytes))
                        }));
                    }
                    let mut buf = vec![0u8; total];
                    let mut all_ok = true;
                    for h in handles {
                        match h.await {
                            Ok(Some((start, bytes))) => {
                                buf[start..start + bytes.len()].copy_from_slice(&bytes);
                            }
                            _ => {
                                all_ok = false;
                                break;
                            }
                        }
                    }
                    if all_ok {
                        return Ok(buf);
                    }
                }
            }
        }
        // Range 探测返回非 2xx（如 403/416）时不直接失败，平滑回退到下方单流完整 GET
    }

    // 2. 平滑回退：单流完整 GET 下载
    let mut req = client
        .get(url)
        .header("User-Agent", ua)
        .header("Accept-Encoding", "identity");
    if let Some(r) = referer {
        req = req.header("Referer", r);
    }
    let dl_resp = req
        .send()
        .await
        .map_err(|_| reqwest::StatusCode::BAD_GATEWAY)?;
    if !dl_resp.status().is_success() {
        return Err(dl_resp.status());
    }
    dl_resp
        .bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|_| reqwest::StatusCode::BAD_GATEWAY)
}

/// 将任意 `PlayUrlResponse` 转化为 WebView 可直接播放的地址：
/// - 若携带 `spade_a`（CENC-AES-CTR 加密 MP4）：下载 → 解密 → 缓存落盘 → 返回本地 `/local` Range 流地址。
/// - 若为普通远程 HTTP/HTTPS URL：包装为本地 `/proxy` 流地址，透传正确 `Referer` 与 `Range`。
pub async fn prepare_playable_response(mut resp: PlayUrlResponse) -> Result<PlayUrlResponse, String> {
    if let Some(spade) = resp.spade_a.clone().filter(|s| !s.trim().is_empty()) {
        let q_part = {
            let h = short_side_height(resp.width, resp.height, &resp.definition);
            if h > 0 { format!("{h}p") } else { "auto".to_string() }
        };
        let c_part = safe_vid_name(&resp.codec);
        let out_path = decrypted_cache_dir().join(format!(
            "{}_{}_{}.mp4",
            safe_vid_name(&resp.vid),
            q_part,
            c_part
        ));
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
            VIDEO_REFERER.to_string()
        } else {
            resp.referer.trim().to_string()
        };
        let dl_ua = build_app_ua(&crate::app_search::current_profile(), "71332", true);

        // 优先走流式 CENC Range 实时解密代理（首轮仅探测 256 KiB，零落盘秒开）
        // 仅在 HTTP 403/401 时重试空 Referer，遇到 mvex/moof 等结构性原因立即回退
        for ref_try in [referer.as_str(), ""] {
            match crate::cenc_stream::register_cenc_stream(
                resp.url.clone(),
                ref_try.to_string(),
                dl_ua.clone(),
                key,
                cenc_probe_client(),
            )
            .await
            {
                Ok((stream_url, detected_codec)) => {
                    if !detected_codec.is_empty() {
                        resp.codec = detected_codec;
                    }
                    resp.url = stream_url;
                    resp.has_spade_a = false;
                    resp.spade_a = None;
                    resp.local_path = None;
                    return Ok(resp);
                }
                Err(e) => {
                    let retry_empty_ref = !ref_try.is_empty()
                        && (e.contains("HTTP 403") || e.contains("HTTP 401"));
                    if !retry_empty_ref {
                        break;
                    }
                }
            }
        }

        // 流式探测不可用时平滑回退：整集并发下载 → 解密 → 落盘缓存
        let mut enc_bytes_opt = None;
        let mut last_status = None;
        for ref_opt in [Some(referer.as_str()), None] {
            match download_bytes_fast(&resp.url, &dl_ua, ref_opt).await {
                Ok(bytes) => {
                    enc_bytes_opt = Some(bytes);
                    break;
                }
                Err(st) => {
                    last_status = Some(st);
                    if st.as_u16() != 403 {
                        break;
                    }
                }
            }
        }
        let Some(enc_bytes) = enc_bytes_opt else {
            let st = last_status
                .map(|s| s.to_string())
                .unwrap_or_else(|| "未知错误".to_string());
            return Err(format!("拉取片源失败: HTTP {st}"));
        };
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

/// 剥离括号版本标签、季号与尾缀，得到便于多季/同原著匹配的核心剧名。
pub(crate) fn core_title(raw: &str) -> String {
    let mut t = raw.trim().trim_matches(|c| matches!(c, '《' | '》' | '"' | '\'' | '“' | '”' | '‘' | '’')).to_string();
    static BRACKET_RE: OnceLock<regex::Regex> = OnceLock::new();
    static SEASON_TAIL_RE: OnceLock<regex::Regex> = OnceLock::new();
    static VERSION_TAIL_RE: OnceLock<regex::Regex> = OnceLock::new();
    let bracket_re = BRACKET_RE.get_or_init(|| regex::Regex::new(r"[\(（\[【][^\)）\]】]{1,20}[\)）\]】]").unwrap());
    let season_re = SEASON_TAIL_RE.get_or_init(|| {
        regex::Regex::new(
            r"(?i)\s*(第\s*[0-9一二三四五六七八九十百两]+\s*[季部期篇]|之\s*[二三四五六七八九十两]|season\s*\d+|s\d+|Ⅱ|ⅱ|Ⅲ|ⅲ|Ⅳ|ⅳ|\b(?:II|III|IV)\b|续集|下部|下篇|[2-9])\s*$",
        )
        .unwrap()
    });
    let version_re = VERSION_TAIL_RE.get_or_init(|| {
        regex::Regex::new(r"\s*(短剧版|漫剧版|动态漫版|动漫版|真人版|新版|旧版|完整版|精编版|特别篇|番外篇?)\s*$").unwrap()
    });
    for _ in 0..4 {
        let prev = t.clone();
        t = bracket_re.replace_all(&t, "").trim().to_string();
        t = season_re.replace_all(&t, "").trim().to_string();
        t = version_re.replace_all(&t, "").trim().to_string();
        t = t.trim_matches(|c: char| matches!(c, '《' | '》' | '-' | ':' | '：' | '·' | '—' | '，' | ',' | ' ')).to_string();
        if t == prev {
            break;
        }
    }
    t
}

fn parse_cn_num(raw: &str) -> Option<u32> {
    if let Ok(n) = raw.parse::<u32>() {
        return Some(n);
    }
    let digit = |c: char| -> Option<u32> {
        match c {
            '零' => Some(0),
            '一' => Some(1),
            '二' | '两' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        }
    };
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let mut total = 0u32;
    let mut current = 0u32;
    for ch in s.chars() {
        if let Some(d) = digit(ch) {
            current = d;
        } else if ch == '十' {
            let mul = if current == 0 { 1 } else { current };
            total += mul * 10;
            current = 0;
        } else if ch == '百' {
            let mul = if current == 0 { 1 } else { current };
            total += mul * 100;
            current = 0;
        } else {
            return None;
        }
    }
    let val = total + current;
    if val > 0 { Some(val) } else { None }
}

fn parse_season_num(title: &str) -> u32 {
    static EXPLICIT_RE: OnceLock<regex::Regex> = OnceLock::new();
    static ZHI_RE: OnceLock<regex::Regex> = OnceLock::new();
    static ROMAN_RE: OnceLock<regex::Regex> = OnceLock::new();
    static SEQUEL_RE: OnceLock<regex::Regex> = OnceLock::new();
    static BRACKET_RE: OnceLock<regex::Regex> = OnceLock::new();
    static VERSION_TAIL_RE: OnceLock<regex::Regex> = OnceLock::new();
    static TRAILING_NUM_RE: OnceLock<regex::Regex> = OnceLock::new();

    let explicit_re = EXPLICIT_RE.get_or_init(|| {
        regex::Regex::new(r"(?i)(?:第\s*([0-9一二三四五六七八九十两]+)\s*[季部期篇]|season\s*(\d+)|\bs(\d+)\b)").unwrap()
    });
    if let Some(cap) = explicit_re.captures(title) {
        let raw = cap
            .get(1)
            .or_else(|| cap.get(2))
            .or_else(|| cap.get(3))
            .map(|m| m.as_str())
            .unwrap_or("1");
        if let Some(n) = parse_cn_num(raw) {
            return n.max(1);
        }
    }

    let zhi_re = ZHI_RE.get_or_init(|| {
        regex::Regex::new(r"之\s*([二三四五六七八九十两])").unwrap()
    });
    if let Some(cap) = zhi_re.captures(title) {
        if let Some(n) = cap.get(1).and_then(|m| parse_cn_num(m.as_str())) {
            return n.max(1);
        }
    }

    let roman_re = ROMAN_RE.get_or_init(|| {
        regex::Regex::new(r"(Ⅱ|ⅱ|Ⅲ|ⅲ|Ⅳ|ⅳ|\b(?:II|III|IV)\b)").unwrap()
    });
    if let Some(cap) = roman_re.captures(title) {
        return match cap.get(1).map(|m| m.as_str()).unwrap_or("") {
            "Ⅱ" | "ⅱ" | "II" => 2,
            "Ⅲ" | "ⅲ" | "III" => 3,
            "Ⅳ" | "ⅳ" | "IV" => 4,
            _ => 1,
        };
    }

    let sequel_re = SEQUEL_RE.get_or_init(|| {
        regex::Regex::new(r"(?:续集|下部|下篇)\s*$").unwrap()
    });
    if sequel_re.is_match(title.trim()) {
        return 2;
    }

    // 剥除末尾括号标签与版本后缀后，识别独立末尾季号（如《师承家学，困厄自消2》→ 2）
    let bracket_re = BRACKET_RE.get_or_init(|| {
        regex::Regex::new(r"[\(（\[【][^\)）\]】]{1,20}[\)）\]】]").unwrap()
    });
    let version_re = VERSION_TAIL_RE.get_or_init(|| {
        regex::Regex::new(r"\s*(短剧版|漫剧版|动态漫版|动漫版|真人版|新版|旧版|完整版|精编版|特别篇|番外篇?)\s*$").unwrap()
    });
    let mut cleaned = title
        .trim()
        .trim_matches(|c| matches!(c, '《' | '》' | '"' | '\'' | '“' | '”' | '‘' | '’'))
        .to_string();
    for _ in 0..3 {
        let prev = cleaned.clone();
        cleaned = bracket_re.replace_all(&cleaned, "").trim().to_string();
        cleaned = version_re.replace_all(&cleaned, "").trim().to_string();
        if cleaned == prev {
            break;
        }
    }

    let trailing_re = TRAILING_NUM_RE.get_or_init(|| {
        regex::Regex::new(r"(?:\D|^)(\d{1,2})\s*$").unwrap()
    });
    if let Some(cap) = trailing_re.captures(&cleaned) {
        if let Some(m) = cap.get(1) {
            // 仅在 2..=20 范围内视为季号，避免将年份（如 1998/2025）等误判为季号
            let before = &cleaned[..m.start()];
            let prev_is_digit = before.chars().last().map(|c| c.is_ascii_digit()).unwrap_or(false);
            if !prev_is_digit {
                if let Ok(n) = m.as_str().parse::<u32>() {
                    if (2..=20).contains(&n) {
                        return n;
                    }
                }
            }
        }
    }

    1
}

fn extract_season_variant_hint(title: &str) -> Option<String> {
    static BRACKET_RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = BRACKET_RE.get_or_init(|| regex::Regex::new(r"[\(（\[【]([^\)）\]】]{1,12})[\)）\]】]").unwrap());
    if let Some(cap) = re.captures(title) {
        let inner = cap.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        if !inner.is_empty() {
            return Some(inner.to_string());
        }
    }
    for kw in ["AI剧", "漫剧版", "动态漫", "漫剧", "动漫版", "真人版", "特别篇", "番外", "精编版", "完整版", "新版"] {
        if title.contains(kw) {
            return Some(kw.to_string());
        }
    }
    None
}

fn finalize_season_labels(seasons: &mut Vec<SeasonItem>, require_distinct_seasons: bool) {
    if seasons.len() <= 1 {
        return;
    }
    seasons.sort_by_key(|s| (s.season_index, s.series_title.clone()));

    let distinct_indices: std::collections::HashSet<u32> =
        seasons.iter().map(|s| s.season_index).collect();
    if require_distinct_seasons && distinct_indices.len() <= 1 {
        seasons.clear();
        return;
    }

    let mut counts: std::collections::HashMap<u32, usize> = std::collections::HashMap::new();
    for s in seasons.iter() {
        *counts.entry(s.season_index).or_insert(0) += 1;
    }

    let mut used_labels: std::collections::HashSet<String> = std::collections::HashSet::new();
    for s in seasons.iter_mut() {
        let base_label = if s.season_index > 0 {
            format!("第 {} 季", s.season_index)
        } else {
            s.series_title.clone()
        };
        let is_dup = counts.get(&s.season_index).copied().unwrap_or(0) > 1;
        let mut candidate = if is_dup {
            if let Some(hint) = extract_season_variant_hint(&s.series_title) {
                format!("{base_label} · {hint}")
            } else if !s.series_title.trim().is_empty() {
                s.series_title.trim().to_string()
            } else {
                base_label.clone()
            }
        } else {
            base_label.clone()
        };
        if !used_labels.insert(candidate.clone()) {
            let mut k = 2usize;
            while used_labels.contains(&format!("{candidate} ({k})")) {
                k += 1;
            }
            candidate = format!("{candidate} ({k})");
            used_labels.insert(candidate.clone());
        }
        s.label = candidate;
    }
}

fn norm_title_key(raw: &str) -> String {
    core_title(raw)
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn format_label_for_drama(title: &str, tags: &[String]) -> String {
    let lower = format!("{} {}", title, tags.join(" ")).to_lowercase();
    if lower.contains("ai剧") || lower.contains("ai漫") {
        "AI 剧".to_string()
    } else if lower.contains("漫剧") || lower.contains("动态漫") || lower.contains("动漫") || lower.contains("动画") {
        "漫剧".to_string()
    } else {
        "真人短剧".to_string()
    }
}

/// 合集（content_type == 1003）详情补调 `/novel/player/album_detail/v1/`。
async fn fetch_album_detail_episodes(
    album_id: &str,
    album_title: &str,
    fallback_cover: &str,
) -> Result<Vec<EpisodeItem>, String> {
    let aid_clean = album_id.trim();
    if aid_clean.is_empty() || !aid_clean.chars().all(|c| c.is_ascii_digit()) {
        return Err("无效的合集 ID".to_string());
    }
    let identity = get_device_identity().await?;
    let profile = identity.profile;
    let ua = build_app_ua(&profile, "74532", true);
    let ticket = now_ms();
    let ts = ticket / 1000;
    let query = python_url_encode(&[
        ("aid", "8662".into()),
        ("app_name", "novelread".into()),
        ("version_code", "74532".into()),
        ("version_name", "7.4.5.32".into()),
        ("channel", "update_64".into()),
        ("device_platform", "android".into()),
        ("device_type", profile.device_model.into()),
        ("device_brand", profile.device_brand.into()),
        ("os_version", profile.os_version.into()),
        ("os_api", profile.os_api.to_string()),
        ("album_id", aid_clean.to_string()),
        ("iid", identity.iid.clone()),
        ("cdid", identity.cdid.clone()),
        ("device_id", identity.device_id.clone()),
        ("ts", ts.to_string()),
        ("_rticket", ticket.to_string()),
    ]);
    let argus = sign_argus(&query, "", ts, 8662, &identity.device_id, &identity.iid)?;
    let ladon = sign_ladon(ts, 8662);

    for host in DETAIL_HOSTS {
        let url = format!("https://{host}/novel/player/album_detail/v1/?{query}");
        let Ok(resp) = playback_client()
            .get(&url)
            .header("User-Agent", &ua)
            .header("x-ss-req-ticket", ticket.to_string())
            .header("sdk-version", "2")
            .header("x-xs-from-web", "0")
            .header("passport-sdk-version", "5051452")
            .header("x-ss-dp", "8662")
            .header("x-khronos", ts.to_string())
            .header("x-ladon", &ladon)
            .header("x-argus", &argus)
            .send()
            .await
        else {
            continue;
        };
        let Ok(raw_text) = resp.text().await else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&preserve_large_ids(&raw_text)) else {
            continue;
        };
        let album_val = match parsed.pointer("/data/album_data") {
            Some(Value::String(s)) => serde_json::from_str::<Value>(s).ok(),
            Some(v) => Some(v.clone()),
            None => None,
        };
        let Some(album_obj) = album_val else {
            continue;
        };
        let Some(videos) = album_obj.get("video_detail_list").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut out = Vec::with_capacity(videos.len());
        for (i, v) in videos.iter().enumerate() {
            let vid = v
                .get("series_id_str")
                .or_else(|| v.get("series_id"))
                .map(|x| match x {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                })
                .unwrap_or_default();
            if vid.is_empty() || vid == "0" {
                continue;
            }
            let raw_t = v
                .get("series_title")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim();
            let ep_title = if !album_title.is_empty() {
                let rest = raw_t.strip_prefix(album_title).unwrap_or(raw_t).trim();
                if rest.is_empty() { raw_t.to_string() } else { rest.to_string() }
            } else {
                raw_t.to_string()
            };
            let ep_idx = v
                .pointer("/video_list/0/vid_index")
                .and_then(|x| x.as_u64())
                .map(|n| n as u32)
                .unwrap_or((i + 1) as u32);
            let ep_cover = v
                .get("series_cover")
                .and_then(|x| x.as_str())
                .map(crate::account::clean_cover)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| fallback_cover.to_string());
            out.push(EpisodeItem {
                index: ep_idx,
                vid,
                title: if ep_title.is_empty() {
                    format!("第 {ep_idx} 集")
                } else {
                    ep_title
                },
                cover: ep_cover,
                web_available: Some(true),
            });
        }
        if !out.is_empty() {
            return Ok(out);
        }
    }
    Err("未获取到合集分集列表".to_string())
}

fn seasons_union_cache() -> &'static std::sync::RwLock<std::collections::HashMap<String, Vec<SeasonItem>>> {
    static CACHE: OnceLock<std::sync::RwLock<std::collections::HashMap<String, Vec<SeasonItem>>>> =
        OnceLock::new();
    CACHE.get_or_init(|| std::sync::RwLock::new(std::collections::HashMap::new()))
}

fn merge_season_item(map: &mut std::collections::HashMap<String, SeasonItem>, item: SeasonItem) {
    if item.series_id.is_empty() || item.series_id == "0" {
        return;
    }
    if let Some(existing) = map.get_mut(&item.series_id) {
        if existing.cover.is_empty() && !item.cover.is_empty() {
            existing.cover = item.cover;
        }
        if existing.episode_count == 0 && item.episode_count > 0 {
            existing.episode_count = item.episode_count;
            existing.upcoming = item.upcoming;
        }
        if existing.season_index == 0 && item.season_index > 0 {
            existing.season_index = item.season_index;
            existing.label = format!("第 {} 季", item.season_index);
        }
        if existing.series_title.trim().is_empty() && !item.series_title.trim().is_empty() {
            existing.series_title = item.series_title;
        }
        if !existing.upcoming && item.upcoming {
            // 保留已上线状态，避免被残缺条目误覆盖为待上线
        } else if existing.episode_count == 0 && !item.upcoming {
            existing.upcoming = false;
        }
    } else {
        map.insert(item.series_id.clone(), item);
    }
}

fn has_season_gap(items: &[SeasonItem]) -> bool {
    let mut indices = std::collections::HashSet::new();
    let mut max_idx = 0u32;
    for s in items {
        if s.season_index > 0 {
            indices.insert(s.season_index);
            if s.season_index > max_idx {
                max_idx = s.season_index;
            }
        }
    }
    max_idx >= 3 && indices.len() < max_idx as usize
}

/// 获取同一剧集的多季列表：并集合并 `/reading/bookapi/plan/`、搜索与联想结果及会话缓存，避免切换指纹导致缺季。
pub async fn fetch_series_seasons(series_id: &str, series_title: &str) -> Result<Vec<SeasonItem>, String> {
    let sid = series_id.trim();
    if sid.is_empty() || sid.starts_with("xifan:") || sid.starts_with("hema:") {
        return Ok(Vec::new());
    }
    let mut merged_map: std::collections::HashMap<String, SeasonItem> =
        std::collections::HashMap::new();
    let mut plan_count = 0usize;

    if let Ok(identity) = get_device_identity().await {
        let plan_params = vec![("series_id", sid.to_string())];
        let plan_text: Option<String> = if let Ok(signed_v5) = crate::app_search::signed_v5_read_request(
            "api5-normal-lq.fqnovel.com",
            "/reading/bookapi/plan/",
            &plan_params,
            &identity,
        ) {
            let mut req = playback_client().get(&signed_v5.url);
            for (k, v) in &signed_v5.headers {
                req = req.header(k.as_str(), v.as_str());
            }
            match req.send().await {
                Ok(r) => r.text().await.ok(),
                Err(_) => None,
            }
        } else {
            None
        };
        let txt_opt = if plan_text.is_some() {
            plan_text
        } else {
            let profile = identity.profile;
            let ua = build_app_ua(&profile, "74532", true);
            let ticket = now_ms();
            let ts = ticket / 1000;
            let query = python_url_encode(&[
                ("aid", "8662".into()),
                ("app_name", "novelread".into()),
                ("version_code", "74532".into()),
                ("version_name", "7.4.5.32".into()),
                ("channel", "update_64".into()),
                ("device_platform", "android".into()),
                ("device_type", profile.device_model.into()),
                ("device_brand", profile.device_brand.into()),
                ("os_version", profile.os_version.into()),
                ("os_api", profile.os_api.to_string()),
                ("series_id", sid.to_string()),
                ("iid", identity.iid.clone()),
                ("cdid", identity.cdid.clone()),
                ("device_id", identity.device_id.clone()),
                ("ts", ts.to_string()),
                ("_rticket", ticket.to_string()),
            ]);
            if let Ok(argus) = sign_argus(&query, "", ts, 8662, &identity.device_id, &identity.iid) {
                let ladon = sign_ladon(ts, 8662);
                let url = format!("https://{}/reading/bookapi/plan/?{query}", DETAIL_HOSTS[0]);
                match playback_client()
                    .get(&url)
                    .header("User-Agent", &ua)
                    .header("x-ss-req-ticket", ticket.to_string())
                    .header("sdk-version", "2")
                    .header("x-xs-from-web", "0")
                    .header("x-ss-dp", "8662")
                    .header("x-khronos", ts.to_string())
                    .header("x-ladon", ladon)
                    .header("x-argus", argus)
                    .header("x-tt-store-region", "cn")
                    .header("x-tt-store-region-src", "did")
                    .send()
                    .await
                {
                    Ok(resp) => resp.text().await.ok(),
                    Err(_) => None,
                }
            } else {
                None
            }
        };
        if let Some(txt) = txt_opt {
            if let Ok(parsed) = serde_json::from_str::<Value>(&preserve_large_ids(&txt)) {
                let mut seasons = Vec::new();
                if let Some(arr) = parsed.get("data").and_then(|v| v.as_array()) {
                    for blk in arr {
                        if blk.get("show_type").and_then(|v| v.as_i64()) != Some(547) {
                            continue;
                        }
                        if let Some(vlist) = blk.get("video_data").and_then(|v| v.as_array()) {
                            for item in vlist {
                                let id = item
                                    .get("series_id")
                                    .map(|v| match v {
                                        Value::String(s) => s.clone(),
                                        Value::Number(n) => n.to_string(),
                                        _ => String::new(),
                                    })
                                    .unwrap_or_default();
                                if id.is_empty() || id == "0" {
                                    continue;
                                }
                                let t = item
                                    .get("title")
                                    .or_else(|| item.get("series_title"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .trim()
                                    .to_string();
                                let ep_cnt = item
                                    .get("episode_cnt")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0) as u32;
                                let ct = item
                                    .get("content_type")
                                    .and_then(|v| v.as_i64())
                                    .unwrap_or(1004);
                                let s_idx = item
                                    .get("season_index")
                                    .and_then(|v| v.as_u64())
                                    .filter(|&n| n > 0)
                                    .map(|n| n as u32)
                                    .unwrap_or_else(|| parse_season_num(&t));
                                let cover = item
                                    .get("series_cover")
                                    .or_else(|| item.get("cover"))
                                    .and_then(|v| v.as_str())
                                    .map(crate::account::clean_cover)
                                    .unwrap_or_default();
                                seasons.push(SeasonItem {
                                    current: id == sid,
                                    upcoming: ep_cnt == 0 || ct == 1007,
                                    label: if s_idx > 0 { format!("第 {s_idx} 季") } else { t.clone() },
                                    series_id: id,
                                    series_title: t,
                                    season_index: s_idx,
                                    episode_count: ep_cnt,
                                    cover,
                                });
                            }
                        }
                    }
                }
                for s in seasons {
                    plan_count += 1;
                    merge_season_item(&mut merged_map, s);
                }
            }
        }
    }

    // 并集合并：无论 plan/ 是否命中多季，继续通过核心剧名搜索与联想词补全（避免切换指纹后 plan/ 仅返残缺子集）
    let base = core_title(series_title);
    let base_key = norm_title_key(&base);
    if base.chars().count() >= 2 && !base_key.is_empty() {
        let collect_items = |items: Vec<DramaItem>,
                             map: &mut std::collections::HashMap<String, SeasonItem>|
         -> usize {
            let mut added = 0usize;
            for item in items {
                if norm_title_key(&item.series_title) != base_key {
                    continue;
                }
                let existed = map.contains_key(&item.series_id);
                let s_idx = parse_season_num(&item.series_title);
                merge_season_item(
                    map,
                    SeasonItem {
                        current: item.series_id == sid,
                        upcoming: item.episode_count == 0,
                        label: if s_idx > 0 {
                            format!("第 {s_idx} 季")
                        } else {
                            item.series_title.clone()
                        },
                        series_id: item.series_id,
                        series_title: item.series_title,
                        season_index: s_idx,
                        episode_count: item.episode_count,
                        cover: item.cover,
                    },
                );
                if !existed {
                    added += 1;
                }
            }
            added
        };

        // 1. 并发拉取搜索第 1 页与联想词（联想词常直接包含带精确 series_id 的季条目）
        let (first_sr_res, suggest_res) = tokio::join!(
            crate::app_search::search_app(&base, 1, None),
            crate::app_search::fetch_search_suggest(&base)
        );

        let mut next_page_state: Option<(bool, Option<crate::app_search::SearchCursor>)> = None;
        if let Ok(sr) = first_sr_res {
            collect_items(sr.results, &mut merged_map);
            next_page_state = Some((sr.has_more, sr.cursor));
        }

        if let Ok(sug) = suggest_res {
            for item in sug.items {
                if item.kind != "series" || item.series_id.is_empty() {
                    continue;
                }
                if norm_title_key(&item.text) != base_key {
                    continue;
                }
                let s_idx = parse_season_num(&item.text);
                merge_season_item(
                    &mut merged_map,
                    SeasonItem {
                        current: item.series_id == sid,
                        upcoming: false,
                        label: if s_idx > 0 {
                            format!("第 {s_idx} 季")
                        } else {
                            item.text.clone()
                        },
                        series_id: item.series_id,
                        series_title: item.text,
                        season_index: s_idx,
                        episode_count: 0,
                        cover: item.cover,
                    },
                );
            }
        }

        // 2. 若 plan/ 未命中、条目仍偏少或存在季号断层，继续自动翻页（最多到第 5 页，连续 2 页无新增才停止）
        let cur_snapshot: Vec<SeasonItem> = merged_map.values().cloned().collect();
        let need_more_pages = plan_count == 0
            || merged_map.len() <= 2
            || has_season_gap(&cur_snapshot);
        if need_more_pages {
            if let Some((mut has_more, mut cursor)) = next_page_state {
                let mut empty_pages = 0u32;
                for page in 2..=5u32 {
                    if !has_more {
                        break;
                    }
                    let Ok(next_sr) = crate::app_search::search_app(&base, page, cursor.clone()).await else {
                        break;
                    };
                    let added = collect_items(next_sr.results, &mut merged_map);
                    has_more = next_sr.has_more;
                    cursor = next_sr.cursor;
                    if added == 0 {
                        empty_pages += 1;
                        if empty_pages >= 2 {
                            break;
                        }
                    } else {
                        empty_pages = 0;
                    }
                }
            }
        }

        // 3. 子句兜底：合并后仍少于 2 季或存在断层时，尝试用首个分句再检索第 1 页补齐
        let after_pages: Vec<SeasonItem> = merged_map.values().cloned().collect();
        if merged_map.len() <= 1 || has_season_gap(&after_pages) {
            let clause = base
                .split(|c| matches!(c, '，' | ',' | '：' | ':' | '·' | '—' | '-'))
                .next()
                .unwrap_or("")
                .trim();
            if clause.chars().count() >= 4 && clause != base {
                if let Ok(sr) = crate::app_search::search_app(clause, 1, None).await {
                    collect_items(sr.results, &mut merged_map);
                }
            }
        }
    }

    // 与会话级并集缓存合并，避免用户在单次运行中切换指纹后已发现的季消失
    if !base_key.is_empty() {
        if let Ok(cache) = seasons_union_cache().read() {
            if let Some(prev_list) = cache.get(&base_key) {
                for s in prev_list {
                    merge_season_item(&mut merged_map, s.clone());
                }
            }
        }
    }

    // 若结果命中了其他季但漏掉了当前剧集，补回当前季避免缺失
    if !merged_map.is_empty() && !merged_map.contains_key(sid) {
        let s_idx = parse_season_num(series_title);
        merge_season_item(
            &mut merged_map,
            SeasonItem {
                current: true,
                upcoming: false,
                label: if s_idx > 0 {
                    format!("第 {s_idx} 季")
                } else {
                    series_title.trim().to_string()
                },
                series_id: sid.to_string(),
                series_title: series_title.trim().to_string(),
                season_index: s_idx,
                episode_count: 0,
                cover: String::new(),
            },
        );
    }

    let mut matched: Vec<SeasonItem> = merged_map
        .into_values()
        .map(|mut s| {
            s.current = s.series_id == sid;
            s
        })
        .collect();

    if !base_key.is_empty() && matched.len() > 1 {
        if let Ok(mut cache) = seasons_union_cache().write() {
            if cache.len() >= 120 && !cache.contains_key(&base_key) {
                cache.clear();
            }
            cache.insert(base_key.clone(), matched.clone());
        }
    }

    if matched.len() <= 1 {
        return Ok(Vec::new());
    }
    let require_distinct = plan_count == 0;
    finalize_season_labels(&mut matched, require_distinct);
    if matched.len() <= 1 {
        return Ok(Vec::new());
    }
    Ok(matched)
}

/// 并发聚合多季、同原著/同核心名改编、同作者作品与同类推荐。单路失败静默降级。
pub async fn fetch_series_related(
    series_id: &str,
    series_title: &str,
    author: &str,
    novel_title: &str,
    is_comic: bool,
) -> RelatedWorksResponse {
    let sid = series_id.trim().to_string();
    let base = core_title(series_title);
    let base_key = norm_title_key(&base);
    let novel_clean = novel_title.trim().to_string();
    let novel_key = norm_title_key(&novel_clean);
    let author_clean = author.trim().to_string();
    let rec_category = if is_comic { "comic-drama" } else { "hot-drama" };

    let seasons_fut = fetch_series_seasons(&sid, series_title);
    let adapt_query = if !novel_clean.is_empty() {
        novel_clean.clone()
    } else {
        base.clone()
    };
    let adapt_fut = async {
        if adapt_query.chars().count() < 2 {
            return Vec::new();
        }
        crate::app_search::search_app(&adapt_query, 1, None)
            .await
            .map(|r| r.results)
            .unwrap_or_default()
    };
    let author_fut = async {
        if author_clean.chars().count() < 2 {
            return Vec::new();
        }
        crate::app_search::search_app(&author_clean, 1, None)
            .await
            .map(|r| r.results)
            .unwrap_or_default()
    };
    let rec_fut = async {
        crate::hongguo::browse_list(rec_category, "", 1)
            .await
            .map(|r| r.results)
            .unwrap_or_default()
    };

    let (seasons_res, adapt_raw, author_raw, rec_raw) =
        tokio::join!(seasons_fut, adapt_fut, author_fut, rec_fut);
    let seasons = seasons_res.unwrap_or_default();

    let mut seen_adapt = std::collections::HashSet::new();
    let mut adaptations = Vec::new();
    for s in &seasons {
        if seen_adapt.insert(s.series_id.clone()) {
            adaptations.push(AdaptationItem {
                series_id: s.series_id.clone(),
                series_title: s.series_title.clone(),
                cover: s.cover.clone(),
                episode_count: s.episode_count,
                format_label: if is_comic { "漫剧".to_string() } else { "真人短剧".to_string() },
                kind: "season".to_string(),
                heat: String::new(),
                current: s.series_id == sid,
                source: Some("hongguo".to_string()),
            });
        }
    }
    for item in adapt_raw {
        if !seen_adapt.insert(item.series_id.clone()) {
            continue;
        }
        let ck = norm_title_key(&item.series_title);
        let matches_novel = !novel_key.is_empty() && (ck == novel_key || ck.contains(&novel_key) || novel_key.contains(&ck));
        let matches_base = !base_key.is_empty() && ck == base_key;
        if !matches_novel && !matches_base {
            continue;
        }
        adaptations.push(AdaptationItem {
            series_id: item.series_id.clone(),
            series_title: item.series_title.clone(),
            cover: item.cover,
            episode_count: item.episode_count,
            format_label: format_label_for_drama(&item.series_title, &item.tags),
            kind: if matches_novel { "same_novel" } else { "same_title" }.to_string(),
            heat: item.heat,
            current: item.series_id == sid,
            source: Some("hongguo".to_string()),
        });
    }

    let author_works: Vec<DramaItem> = author_raw
        .into_iter()
        .filter(|item| item.series_id != sid && !seen_adapt.contains(&item.series_id))
        .take(10)
        .collect();

    let recommends: Vec<DramaItem> = rec_raw
        .into_iter()
        .filter(|item| item.series_id != sid && !seen_adapt.contains(&item.series_id))
        .take(12)
        .collect();

    RelatedWorksResponse {
        success: true,
        novel_title: novel_clean,
        novel_book_id: String::new(),
        seasons,
        adaptations,
        author_works,
        recommends,
    }
}

fn format_date_yyyymmdd(epoch_secs: u64) -> String {
    // 东八区北京时间日期
    let days = ((epoch_secs + 8 * 3600) / 86_400) as i64;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}-{m:02}-{d:02}")
}

#[derive(Clone)]
struct CachedCalendarDay {
    fetched_at: std::time::Instant,
    dates: Vec<String>,
    default_date: String,
    items: Vec<NewReleaseItem>,
}

fn calendar_cache() -> &'static tokio::sync::Mutex<std::collections::HashMap<String, CachedCalendarDay>> {
    static CACHE: OnceLock<tokio::sync::Mutex<std::collections::HashMap<String, CachedCalendarDay>>> =
        OnceLock::new();
    CACHE.get_or_init(|| tokio::sync::Mutex::new(std::collections::HashMap::new()))
}

fn normalize_compact_date(raw: &str) -> Option<String> {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() == 8 {
        Some(format!("{}-{}-{}", &digits[0..4], &digits[4..6], &digits[6..8]))
    } else {
        None
    }
}

fn classify_calendar_kind(title: &str, tags: &[String]) -> String {
    let lower = format!("{} {}", title, tags.join(" ")).to_lowercase();
    if lower.contains("ai剧") || lower.contains("ai漫") || lower.contains("ai短剧") {
        "ai".to_string()
    } else if lower.contains("漫剧")
        || lower.contains("动态漫")
        || lower.contains("动漫")
        || lower.contains("动画")
    {
        "comic".to_string()
    } else {
        "real".to_string()
    }
}

fn parse_subscribe_calendar_item(entry: &Value, fallback_date: &str) -> Option<NewReleaseItem> {
    let sub = entry.get("subscribe_data").filter(|v| v.is_object());
    let detail = sub
        .and_then(|s| s.get("video_detail"))
        .filter(|v| v.is_object());
    let read_id = |v: Option<&Value>| -> String {
        match v {
            Some(Value::String(s)) => s.trim().to_string(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        }
    };
    let sid = [
        read_id(sub.and_then(|s| s.get("series_id_str"))),
        read_id(sub.and_then(|s| s.get("series_id"))),
        read_id(detail.and_then(|d| d.get("series_id"))),
        read_id(entry.get("item_id_str")),
        read_id(entry.get("item_id")),
        read_id(entry.get("recommend_group_id")),
    ]
    .into_iter()
    .find(|s| s.len() >= 6 && s.len() <= 30 && s.chars().all(|c| c.is_ascii_digit()) && s != "0")?;

    let title = sub
        .and_then(|s| s.get("title"))
        .or_else(|| detail.and_then(|d| d.get("series_title")))
        .or_else(|| entry.get("name"))
        .or_else(|| entry.get("title"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())?;

    let cover = sub
        .and_then(|s| s.get("cover"))
        .or_else(|| detail.and_then(|d| d.get("series_cover")))
        .or_else(|| entry.get("cover"))
        .and_then(|v| v.as_str())
        .map(crate::account::clean_cover)
        .unwrap_or_default();

    let ep_count = sub
        .and_then(|s| s.get("episode_cnt"))
        .or_else(|| detail.and_then(|d| d.get("episode_cnt")))
        .or_else(|| entry.get("episode_cnt"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;

    let online = entry
        .get("is_online")
        .and_then(|v| v.as_bool())
        .unwrap_or(ep_count > 0);

    let mut tags: Vec<String> = Vec::new();
    let mut push_tag = |raw: &str| {
        let t = raw.trim();
        if t.is_empty() || t == "新剧" || t == "今日上新" || tags.len() >= 4 {
            return;
        }
        if t.ends_with("热度") || t.ends_with("人预约") || t.ends_with("播放") {
            return;
        }
        if !tags.iter().any(|x| x == t) {
            tags.push(t.to_string());
        }
    };
    if let Some(cats) = entry.get("categories").and_then(|v| v.as_array()) {
        for c in cats {
            if let Some(s) = c.as_str() {
                push_tag(s);
            }
        }
    }
    if let Some(subs) = entry.get("sub_title_list").and_then(|v| v.as_array()) {
        for item in subs {
            if let Some(s) = item
                .as_str()
                .or_else(|| item.get("content").and_then(|v| v.as_str()))
                .or_else(|| item.get("text").and_then(|v| v.as_str()))
            {
                push_tag(s);
            }
        }
    }

    let mut heat = String::new();
    let mut expected_text = entry
        .get("sub_info")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if let Some(rec) = entry.get("expected_rec_text").and_then(|v| v.as_str()) {
        let r = rec.trim();
        if !r.is_empty() {
            if r.contains("热度") || r.contains("期待") || r.contains("人预约") {
                heat = r.to_string();
            } else if expected_text.is_empty() {
                expected_text = r.to_string();
            }
        }
    }
    if heat.is_empty() {
        if let Some(rt) = sub.and_then(|s| s.get("rec_text")).and_then(|v| v.as_str()) {
            let r = rt.trim();
            if r.contains("热度") || r.contains("推荐") || r.contains("播放") {
                heat = r.to_string();
            }
        }
    }

    let kind = classify_calendar_kind(&title, &tags);
    let label_prefix = match kind.as_str() {
        "ai" => "AI 剧",
        "comic" => "漫剧",
        _ => "真人剧",
    };
    let episode_label = if ep_count > 0 {
        format!("全{ep_count}集")
    } else if !expected_text.is_empty() {
        expected_text.clone()
    } else {
        format!("{label_prefix} · 待上线")
    };
    if expected_text.is_empty() {
        expected_text = if online {
            format!("{fallback_date} 已上线")
        } else {
            format!("预计 {fallback_date} 上线")
        };
    }

    Some(NewReleaseItem {
        series_id: sid,
        series_title: title,
        cover,
        episode_count: ep_count,
        episode_label,
        tags,
        heat,
        kind,
        online,
        expected_text,
        release_date: fallback_date.to_string(),
        source: Some("hongguo".to_string()),
    })
}

/// 提取日历条目在当日的上线分钟数（0..1440），无法识别时返回 `u32::MAX` 排至同组末尾。
fn extract_release_sort_minutes(item: &NewReleaseItem, raw_entry: Option<&Value>) -> u32 {
    if let Some(entry) = raw_entry {
        let sub = entry.get("subscribe_data");
        for ts_val in [
            entry.get("online_time"),
            entry.get("release_time"),
            entry.get("publish_time"),
            sub.and_then(|s| s.get("online_time")),
            sub.and_then(|s| s.get("release_time")),
            sub.and_then(|s| s.get("publish_time")),
        ]
        .into_iter()
        .flatten()
        {
            let ts_opt = ts_val
                .as_u64()
                .or_else(|| ts_val.as_str().and_then(|s| s.trim().parse::<u64>().ok()));
            if let Some(raw_ts) = ts_opt {
                let secs = if raw_ts > 1_000_000_000_000 {
                    raw_ts / 1000
                } else {
                    raw_ts
                };
                if secs > 86_400 {
                    let cst_secs = secs.saturating_add(8 * 3600);
                    return ((cst_secs % 86_400) / 60) as u32;
                }
            }
        }
    }
    let hay = format!("{} {}", item.expected_text, item.episode_label);
    if let Some(pos) = hay.find(':') {
        if pos >= 1 && pos + 2 < hay.len() {
            let bytes = hay.as_bytes();
            let h_start = if pos >= 2 && bytes[pos - 2].is_ascii_digit() {
                pos - 2
            } else {
                pos - 1
            };
            if bytes[pos - 1].is_ascii_digit()
                && bytes[pos + 1].is_ascii_digit()
                && bytes[pos + 2].is_ascii_digit()
            {
                if let (Ok(hh), Ok(mm)) = (
                    hay[h_start..pos].parse::<u32>(),
                    hay[pos + 1..pos + 3].parse::<u32>(),
                ) {
                    if hh < 24 && mm < 60 {
                        return hh * 60 + mm;
                    }
                }
            }
        }
    }
    u32::MAX
}

fn sort_calendar_items(items: &mut Vec<(NewReleaseItem, u32)>) {
    items.sort_by(|(a, a_min), (b, b_min)| {
        let a_group = if a.online { 0u8 } else { 1u8 };
        let b_group = if b.online { 0u8 } else { 1u8 };
        (a_group, *a_min, a.series_title.as_str(), a.series_id.as_str()).cmp(&(
            b_group,
            *b_min,
            b.series_title.as_str(),
            b.series_id.as_str(),
        ))
    });
}

async fn fetch_official_subscribe_calendar(
    target_date: &str,
) -> Result<(Vec<String>, String, Vec<NewReleaseItem>), String> {
    let identity = get_device_identity().await?;
    let compact_date: String = target_date.chars().filter(|c| c.is_ascii_digit()).collect();
    let mut dates: Vec<String> = Vec::new();
    let mut default_date = target_date.to_string();
    let mut items_with_sort: Vec<(NewReleaseItem, u32)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    let mut offset: u64 = 0;
    let mut sub_offset: Option<u64> = None;
    let mut session_id = String::new();

    // 单日最多连续翻页 25 页（上限 600 条，完整拉齐当日已上线与待上线排期，防止滚到底跳数）
    for page_idx in 0..25usize {
        if items_with_sort.len() >= 600 {
            break;
        }
        let mut params: Vec<(&str, String)> = vec![
            ("tab_type", "5".into()),
            ("tab_style", "2".into()),
            ("active_panel", "6".into()),
            ("gender_type", "2".into()),
            ("need_calendar_schema", "true".into()),
            ("offset", offset.to_string()),
            ("session_id", session_id.clone()),
        ];
        // 首页必须省略 subscribe_offset（传 0 会跳过当日已上线剧集），仅在后续页透传服务端游标
        if let Some(so) = sub_offset {
            params.push(("subscribe_offset", so.to_string()));
        }
        if compact_date.len() == 8 {
            params.push(("target_date", compact_date.clone()));
        }

        let signed = crate::app_search::signed_v5_read_request(
            "api5-normal-lq.fqnovel.com",
            "/reading/user/subscribe/list/v1/",
            &params,
            &identity,
        )?;
        let mut req = playback_client().get(&signed.url);
        for (k, v) in &signed.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("上新日历请求失败: {e}"))?;
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取上新日历响应失败: {e}"))?;
        let payload: Value = serde_json::from_str(&preserve_large_ids(&text))
            .map_err(|e| format!("解析上新日历失败: {e}"))?;
        if payload.get("code").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
            if page_idx == 0 {
                return Err("官方上新日历返回业务错误".to_string());
            }
            break;
        }
        let Some(data) = payload.get("data").filter(|v| v.is_object()) else {
            break;
        };

        if dates.is_empty() {
            if let Some(schema) = data.get("calendar_schema") {
                if let Some(dlist) = schema.get("date_list").and_then(|v| v.as_array()) {
                    let mut uniq: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
                    for d in dlist {
                        if let Some(s) = d.as_str().and_then(normalize_compact_date) {
                            uniq.insert(s);
                        }
                    }
                    dates = uniq.into_iter().collect();
                }
                if default_date.is_empty() {
                    if let Some(dd) = schema
                        .get("current_date")
                        .or_else(|| schema.get("default_date"))
                        .and_then(|v| v.as_str())
                        .and_then(normalize_compact_date)
                    {
                        default_date = dd;
                    }
                }
            }
        }
        let fallback_d = if !default_date.is_empty() {
            default_date.clone()
        } else {
            format_date_yyyymmdd(now_ms() / 1000)
        };

        if let Some(raw_items) = data.get("subscribe_items").and_then(|v| v.as_array()) {
            for entry in raw_items {
                if let Some(item) = parse_subscribe_calendar_item(entry, &fallback_d) {
                    if seen.insert(item.series_id.clone()) {
                        let sort_min = extract_release_sort_minutes(&item, Some(entry));
                        items_with_sort.push((item, sort_min));
                    }
                }
            }
        }

        if let Some(sid_str) = data.get("session_id").and_then(|v| v.as_str()) {
            if !sid_str.is_empty() {
                session_id = sid_str.to_string();
            }
        }
        let next_offset = data
            .get("next_offset")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let loc = data.get("calendar_loc_info");
        let next_sub = loc
            .and_then(|l| l.get("subscribe_offset"))
            .and_then(|v| v.as_u64());
        let down_more = loc
            .and_then(|l| l.get("down_has_more"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let has_more = data.get("has_more").and_then(|v| v.as_bool()).unwrap_or(false) || down_more;
        let advances = next_offset > offset
            || next_sub.map(|ns| sub_offset.map(|s| ns > s).unwrap_or(true)).unwrap_or(false);
        if !has_more || !advances {
            break;
        }
        offset = next_offset;
        sub_offset = next_sub;
    }

    if dates.is_empty() && items_with_sort.is_empty() {
        return Err("官方上新日历未返回排期".to_string());
    }
    sort_calendar_items(&mut items_with_sort);
    let items: Vec<NewReleaseItem> = items_with_sort.into_iter().map(|(it, _)| it).collect();
    Ok((dates, default_date, items))
}

/// 获取上新日历（优先走 V5 74532 官方 15 天排期与预约日历，失败平滑回退网页分页）。
pub async fn fetch_new_releases(date: &str, kind: &str) -> Result<NewReleaseResponse, String> {
    let today = format_date_yyyymmdd(now_ms() / 1000);
    let req_date = date.trim().to_string();
    let active_kind = match kind.trim().to_lowercase().as_str() {
        "real" => "real",
        "comic" => "comic",
        "ai" => "ai",
        _ => "all",
    };

    let filter_by_kind = |list: &[NewReleaseItem]| -> Vec<NewReleaseItem> {
        match active_kind {
            "real" => list.iter().filter(|x| x.kind == "real").cloned().collect(),
            "comic" => list
                .iter()
                .filter(|x| x.kind == "comic" || x.kind == "ai")
                .cloned()
                .collect(),
            "ai" => list.iter().filter(|x| x.kind == "ai").cloned().collect(),
            _ => list.to_vec(),
        }
    };

    let cache_key = if req_date.is_empty() {
        today.clone()
    } else {
        req_date.clone()
    };
    {
        let cache = calendar_cache().lock().await;
        if let Some(hit) = cache.get(&cache_key) {
            if hit.fetched_at.elapsed() < std::time::Duration::from_secs(120) {
                return Ok(NewReleaseResponse {
                    success: true,
                    date: hit.default_date.clone(),
                    kind: active_kind.to_string(),
                    dates: hit.dates.clone(),
                    items: filter_by_kind(&hit.items),
                });
            }
        }
    }

    if let Ok((dates, resolved_date, all_items)) = fetch_official_subscribe_calendar(&req_date).await {
        let final_date = if !req_date.is_empty() {
            req_date.clone()
        } else if !resolved_date.is_empty() {
            resolved_date
        } else {
            today.clone()
        };
        let final_dates = if dates.is_empty() {
            vec![final_date.clone()]
        } else {
            dates
        };
        {
            let mut cache = calendar_cache().lock().await;
            if cache.len() >= 24 {
                cache.clear();
            }
            cache.insert(
                cache_key,
                CachedCalendarDay {
                    fetched_at: std::time::Instant::now(),
                    dates: final_dates.clone(),
                    default_date: final_date.clone(),
                    items: all_items.clone(),
                },
            );
        }
        return Ok(NewReleaseResponse {
            success: true,
            date: final_date,
            kind: active_kind.to_string(),
            dates: final_dates,
            items: filter_by_kind(&all_items),
        });
    }

    // 回退方案：官方日历暂不可用时平滑回退网页近 7 天新剧列表
    let now_secs = now_ms() / 1000;
    let dates: Vec<String> = (0..7u64)
        .map(|offset| format_date_yyyymmdd(now_secs.saturating_sub(offset * 86_400)))
        .collect();
    let active_date = if req_date.is_empty() {
        dates[0].clone()
    } else {
        req_date
    };
    let day_offset = dates.iter().position(|d| d == &active_date).unwrap_or(0) as u32;
    let pg = day_offset + 1;

    let (real_res, comic_res, ai_res) = tokio::join!(
        crate::hongguo::browse_list("real-drama", "", pg),
        crate::hongguo::browse_list("comic-drama", "", pg),
        crate::hongguo::browse_list("ai-drama", "", pg),
    );

    let mut items = Vec::new();
    let mut push_group = |res: Result<crate::hongguo::BrowseResponse, String>, k: &str, label: &str| {
        if active_kind != "all"
            && active_kind != k
            && !(active_kind == "comic" && k == "ai")
        {
            return;
        }
        if let Ok(b) = res {
            for d in b.results.into_iter().take(24) {
                items.push(NewReleaseItem {
                    series_id: d.series_id,
                    series_title: d.series_title,
                    cover: d.cover,
                    episode_count: d.episode_count,
                    episode_label: if !d.episode_label.is_empty() {
                        d.episode_label
                    } else {
                        format!("{label} · {} 集", d.episode_count)
                    },
                    tags: d.tags,
                    heat: d.heat,
                    kind: k.to_string(),
                    online: d.episode_count > 0,
                    expected_text: if d.episode_count > 0 {
                        format!("{active_date} 上新")
                    } else {
                        format!("预计 {active_date} 上线")
                    },
                    release_date: active_date.clone(),
                    source: d.source.or_else(|| Some("hongguo".to_string())),
                });
            }
        }
    };

    push_group(real_res, "real", "真人剧");
    push_group(comic_res, "comic", "漫剧");
    push_group(ai_res, "ai", "AI 剧");

    Ok(NewReleaseResponse {
        success: true,
        date: active_date,
        kind: active_kind.to_string(),
        dates,
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn test_real_v5_playback_speed() {
        let series_id = match crate::app_search::search_app("史前传承", 1, None).await {
            Ok(sr) if !sr.results.is_empty() => {
                println!(
                    "搜索命中剧集: {} ({})",
                    sr.results[0].series_title, sr.results[0].series_id
                );
                sr.results[0].series_id.clone()
            }
            _ => {
                let br = crate::hongguo::browse_list("real-drama", "", 1)
                    .await
                    .expect("browse_list 失败");
                let first = br.results.first().expect("榜单为空");
                println!("回退榜单剧集: {} ({})", first.series_title, first.series_id);
                first.series_id.clone()
            }
        };

        let detail = fetch_app_episode_list(&series_id)
            .await
            .expect("fetch_app_episode_list 失败");
        println!(
            "剧集详情: {} 共 {} 集",
            detail.series_title,
            detail.episodes.len()
        );
        assert!(!detail.episodes.is_empty(), "分集列表为空");

        let ep1 = &detail.episodes[0];
        let t1 = std::time::Instant::now();
        let res1 = fetch_app_play_url_with_pref(&ep1.vid, &QualityPref::default())
            .await
            .expect("第 1 集取链失败");
        let ms1 = t1.elapsed().as_millis();
        println!(
            "第 {} 集: {}ms | route={} | codec={} | quality={} | spade={} | url_prefix={}",
            ep1.index,
            ms1,
            get_preferred_route().label(),
            res1.codec,
            res1.quality_label,
            res1.has_spade_a,
            &res1.url[..res1.url.len().min(60)]
        );
        assert!(res1.url.starts_with("http://") || res1.url.starts_with("https://"));

        if detail.episodes.len() >= 11 {
            let ep_late = detail.episodes.get(15).unwrap_or(&detail.episodes[10]);
            let t2 = std::time::Instant::now();
            let res2 = fetch_app_play_url_with_pref(&ep_late.vid, &QualityPref::default())
                .await
                .expect("后集取链失败");
            let ms2 = t2.elapsed().as_millis();
            println!(
                "第 {} 集: {}ms | route={} | codec={} | quality={} | spade={} | url_prefix={}",
                ep_late.index,
                ms2,
                get_preferred_route().label(),
                res2.codec,
                res2.quality_label,
                res2.has_spade_a,
                &res2.url[..res2.url.len().min(60)]
            );
            assert!(res2.url.starts_with("http://") || res2.url.starts_with("https://"));
        }
    }

    #[test]
    fn test_parse_season_num_and_finalize_labels() {
        assert_eq!(parse_season_num("师承家学，困厄自消"), 1);
        assert_eq!(parse_season_num("师承家学，困厄自消2"), 2);
        assert_eq!(parse_season_num("师承家学，困厄自消 3"), 3);
        assert_eq!(parse_season_num("史前传承，透视医王第三季"), 3);
        assert_eq!(parse_season_num("大奉打更人第二部"), 2);
        assert_eq!(parse_season_num("某某短剧Ⅱ"), 2);
        assert_eq!(parse_season_num("某某短剧之三"), 3);
        assert_eq!(parse_season_num("重生1998"), 1);
        assert_eq!(parse_season_num("师承家学，困厄自消2（漫剧版）"), 2);
        assert_eq!(parse_season_num("双界递援，与大夏共抗兽灾"), 1);
        assert_eq!(parse_season_num("双界递援，与大夏共抗兽灾第二季"), 2);
        assert_eq!(parse_season_num("双界递援，与大夏共抗兽灾第三季"), 3);
        assert_eq!(parse_season_num("双界递援，与大夏共抗兽灾，第二季"), 2);
        assert_eq!(parse_season_num("某某短剧之二"), 2);
        assert_eq!(core_title("双界递援，与大夏共抗兽灾"), "双界递援，与大夏共抗兽灾");
        assert_eq!(core_title("双界递援，与大夏共抗兽灾第二季"), "双界递援，与大夏共抗兽灾");
        assert_eq!(core_title("双界递援，与大夏共抗兽灾第三季"), "双界递援，与大夏共抗兽灾");
        assert_eq!(core_title("双界递援，与大夏共抗兽灾，第二季"), "双界递援，与大夏共抗兽灾");
        assert_eq!(core_title("某某短剧之二"), "某某短剧");

        let mk = |id: &str, title: &str, idx: u32| SeasonItem {
            current: false,
            upcoming: false,
            label: format!("第 {idx} 季"),
            series_id: id.to_string(),
            series_title: title.to_string(),
            season_index: idx,
            episode_count: 80,
            cover: String::new(),
        };

        // 1) 正常多季：第 1 季 + 第 2 季
        let mut s1 = vec![
            mk("2", "师承家学，困厄自消2", parse_season_num("师承家学，困厄自消2")),
            mk("1", "师承家学，困厄自消", parse_season_num("师承家学，困厄自消")),
        ];
        finalize_season_labels(&mut s1, true);
        let labels1: Vec<&str> = s1.iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels1, vec!["第 1 季", "第 2 季"]);

        // 2) 搜索回退全是同季号翻拍：应清空避免两个「第 1 季」
        let mut s2 = vec![
            mk("1", "重生之王", 1),
            mk("2", "重生之王（漫剧版）", 1),
        ];
        finalize_season_labels(&mut s2, true);
        assert!(s2.is_empty());

        // 3) 官方多季若存在同季号：标签必须可区分且无重复
        let mut s3 = vec![
            mk("1", "测试短剧", 1),
            mk("2", "测试短剧（漫剧版）", 1),
        ];
        finalize_season_labels(&mut s3, false);
        let labels3: Vec<&str> = s3.iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels3.len(), 2);
        assert_ne!(labels3[0], labels3[1]);
        assert!(labels3.iter().any(|l| l.contains("漫剧版")));

        // 4) 三季系列剧：《双界递援，与大夏共抗兽灾》第 1/2/3 季
        let mut s4 = vec![
            mk("3", "双界递援，与大夏共抗兽灾第三季", parse_season_num("双界递援，与大夏共抗兽灾第三季")),
            mk("1", "双界递援，与大夏共抗兽灾", parse_season_num("双界递援，与大夏共抗兽灾")),
            mk("2", "双界递援，与大夏共抗兽灾第二季", parse_season_num("双界递援，与大夏共抗兽灾第二季")),
        ];
        finalize_season_labels(&mut s4, true);
        let labels4: Vec<&str> = s4.iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels4, vec!["第 1 季", "第 2 季", "第 3 季"]);
    }

    #[test]
    fn test_subscribe_calendar_parser() {
        assert_eq!(normalize_compact_date("20270101").as_deref(), Some("2027-01-01"));
        assert_eq!(normalize_compact_date("2027-01-02").as_deref(), Some("2027-01-02"));
        assert_eq!(normalize_compact_date("invalid"), None);

        let entry = json!({
            "item_id_str": "7722071472956509246",
            "is_online": false,
            "categories": ["玄幻", "漫剧"],
            "expected_rec_text": "12.3万人预约",
            "sub_info": "预计 1 月 2 日上线",
            "subscribe_data": {
                "series_id_str": "7722071472956509246",
                "title": "测试预告漫剧第四季",
                "episode_cnt": 0,
                "cover": "https://p3-reading-sign.fqnovelpic.com/novel-pic/abc~tplv-test:600:0.heic"
            }
        });
        let item = parse_subscribe_calendar_item(&entry, "2027-01-02").expect("calendar item");
        assert_eq!(item.series_id, "7722071472956509246");
        assert_eq!(item.series_title, "测试预告漫剧第四季");
        assert_eq!(item.kind, "comic");
        assert!(!item.online);
        assert_eq!(item.heat, "12.3万人预约");
        assert_eq!(item.expected_text, "预计 1 月 2 日上线");
        assert!(item.cover.ends_with(".webp"));
    }

    #[test]
    fn test_quality_selection_pref() {
        let model = json!({
            "video_list": [
                {
                    "codec_type": "bytevc1",
                    "vwidth": 1080,
                    "vheight": 1920,
                    "definition": "1080p",
                    "main_url": "https://example.com/1080.mp4"
                },
                {
                    "codec_type": "h264",
                    "vwidth": 720,
                    "vheight": 1280,
                    "definition": "720p",
                    "main_url": "https://example.com/720.mp4"
                },
                {
                    "codec_type": "bytevc1",
                    "vwidth": 540,
                    "vheight": 960,
                    "definition": "540p",
                    "main_url": "https://example.com/540.mp4"
                },
                {
                    "codec_type": "h264",
                    "vwidth": 360,
                    "vheight": 640,
                    "definition": "360p",
                    "main_url": "https://example.com/360.mp4"
                }
            ]
        });

        let pick = |target: &str, allow_lower: bool| {
            pick_video_from_model_with_pref(
                &model,
                "123",
                &QualityPref {
                    target: target.to_string(),
                    allow_lower,
                },
            )
        };

        let r_auto = pick("auto", true).unwrap().unwrap();
        assert_eq!(r_auto.quality_label, "1080p");
        assert_eq!(r_auto.codec, "hevc");

        let r_1080 = pick("1080p", true).unwrap().unwrap();
        assert_eq!(r_1080.quality_label, "1080p");

        let r_720 = pick("720p", true).unwrap().unwrap();
        assert_eq!(r_720.quality_label, "720p");

        let r_540 = pick("540p", true).unwrap().unwrap();
        assert_eq!(r_540.quality_label, "540p");

        let r_480 = pick("480p", true).unwrap().unwrap();
        assert_eq!(r_480.quality_label, "360p");

        let r_360 = pick("360p", true).unwrap().unwrap();
        assert_eq!(r_360.quality_label, "360p");

        // 严格模式：不存在 1080p 时应返回 STRICT_QUALITY
        let model_720_only = json!({
            "video_list": [
                {
                    "codec_type": "h264",
                    "vwidth": 720,
                    "vheight": 1280,
                    "definition": "720p",
                    "main_url": "https://example.com/720.mp4"
                }
            ]
        });
        let err = pick_video_from_model_with_pref(
            &model_720_only,
            "123",
            &QualityPref {
                target: "1080p".to_string(),
                allow_lower: false,
            },
        )
        .unwrap_err();
        assert!(err.starts_with("STRICT_QUALITY:"));
    }

    #[tokio::test]
    #[ignore]
    async fn test_real_quality_ladder() {
        let br = crate::hongguo::browse_list("hot-drama", "", 1)
            .await
            .expect("browse_list 失败");
        let first = br.results.first().expect("榜单为空");
        let detail = fetch_app_episode_list(&first.series_id)
            .await
            .expect("fetch_app_episode_list 失败");
        let ep1 = &detail.episodes[0];
        println!("实测剧集: {} ({}) 第 {} 集 vid={}", detail.series_title, detail.series_id, ep1.index, ep1.vid);

        // 直接打印原始 v5-single(reading) 返回的 video_list 与 fallback_api(codec_type=1/0) 档位
        let identity = get_device_identity().await.expect("identity");
        let profile = identity.profile;
        let video_ua = build_app_ua(&profile, "73932", true);
        let payload = serde_json::to_vec(&json!({
            "video_id": ep1.vid,
            "video_id_type": 0,
            "device_level": 4,
            "need_all_video_definition": true,
            "need_mp4_align": false,
            "use_os_player": false,
            "video_platform": 1024,
            "source": 4,
            "from_video_id": ""
        })).unwrap();
        let body = gzip_bytes(&payload).unwrap();
        let base_pairs = build_v5_common_pairs(&identity, "74732", "7.4.7.32");
        let base_url = format!("https://reading.snssdk.com{VIDEO_MODEL_V1_PATH}");
        let signed = sign_playback_v5(&base_url, &base_pairs, Some(&body), &profile, DEFAULT_FIELD21).unwrap();
        let mut req = playback_client()
            .post(&signed.url)
            .header("User-Agent", &video_ua)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json; charset=utf-8")
            .header("Content-Encoding", "gzip")
            .header("x-khronos", signed.khronos)
            .header("x-helios", signed.helios)
            .header("x-medusa", signed.medusa);
        if let Some(stub) = signed.ss_stub {
            req = req.header("x-ss-stub", stub);
        }
        let outer: Value = req.body(body).send().await.unwrap().json().await.unwrap();
        let model_obj: Option<Value> = match outer.pointer("/data/video_model") {
            Some(Value::String(s)) => serde_json::from_str(s).ok(),
            Some(v) => Some(v.clone()),
            None => None,
        };
        let dump_list = |tag: &str, m: &Value| {
            let mut summary = Vec::new();
            if let Some(vl) = m.get("video_list") {
                let iter: Vec<&Value> = if let Some(a) = vl.as_array() {
                    a.iter().collect()
                } else if let Some(o) = vl.as_object() {
                    o.values().collect()
                } else {
                    vec![]
                };
                for item in iter {
                    let codec = item.get("codec_type").or_else(|| item.pointer("/video_meta/codec_type")).and_then(|v| v.as_str()).unwrap_or("?");
                    let def = item.get("definition").or_else(|| item.pointer("/video_meta/definition")).and_then(|v| v.as_str()).unwrap_or("?");
                    let w = item.get("vwidth").or_else(|| item.get("width")).and_then(|v| v.as_u64()).unwrap_or(0);
                    let h = item.get("vheight").or_else(|| item.get("height")).and_then(|v| v.as_u64()).unwrap_or(0);
                    let enc = item.get("spade_a").or_else(|| item.pointer("/encrypt_info/spade_a")).is_some();
                    summary.push(format!("{def}({w}x{h},{codec},enc={enc})"));
                }
            }
            println!("  [{tag}] {:?}", summary);
        };
        if let Some(ref m) = model_obj {
            dump_list("inline", m);
            if let Some(fb) = m.get("fallback_api").and_then(extract_fallback_url) {
                for (name, params) in [
                    ("fb:codec_type=1", vec![("codec_type", "1")]),
                    ("fb:codec_type=0", vec![("codec_type", "0"), ("force_codec", "h264")]),
                ] {
                    if let Some(u) = replace_query_params(&fb, &params) {
                        if let Ok(r) = playback_client().get(&u).header("User-Agent", &video_ua).send().await {
                            if let Ok(j) = r.json::<Value>().await {
                                if let Some(info) = j.pointer("/video_info/data") {
                                    dump_list(name, info);
                                }
                            }
                        }
                    }
                }
            }
        }

        for target in ["auto", "1080p", "720p", "540p", "360p"] {
            let t0 = std::time::Instant::now();
            let pref = QualityPref {
                target: target.to_string(),
                allow_lower: true,
            };
            let res = fetch_app_play_url_with_pref(&ep1.vid, &pref).await.expect("fetch failed");
            println!(
                "  选档 {target:5} -> {}ms | {}x{} | label={} | def={} | codec={}",
                t0.elapsed().as_millis(),
                res.width,
                res.height,
                res.quality_label,
                res.definition,
                res.codec
            );
        }
    }

    #[test]
    fn test_merge_season_item_and_gap_detection() {
        let mut map = std::collections::HashMap::new();
        merge_season_item(
            &mut map,
            SeasonItem {
                series_id: "101".to_string(),
                series_title: "测试剧".to_string(),
                season_index: 0,
                episode_count: 0,
                cover: String::new(),
                label: "测试剧".to_string(),
                current: false,
                upcoming: true,
            },
        );
        merge_season_item(
            &mut map,
            SeasonItem {
                series_id: "101".to_string(),
                series_title: "测试剧第1季".to_string(),
                season_index: 1,
                episode_count: 80,
                cover: "https://example.com/1.jpg".to_string(),
                label: "第 1 季".to_string(),
                current: true,
                upcoming: false,
            },
        );
        assert_eq!(map.len(), 1);
        let merged = map.get("101").unwrap();
        assert_eq!(merged.season_index, 1);
        assert_eq!(merged.episode_count, 80);
        assert_eq!(merged.cover, "https://example.com/1.jpg");
        assert!(!merged.upcoming);

        // 1、2、7 季存在断层
        let gapped = vec![
            SeasonItem {
                series_id: "1".into(),
                series_title: "剧1".into(),
                season_index: 1,
                episode_count: 10,
                cover: String::new(),
                label: "第 1 季".into(),
                current: false,
                upcoming: false,
            },
            SeasonItem {
                series_id: "2".into(),
                series_title: "剧2".into(),
                season_index: 2,
                episode_count: 10,
                cover: String::new(),
                label: "第 2 季".into(),
                current: false,
                upcoming: false,
            },
            SeasonItem {
                series_id: "7".into(),
                series_title: "剧7".into(),
                season_index: 7,
                episode_count: 10,
                cover: String::new(),
                label: "第 7 季".into(),
                current: false,
                upcoming: false,
            },
        ];
        assert!(has_season_gap(&gapped));

        // 1、2、3 季连续无断层
        let contiguous = vec![
            SeasonItem {
                series_id: "1".into(),
                series_title: "剧1".into(),
                season_index: 1,
                episode_count: 10,
                cover: String::new(),
                label: "第 1 季".into(),
                current: false,
                upcoming: false,
            },
            SeasonItem {
                series_id: "2".into(),
                series_title: "剧2".into(),
                season_index: 2,
                episode_count: 10,
                cover: String::new(),
                label: "第 2 季".into(),
                current: false,
                upcoming: false,
            },
            SeasonItem {
                series_id: "3".into(),
                series_title: "剧3".into(),
                season_index: 3,
                episode_count: 10,
                cover: String::new(),
                label: "第 3 季".into(),
                current: false,
                upcoming: false,
            },
        ];
        assert!(!has_season_gap(&contiguous));
    }

    #[test]
    fn test_decode_video_model_formats() {
        let raw_json = r#"{"video_id":"7722839471921581080","video_list":[{"definition":"1080p"}]}"#;
        let obj_val: Value = serde_json::from_str(raw_json).unwrap();
        let str_val = Value::String(raw_json.to_string());
        let b64_val = Value::String(BASE64.encode(raw_json.as_bytes()));

        for v in [obj_val, str_val, b64_val] {
            let decoded = decode_video_model_value(&v).expect("should decode video_model");
            assert!(decoded.get("video_list").and_then(|x| x.as_array()).map(|a| a.len()) == Some(1));
        }
        assert!(decode_video_model_value(&Value::String("   ".into())).is_none());
        assert!(decode_video_model_value(&Value::String("not-valid-base64!!!".into())).is_none());
    }

    #[test]
    fn test_calendar_sort_by_release_time_asc() {
        let mk = |id: &str, title: &str, online: bool, expected: &str| {
            let item = NewReleaseItem {
                series_id: id.into(),
                series_title: title.into(),
                cover: String::new(),
                episode_count: if online { 60 } else { 0 },
                episode_label: String::new(),
                tags: vec![],
                heat: String::new(),
                kind: "real".into(),
                online,
                expected_text: expected.into(),
                release_date: "2027-01-02".into(),
                source: Some("hongguo".into()),
            };
            let min = extract_release_sort_minutes(&item, None);
            (item, min)
        };
        let mut rows = vec![
            mk("3", "晚剧", false, "预计 18:30 上线"),
            mk("2", "中午已上", true, "12:00 已上线"),
            mk("1", "早间已上", true, "08:05 已上线"),
            mk("4", "上午待上", false, "预计 09:15 上线"),
        ];
        sort_calendar_items(&mut rows);
        let ids: Vec<&str> = rows.iter().map(|(x, _)| x.series_id.as_str()).collect();
        assert_eq!(ids, vec!["1", "2", "4", "3"]);
    }
}
