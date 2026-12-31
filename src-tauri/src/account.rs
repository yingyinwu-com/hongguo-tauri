//! 红果短剧账号登录与云端同步模块（纯 Rust 实现）。
//! 支持：网页扫码登录、手机号短信验证码登录（含上行短信 MFA 二次确认）、
//! 拉取云端收藏（书架 + 收藏夹）与云端观看记录/播放进度。

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::app_search::{get_device_identity, now_ms, signed_account_request, signed_passport_request};

const WEB_BASE: &str = "https://hongguoduanju.com";
const WEB_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const PASSPORT_HOSTS: [&str; 3] = [
    "api5-normal-sinfonlineb.fqnovel.com",
    "api5-normal-lq.fqnovel.com",
    "api5-normal-sinfonlinea.fqnovel.com",
];
const ACCOUNT_READ_HOSTS: [&str; 3] = [
    "api5-normal-sinfonlinea.fqnovel.com",
    "api5-normal-sinfonlineb.fqnovel.com",
    "api5-normal-sinfonlinec.fqnovel.com",
];

fn account_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .gzip(true)
            .build()
            .expect("failed to build account http client")
    })
}

fn session_file() -> PathBuf {
    crate::ffmpeg::data_dir().join("account-session.json")
}

fn session_backup_file() -> PathBuf {
    crate::ffmpeg::data_dir().join("account-session.json.bak")
}

fn session_temp_file() -> PathBuf {
    crate::ffmpeg::data_dir().join("account-session.json.tmp")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountProfile {
    pub id: String,
    pub nickname: String,
    #[serde(default)]
    pub avatar_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredCredentials {
    cookie: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    auth_source: String, // web_qr | sms
    #[serde(default)]
    profile: Option<AccountProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountStatus {
    pub signed_in: bool,
    pub account: Option<AccountProfile>,
    pub auth_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QrStartResult {
    pub login_id: String,
    pub image: String,
    pub expires_in: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QrPollResult {
    pub status: String, // pending | expired | signed-in
    pub signed_in: bool,
    pub account: Option<AccountProfile>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmsSendResult {
    pub success: bool,
    pub retry_after: u64,
    pub error: String,
    pub captcha_required: bool,
    pub suggest_app_code: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmsMfaChallenge {
    pub destination: String,
    pub content: String,
    pub expires_in: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmsLoginResult {
    pub status: String, // signed-in | mfa_required | pending | expired
    pub signed_in: bool,
    pub account: Option<AccountProfile>,
    pub verification: Option<SmsMfaChallenge>,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudFavoriteItem {
    pub series_id: String,
    pub series_title: String,
    pub cover: String,
    pub episode_count: u32,
    pub source: String,
    pub collected_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudHistoryItem {
    pub series_id: String,
    pub series_title: String,
    pub cover: String,
    pub episode_count: u32,
    pub episode_index: u32,
    pub vid: String,
    pub position: u32,
    pub updated_at: u64,
    pub source: String,
}

#[derive(Clone, Default)]
struct CookieJar {
    values: HashMap<String, String>,
}

impl CookieJar {
    fn from_header(header: &str) -> Self {
        let mut values = HashMap::new();
        for pair in header.split(';') {
            if let Some((k, v)) = pair.split_once('=') {
                let k = k.trim();
                let v = v.trim();
                if !k.is_empty() && !v.is_empty() {
                    values.insert(k.to_string(), v.to_string());
                }
            }
        }
        Self { values }
    }

    fn absorb_headers(&mut self, headers: &reqwest::header::HeaderMap) {
        for val in headers.get_all(reqwest::header::SET_COOKIE).iter() {
            if let Ok(line) = val.to_str() {
                let pair = line.split(';').next().unwrap_or("");
                if let Some((k, v)) = pair.split_once('=') {
                    let k = k.trim();
                    let v = v.trim();
                    if !k.is_empty() {
                        if v.is_empty() {
                            self.values.remove(k);
                        } else {
                            self.values.insert(k.to_string(), v.to_string());
                        }
                    }
                }
            }
        }
    }

    fn header(&self) -> String {
        self.values
            .iter()
            .filter(|(k, v)| !k.is_empty() && !v.is_empty())
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ")
    }

    fn has_session(&self) -> bool {
        self.values.contains_key("sessionid") || self.values.contains_key("sessionid_ss")
    }

    fn ensure_csrf(&mut self) -> String {
        if let Some(v) = self.values.get("passport_csrf_token") {
            if !v.is_empty() {
                return v.clone();
            }
        }
        let mut raw = [0u8; 16];
        rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut raw);
        let csrf = hex::encode(raw);
        self.values.insert("passport_csrf_token".to_string(), csrf.clone());
        self.values
            .insert("passport_csrf_token_default".to_string(), csrf.clone());
        csrf
    }
}

struct QrSession {
    login_id: String,
    token: String,
    jar: CookieJar,
    expires_at_ms: u64,
}

struct UpsmsState {
    encrypt_uid: String,
    sms_code_key: String,
    log_id: String,
    destination: String,
    content: String,
    expires_at_ms: u64,
}

struct SmsSession {
    jar: CookieJar,
    token: String,
    normal_session_id: String,
    cold_start_session_id: String,
    mobile_formatted: String,
    code: String,
    challenge: Option<UpsmsState>,
}

struct AccountRuntime {
    qr: Option<QrSession>,
    sms: Option<SmsSession>,
    sms_next_send_ms: u64,
}

fn runtime() -> &'static Mutex<AccountRuntime> {
    static RT: OnceLock<Mutex<AccountRuntime>> = OnceLock::new();
    RT.get_or_init(|| {
        Mutex::new(AccountRuntime {
            qr: None,
            sms: None,
            sms_next_send_ms: 0,
        })
    })
}

fn read_valid_creds_from(path: &std::path::Path) -> Option<StoredCredentials> {
    let content = std::fs::read_to_string(path).ok()?;
    let creds: StoredCredentials = serde_json::from_str(&content).ok()?;
    if creds.cookie.trim().is_empty() && creds.token.trim().is_empty() {
        return None;
    }
    Some(creds)
}

fn save_creds_to_paths(
    creds: &StoredCredentials,
    main_path: &std::path::Path,
    bak_path: &std::path::Path,
    tmp_path: &std::path::Path,
) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = main_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建账号目录失败: {e}"))?;
    }
    let data = serde_json::to_string_pretty(creds).map_err(|e| e.to_string())?;
    {
        let mut f = std::fs::File::create(tmp_path).map_err(|e| format!("写入临时登录文件失败: {e}"))?;
        f.write_all(data.as_bytes()).map_err(|e| format!("写入登录状态失败: {e}"))?;
        let _ = f.sync_all();
    }
    // 落盘后立即回读校验完整性，防止异常截断导致下次启动掉登录
    if read_valid_creds_from(tmp_path).is_none() {
        let _ = std::fs::remove_file(tmp_path);
        return Err("登录状态校验失败，请重试".to_string());
    }
    if main_path.exists() && read_valid_creds_from(main_path).is_some() {
        let _ = std::fs::copy(main_path, bak_path);
    }
    if std::fs::rename(tmp_path, main_path).is_err() {
        std::fs::copy(tmp_path, main_path).map_err(|e| format!("保存登录状态失败: {e}"))?;
        if read_valid_creds_from(main_path).is_none() {
            return Err("保存登录状态后校验失败".to_string());
        }
        let _ = std::fs::remove_file(tmp_path);
    }
    let _ = std::fs::write(bak_path, data.as_bytes());
    Ok(())
}

fn load_creds() -> Option<StoredCredentials> {
    let main = session_file();
    if let Some(creds) = read_valid_creds_from(&main) {
        return Some(creds);
    }
    let bak = session_backup_file();
    if let Some(creds) = read_valid_creds_from(&bak) {
        // 主文件损坏或丢失时从备份自动恢复并写回
        let _ = save_creds_to_paths(&creds, &main, &bak, &session_temp_file());
        return Some(creds);
    }
    None
}

fn save_creds(creds: &StoredCredentials) -> Result<(), String> {
    save_creds_to_paths(creds, &session_file(), &session_backup_file(), &session_temp_file())
}

fn clear_creds() {
    let _ = std::fs::remove_file(session_file());
    let _ = std::fs::remove_file(session_backup_file());
    let _ = std::fs::remove_file(session_temp_file());
}

fn clean_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for c in raw.chars() {
        if c == '<' {
            in_tag = true;
        } else if c == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(c);
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn clean_cover(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .replace("\\u002F", "/")
        .replace("\\/", "/")
        .replace("\\u0026", "&")
        .replace("&amp;", "&");
    if cleaned.is_empty() {
        return String::new();
    }
    let url = if cleaned.starts_with("//") {
        format!("https:{cleaned}")
    } else if cleaned.starts_with("http://") || cleaned.starts_with("https://") {
        cleaned
    } else {
        return String::new();
    };
    if let Ok(parsed) = url::Url::parse(&url) {
        let path = parsed.path();
        let lower_path = path.to_ascii_lowercase();
        let lower_query = parsed.query().unwrap_or("").to_ascii_lowercase();
        let is_heic = lower_path.ends_with(".heic")
            || lower_path.ends_with(".heif")
            || lower_path.contains(".heic~")
            || lower_path.contains(".heif~")
            || lower_query.contains("format=heic")
            || lower_query.contains("format=heif");
        if is_heic {
            let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
            let src = path.split("~tplv-").next().unwrap_or(path);
            if host.ends_with("-reading-sign.fqnovelpic.com") || host.ends_with("fqnovelpic.com") {
                return format!("https://p3-novel.byteimg.com{src}~tplv-shrink:320:0.webp");
            }
            if host.ends_with("byteimg.com") || host.ends_with("ibytedtos.com") {
                return format!("https://{host}{src}~tplv-shrink:320:0.webp");
            }
            return String::new();
        }
    }
    url
}

fn preserve_large_ids(raw: &str) -> String {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(
            r#"("(?:user_id|vid|video_id|item_id|series_id|book_id|folder_id|origin_folder_id|comment_id|reply_id)"\s*:\s*)(-?\d{16,})(\s*[,}\]])"#,
        )
        .expect("valid account preserve_large_ids regex")
    });
    re.replace_all(raw, r#"$1"$2"$3"#).into_owned()
}

fn xor_encode(value: &str) -> String {
    let encoded: Vec<u8> = value.bytes().map(|b| b ^ 0x05).collect();
    hex::encode(encoded)
}

fn normalize_mobile(region_code: &str, raw_phone: &str) -> Result<String, String> {
    let code: String = region_code.chars().filter(|c| c.is_ascii_digit()).collect();
    let code = if code.is_empty() { "86".to_string() } else { code };
    let mut digits: String = raw_phone
        .trim()
        .replace([' ', '-', '(', ')', '.'], "");
    if let Some(rest) = digits.strip_prefix(&format!("+{code}")) {
        digits = rest.to_string();
    } else if let Some(rest) = digits.strip_prefix('+') {
        digits = rest.to_string();
    }
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return Err("请输入纯数字手机号".to_string());
    }
    if code == "86" {
        if digits.len() != 11 || !digits.starts_with('1') {
            return Err("请输入中国大陆 11 位手机号".to_string());
        }
        return Ok(format!("+86{digits}"));
    }
    if digits.len() < 5 || digits.len() > 15 {
        return Err("手机号位数不正确，请核对区号与号码".to_string());
    }
    Ok(format!("+{code}{digits}"))
}

fn pick_str(obj: &Value, keys: &[&str]) -> String {
    for k in keys {
        match obj.get(*k) {
            Some(Value::String(s)) if !s.trim().is_empty() => return s.trim().to_string(),
            Some(Value::Number(n)) => return n.to_string(),
            _ => {}
        }
    }
    String::new()
}

fn pick_u64(obj: &Value, keys: &[&str]) -> u64 {
    for k in keys {
        if let Some(v) = obj.get(*k) {
            if let Some(n) = v.as_u64() {
                if n > 0 {
                    return n;
                }
            } else if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<u64>() {
                    if n > 0 {
                        return n;
                    }
                }
            }
        }
    }
    0
}

fn is_numeric_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 30 && s.chars().all(|c| c.is_ascii_digit()) && s.chars().any(|c| c != '0')
}

pub fn account_status() -> AccountStatus {
    match load_creds() {
        Some(creds) => AccountStatus {
            signed_in: creds.profile.is_some(),
            account: creds.profile,
            auth_source: creds.auth_source,
        },
        None => AccountStatus {
            signed_in: false,
            account: None,
            auth_source: String::new(),
        },
    }
}

pub async fn account_logout() -> AccountStatus {
    clear_creds();
    let mut rt = runtime().lock().await;
    rt.qr = None;
    rt.sms = None;
    AccountStatus {
        signed_in: false,
        account: None,
        auth_source: String::new(),
    }
}

async fn web_get_json(pathname: &str, params: &[(&str, &str)], jar: &mut CookieJar) -> Result<Value, String> {
    let mut url = url::Url::parse(&format!("{WEB_BASE}{pathname}")).map_err(|e| e.to_string())?;
    {
        let mut qp = url.query_pairs_mut();
        for (k, v) in [
            ("aid", "513755"),
            ("passport_jssdk_version", "3.4.10"),
            ("passport_jssdk_type", "normal"),
            ("account_sdk_source", "web"),
            ("is_from_ttaccountsdk", "1"),
            ("language", "zh"),
        ] {
            qp.append_pair(k, v);
        }
        for (k, v) in params {
            qp.append_pair(k, v);
        }
    }
    let mut req = account_client()
        .get(url)
        .header("User-Agent", WEB_UA)
        .header("Referer", format!("{WEB_BASE}/"))
        .header("Origin", WEB_BASE)
        .header("Accept", "application/json, text/javascript");
    let cookie = jar.header();
    if !cookie.is_empty() {
        req = req.header("Cookie", cookie);
    }
    let resp = req.send().await.map_err(|e| format!("登录服务连接失败: {e}"))?;
    jar.absorb_headers(resp.headers());
    if !resp.status().is_success() {
        return Err(format!("红果登录请求失败（HTTP {}）", resp.status()));
    }
    let text = resp.text().await.map_err(|e| format!("读取登录响应失败: {e}"))?;
    serde_json::from_str(&preserve_large_ids(&text)).map_err(|_| "红果登录响应格式异常".to_string())
}

async fn follow_web_redirect(initial: &str, jar: &mut CookieJar) -> Result<(), String> {
    let mut url = url::Url::parse(initial)
        .or_else(|_| url::Url::parse(&format!("{WEB_BASE}{initial}")))
        .map_err(|_| "登录确认地址无效".to_string())?;
    for _ in 0..5 {
        let host = url.host_str().unwrap_or("").to_ascii_lowercase();
        if url.scheme() != "https" || !(host == "hongguoduanju.com" || host.ends_with(".hongguoduanju.com")) {
            return Err("登录确认跳转到了不支持的站点".to_string());
        }
        let resp = account_client()
            .get(url.clone())
            .header("User-Agent", WEB_UA)
            .header("Referer", format!("{WEB_BASE}/"))
            .header("Cookie", jar.header())
            .send()
            .await
            .map_err(|e| format!("登录确认失败: {e}"))?;
        jar.absorb_headers(resp.headers());
        let st = resp.status().as_u16();
        if matches!(st, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) {
                url = url.join(loc).map_err(|_| "登录跳转地址无效".to_string())?;
                continue;
            }
        }
        if st == 200 {
            return Ok(());
        }
        return Err(format!("登录确认失败（HTTP {st}）"));
    }
    Err("登录确认跳转次数过多".to_string())
}

fn extract_avatar(data: &Value) -> String {
    let raw = pick_str(
        data,
        &[
            "avatar_url",
            "user_avatar",
            "user_avatar_url",
            "avatar",
            "head_img",
            "head_url",
            "avatar_large",
            "medium_avatar",
            "avatar_small",
        ],
    );
    if !raw.is_empty() {
        return clean_cover(&raw);
    }
    for ptr in [
        "/avatar_thumb/url_list/0",
        "/avatar_medium/url_list/0",
        "/avatar_larger/url_list/0",
        "/avatar_url_list/0",
        "/avatar/url_list/0",
    ] {
        if let Some(u) = data.pointer(ptr).and_then(|v| v.as_str()) {
            let cleaned = clean_cover(u);
            if !cleaned.is_empty() {
                return cleaned;
            }
        }
    }
    String::new()
}

fn find_profile_node(root: &Value) -> Option<&Value> {
    if !root.is_object() {
        return None;
    }
    for key in ["user_profile", "user_info", "profile", "user", "author", "base_info"] {
        if let Some(node) = root.get(key).filter(|v| v.is_object()) {
            return Some(node);
        }
    }
    Some(root)
}

fn is_generic_nick(nick: &str) -> bool {
    let t = nick.trim();
    t.is_empty() || t == "红果用户" || t.starts_with("用户") && t.len() <= 14
}

fn parse_profile(payload: &Value) -> Result<AccountProfile, String> {
    let data = payload
        .get("data")
        .filter(|v| v.is_object())
        .ok_or_else(|| "未读取到账号资料，请重新登录".to_string())?;
    let id = pick_str(data, &["user_id_str", "user_id"]);
    if !is_numeric_id(&id) {
        return Err("登录态未通过红果账号验证，请重新登录".to_string());
    }
    let nick = pick_str(data, &["screen_name", "name", "nickname", "username"]);
    let avatar_url = extract_avatar(data);
    Ok(AccountProfile {
        id,
        nickname: if nick.is_empty() { "红果用户".to_string() } else { clean_text(&nick) },
        avatar_url,
    })
}

pub async fn account_refresh_profile() -> AccountStatus {
    let Some(mut creds) = load_creds() else {
        return AccountStatus {
            signed_in: false,
            account: None,
            auth_source: String::new(),
        };
    };

    // 1. 优先尝试从红果 App 用户资料接口读取真实的红果端昵称与头像（多路径兜底）
    let uid = creds
        .profile
        .as_ref()
        .map(|p| p.id.clone())
        .unwrap_or_default();
    if is_numeric_id(&uid) {
        let params = vec![
            ("target_user_id", uid.clone()),
            ("user_id", uid.clone()),
            ("to_user_id", uid.clone()),
        ];
        for path in [
            "/reading/user/profile/get/v",
            "/reading/user/basic_info/get/v",
            "/reading/user/info/v",
        ] {
            if let Ok(raw) = account_request_json(&creds, path, &params, None).await {
                if let Some(d) = raw.get("data").filter(|v| v.is_object()) {
                    let info = find_profile_node(d).unwrap_or(d);
                    let real_nick = pick_str(
                        info,
                        &["user_name", "screen_name", "nickname", "nick_name", "name"],
                    );
                    let real_avatar = {
                        let a = extract_avatar(info);
                        if a.is_empty() {
                            extract_avatar(d)
                        } else {
                            a
                        }
                    };
                    let nick_valid = !real_nick.is_empty() && !is_generic_nick(&real_nick);
                    if nick_valid || !real_avatar.is_empty() {
                        let prev = creds.profile.clone().unwrap_or(AccountProfile {
                            id: uid.clone(),
                            nickname: "红果用户".to_string(),
                            avatar_url: String::new(),
                        });
                        let next_profile = AccountProfile {
                            id: prev.id,
                            nickname: if !real_nick.is_empty() && (nick_valid || is_generic_nick(&prev.nickname)) {
                                clean_text(&real_nick)
                            } else {
                                prev.nickname
                            },
                            avatar_url: if real_avatar.is_empty() {
                                prev.avatar_url
                            } else {
                                real_avatar
                            },
                        };
                        creds.profile = Some(next_profile.clone());
                        let _ = save_creds(&creds);
                        if !is_generic_nick(&next_profile.nickname) && !next_profile.avatar_url.is_empty() {
                            return AccountStatus {
                                signed_in: true,
                                account: Some(next_profile),
                                auth_source: creds.auth_source,
                            };
                        }
                    }
                }
            }
        }
    }

    // 2. 回退网页 passport 资料接口（不覆盖已拉取到的真实昵称或头像）
    let mut jar = CookieJar::from_header(&creds.cookie);
    if let Ok(payload) = web_get_json("/passport/account/info/v2/", &[], &mut jar).await {
        if let Ok(profile) = parse_profile(&payload) {
            let merged = match creds.profile.clone() {
                Some(prev) => AccountProfile {
                    id: if prev.id.is_empty() { profile.id } else { prev.id },
                    nickname: if !is_generic_nick(&prev.nickname) && is_generic_nick(&profile.nickname) {
                        prev.nickname
                    } else {
                        profile.nickname
                    },
                    avatar_url: if profile.avatar_url.is_empty() {
                        prev.avatar_url
                    } else {
                        profile.avatar_url
                    },
                },
                None => profile,
            };
            creds.profile = Some(merged.clone());
            let _ = save_creds(&creds);
            return AccountStatus {
                signed_in: true,
                account: Some(merged),
                auth_source: creds.auth_source,
            };
        }
    }
    // App 短信会话兜底核验
    if !creds.token.is_empty() || creds.auth_source == "sms" {
        if let Ok(identity) = get_device_identity().await {
            let csrf = jar.ensure_csrf();
            if let Ok(signed) = signed_passport_request(
                PASSPORT_HOSTS[0],
                "/passport/account/info/v2/",
                None,
                None,
                &identity,
                &csrf,
                &creds.token,
                &creds.cookie,
            ) {
                let mut req = account_client().get(&signed.url);
                for (k, v) in signed.headers {
                    req = req.header(k, v);
                }
                if let Ok(resp) = req.send().await {
                    if let Ok(text) = resp.text().await {
                        if let Ok(val) = serde_json::from_str::<Value>(&preserve_large_ids(&text)) {
                            if let Ok(profile) = parse_profile(&val) {
                                creds.profile = Some(profile.clone());
                                let _ = save_creds(&creds);
                                return AccountStatus {
                                    signed_in: true,
                                    account: Some(profile),
                                    auth_source: creds.auth_source,
                                };
                            }
                        }
                    }
                }
            }
        }
    }
    AccountStatus {
        signed_in: creds.profile.is_some(),
        account: creds.profile,
        auth_source: creds.auth_source,
    }
}

pub async fn account_qr_start() -> Result<QrStartResult, String> {
    let mut jar = CookieJar::default();
    let payload = web_get_json("/passport/web/get_qrcode/", &[("next", &format!("{WEB_BASE}/"))], &mut jar).await?;
    let data = payload
        .get("data")
        .filter(|v| v.is_object())
        .ok_or_else(|| "红果扫码接口返回为空，请稍后重试".to_string())?;
    let token = pick_str(data, &["token"]);
    let raw_qr = pick_str(data, &["qrcode"]);
    if token.is_empty() || raw_qr.is_empty() {
        return Err("红果登录二维码格式异常".to_string());
    }
    let image = if raw_qr.starts_with("data:image/") {
        raw_qr
    } else {
        let b64 = raw_qr.split("base64,").last().unwrap_or(&raw_qr);
        format!("data:image/png;base64,{b64}")
    };
    let raw_exp = pick_u64(data, &["expire_time"]);
    let now_sec = now_ms() / 1000;
    let expires_in = if raw_exp > 1_000_000_000 {
        raw_exp.saturating_sub(now_sec).clamp(30, 600)
    } else if raw_exp > 0 {
        raw_exp.clamp(30, 600)
    } else {
        180
    };
    let login_id = Uuid::new_v4().to_string();
    let mut rt = runtime().lock().await;
    rt.qr = Some(QrSession {
        login_id: login_id.clone(),
        token,
        jar,
        expires_at_ms: now_ms() + expires_in * 1000,
    });
    Ok(QrStartResult {
        login_id,
        image,
        expires_in,
    })
}

pub async fn account_qr_poll(login_id: &str) -> Result<QrPollResult, String> {
    let (token, mut jar, expired) = {
        let rt = runtime().lock().await;
        let Some(ref qr) = rt.qr else {
            return Err("扫码会话已失效，请重新获取二维码".to_string());
        };
        if qr.login_id != login_id {
            return Err("扫码会话已过期，请刷新二维码".to_string());
        }
        (qr.token.clone(), qr.jar.clone(), now_ms() >= qr.expires_at_ms)
    };
    if expired {
        runtime().lock().await.qr = None;
        return Ok(QrPollResult {
            status: "expired".to_string(),
            signed_in: false,
            account: None,
            message: "二维码已过期，请点击刷新".to_string(),
        });
    }
    let payload = web_get_json(
        "/passport/web/check_qrconnect/",
        &[("next", &format!("{WEB_BASE}/")), ("token", &token)],
        &mut jar,
    )
    .await?;
    let data = payload
        .get("data")
        .filter(|v| v.is_object())
        .ok_or_else(|| "扫码状态响应异常".to_string())?;
    let st = pick_str(data, &["status"]);
    if st == "5" || st == "expired" {
        runtime().lock().await.qr = None;
        return Ok(QrPollResult {
            status: "expired".to_string(),
            signed_in: false,
            account: None,
            message: "二维码已过期，请点击刷新".to_string(),
        });
    }
    if st != "3" && st != "confirmed" {
        let mut rt = runtime().lock().await;
        if let Some(ref mut qr) = rt.qr {
            if qr.login_id == login_id {
                qr.jar = jar;
            }
        }
        return Ok(QrPollResult {
            status: "pending".to_string(),
            signed_in: false,
            account: None,
            message: if st == "2" || st == "scanned" {
                "已扫码，请在手机红果 App 上确认登录".to_string()
            } else {
                "请使用红果短剧 App 扫码登录".to_string()
            },
        });
    }
    let redirect = pick_str(data, &["redirect_url"]);
    if !redirect.is_empty() {
        let _ = follow_web_redirect(&redirect, &mut jar).await;
    }
    if !jar.has_session() {
        return Ok(QrPollResult {
            status: "pending".to_string(),
            signed_in: false,
            account: None,
            message: "等待确认登录会话...".to_string(),
        });
    }
    let profile_payload = web_get_json("/passport/account/info/v2/", &[], &mut jar).await?;
    let profile = parse_profile(&profile_payload)?;
    let creds = StoredCredentials {
        cookie: jar.header(),
        token: String::new(),
        auth_source: "web_qr".to_string(),
        profile: Some(profile.clone()),
    };
    save_creds(&creds)?;
    runtime().lock().await.qr = None;
    let refreshed = account_refresh_profile().await;
    Ok(QrPollResult {
        status: "signed-in".to_string(),
        signed_in: true,
        account: refreshed.account.or(Some(profile)),
        message: "登录成功".to_string(),
    })
}

async fn send_passport_post(
    session: &mut SmsSession,
    api_path: &str,
    form: &[(String, String)],
) -> Result<Value, String> {
    let identity = get_device_identity().await?;
    let csrf = session.jar.ensure_csrf();
    let cookie = session.jar.header();
    let env_pairs = vec![
        ("normal_session_id".to_string(), session.normal_session_id.clone()),
        ("cold_start_session_id".to_string(), session.cold_start_session_id.clone()),
    ];
    let signed = signed_passport_request(
        PASSPORT_HOSTS[0],
        api_path,
        Some(form),
        Some(&env_pairs),
        &identity,
        &csrf,
        &session.token,
        &cookie,
    )?;

    let mut req = account_client().post(&signed.url);
    for (k, v) in signed.headers {
        req = req.header(k, v);
    }
    if let Some(body) = signed.body {
        req = req.body(body);
    }
    let resp = req.send().await.map_err(|e| format!("红果账号请求失败: {e}"))?;
    session.jar.absorb_headers(resp.headers());
    if let Some(tok) = resp
        .headers()
        .get("x-tt-token")
        .and_then(|v| v.to_str().ok())
    {
        let t = tok.trim();
        if !t.is_empty() && t.len() <= 8192 {
            session.token = t.to_string();
        }
    }
    if !resp.status().is_success() {
        return Err(format!("红果账号服务响应异常（HTTP {}）", resp.status()));
    }
    let text = resp.text().await.map_err(|e| format!("读取响应失败: {e}"))?;
    serde_json::from_str(&preserve_large_ids(&text)).map_err(|_| "红果账号响应格式异常".to_string())
}

fn extract_business_code(root: &Value) -> Option<String> {
    let candidates = [
        root.pointer("/data/error_code"),
        root.get("error_code"),
        root.get("code"),
    ];
    let mut first = None;
    for c in candidates.into_iter().flatten() {
        let s = match c {
            Value::Number(n) => n.to_string(),
            Value::String(s) => s.trim().to_string(),
            _ => continue,
        };
        if s != "0" {
            return Some(s);
        }
        if first.is_none() {
            first = Some(s);
        }
    }
    first
}

fn check_passport_ok(root: &Value, stage: &str) -> Result<Value, (String, bool)> {
    let code = extract_business_code(root);
    let msg = root
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let has_err = msg == "error" || code.as_deref().map(|c| c != "0").unwrap_or(false);
    if has_err {
        let data = root.get("data");
        let captcha = data
            .map(|d| {
                d.get("verify_center_decision_conf").is_some()
                    || d.get("captcha").is_some()
                    || matches!(code.as_deref(), Some("1104" | "1105"))
            })
            .unwrap_or(false);
        let text = if captcha {
            "本次发码触发安全校验，可切换为「扫码登录」或在手机红果 App 获取验证码后填回登录".to_string()
        } else {
            match code.as_deref() {
                Some("7") => "红果暂时拒绝此次请求，请稍后再试".to_string(),
                Some("1009") => "账号会话已过期，请重新登录".to_string(),
                Some("1045") => "尚未确认上行短信，如已发送请稍等片刻再重试".to_string(),
                Some("2003") => "验证码无效或已过期，请核对后重试".to_string(),
                Some("2004") => "验证码已过期，请重新获取".to_string(),
                Some("2006") => "短信发送过于频繁，请稍后再试".to_string(),
                Some(c) => format!("{stage}失败（错误码 {c}），可尝试扫码登录"),
                None => format!("{stage}未完成，请稍后重试或改用扫码登录"),
            }
        };
        return Err((text, captcha));
    }
    let data = root
        .get("data")
        .filter(|v| v.is_object())
        .cloned()
        .ok_or_else(|| (format!("{stage}响应缺少数据"), false))?;
    Ok(data)
}

fn parse_upsms(root: &Value) -> Option<UpsmsState> {
    let data = root.get("data")?.as_object()?;
    let encrypt_uid = data.get("encrypt_uid")?.as_str()?.trim().to_string();
    let sms_code_key = data.get("sms_code_key")?.as_str()?.trim().to_string();
    if encrypt_uid.is_empty() || sms_code_key.is_empty() {
        return None;
    }
    let ways = data.get("verify_ways")?.as_array()?;
    for way in ways {
        let dest = match way.get("channel_mobile") {
            Some(Value::String(s)) => s.trim().to_string(),
            Some(Value::Array(arr)) => arr.first().and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
            _ => String::new(),
        };
        let content = way
            .get("sms_content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if !dest.is_empty() && !content.is_empty() {
            let log_id = match data.get("event_params") {
                Some(Value::Object(m)) => m.get("log_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                Some(Value::String(s)) => serde_json::from_str::<Value>(s)
                    .ok()
                    .and_then(|v| v.get("log_id").and_then(|x| x.as_str()).map(String::from))
                    .unwrap_or_default(),
                _ => String::new(),
            };
            return Some(UpsmsState {
                encrypt_uid,
                sms_code_key,
                log_id,
                destination: dest,
                content,
                expires_at_ms: now_ms() + 300_000,
            });
        }
    }
    None
}

pub async fn account_sms_send(region_code: &str, phone: &str) -> Result<SmsSendResult, String> {
    let formatted = normalize_mobile(region_code, phone)?;
    let now = now_ms();
    {
        let rt = runtime().lock().await;
        if now < rt.sms_next_send_ms {
            let wait = (rt.sms_next_send_ms - now).div_ceil(1000).max(1);
            return Ok(SmsSendResult {
                success: false,
                retry_after: wait,
                error: format!("请等待 {wait} 秒后再获取验证码"),
                captcha_required: false,
                suggest_app_code: false,
            });
        }
    }

    let mut session = SmsSession {
        jar: CookieJar::default(),
        token: String::new(),
        normal_session_id: Uuid::new_v4().to_string(),
        cold_start_session_id: Uuid::new_v4().to_string(),
        mobile_formatted: formatted.clone(),
        code: String::new(),
        challenge: None,
    };
    let form = vec![
        ("auto_read".to_string(), "0".to_string()),
        ("account_sdk_source".to_string(), "app".to_string()),
        ("passport_support_flow".to_string(), "captcha,verify".to_string()),
        ("unbind_exist".to_string(), "34".to_string()),
        ("mix_mode".to_string(), "1".to_string()),
        ("mobile".to_string(), xor_encode(&formatted)),
        ("type".to_string(), xor_encode("24")),
    ];
    let root = send_passport_post(&mut session, "/passport/mobile/send_code/v1/", &form).await?;
    match check_passport_ok(&root, "获取验证码") {
        Ok(data) => {
            let retry_after = pick_u64(&data, &["retry_time"]).clamp(30, 600);
            let retry_after = if retry_after == 0 { 60 } else { retry_after };
            let mut rt = runtime().lock().await;
            rt.sms_next_send_ms = now_ms() + retry_after * 1000;
            rt.sms = Some(session);
            Ok(SmsSendResult {
                success: true,
                retry_after,
                error: String::new(),
                captcha_required: false,
                suggest_app_code: false,
            })
        }
        Err((msg, captcha)) => {
            let mut rt = runtime().lock().await;
            rt.sms_next_send_ms = now_ms() + 5_000;
            Ok(SmsSendResult {
                success: false,
                retry_after: 5,
                error: msg,
                captcha_required: captcha,
                suggest_app_code: true,
            })
        }
    }
}

async fn finish_sms_login(
    session: &mut SmsSession,
    mobile: &str,
    code: &str,
    retry: bool,
) -> Result<SmsLoginResult, String> {
    let mut form = vec![
        ("account_sdk_source".to_string(), "app".to_string()),
        ("passport_support_flow".to_string(), "captcha,verify".to_string()),
        ("mix_mode".to_string(), "1".to_string()),
        ("mobile".to_string(), xor_encode(mobile)),
        ("code".to_string(), xor_encode(code)),
    ];
    if retry {
        let Some(ref ch) = session.challenge else {
            return Err("验证会话已失效，请重新登录".to_string());
        };
        form.push(("passport_mfa_retry_tag".to_string(), "1".to_string()));
        form.push(("sms_code_key".to_string(), xor_encode(&ch.sms_code_key)));
    }
    let root = send_passport_post(session, "/passport/mobile/sms_login/", &form).await?;
    if !retry {
        if let Some(ch) = parse_upsms(&root) {
            let challenge_ui = SmsMfaChallenge {
                destination: ch.destination.clone(),
                content: ch.content.clone(),
                expires_in: ch.expires_at_ms.saturating_sub(now_ms()) / 1000,
            };
            session.challenge = Some(ch);
            session.mobile_formatted = mobile.to_string();
            session.code = code.to_string();
            return Ok(SmsLoginResult {
                status: "mfa_required".to_string(),
                signed_in: false,
                account: None,
                verification: Some(challenge_ui),
                error: String::new(),
            });
        }
    }
    let data = match check_passport_ok(&root, if retry { "验证后登录" } else { "短信登录" }) {
        Ok(d) => d,
        Err((msg, _)) => {
            return Ok(SmsLoginResult {
                status: "pending".to_string(),
                signed_in: false,
                account: None,
                verification: None,
                error: msg,
            });
        }
    };
    let uid = pick_str(&data, &["user_id_str", "user_id"]);
    if !is_numeric_id(&uid) || (!session.jar.has_session() && session.token.is_empty()) {
        return Err("红果尚未返回完整登录会话，请重试".to_string());
    }
    let nick = pick_str(&data, &["screen_name", "name", "nickname", "username"]);
    let avatar_url = extract_avatar(&data);
    let profile = AccountProfile {
        id: uid,
        nickname: if nick.is_empty() { "红果用户".to_string() } else { clean_text(&nick) },
        avatar_url,
    };
    let cookie = session.jar.header();
    let creds = StoredCredentials {
        cookie: if cookie.is_empty() {
            format!("sessionid={}", session.token)
        } else {
            cookie
        },
        token: session.token.clone(),
        auth_source: "sms".to_string(),
        profile: Some(profile.clone()),
    };
    save_creds(&creds)?;
    let refreshed = account_refresh_profile().await;
    Ok(SmsLoginResult {
        status: "signed-in".to_string(),
        signed_in: true,
        account: refreshed.account.or(Some(profile)),
        verification: None,
        error: String::new(),
    })
}

pub async fn account_sms_login(region_code: &str, phone: &str, code: &str) -> Result<SmsLoginResult, String> {
    let formatted = normalize_mobile(region_code, phone)?;
    let clean_code = code.trim();
    if !(4..=8).contains(&clean_code.len()) || !clean_code.chars().all(|c| c.is_ascii_digit()) {
        return Err("请输入 4–8 位短信验证码".to_string());
    }
    let mut session = {
        let mut rt = runtime().lock().await;
        match rt.sms.take() {
            Some(s) if s.mobile_formatted == formatted => s,
            _ => SmsSession {
                jar: CookieJar::default(),
                token: String::new(),
                normal_session_id: Uuid::new_v4().to_string(),
                cold_start_session_id: Uuid::new_v4().to_string(),
                mobile_formatted: formatted.clone(),
                code: String::new(),
                challenge: None,
            },
        }
    };
    let res = finish_sms_login(&mut session, &formatted, clean_code, false).await?;
    if !res.signed_in {
        runtime().lock().await.sms = Some(session);
    }
    Ok(res)
}

pub async fn account_sms_verify_mfa() -> Result<SmsLoginResult, String> {
    let mut session = {
        let mut rt = runtime().lock().await;
        rt.sms
            .take()
            .ok_or_else(|| "没有待确认的上行短信验证，请重新登录".to_string())?
    };
    let (ch_encrypt_uid, ch_sms_code_key, ch_log_id, ch_destination, ch_content, ch_expires_at_ms) = {
        let Some(ch) = session.challenge.as_ref() else {
            return Err("没有待确认的上行短信验证".to_string());
        };
        (
            ch.encrypt_uid.clone(),
            ch.sms_code_key.clone(),
            ch.log_id.clone(),
            ch.destination.clone(),
            ch.content.clone(),
            ch.expires_at_ms,
        )
    };
    if now_ms() >= ch_expires_at_ms {
        return Ok(SmsLoginResult {
            status: "expired".to_string(),
            signed_in: false,
            account: None,
            verification: None,
            error: "验证已过期，请重新登录".to_string(),
        });
    }
    let biz_params = json!({
        "passport_mfa_retry_tag": "1",
        "sms_code_key": ch_sms_code_key,
    })
    .to_string();
    let form = vec![
        ("encrypt_uid".to_string(), ch_encrypt_uid),
        ("verify_ticket".to_string(), String::new()),
        ("biz_params".to_string(), biz_params),
        ("verify_scene".to_string(), "sms_login".to_string()),
        ("verify_reason".to_string(), "ato".to_string()),
        ("copywriting_key".to_string(), "sms_login".to_string()),
        ("ies_safety_diversion_tag".to_string(), "mfa".to_string()),
        ("new_verify_flow".to_string(), "1".to_string()),
        ("new_authn_sdk_version".to_string(), "1.1.31".to_string()),
        ("new_authn_sdk_log_id".to_string(), ch_log_id),
        ("new_authn_sdk_verify_reason".to_string(), "ato".to_string()),
        ("new_authn_sdk_verify_scene".to_string(), "sms_login".to_string()),
        ("request_tag_from".to_string(), "h5".to_string()),
    ];
    let root = send_passport_post(&mut session, "/passport/upsms/verify/", &form).await?;
    if extract_business_code(&root).as_deref() == Some("1045") {
        let ch_ui = SmsMfaChallenge {
            destination: ch_destination,
            content: ch_content,
            expires_in: ch_expires_at_ms.saturating_sub(now_ms()) / 1000,
        };
        runtime().lock().await.sms = Some(session);
        return Ok(SmsLoginResult {
            status: "pending".to_string(),
            signed_in: false,
            account: None,
            verification: Some(ch_ui),
            error: "尚未确认上行短信，发送后请稍等片刻再点击确认".to_string(),
        });
    }
    let data = match check_passport_ok(&root, "上行短信验证") {
        Ok(d) => d,
        Err((msg, _)) => {
            runtime().lock().await.sms = Some(session);
            return Ok(SmsLoginResult {
                status: "pending".to_string(),
                signed_in: false,
                account: None,
                verification: None,
                error: msg,
            });
        }
    };
    let ticket = pick_str(&data, &["ticket", "verify_ticket"]);
    if ticket.is_empty() {
        runtime().lock().await.sms = Some(session);
        return Ok(SmsLoginResult {
            status: "pending".to_string(),
            signed_in: false,
            account: None,
            verification: None,
            error: "尚未确认上行短信，请稍后重试".to_string(),
        });
    }
    let mobile = session.mobile_formatted.clone();
    let code = session.code.clone();
    let res = finish_sms_login(&mut session, &mobile, &code, true).await?;
    if !res.signed_in {
        runtime().lock().await.sms = Some(session);
    }
    Ok(res)
}

async fn account_request_json(
    creds: &StoredCredentials,
    api_path: &str,
    params: &[(&str, String)],
    payload: Option<&[u8]>,
) -> Result<Value, String> {
    let identity = get_device_identity().await?;
    let csrf = CookieJar::from_header(&creds.cookie)
        .values
        .get("passport_csrf_token")
        .cloned()
        .unwrap_or_default();

    let mut last_err = String::from("红果账号接口暂不可用");
    for host in ACCOUNT_READ_HOSTS {
        let signed = signed_account_request(host, api_path, params, &identity, payload, false, &[])?;
        let mut req = if payload.is_some() {
            account_client().post(&signed.url)
        } else {
            account_client().get(&signed.url)
        };
        for (k, v) in signed.headers {
            req = req.header(k, v);
        }
        req = req.header("Cookie", &creds.cookie);
        if !creds.token.is_empty() {
            req = req.header("x-tt-token", &creds.token);
        }
        if !csrf.is_empty() {
            req = req.header("x-tt-passport-csrf-token", &csrf);
        }
        if let Some(body) = signed.body {
            req = req.body(body);
        }
        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("账号请求失败: {e}");
                continue;
            }
        };
        let st = resp.status();
        if !st.is_success() {
            last_err = format!("账号接口返回 HTTP {st}");
            if matches!(st.as_u16(), 429 | 502 | 503 | 504) {
                continue;
            }
            return Err(last_err);
        }
        let text = resp.text().await.map_err(|e| e.to_string())?;
        let parsed: Value = serde_json::from_str(&preserve_large_ids(&text))
            .map_err(|_| "账号接口数据格式异常".to_string())?;
        return Ok(parsed);
    }
    Err(last_err)
}

fn normalize_ms(raw: u64) -> u64 {
    if raw > 0 && raw < 10_000_000_000 {
        raw * 1000
    } else {
        raw
    }
}

fn parse_shelf_favorites(payload: &Value) -> Vec<CloudFavoriteItem> {
    let Some(rows) = payload
        .pointer("/data/video_shelf_info")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows {
        let video = row.get("video_data").filter(|v| v.is_object()).unwrap_or(row);
        let sid = {
            let s = pick_str(video, &["series_id"]);
            if s.is_empty() {
                pick_str(row, &["series_id", "book_id"])
            } else {
                s
            }
        };
        let title = {
            let t = pick_str(row, &["series_title"]);
            if !t.is_empty() {
                t
            } else {
                let t2 = pick_str(video, &["title"]);
                if !t2.is_empty() { t2 } else { pick_str(row, &["book_name"]) }
            }
        };
        if !is_numeric_id(&sid) || title.is_empty() {
            continue;
        }
        let cover_raw = {
            let c = pick_str(row, &["series_cover_url"]);
            if !c.is_empty() {
                c
            } else {
                let c2 = pick_str(video, &["cover", "cover_url", "thumb_url"]);
                if !c2.is_empty() { c2 } else { pick_str(row, &["thumb_url"]) }
            }
        };
        let ep_cnt = pick_u64(video, &["episode_cnt", "episode_count"])
            .max(pick_u64(row, &["episode_cnt", "episode_count"])) as u32;
        let stamp = normalize_ms(pick_u64(row, &["collect_time", "modify_time"]));
        out.push(CloudFavoriteItem {
            series_id: sid,
            series_title: clean_text(&title),
            cover: clean_cover(&cover_raw),
            episode_count: ep_cnt,
            source: "hongguo".to_string(),
            collected_at: stamp,
        });
    }
    out
}

fn parse_folder_items(payload: &Value) -> Vec<CloudFavoriteItem> {
    let Some(rows) = payload.pointer("/data/items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows {
        let video = row.get("video_detail").filter(|v| v.is_object());
        let vd = video.and_then(|v| v.get("video_data")).filter(|v| v.is_object());
        let sid = vd
            .map(|v| pick_str(v, &["series_id_str", "series_id", "book_id_str", "book_id"]))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                video
                    .map(|v| pick_str(v, &["series_id_str", "series_id", "book_id_str", "book_id"]))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| pick_str(row, &["series_id_str", "series_id", "book_id_str", "book_id"]));
        if !is_numeric_id(&sid) {
            continue;
        }
        let title = pick_str(row, &["series_title", "book_name", "title"]);
        let title = if !title.is_empty() {
            title
        } else {
            video
                .map(|v| pick_str(v, &["series_title", "book_name", "title"]))
                .filter(|s| !s.is_empty())
                .or_else(|| vd.map(|v| pick_str(v, &["title", "book_name", "series_title"])))
                .unwrap_or_else(|| format!("剧集 {sid}"))
        };
        let cover_raw = pick_str(row, &["series_cover_url", "thumb_url", "cover_url", "cover"]);
        let cover_raw = if !cover_raw.is_empty() {
            cover_raw
        } else {
            video
                .map(|v| pick_str(v, &["series_cover_url", "thumb_url", "cover_url", "cover"]))
                .filter(|s| !s.is_empty())
                .or_else(|| vd.map(|v| pick_str(v, &["cover", "cover_url", "thumb_url"])))
                .unwrap_or_default()
        };
        let ep_cnt = pick_u64(row, &["episode_cnt", "episode_count"])
            .max(video.map(|v| pick_u64(v, &["episode_cnt", "episode_count"])).unwrap_or(0))
            .max(vd.map(|v| pick_u64(v, &["episode_cnt", "episode_count"])).unwrap_or(0)) as u32;
        out.push(CloudFavoriteItem {
            series_id: sid,
            series_title: clean_text(&title),
            cover: clean_cover(&cover_raw),
            episode_count: ep_cnt,
            source: "hongguo".to_string(),
            collected_at: 0,
        });
    }
    out
}

pub async fn account_pull_favorites() -> Result<Vec<CloudFavoriteItem>, String> {
    let creds = load_creds().ok_or_else(|| "请先登录红果账号".to_string())?;
    let uid = creds
        .profile
        .as_ref()
        .map(|p| p.id.clone())
        .unwrap_or_default();

    let mut merged: Vec<CloudFavoriteItem> = Vec::new();
    let mut seen = HashSet::new();
    let mut got_any = false;
    let mut last_err = String::new();

    // 1. 书架列表（优先 list/v1，失败回退 info/v1）
    let shelf_params = if is_numeric_id(&uid) {
        vec![("target_user_id", uid)]
    } else {
        Vec::new()
    };
    let shelf_res = account_request_json(&creds, "/reading/bookapi/bookshelf/video/list/v1/", &shelf_params, None).await;
    let shelf_payload = match shelf_res {
        Ok(v) => Ok(v),
        Err(e) => {
            last_err = e;
            account_request_json(&creds, "/reading/bookapi/bookshelf/video/info/v1/", &[], None).await
        }
    };
    if let Ok(payload) = shelf_payload {
        got_any = true;
        for item in parse_shelf_favorites(&payload) {
            if seen.insert(item.series_id.clone()) {
                merged.push(item);
            }
        }
    } else if let Err(e) = shelf_payload {
        last_err = e;
    }

    // 2. 官方收藏夹
    let list_body = json!({ "offset": 0, "count": 20, "preview_items_limit": 0, "has_detail": false })
        .to_string()
        .into_bytes();
    if let Ok(folders_payload) = account_request_json(
        &creds,
        "/reading/distribution/bookshelf_folder/list/v1/",
        &[],
        Some(&list_body),
    )
    .await
    {
        got_any = true;
        if let Some(folders) = folders_payload.pointer("/data/folders").and_then(|v| v.as_array()) {
            for f in folders.iter().take(12) {
                let fid = pick_str(f, &["folder_id_str", "folder_id"]);
                if !is_numeric_id(&fid) {
                    continue;
                }
                let detail_body = format!(
                    r#"{{"folder_id":{fid},"offset":0,"limit":20,"has_detail":true}}"#
                )
                .into_bytes();
                if let Ok(dp) = account_request_json(
                    &creds,
                    "/reading/distribution/bookshelf_folder/detail/v1/",
                    &[],
                    Some(&detail_body),
                )
                .await
                {
                    for item in parse_folder_items(&dp) {
                        if seen.insert(item.series_id.clone()) {
                            merged.push(item);
                        }
                    }
                }
            }
        }
    }

    if !got_any && !last_err.is_empty() {
        return Err(last_err);
    }
    merged.sort_by(|a, b| b.collected_at.cmp(&a.collected_at));
    Ok(merged)
}

fn is_soft_deleted(row: &Value) -> bool {
    for key in ["is_delete", "is_deleted", "deleted"] {
        if let Some(val) = row.get(key) {
            if val.as_bool() == Some(true) || val.as_i64() == Some(1) || val.as_u64() == Some(1) {
                return true;
            }
            if let Some(s) = val.as_str() {
                let lower = s.trim().to_ascii_lowercase();
                if lower == "1" || lower == "true" {
                    return true;
                }
            }
        }
    }
    false
}

fn parse_history_list(rows: &[Value]) -> Vec<CloudHistoryItem> {
    let mut out = Vec::new();
    for row in rows {
        if is_soft_deleted(row) {
            continue;
        }
        let sid = pick_str(row, &["book_id_str", "book_id", "series_id"]);
        let vid = pick_str(row, &["vid", "item_id"]);
        if !is_numeric_id(&sid) || !is_numeric_id(&vid) {
            continue;
        }
        let ep_idx = pick_u64(row, &["vid_index"]).max(1) as u32;
        let ep_cnt = pick_u64(row, &["episode_cnt", "episode_count"]) as u32;
        let pos_ms = pick_u64(row, &["current_play_position", "current_play_time"]);
        let updated = normalize_ms(pick_u64(row, &["read_timestamp_ms", "last_watch_time"]));
        let title = pick_str(row, &["series_title", "book_name"]);
        let cover_raw = pick_str(row, &["series_cover_url", "thumb_url", "cover"]);
        out.push(CloudHistoryItem {
            series_id: sid.clone(),
            series_title: if title.is_empty() {
                format!("剧集 {sid}")
            } else {
                clean_text(&title)
            },
            cover: clean_cover(&cover_raw),
            episode_count: ep_cnt,
            episode_index: ep_idx,
            vid,
            position: (pos_ms / 1000) as u32,
            updated_at: updated,
            source: "hongguo".to_string(),
        });
    }
    out
}

pub async fn account_pull_history() -> Result<Vec<CloudHistoryItem>, String> {
    let creds = load_creds().ok_or_else(|| "请先登录红果账号".to_string())?;
    let hist_params = vec![
        ("book_type", "2".to_string()),
        ("limit", "0".to_string()),
        ("offset", "0".to_string()),
        ("last_min_read_timestamp_ms", "0".to_string()),
        ("full_field", "true".to_string()),
        ("is_first_load", "true".to_string()),
        ("query_soft_deleted", "false".to_string()),
    ];
    let prog_params = vec![
        ("book_types", "2".to_string()),
        ("limit", "50".to_string()),
    ];

    let (hist_res, prog_res) = tokio::join!(
        account_request_json(&creds, "/reading/bookapi/read_history/list/v1/", &hist_params, None),
        account_request_json(&creds, "/reading/bookapi/read_progress/list/v1/", &prog_params, None),
    );

    let mut by_series: HashMap<String, CloudHistoryItem> = HashMap::new();
    let mut got_any = false;
    let mut hist_ok = false;

    if let Ok(hp) = &hist_res {
        if let Some(arr) = hp.pointer("/data/data_list").and_then(|v| v.as_array()) {
            got_any = true;
            hist_ok = true;
            for item in parse_history_list(arr) {
                by_series
                    .entry(item.series_id.clone())
                    .and_modify(|e| {
                        if item.updated_at >= e.updated_at {
                            *e = item.clone();
                        }
                    })
                    .or_insert(item);
            }
        }
    }

    if let Ok(pp) = &prog_res {
        if let Some(arr) = pp
            .pointer("/data/video_data")
            .or_else(|| pp.get("video_data"))
            .and_then(|v| v.as_array())
        {
            got_any = true;
            for item in parse_history_list(arr) {
                if let Some(e) = by_series.get_mut(&item.series_id) {
                    if item.updated_at >= e.updated_at {
                        let mut next = item.clone();
                        if next.series_title.starts_with("剧集 ") && !e.series_title.starts_with("剧集 ") {
                            next.series_title = e.series_title.clone();
                        }
                        if next.cover.is_empty() && !e.cover.is_empty() {
                            next.cover = e.cover.clone();
                        }
                        if next.episode_count == 0 {
                            next.episode_count = e.episode_count;
                        }
                        *e = next;
                    }
                } else if !hist_ok {
                    // 仅当观看历史接口不可用时才用 read_progress 回退补全；
                    // 否则官方 App 已删除的剧集可能仍残留在 read_progress 中，不能将其复活。
                    by_series.insert(item.series_id.clone(), item);
                }
            }
        }
    }

    if !got_any {
        if let Err(e) = hist_res {
            return Err(e);
        }
        if let Err(e) = prog_res {
            return Err(e);
        }
    }

    let mut list: Vec<CloudHistoryItem> = by_series.into_values().collect();
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    list.truncate(80);
    Ok(list)
}

const WRITE_HOST: &str = "api5-normal-sinfonlineb.fqnovel.com";
const MAX_DANMAKU_CHARS: usize = 100;
const MAX_COMMENT_CHARS: usize = 1000;

fn sanitize_danmaku_color(raw: Option<&str>) -> String {
    let c = raw.unwrap_or("").trim();
    if c.len() == 7
        && c.starts_with('#')
        && c.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
    {
        c.to_ascii_uppercase()
    } else {
        "#FFFFFF".to_string()
    }
}

fn extract_write_error(payload: &Value) -> Option<String> {
    let code = payload.get("code").and_then(|v| v.as_i64()).unwrap_or(0);
    let base_code = payload
        .pointer("/BaseResp/StatusCode")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    if code == 0 && base_code == 0 {
        return None;
    }
    let msg = [
        payload.get("message").and_then(|v| v.as_str()),
        payload.get("msg").and_then(|v| v.as_str()),
        payload.pointer("/BaseResp/StatusMessage").and_then(|v| v.as_str()),
        payload.pointer("/data/description").and_then(|v| v.as_str()),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|s| !s.is_empty());
    Some(match msg {
        Some(m) => m.to_string(),
        None => format!("红果接口拒绝请求（错误码 {}/{}）", code, base_code),
    })
}

/// 认证写请求（单 Host 不重试，防止网络抖动导致重复发送弹幕/评论）。
async fn account_write_json(
    creds: &StoredCredentials,
    api_path: &str,
    payload_val: &Value,
    extra_headers: &[(&str, &str)],
) -> Result<Value, String> {
    let identity = get_device_identity().await?;
    let csrf = CookieJar::from_header(&creds.cookie)
        .values
        .get("passport_csrf_token")
        .cloned()
        .unwrap_or_default();
    let raw_body = serde_json::to_vec(payload_val).map_err(|e| e.to_string())?;
    let mut merged_headers: Vec<(&str, &str)> = vec![
        ("x-ss-dp", "8662"),
        ("lc", "101"),
        ("x-tt-store-region", "cn"),
        ("x-tt-store-region-src", "did"),
    ];
    merged_headers.extend_from_slice(extra_headers);

    let signed = signed_account_request(
        WRITE_HOST,
        api_path,
        &[],
        &identity,
        Some(&raw_body),
        true,
        &merged_headers,
    )?;
    let mut req = account_client().post(&signed.url);
    for (k, v) in signed.headers {
        req = req.header(k, v);
    }
    req = req.header("Cookie", &creds.cookie);
    if !creds.token.is_empty() {
        req = req.header("x-tt-token", &creds.token);
    }
    if !csrf.is_empty() {
        req = req.header("x-tt-passport-csrf-token", &csrf);
    }
    if let Some(body) = signed.body {
        req = req.body(body);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("网络请求失败，请稍后重试: {e}"))?;
    let st = resp.status();
    if !st.is_success() {
        return Err(format!("红果接口返回 HTTP {st}"));
    }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if text.trim().is_empty() {
        return Err("红果接口返回空响应，请稍后查看是否已发出".to_string());
    }
    let parsed: Value = serde_json::from_str(&preserve_large_ids(&text))
        .map_err(|_| "红果接口返回格式异常".to_string())?;
    if let Some(err_msg) = extract_write_error(&parsed) {
        return Err(err_msg);
    }
    Ok(parsed)
}

fn pick_id_str(node: Option<&Value>, keys: &[&str]) -> String {
    let Some(obj) = node else {
        return String::new();
    };
    for k in keys {
        if let Some(v) = obj.get(*k) {
            let s = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            if !s.is_empty() && s != "0" {
                return s;
            }
        }
    }
    String::new()
}

fn parse_written_danmaku(
    obj: &Value,
    offset_ms: u64,
    text: &str,
    color: &str,
) -> Result<crate::community::DanmakuItem, String> {
    if let Some(err_msg) = extract_write_error(obj) {
        return Err(err_msg);
    }
    let data = obj.get("data");
    let posted = data
        .and_then(|d| d.get("comment_info"))
        .or_else(|| data.and_then(|d| d.get("comment")))
        .or(data);
    let id = {
        let a = pick_id_str(posted, &["comment_id"]);
        if !a.is_empty() {
            a
        } else {
            pick_id_str(data, &["comment_id"])
        }
    };
    if !is_numeric_id(&id) {
        return Err("红果没有确认这条弹幕，先别重发，稍后看看它有没有出现".to_string());
    }
    Ok(crate::community::DanmakuItem {
        id,
        text: text.to_string(),
        time: (offset_ms as f64) / 1000.0,
        color: color.to_string(),
    })
}

fn parse_written_comment(
    obj: &Value,
    text: &str,
    profile: Option<&AccountProfile>,
) -> Result<crate::community::CommentItem, String> {
    if let Some(err_msg) = extract_write_error(obj) {
        return Err(err_msg);
    }
    let data = obj.get("data");
    let mut id = String::new();
    let mut final_text = text.to_string();
    let mut author = profile
        .map(|p| p.nickname.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "红果用户".to_string());
    let mut avatar = profile
        .map(|p| p.avatar_url.trim().to_string())
        .unwrap_or_default();
    let mut created_at = now_ms();

    for node in [
        data,
        data.and_then(|d| d.get("comment")),
        data.and_then(|d| d.get("comment_info")),
        data.and_then(|d| d.get("reply")),
    ] {
        let cand_id = pick_id_str(node, &["comment_id", "reply_id"]);
        if !cand_id.is_empty() {
            id = cand_id;
        }
        let common = node
            .and_then(|n| n.get("common").or_else(|| n.get("Common")));
        if let Some(t) = common
            .and_then(|c| c.pointer("/content/text"))
            .and_then(|v| v.as_str())
            .map(clean_text)
            .filter(|s| !s.is_empty())
        {
            final_text = t;
        }
        if let Some(name) = common
            .and_then(|c| c.pointer("/user_info/base_info/user_name"))
            .and_then(|v| v.as_str())
            .map(clean_text)
            .filter(|s| !s.is_empty())
        {
            author = name;
        }
        if let Some(av) = common
            .and_then(|c| {
                c.pointer("/user_info/base_info/user_avatar")
                    .or_else(|| c.pointer("/user_info/base_info/expand_user_avatar"))
            })
            .and_then(|v| v.as_str())
            .map(clean_cover)
            .filter(|s| !s.is_empty())
        {
            avatar = av;
        }
        if let Some(ts) = common
            .and_then(|c| c.get("create_timestamp"))
            .and_then(|v| v.as_u64())
            .filter(|&n| n > 0)
        {
            created_at = normalize_ms(ts);
        }
    }
    if id.is_empty() {
        return Err("红果没有确认这条评论，先别重发，稍后看看它有没有出现".to_string());
    }
    Ok(crate::community::CommentItem {
        id,
        author,
        avatar,
        content: final_text,
        likes: 0,
        created_at,
        time_sec: 0.0,
    })
}

/// 发送本集弹幕（需登录红果账号）。
pub async fn account_send_danmaku(
    series_id: &str,
    vid: &str,
    offset_ms: u64,
    text: &str,
    color: Option<&str>,
) -> Result<crate::community::DanmakuItem, String> {
    let creds = load_creds().ok_or_else(|| "请先登录红果账号后再发送弹幕".to_string())?;
    let sid = series_id.trim();
    let eid = vid.trim();
    if !is_numeric_id(sid) || !is_numeric_id(eid) {
        return Err("剧集编号无效".to_string());
    }
    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let char_count = cleaned.chars().count();
    if char_count == 0 {
        return Err("弹幕内容不能为空".to_string());
    }
    if char_count > MAX_DANMAKU_CHARS {
        return Err(format!("弹幕最多 {MAX_DANMAKU_CHARS} 个字，当前 {char_count} 个"));
    }
    let final_color = sanitize_danmaku_color(color);
    let payload = json!({
        "aid": 8662,
        "comment_source": 601,
        "server_channel": 1000,
        "comment_type": 20,
        "commit_source": 1500,
        "data_type": 20,
        "group_type": 30,
        "group_id": eid,
        "text": cleaned,
        "rich_text": [],
        "business_param": {
            "book_id": sid,
            "offset_time": offset_ms,
            "offset": offset_ms,
            "color": final_color,
            "danmaku_type": 1,
            "ignore_urge_rule": false,
            "shark_param": {
                "enter_from": "MainFragmentActivity",
                "previous_page": "",
                "page_list": "MainFragmentActivity",
                "type": "short_play",
                "aid": "8662"
            }
        }
    });
    let resp = account_write_json(
        &creds,
        "/novel/commentapi/comment/add/v1/",
        &payload,
        &[
            ("Comment-Source", "601"),
            ("Server-Channel", "1000"),
            ("Sdk-Version", "2"),
        ],
    )
    .await?;
    parse_written_danmaku(&resp, offset_ms, &cleaned, &final_color)
}

/// 发表本集评论或回复某条评论（需登录红果账号）。
pub async fn account_post_comment(
    series_id: &str,
    vid: &str,
    text: &str,
    reply_to_comment_id: Option<&str>,
    reply_to_reply_id: Option<&str>,
) -> Result<crate::community::CommentItem, String> {
    let creds = load_creds().ok_or_else(|| "请先登录红果账号后再发表评论".to_string())?;
    let sid = series_id.trim();
    let eid = vid.trim();
    if !is_numeric_id(sid) || !is_numeric_id(eid) {
        return Err("剧集编号无效".to_string());
    }
    let cleaned = text.trim();
    let char_count = cleaned.chars().count();
    if char_count == 0 {
        return Err("评论内容不能为空".to_string());
    }
    if char_count > MAX_COMMENT_CHARS {
        return Err(format!("评论最多 {MAX_COMMENT_CHARS} 个字，当前 {char_count} 个"));
    }
    let reply_root = reply_to_comment_id.unwrap_or("").trim();
    let (api_path, payload) = if !reply_root.is_empty() {
        if reply_root.len() > 120 {
            return Err("评论回复参数无效".to_string());
        }
        let mut p = json!({
            "aid": 8662,
            "commit_source": 9,
            "group_id": eid,
            "group_type": 30,
            "data_type": 4,
            "text": cleaned,
            "rich_text": [],
            "reply_to_comment_id": reply_root,
            "business_param": {
                "book_id": sid
            }
        });
        let r2 = reply_to_reply_id.unwrap_or("").trim();
        if !r2.is_empty() && r2.len() <= 120 {
            if let Some(obj) = p.as_object_mut() {
                obj.insert("reply_to_replyid".to_string(), json!(r2));
                obj.insert("parent_reply_id".to_string(), json!(r2));
            }
        }
        ("/novel/commentapi/reply/add/v1/", p)
    } else {
        (
            "/novel/commentapi/comment/add/v1/",
            json!({
                "aid": 8662,
                "group_id": eid,
                "group_type": 30,
                "data_type": 4,
                "comment_type": 0,
                "commit_source": 3,
                "text": cleaned,
                "rich_text": [],
                "business_param": {
                    "book_id": sid
                }
            }),
        )
    };
    let resp = account_write_json(
        &creds,
        api_path,
        &payload,
        &[
            ("Comment-Source", "4"),
            ("Server-Channel", "18"),
            ("Sdk-Version", "2"),
        ],
    )
    .await?;
    parse_written_comment(&resp, cleaned, creds.profile.as_ref())
}

/// 点赞或取消点赞本集评论（需登录红果账号）。
pub async fn account_like_comment(comment_id: &str, like: bool) -> Result<(), String> {
    let creds = load_creds().ok_or_else(|| "请先登录红果账号后再点赞".to_string())?;
    let cid = comment_id.trim();
    if cid.is_empty() || cid.len() > 120 {
        return Err("评论编号无效".to_string());
    }
    let payload = json!({
        "action_type": if like { 8 } else { 9 },
        "object_type": 2,
        "object_id": cid,
        "comment_id": cid,
        "comment_type": 4
    });
    let _ = account_write_json(
        &creds,
        "/novel/commentapi/comment/do_action/v1/",
        &payload,
        &[
            ("Comment-Source", "4"),
            ("Server-Channel", "18"),
            ("Sdk-Version", "2"),
        ],
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_creds_atomic_save_and_backup_recovery() {
        let dir = std::env::temp_dir().join(format!("hg_acct_test_{}", Uuid::new_v4()));
        let main = dir.join("account-session.json");
        let bak = dir.join("account-session.json.bak");
        let tmp = dir.join("account-session.json.tmp");
        let creds = StoredCredentials {
            cookie: "sessionid=abc123".to_string(),
            token: "tok".to_string(),
            auth_source: "web_qr".to_string(),
            profile: Some(AccountProfile {
                id: "12345678".to_string(),
                nickname: "测试用户".to_string(),
                avatar_url: String::new(),
            }),
        };
        save_creds_to_paths(&creds, &main, &bak, &tmp).expect("save creds");
        assert!(main.exists());
        assert!(bak.exists());
        assert!(!tmp.exists());

        // 模拟主文件损坏（断电/截断），备份文件必须能完整恢复
        std::fs::write(&main, "{corrupted").unwrap();
        assert!(read_valid_creds_from(&main).is_none());
        let recovered = read_valid_creds_from(&bak).expect("recover from bak");
        assert_eq!(recovered.cookie, "sessionid=abc123");
        assert_eq!(recovered.profile.unwrap().nickname, "测试用户");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_parse_written_danmaku_and_comment() {
        let dm_ok = json!({
            "code": 0,
            "BaseResp": { "StatusCode": 0 },
            "data": { "comment_info": { "comment_id": "7712345678901234567" } }
        });
        let dm = parse_written_danmaku(&dm_ok, 12500, "前方高能", "#FDE047").expect("danmaku ok");
        assert_eq!(dm.id, "7712345678901234567");
        assert_eq!(dm.time, 12.5);
        assert_eq!(dm.color, "#FDE047");

        let dm_err = json!({ "code": 0, "data": {} });
        assert!(parse_written_danmaku(&dm_err, 0, "x", "#FFFFFF").is_err());

        let profile = AccountProfile {
            id: "123456".to_string(),
            nickname: "我".to_string(),
            avatar_url: String::new(),
        };
        let cm_ok = json!({
            "code": 0,
            "BaseResp": { "StatusCode": 0 },
            "data": {
                "reply": {
                    "reply_id": "7799999999999999999",
                    "Common": {
                        "content": { "text": "回复内容" },
                        "create_timestamp": 1798684000
                    }
                }
            }
        });
        let cm = parse_written_comment(&cm_ok, "回复内容", Some(&profile)).expect("comment ok");
        assert_eq!(cm.id, "7799999999999999999");
        assert_eq!(cm.author, "我");
        assert_eq!(cm.content, "回复内容");
    }
}
