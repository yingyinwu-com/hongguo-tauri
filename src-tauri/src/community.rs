use aes::Aes128;
use base64::Engine as _;
use cbc::cipher::{block_padding::NoPadding, BlockEncryptMut, KeyIvInit};
use md5::{Digest as _, Md5};
use rand::RngCore;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

type Aes128CbcEnc = cbc::Encryptor<Aes128>;

const APP_BASE: &str = "https://api5-normal-sinfonlineb.fqnovel.com";
const APP_UA: &str = "com.phoenix.read/73532 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const ARGUS_KEY: [u8; 32] = [
    0xac, 0x1a, 0xda, 0xae, 0x95, 0xa7, 0xaf, 0x94,
    0xa5, 0x11, 0x4a, 0xb3, 0xb3, 0xa9, 0x7d, 0xd8,
    0x00, 0x50, 0xaa, 0x0a, 0x39, 0x31, 0x4c, 0x40,
    0x52, 0x8c, 0xae, 0xc9, 0x52, 0x56, 0xc2, 0x8c,
];

fn http_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if crate::ffmpeg::is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build direct community http client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build community http client")
        })
    }
}

fn device_identity() -> &'static (String, String) {
    static ID: OnceLock<(String, String)> = OnceLock::new();
    ID.get_or_init(|| (new_device_id(), new_device_id()))
}

fn new_device_id() -> String {
    let mut buf = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut buf);
    let raw = u64::from_be_bytes(buf);
    (1_000_000_000_000_000_000u64 + (raw % 8_000_000_000_000_000_000u64)).to_string()
}

fn md5_bytes(data: &[u8]) -> [u8; 16] {
    let mut hasher = Md5::new();
    hasher.update(data);
    hasher.finalize().into()
}

fn sm3_bytes(source: &[u8]) -> [u8; 32] {
    let total_len = ((source.len() + 9 + 63) / 64) * 64;
    let mut data = vec![0u8; total_len];
    data[..source.len()].copy_from_slice(source);
    data[source.len()] = 0x80;
    let bit_len = (source.len() as u64) * 8;
    data[total_len - 8..].copy_from_slice(&bit_len.to_be_bytes());

    let mut state: [u32; 8] = [
        0x7380_166f, 0x4914_b2b9, 0x1724_42d7, 0xda8a_0600,
        0xa96f_30bc, 0x1631_38aa, 0xe38d_ee4d, 0xb0fb_0e4e,
    ];
    let mut words = [0u32; 68];

    for chunk in data.chunks_exact(64) {
        for i in 0..16 {
            words[i] = u32::from_be_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap());
        }
        for i in 16..68 {
            let x = words[i - 16] ^ words[i - 9] ^ words[i - 3].rotate_left(15);
            words[i] = x ^ x.rotate_left(15) ^ x.rotate_left(23) ^ words[i - 13].rotate_left(7) ^ words[i - 6];
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let a12 = a.rotate_left(12);
            let tj = if i < 16 { 0x79cc_4519u32 } else { 0x7a87_9d8au32 };
            let s1 = a12.wrapping_add(e).wrapping_add(tj.rotate_left((i & 31) as u32)).rotate_left(7);
            let s2 = s1 ^ a12;
            let ff = if i < 16 { a ^ b ^ c } else { (a & b) | (a & c) | (b & c) };
            let gg = if i < 16 { e ^ f ^ g } else { (e & f) | (!e & g) };
            let t1 = ff.wrapping_add(d).wrapping_add(s2).wrapping_add(words[i] ^ words[i + 4]);
            let t2 = gg.wrapping_add(h).wrapping_add(s1).wrapping_add(words[i]);
            d = c;
            c = b.rotate_left(9);
            b = a;
            a = t1;
            h = g;
            g = f.rotate_left(19);
            f = e;
            e = t2 ^ t2.rotate_left(9) ^ t2.rotate_left(17);
        }
        state[0] ^= a;
        state[1] ^= b;
        state[2] ^= c;
        state[3] ^= d;
        state[4] ^= e;
        state[5] ^= f;
        state[6] ^= g;
        state[7] ^= h;
    }

    let mut out = [0u8; 32];
    for (i, w) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
    }
    out
}

fn pad16(data: &[u8]) -> Vec<u8> {
    let p = 16 - (data.len() % 16);
    let mut out = Vec::with_capacity(data.len() + p);
    out.extend_from_slice(data);
    out.resize(data.len() + p, p as u8);
    out
}

fn uvarint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let byte = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            out.push(byte | 0x80);
        } else {
            out.push(byte);
            break;
        }
    }
}

fn quote_plus(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn build_query(stamp_ms: u64, device_id: &str, install_id: &str) -> String {
    let ticket = stamp_ms.to_string();
    let mut pairs = vec![
        ("_rticket", ticket.as_str()),
        ("ac", "wifi"),
        ("aid", "8662"),
        ("app_name", "novelread"),
        ("channel", "update_64"),
        ("device_brand", "Redmi"),
        ("device_id", device_id),
        ("device_platform", "android"),
        ("device_type", "25053RT47C"),
        ("dpi", "520"),
        ("iid", install_id),
        ("language", "zh"),
        ("manifest_version_code", "73532"),
        ("os", "android"),
        ("os_api", "36"),
        ("os_version", "16"),
        ("resolution", "1280*2772"),
        ("ssmix", "a"),
        ("update_version_code", "73532"),
        ("version_code", "73532"),
        ("version_name", "7.3.5.32"),
    ];
    pairs.sort_by(|a, b| a.0.cmp(b.0));
    pairs
        .into_iter()
        .map(|(k, v)| format!("{}={}", quote_plus(k), quote_plus(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn comment_x_gorgon(raw_query: &str, stamp: u64, nonce: &[u8; 11]) -> String {
    let head2 = ((nonce[0] % 7) + 1) << 5;
    let head3 = 0xe0 | (nonce[1] & 0x0f);

    let mut seed = [0u8; 20];
    let digest = md5_bytes(raw_query.as_bytes());
    seed[0..4].copy_from_slice(&digest[0..4]);
    seed[12..16].copy_from_slice(&[0, 1, 7, 4]);
    seed[16..20].copy_from_slice(&(stamp as u32).to_be_bytes());

    let key = [0x4a, 0x00, 0x16, head3, 0x47, 0x6c, 0x00, head2];
    let mut sbox = [0u8; 256];
    for i in 0..256 {
        sbox[i] = i as u8;
    }
    let mut j: usize = 0;
    for i in 0..256 {
        j = (j + sbox[i] as usize + key[i & 7] as usize) & 0xff;
        sbox[i] = sbox[j]; // 对齐参考实现：赋值而非交换
    }
    j = 0;
    for offset in 0..20 {
        let i = (offset + 1) & 0xff;
        j = (j + sbox[i] as usize) & 0xff;
        sbox[i] = sbox[j];
        let idx = (sbox[i] as usize + sbox[j] as usize) & 0xff;
        seed[offset] ^= sbox[idx];
    }
    for i in 0..20 {
        let v = seed[i].rotate_left(4) ^ seed[(i + 1) % 20];
        seed[i] = v.reverse_bits() ^ 0xeb;
    }
    let mut out = Vec::with_capacity(26);
    out.extend_from_slice(&[0x84, 0x04, head2, head3, 0x00, 0x00]);
    out.extend_from_slice(&seed);
    hex::encode(out)
}

fn comment_ladon(aid: &str, stamp: u64, prefix: &[u8]) -> String {
    let mut msg = Vec::with_capacity(prefix.len() + aid.len());
    msg.extend_from_slice(prefix);
    msg.extend_from_slice(aid.as_bytes());
    let digest_hex = hex::encode(md5_bytes(&msg));
    let db = digest_hex.as_bytes();

    let mut left = u64::from_le_bytes(db[0..8].try_into().unwrap());
    let mut right = u64::from_le_bytes(db[8..16].try_into().unwrap());
    let mut queue = std::collections::VecDeque::from([
        u64::from_le_bytes(db[16..24].try_into().unwrap()),
        u64::from_le_bytes(db[24..32].try_into().unwrap()),
    ]);

    let mut keys = Vec::with_capacity(34);
    for i in 0u64..34 {
        keys.push(left);
        let mixed = right.rotate_right(8).wrapping_add(left) ^ i;
        queue.push_back(mixed);
        left = mixed ^ left.rotate_left(3);
        right = queue.pop_front().unwrap();
    }

    let plain = format!("{stamp}-1611921764-3019");
    let mut data = pad16(plain.as_bytes());
    for chunk in data.chunks_exact_mut(16) {
        let mut bl = u64::from_le_bytes(chunk[0..8].try_into().unwrap());
        let mut br = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        for &key in &keys {
            br = key ^ bl.wrapping_add(br.rotate_right(8));
            bl = br ^ bl.rotate_left(3);
        }
        chunk[0..8].copy_from_slice(&bl.to_le_bytes());
        chunk[8..16].copy_from_slice(&br.to_le_bytes());
    }
    let mut combined = Vec::with_capacity(prefix.len() + data.len());
    combined.extend_from_slice(prefix);
    combined.extend_from_slice(&data);
    base64::engine::general_purpose::STANDARD.encode(combined)
}

fn comment_argus(raw_query: &str, stamp: u64, nonce: &[u8; 11]) -> String {
    let mut parts = Vec::new();
    let varint = |p: &mut Vec<u8>, field: u64, value: u64| {
        uvarint(field * 8, p);
        uvarint(value, p);
    };
    let bytes_field = |p: &mut Vec<u8>, field: u64, val: &[u8]| {
        uvarint(field * 8 + 2, p);
        uvarint(val.len() as u64, p);
        p.extend_from_slice(val);
    };

    varint(&mut parts, 1, (0x2020_0929u64) * 2);
    varint(&mut parts, 2, 2);
    varint(&mut parts, 3, u32::from_le_bytes(nonce[6..10].try_into().unwrap()) as u64);
    bytes_field(&mut parts, 4, b"3019");
    bytes_field(&mut parts, 6, b"1611921764");
    bytes_field(&mut parts, 7, b"6.8.1.32");
    bytes_field(&mut parts, 8, b"v04.07.01-ml-android");
    varint(&mut parts, 9, 135_135_744);
    bytes_field(&mut parts, 10, &[0u8; 8]);
    varint(&mut parts, 12, stamp.wrapping_mul(2));

    let body_hash = sm3_bytes(&[0u8; 16]);
    let query_hash = sm3_bytes(raw_query.as_bytes());
    bytes_field(&mut parts, 13, &body_hash[0..6]);
    bytes_field(&mut parts, 14, &query_hash[0..6]);

    let mut nested = vec![0x08, 2u8.wrapping_add((nonce[10] % 49).wrapping_mul(2))];
    for field in [2u64, 3, 4] {
        uvarint(field * 8, &mut nested);
        uvarint(1_388_734, &mut nested);
    }
    bytes_field(&mut parts, 15, &nested);
    bytes_field(&mut parts, 20, b"none");
    varint(&mut parts, 21, 738);

    let mut data = pad16(&parts);

    let mut key_mat = Vec::with_capacity(68);
    key_mat.extend_from_slice(&ARGUS_KEY);
    key_mat.extend_from_slice(&[0x3c, 0xcc, 0x56, 0x7b]);
    key_mat.extend_from_slice(&ARGUS_KEY);
    let derived = sm3_bytes(&key_mat);

    let mut rounds = [0u64; 72];
    for i in 0..4 {
        rounds[i] = u64::from_le_bytes(derived[i * 8..i * 8 + 8].try_into().unwrap());
    }
    for i in 4..72 {
        let mut mixed = rounds[i - 1].rotate_right(3) ^ rounds[i - 3];
        mixed ^= mixed.rotate_right(1);
        let bit = (0x3dc9_4c3a_046d_678bu64 >> ((i - 4) % 62)) & 1;
        rounds[i] = (!rounds[i - 4]) ^ mixed ^ bit ^ 3;
    }

    for chunk in data.chunks_exact_mut(16) {
        let mut left = u64::from_le_bytes(chunk[0..8].try_into().unwrap());
        let mut right = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        for &round in &rounds {
            let next = left ^ (right.rotate_left(1) & right.rotate_left(8)) ^ right.rotate_left(2) ^ round;
            left = right;
            right = next;
        }
        chunk[0..8].copy_from_slice(&left.to_le_bytes());
        chunk[8..16].copy_from_slice(&right.to_le_bytes());
    }

    let xor_mask = [0xd0u8, 0x4f, 0xfd, 0xff, 0xd0, 0x4f, 0xfd, 0xff];
    for (i, b) in data.iter_mut().enumerate() {
        *b ^= xor_mask[i % 8];
    }
    let mut rev_src = Vec::with_capacity(8 + data.len());
    rev_src.extend_from_slice(&xor_mask);
    rev_src.extend_from_slice(&data);
    rev_src.reverse();

    let mut container_raw = Vec::with_capacity(11 + rev_src.len());
    container_raw.extend_from_slice(&[0xa6, 0xe7, 0x83, 0xee, 0x70, 0x01, 0x10, 0x09, 0x18]);
    container_raw.extend_from_slice(&rev_src);
    container_raw.extend_from_slice(&[0x56, 0x7b]);
    let mut container = pad16(&container_raw);
    let ct_len = container.len();

    let enc_key = md5_bytes(&ARGUS_KEY[0..16]);
    let iv = md5_bytes(&ARGUS_KEY[16..32]);
    let encrypted = Aes128CbcEnc::new(&enc_key.into(), &iv.into())
        .encrypt_padded_mut::<NoPadding>(&mut container, ct_len)
        .expect("argus aes encrypt");

    let mut out = Vec::with_capacity(2 + encrypted.len());
    out.extend_from_slice(&[0x3c, 0xcc]);
    out.extend_from_slice(encrypted);
    base64::engine::general_purpose::STANDARD.encode(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommentItem {
    pub id: String,
    pub author: String,
    pub avatar: String,
    pub content: String,
    pub likes: u64,
    pub created_at: u64,
    pub time_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommentsResponse {
    pub success: bool,
    pub series_id: String,
    pub vid: String,
    pub comments: Vec<CommentItem>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DanmakuItem {
    pub id: String,
    pub text: String,
    pub time: f64,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DanmakuResponse {
    pub success: bool,
    pub series_id: String,
    pub vid: String,
    pub items: Vec<DanmakuItem>,
    pub source: String,
}

fn clean_text(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if (c as u32) < 0x20 || c == '\x7f' || c == '\u{2028}' || c == '\u{2029}' {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn is_digits(s: &str) -> bool {
    s.len() >= 6 && s.bytes().all(|b| b.is_ascii_digit())
}

fn normalize_color(value: Option<&Value>) -> String {
    let Some(val) = value else {
        return "#FFFFFF".to_string();
    };
    if let Some(n) = val.as_i64() {
        if n >= 0 {
            return format!("#{:06X}", (n as u64) & 0xff_ff_ff);
        }
    }
    if let Some(n) = val.as_u64() {
        return format!("#{:06X}", n & 0xff_ff_ff);
    }
    if let Some(raw) = val.as_str() {
        let t = raw.trim();
        if t.len() == 7 && t.starts_with('#') && t[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
            return t.to_uppercase();
        }
        if t.len() == 4 && t.starts_with('#') && t[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
            let mut out = String::with_capacity(7);
            out.push('#');
            for b in t[1..].bytes() {
                let c = (b as char).to_ascii_uppercase();
                out.push(c);
                out.push(c);
            }
            return out;
        }
    }
    "#FFFFFF".to_string()
}

async fn post_comment_api(
    group_id: &str,
    comment_source: u32,
    server_channel: u32,
    body: Value,
) -> Result<Value, String> {
    let stamp_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    let stamp = stamp_ms / 1000;
    let mut nonce = [0u8; 11];
    rand::thread_rng().fill_bytes(&mut nonce);
    let (device_id, install_id) = device_identity();
    let raw_query = build_query(stamp_ms, device_id, install_id);
    let url = format!("{APP_BASE}/novel/commentapi/comment/list/{group_id}/v1/?{raw_query}");

    let x_gorgon = comment_x_gorgon(&raw_query, stamp, &nonce);
    let x_argus = comment_argus(&raw_query, stamp, &nonce);
    let x_ladon = comment_ladon("8662", stamp, &nonce[2..6]);

    let resp = http_client()
        .post(&url)
        .header("User-Agent", APP_UA)
        .header("Accept", "application/json")
        .header("X-XS-From-Web", "0")
        .header("Sdk-Version", "2")
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Comment-Source", comment_source.to_string())
        .header("Server-Channel", server_channel.to_string())
        .header("X-Gorgon", x_gorgon)
        .header("X-Khronos", stamp.to_string())
        .header("X-SS-Req-Ticket", (stamp * 1000).to_string())
        .header("X-SS-STUB", "")
        .header("X-Argus", x_argus)
        .header("X-Ladon", x_ladon)
        .body(serde_json::to_string(&body).map_err(|e| e.to_string())?)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let payload: Value = resp.json().await.map_err(|e| e.to_string())?;
    if let Some(code) = payload.get("code") {
        let ok = code.as_i64() == Some(0) || code.as_str() == Some("0");
        if !ok {
            return Err(format!("上游返回错误码 {code}"));
        }
    }
    Ok(payload)
}

pub async fn fetch_comments(series_id: &str, vid: &str) -> CommentsResponse {
    if !is_digits(series_id) {
        return CommentsResponse {
            success: true,
            series_id: series_id.to_string(),
            vid: vid.to_string(),
            comments: Vec::new(),
            source: "none".to_string(),
        };
    }
    let group_id = if is_digits(vid) { vid } else { series_id };
    let body = serde_json::json!({
        "comment_source": 4,
        "server_channel": 18,
        "group_id": group_id,
        "group_type": 30,
        "comment_type": 4,
        "sort": 1,
        "count": 30,
        "cursor": "",
        "aid": 8662,
        "compliance_status": 0,
        "business_param": {
            "book_id": series_id,
            "need_count": true,
            "req_type": 0,
            "insert_comment_ids": []
        }
    });

    let mut comments = Vec::new();
    let mut source = "empty";
    match post_comment_api(group_id, 4, 18, body).await {
        Ok(payload) => {
            if let Some(rows) = payload.pointer("/data/data_list").and_then(|v| v.as_array()) {
                for row in rows {
                    let Some(comment) = row.get("comment") else {
                        continue;
                    };
                    let common = comment.get("common").unwrap_or(&Value::Null);
                    if let Some(st) = common.get("status") {
                        let s = st.as_str().map(String::from).unwrap_or_else(|| st.to_string());
                        if s != "1" {
                            continue;
                        }
                    }
                    let text = clean_text(
                        common
                            .pointer("/content/text")
                            .and_then(|v| v.as_str())
                            .unwrap_or(""),
                    );
                    if text.is_empty() {
                        continue;
                    }
                    let author = clean_text(
                        common
                            .pointer("/user_info/base_info/user_name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("热心观众"),
                    );
                    let avatar = common
                        .pointer("/user_info/base_info/user_avatar")
                        .or_else(|| common.pointer("/user_info/base_info/expand_user_avatar"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let likes = comment
                        .pointer("/stat/digg_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let created = common
                        .get("create_timestamp")
                        .or_else(|| common.get("create_time"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let created_at = if created > 0 && created < 1_000_000_000_000 {
                        created * 1000
                    } else {
                        created
                    };
                    let id = comment
                        .get("comment_id")
                        .map(|v| v.to_string().trim_matches('"').to_string())
                        .unwrap_or_else(|| format!("{}-{}", comments.len(), likes));
                    comments.push(CommentItem {
                        id,
                        author: if author.is_empty() {
                            "热心观众".to_string()
                        } else {
                            author
                        },
                        avatar,
                        content: text,
                        likes,
                        created_at,
                        time_sec: 0.0,
                    });
                    if comments.len() >= 50 {
                        break;
                    }
                }
            }
            if !comments.is_empty() {
                source = "official";
            }
        }
        Err(_) => {
            source = "error";
        }
    }

    CommentsResponse {
        success: true,
        series_id: series_id.to_string(),
        vid: vid.to_string(),
        comments,
        source: source.to_string(),
    }
}

pub async fn fetch_danmaku(series_id: &str, vid: &str) -> DanmakuResponse {
    if !is_digits(series_id) || !is_digits(vid) {
        return DanmakuResponse {
            success: true,
            series_id: series_id.to_string(),
            vid: vid.to_string(),
            items: Vec::new(),
            source: "none".to_string(),
        };
    }
    let body = serde_json::json!({
        "comment_source": 601,
        "server_channel": 1000,
        "group_id": vid,
        "group_type": 30,
        "comment_type": 20,
        "sort": 1,
        "count": 90,
        "cursor": "",
        "aid": 8662,
        "compliance_status": 0,
        "business_param": {
            "book_id": series_id,
            "start_offset_time": 0,
            "playlet_item_duration": 3_600_000,
            "need_danmaku_guide_type": [1, 3, 4, 2]
        }
    });

    let mut items = Vec::new();
    let mut source = "empty";
    let res = match post_comment_api(vid, 601, 1000, body.clone()).await {
        Ok(payload) => Ok(payload),
        Err(_) => post_comment_api(vid, 601, 1000, body).await,
    };
    match res {
        Ok(payload) => {
            if let Some(rows) = payload.pointer("/data/data_list").and_then(|v| v.as_array()) {
                for row in rows {
                    let Some(comment) = row.get("comment") else {
                        continue;
                    };
                    let common = comment.get("common").unwrap_or(&Value::Null);
                    if let Some(gid) = common.get("group_id") {
                        let g = gid.as_str().map(String::from).unwrap_or_else(|| gid.to_string().trim_matches('"').to_string());
                        if !g.is_empty() && g != vid {
                            continue;
                        }
                    }
                    let status = common
                        .get("status")
                        .map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string()))
                        .unwrap_or_default();
                    if status != "1" {
                        continue;
                    }
                    let text = clean_text(
                        common
                            .pointer("/content/text")
                            .and_then(|v| v.as_str())
                            .unwrap_or(""),
                    );
                    if text.is_empty() || text.chars().count() > 200 {
                        continue;
                    }
                    let ms = comment
                        .pointer("/expand/offset_time")
                        .or_else(|| comment.get("offset_time"))
                        .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
                    let Some(ms) = ms else {
                        continue;
                    };
                    let sec = ms / 1000.0;
                    if !(0.0..=604_800.0).contains(&sec) {
                        continue;
                    }
                    let id = comment
                        .get("comment_id")
                        .map(|v| v.to_string().trim_matches('"').to_string())
                        .unwrap_or_else(|| format!("{}-{}", items.len(), ms as u64));
                    let color = normalize_color(
                        common
                            .pointer("/content/color")
                            .or_else(|| common.get("color"))
                            .or_else(|| comment.pointer("/expand/color"))
                            .or_else(|| comment.get("color")),
                    );
                    items.push(DanmakuItem {
                        id,
                        text,
                        time: sec,
                        color,
                    });
                }
            }
            items.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
            if !items.is_empty() {
                source = "official";
            }
        }
        Err(_) => {
            source = "error";
        }
    }

    DanmakuResponse {
        success: true,
        series_id: series_id.to_string(),
        vid: vid.to_string(),
        items,
        source: source.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_comment_signature_vectors() {
        let q = build_query(1735689600123, "7123456789012345678", "7123456789012345679");
        let nonce: [u8; 11] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        assert_eq!(
            comment_x_gorgon(&q, 1735689600, &nonce),
            "840440e200004c72c7a7ff447dece3898d8546b77f24f4a3f97c"
        );
        assert_eq!(
            comment_ladon("8662", 1735689600, &nonce[2..6]),
            "AwQFBgxgKZfgXejHc7UIjRdEOxZnfrwAzFAlv0Cqi9J16ndL"
        );
        assert_eq!(
            comment_argus(&q, 1735689600, &nonce),
            "PMxPj+JImxTKEfQuAsVmWpqWtq9DE6AaiOm5cucl0DgAAsnib9rakn760KJFfpL8fixOkqRDoNkx6Z2vthzJcoeEQe05RGtAf7jypOWX8HxcWiERIRBOWsbhP01G3BNdotWbYOJbz/vqW5LFGKM7WRhcsu7Pb7HqoUwCsf+3QRE2DRKaCwd2UEgBPSVOMT5y0UgJBMCZI3plVyrtNeghSmQF"
        );
    }

    #[test]
    fn test_normalize_color() {
        assert_eq!(normalize_color(Some(&json!("#ff00aa"))), "#FF00AA");
        assert_eq!(normalize_color(Some(&json!("#0f8"))), "#00FF88");
        assert_eq!(normalize_color(Some(&json!(0x38bdf8))), "#38BDF8");
        assert_eq!(normalize_color(Some(&json!("invalid"))), "#FFFFFF");
        assert_eq!(normalize_color(None), "#FFFFFF");
    }
}
