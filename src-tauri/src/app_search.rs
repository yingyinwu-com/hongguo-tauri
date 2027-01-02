//! 红果短剧 App 端匿名设备注册与搜索签名（纯 Rust 实现，无隐藏浏览器窗口）。
//! 移植自原项目 src/native/playback-device.js、sm3.js、app-source.js、hongguo-app-search.js。

use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use flate2::{write::GzEncoder, Compression};
use md5::{Digest as Md5Digest, Md5};
use rand::RngCore;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha512;
use std::collections::HashSet;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;
use uuid::Uuid;

type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;

#[derive(Debug, Clone, Copy)]
pub(crate) struct DeviceProfile {
    pub(crate) device_model: &'static str,
    pub(crate) device_brand: &'static str,
    pub(crate) device_manufacturer: &'static str,
    pub(crate) os_version: &'static str,
    pub(crate) os_api: u32,
    pub(crate) density_dpi: u32,
    pub(crate) resolution: &'static str,
    pub(crate) resolution_star: &'static str,
    pub(crate) rom: &'static str,
    pub(crate) rom_version: &'static str,
    pub(crate) build_id: &'static str,
}

const DEVICE_PROFILES: [DeviceProfile; 26] = [
    DeviceProfile {
        device_model: "25053RT47C",
        device_brand: "Redmi",
        device_manufacturer: "Redmi",
        os_version: "16",
        os_api: 36,
        density_dpi: 520,
        resolution: "1280x2772",
        resolution_star: "1280*2772",
        rom: "eng.root.20231116.160340",
        rom_version: "W528JS release-keys",
        build_id: "BP2A.250605.031.A3",
    },
    DeviceProfile {
        device_model: "24117RK2CC",
        device_brand: "Xiaomi",
        device_manufacturer: "Xiaomi",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1440x3200",
        resolution_star: "1440*3200",
        rom: "V816.0.12.0.VOKCNXM",
        rom_version: "AQ3A.240829.003 release-keys",
        build_id: "AQ3A.240829.003",
    },
    DeviceProfile {
        device_model: "PKB110",
        device_brand: "OPPO",
        device_manufacturer: "OPPO",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1264x2780",
        resolution_star: "1264*2780",
        rom: "PKB110_15.0.0.401",
        rom_version: "AP3A.240617.008 release-keys",
        build_id: "AP3A.240617.008",
    },
    DeviceProfile {
        device_model: "V2405A",
        device_brand: "vivo",
        device_manufacturer: "vivo",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1260x2800",
        resolution_star: "1260*2800",
        rom: "PD2405_A_15.0.9.5",
        rom_version: "AP3A.240905.015 release-keys",
        build_id: "AP3A.240905.015",
    },
    DeviceProfile {
        device_model: "PTP-AN10",
        device_brand: "HONOR",
        device_manufacturer: "HONOR",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1280x2800",
        resolution_star: "1280*2800",
        rom: "MagicOS 9.0.0.145",
        rom_version: "HONORPTP-AN10 release-keys",
        build_id: "HONORPTP-AN10",
    },
    DeviceProfile {
        device_model: "PJZ110",
        device_brand: "OnePlus",
        device_manufacturer: "OnePlus",
        os_version: "15",
        os_api: 35,
        density_dpi: 560,
        resolution: "1440x3168",
        resolution_star: "1440*3168",
        rom: "PJZ110_15.0.0.305",
        rom_version: "AP3A.240617.008 release-keys",
        build_id: "AP3A.240617.008",
    },
    DeviceProfile {
        device_model: "2410DPN6CC",
        device_brand: "Xiaomi",
        device_manufacturer: "Xiaomi",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1200x2670",
        resolution_star: "1200*2670",
        rom: "OS2.0.10.0.VOCCNXM",
        rom_version: "AQ3A.240627.003 release-keys",
        build_id: "AQ3A.240627.003",
    },
    DeviceProfile {
        device_model: "2407FRK8EC",
        device_brand: "Redmi",
        device_manufacturer: "Redmi",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1220x2712",
        resolution_star: "1220*2712",
        rom: "OS2.0.5.0.VNNCCNXM",
        rom_version: "AQ3A.240627.003 release-keys",
        build_id: "AQ3A.240627.003",
    },
    DeviceProfile {
        device_model: "23113RKC6C",
        device_brand: "Redmi",
        device_manufacturer: "Redmi",
        os_version: "14",
        os_api: 34,
        density_dpi: 560,
        resolution: "1440x3200",
        resolution_star: "1440*3200",
        rom: "V816.0.18.0.UNKCNXM",
        rom_version: "UKQ1.230804.001 release-keys",
        build_id: "UKQ1.230804.001",
    },
    DeviceProfile {
        device_model: "23127PN0CC",
        device_brand: "Xiaomi",
        device_manufacturer: "Xiaomi",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1200x2670",
        resolution_star: "1200*2670",
        rom: "OS2.0.7.0.VNCCNXM",
        rom_version: "AQ3A.240627.003 release-keys",
        build_id: "AQ3A.240627.003",
    },
    DeviceProfile {
        device_model: "24090RA29C",
        device_brand: "Redmi",
        device_manufacturer: "Redmi",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1220x2712",
        resolution_star: "1220*2712",
        rom: "V816.0.9.0.UOPCNXM",
        rom_version: "UKQ1.231003.002 release-keys",
        build_id: "UKQ1.231003.002",
    },
    DeviceProfile {
        device_model: "PKC110",
        device_brand: "OPPO",
        device_manufacturer: "OPPO",
        os_version: "15",
        os_api: 35,
        density_dpi: 560,
        resolution: "1440x3168",
        resolution_star: "1440*3168",
        rom: "PKC110_15.0.0.405",
        rom_version: "AP3A.240617.008 release-keys",
        build_id: "AP3A.240617.008",
    },
    DeviceProfile {
        device_model: "PHZ110",
        device_brand: "OPPO",
        device_manufacturer: "OPPO",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1264x2780",
        resolution_star: "1264*2780",
        rom: "PHZ110_14.0.0.810",
        rom_version: "UKQ1.230924.001 release-keys",
        build_id: "UKQ1.230924.001",
    },
    DeviceProfile {
        device_model: "V2408A",
        device_brand: "vivo",
        device_manufacturer: "vivo",
        os_version: "15",
        os_api: 35,
        density_dpi: 560,
        resolution: "1440x3168",
        resolution_star: "1440*3168",
        rom: "PD2408_A_15.0.8.2",
        rom_version: "AP3A.240905.015 release-keys",
        build_id: "AP3A.240905.015",
    },
    DeviceProfile {
        device_model: "V2324A",
        device_brand: "vivo",
        device_manufacturer: "vivo",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1260x2800",
        resolution_star: "1260*2800",
        rom: "PD2324_A_14.0.18.5",
        rom_version: "UP1A.231005.007 release-keys",
        build_id: "UP1A.231005.007",
    },
    DeviceProfile {
        device_model: "V2425A",
        device_brand: "iQOO",
        device_manufacturer: "vivo",
        os_version: "15",
        os_api: 35,
        density_dpi: 560,
        resolution: "1440x3168",
        resolution_star: "1440*3168",
        rom: "PD2425_A_15.0.6.4",
        rom_version: "AP3A.240905.015 release-keys",
        build_id: "AP3A.240905.015",
    },
    DeviceProfile {
        device_model: "V2338A",
        device_brand: "iQOO",
        device_manufacturer: "vivo",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1260x2800",
        resolution_star: "1260*2800",
        rom: "PD2338_A_14.0.12.3",
        rom_version: "UP1A.231005.007 release-keys",
        build_id: "UP1A.231005.007",
    },
    DeviceProfile {
        device_model: "PKG110",
        device_brand: "OnePlus",
        device_manufacturer: "OnePlus",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1264x2780",
        resolution_star: "1264*2780",
        rom: "PKG110_15.0.0.302",
        rom_version: "AP3A.240617.008 release-keys",
        build_id: "AP3A.240617.008",
    },
    DeviceProfile {
        device_model: "PJD110",
        device_brand: "OnePlus",
        device_manufacturer: "OnePlus",
        os_version: "14",
        os_api: 34,
        density_dpi: 560,
        resolution: "1440x3168",
        resolution_star: "1440*3168",
        rom: "PJD110_14.0.0.850",
        rom_version: "UKQ1.230924.001 release-keys",
        build_id: "UKQ1.230924.001",
    },
    DeviceProfile {
        device_model: "RMX5010",
        device_brand: "realme",
        device_manufacturer: "realme",
        os_version: "15",
        os_api: 35,
        density_dpi: 480,
        resolution: "1264x2780",
        resolution_star: "1264*2780",
        rom: "RMX5010_15.0.0.310",
        rom_version: "AP3A.240617.008 release-keys",
        build_id: "AP3A.240617.008",
    },
    DeviceProfile {
        device_model: "RMX3800",
        device_brand: "realme",
        device_manufacturer: "realme",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1264x2780",
        resolution_star: "1264*2780",
        rom: "RMX3800_14.0.0.720",
        rom_version: "UKQ1.230924.001 release-keys",
        build_id: "UKQ1.230924.001",
    },
    DeviceProfile {
        device_model: "BVL-AN00",
        device_brand: "HONOR",
        device_manufacturer: "HONOR",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1264x2800",
        resolution_star: "1264*2800",
        rom: "MagicOS 8.0.0.172",
        rom_version: "HONORBVL-AN00 release-keys",
        build_id: "HONORBVL-AN00",
    },
    DeviceProfile {
        device_model: "SM-S9280",
        device_brand: "samsung",
        device_manufacturer: "samsung",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1440x3120",
        resolution_star: "1440*3120",
        rom: "S9280ZCU3AXH9",
        rom_version: "UP1A.231005.007.S9280ZCU3AXH9 release-keys",
        build_id: "UP1A.231005.007",
    },
    DeviceProfile {
        device_model: "M461Q",
        device_brand: "meizu",
        device_manufacturer: "meizu",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1368x3192",
        resolution_star: "1368*3192",
        rom: "Flyme 11.0.3.0A",
        rom_version: "UKQ1.230917.001 release-keys",
        build_id: "UKQ1.230917.001",
    },
    DeviceProfile {
        device_model: "NX721J",
        device_brand: "nubia",
        device_manufacturer: "nubia",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1116x2480",
        resolution_star: "1116*2480",
        rom: "MyOS14.0.11_NX721J",
        rom_version: "UKQ1.230917.001 release-keys",
        build_id: "UKQ1.230917.001",
    },
    DeviceProfile {
        device_model: "XT2401-2",
        device_brand: "motorola",
        device_manufacturer: "motorola",
        os_version: "14",
        os_api: 34,
        density_dpi: 480,
        resolution: "1220x2712",
        resolution_star: "1220*2712",
        rom: "U1UJ34.62-32-1",
        rom_version: "U1UJ34.62-32-1 release-keys",
        build_id: "U1UJ34.62-32-1",
    },
];

static PROFILE_CURSOR: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceFingerprintInfo {
    pub brand: String,
    pub model: String,
    pub os_version: String,
    pub device_id_masked: String,
    pub registered: bool,
    pub profile_index: usize,
    pub profile_total: usize,
}

pub(crate) fn current_profile() -> DeviceProfile {
    let idx = PROFILE_CURSOR.load(Ordering::Relaxed) % DEVICE_PROFILES.len();
    DEVICE_PROFILES[idx]
}

pub(crate) fn build_app_ua(profile: &DeviceProfile, version_code: &str, with_cronet: bool) -> String {
    if with_cronet {
        format!(
            "com.phoenix.read/{version_code} (Linux; U; Android {}; zh_CN; {}; Build/{}; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)",
            profile.os_version, profile.device_model, profile.build_id
        )
    } else {
        format!(
            "com.phoenix.read/{version_code} (Linux; U; Android {}; zh_CN; {}; Build/{})",
            profile.os_version, profile.device_model, profile.build_id
        )
    }
}

fn mask_device_id(raw: &str) -> String {
    let s = raw.trim();
    if s.len() <= 6 {
        return if s.is_empty() {
            "未注册".to_string()
        } else {
            s.to_string()
        };
    }
    format!("{}****{}", &s[..3], &s[s.len() - 3..])
}

pub fn get_device_fingerprint_info() -> DeviceFingerprintInfo {
    let cached = device_cache().read().ok().and_then(|g| g.clone());
    let profile = cached.as_ref().map(|c| c.profile).unwrap_or_else(current_profile);
    let idx = PROFILE_CURSOR.load(Ordering::Relaxed) % DEVICE_PROFILES.len();
    DeviceFingerprintInfo {
        brand: profile.device_brand.to_string(),
        model: profile.device_model.to_string(),
        os_version: format!("Android {}", profile.os_version),
        device_id_masked: cached
            .as_ref()
            .map(|c| mask_device_id(&c.device_id))
            .unwrap_or_else(|| "待注册".to_string()),
        registered: cached.is_some(),
        profile_index: idx + 1,
        profile_total: DEVICE_PROFILES.len(),
    }
}

const REGISTER_URL: &str = "https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1";
const SEARCH_API: &str = "https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/tab/v";
const KDF_SALT_HEX: &str = "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58";
const SIGN_KEY_HEX: &str = "8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5";
const AES_V3_KEY_HEX: &str = "f1593376766ea98d34f31b057a9d5be4";
const AES_V3_IV_HEX: &str = "1fe109a4125283f418de9e051a969e12";
const SBOX_B64: &str = "+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchCursor {
    pub search_id: String,
    pub passback: String,
    pub next_offset: Option<u32>,
}

#[derive(Debug, Clone)]
pub(crate) struct DeviceIdentity {
    pub(crate) device_id: String,
    pub(crate) iid: String,
    pub(crate) cdid: String,
    pub(crate) profile: DeviceProfile,
}

#[derive(Debug, Clone)]
struct ProcessState {
    nonce: String,
    started_ms: u64,
}

fn process_state() -> &'static ProcessState {
    static STATE: OnceLock<ProcessState> = OnceLock::new();
    STATE.get_or_init(|| {
        let mut raw = [0u8; 18];
        rand::thread_rng().fill_bytes(&mut raw);
        let nonce = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
        let started_ms = now_ms();
        ProcessState { nonce, started_ms }
    })
}

fn sbox() -> &'static Vec<u8> {
    static BOX: OnceLock<Vec<u8>> = OnceLock::new();
    BOX.get_or_init(|| BASE64.decode(SBOX_B64).expect("valid sbox base64"))
}

pub(crate) fn app_http_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if crate::ffmpeg::is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build direct app search http client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build app search http client")
        })
    }
}

fn device_cache() -> &'static RwLock<Option<DeviceIdentity>> {
    static CACHE: OnceLock<RwLock<Option<DeviceIdentity>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(None))
}

fn reg_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn md5_bytes(data: &[u8]) -> [u8; 16] {
    let mut h = Md5::new();
    h.update(data);
    let out = h.finalize();
    let mut arr = [0u8; 16];
    arr.copy_from_slice(&out);
    arr
}

fn sha512_bytes(data: &[u8]) -> [u8; 64] {
    let mut h = Sha512::new();
    h.update(data);
    let out = h.finalize();
    let mut arr = [0u8; 64];
    arr.copy_from_slice(&out);
    arr
}

/// SM3 (GB/T 32905) 纯 Rust 实现
pub(crate) fn sm3(source: &[u8]) -> [u8; 32] {
    let padded_len = (source.len() + 9).div_ceil(64) * 64;
    let mut data = vec![0u8; padded_len];
    data[..source.len()].copy_from_slice(source);
    data[source.len()] = 0x80;
    let bit_len = (source.len() as u64) * 8;
    data[padded_len - 8..].copy_from_slice(&bit_len.to_be_bytes());

    let mut state: [u32; 8] = [
        0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
        0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
    ];
    let mut w = [0u32; 68];

    for chunk in data.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..68 {
            let x = w[i - 16] ^ w[i - 9] ^ w[i - 3].rotate_left(15);
            w[i] = x ^ x.rotate_left(15) ^ x.rotate_left(23) ^ w[i - 13].rotate_left(7) ^ w[i - 6];
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let a12 = a.rotate_left(12);
            let t_const = if i < 16 { 0x79cc4519u32 } else { 0x7a879d8au32 };
            let s1 = a12
                .wrapping_add(e)
                .wrapping_add(t_const.rotate_left(i as u32))
                .rotate_left(7);
            let s2 = s1 ^ a12;
            let ff = if i < 16 { a ^ b ^ c } else { (a & b) | (a & c) | (b & c) };
            let gg = if i < 16 { e ^ f ^ g } else { (e & f) | ((!e) & g) };
            let t1 = ff.wrapping_add(d).wrapping_add(s2).wrapping_add(w[i] ^ w[i + 4]);
            let t2 = gg.wrapping_add(h).wrapping_add(s1).wrapping_add(w[i]);
            d = c;
            c = b.rotate_left(9);
            b = a;
            a = t1;
            h = g;
            g = f.rotate_left(19);
            f = e;
            e = t2 ^ t2.rotate_left(9) ^ t2.rotate_left(17);
        }
        let next = [a, b, c, d, e, f, g, h];
        for i in 0..8 {
            state[i] ^= next[i];
        }
    }

    let mut digest = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        digest[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

pub(crate) fn gzip_bytes(input: &[u8]) -> Result<Vec<u8>, String> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(input).map_err(|e| e.to_string())?;
    enc.finish().map_err(|e| e.to_string())
}

fn tt_encrypt(json_payload: &[u8]) -> Result<Vec<u8>, String> {
    let compressed = gzip_bytes(json_payload)?;
    let mut random = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut random);
    let salt = hex::decode(KDF_SALT_HEX).unwrap();
    let mut kdf_in = Vec::with_capacity(64 + salt.len());
    kdf_in.extend_from_slice(&sha512_bytes(&random));
    kdf_in.extend_from_slice(&salt);
    let derived = sha512_bytes(&kdf_in);

    let key = &derived[..16];
    let iv = &derived[16..32];
    let mut plaintext = Vec::with_capacity(64 + compressed.len());
    plaintext.extend_from_slice(&sha512_bytes(&compressed));
    plaintext.extend_from_slice(&compressed);

    let msg_len = plaintext.len();
    let pad_len = 16 - (msg_len % 16);
    plaintext.resize(msg_len + pad_len, 0u8);
    let cipher = Aes128CbcEnc::new_from_slices(key, iv).map_err(|e| e.to_string())?;
    let encrypted = cipher
        .encrypt_padded_mut::<Pkcs7>(&mut plaintext, msg_len)
        .map_err(|e| e.to_string())?;

    let mut out = Vec::with_capacity(6 + 32 + encrypted.len());
    out.extend_from_slice(&[0x74, 0x63, 0x05, 0x10, 0x00, 0x00]);
    out.extend_from_slice(&random);
    out.extend_from_slice(&encrypted);
    Ok(out)
}

fn extract_id(resp: &Value, key: &str) -> Option<String> {
    let v = resp
        .get(key)
        .or_else(|| resp.get(&format!("{key}_str")))
        .or_else(|| resp.pointer(&format!("/data/{key}")))?;
    let s = match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    if !s.is_empty() && s.len() <= 30 && s.chars().all(|c| c.is_ascii_digit()) && s.chars().any(|c| c != '0') {
        Some(s)
    } else {
        None
    }
}

pub(crate) fn clear_decrypted_cache_dir() {
    let dir = crate::ffmpeg::decrypted_cache_dir();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}

fn recovery_cooldown() -> &'static Mutex<Option<Instant>> {
    static STATE: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

/// 带 30 秒冷却窗口与失败自动回滚的匿名设备风控恢复。
/// 返回 `Ok(true)` 表示已切换并注册新设备；`Ok(false)` 表示冷却期内跳过或注册失败已回滚。
pub(crate) async fn recover_device_identity_with_cooldown() -> Result<bool, String> {
    let mut cd = recovery_cooldown().lock().await;
    if let Some(until) = *cd {
        if Instant::now() < until {
            return Ok(false);
        }
    }
    *cd = Some(Instant::now() + Duration::from_secs(30));

    let prev_cursor = PROFILE_CURSOR.load(Ordering::Relaxed);
    let prev_identity = device_cache().read().ok().and_then(|g| g.clone());

    let next_idx = prev_cursor.wrapping_add(1) % DEVICE_PROFILES.len();
    PROFILE_CURSOR.store(next_idx, Ordering::Relaxed);
    if let Ok(mut g) = device_cache().write() {
        *g = None;
    }

    match get_device_identity().await {
        Ok(_) => {
            clear_decrypted_cache_dir();
            Ok(true)
        }
        Err(err) => {
            // 注册失败：回滚保留原有设备身份与游标，避免破坏浏览和搜索
            PROFILE_CURSOR.store(prev_cursor, Ordering::Relaxed);
            if let Ok(mut g) = device_cache().write() {
                *g = prev_identity;
            }
            Err(err)
        }
    }
}

pub(crate) fn rotate_profile_and_clear_identity() -> DeviceProfile {
    let next_idx = PROFILE_CURSOR.fetch_add(1, Ordering::Relaxed).wrapping_add(1) % DEVICE_PROFILES.len();
    if let Ok(mut g) = device_cache().write() {
        *g = None;
    }
    clear_decrypted_cache_dir();
    DEVICE_PROFILES[next_idx]
}

pub async fn rotate_device_fingerprint() -> Result<DeviceFingerprintInfo, String> {
    let _ = rotate_profile_and_clear_identity();
    let _ = get_device_identity().await?;
    Ok(get_device_fingerprint_info())
}

pub(crate) async fn get_device_identity() -> Result<DeviceIdentity, String> {
    if let Some(id) = device_cache().read().ok().and_then(|g| g.clone()) {
        return Ok(id);
    }
    let _guard = reg_lock().lock().await;
    if let Some(id) = device_cache().read().ok().and_then(|g| g.clone()) {
        return Ok(id);
    }

    let profile = current_profile();
    let now = now_ms();
    let cdid = Uuid::new_v4().to_string();
    let mut openudid_bytes = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut openudid_bytes);
    let openudid = hex::encode(openudid_bytes);

    let header = json!({
        "display_name": "红果免费短剧",
        "update_version_code": 73932,
        "manifest_version_code": 73932,
        "app_version_minor": "7.3.9.32",
        "aid": 8662,
        "channel": "update_64",
        "package": "com.phoenix.read",
        "app_version": "7.3.9.32",
        "version_code": 73932,
        "sdk_version": "3.7.0-rc.34-fanqie-xiaoshuo",
        "sdk_target_version": 29,
        "git_hash": "3a88f4e",
        "os": "Android",
        "os_version": profile.os_version,
        "os_api": profile.os_api,
        "device_model": profile.device_model,
        "device_brand": profile.device_brand,
        "device_manufacturer": profile.device_manufacturer,
        "cpu_abi": "arm64-v8a",
        "release_build": "b5e187f",
        "density_dpi": profile.density_dpi,
        "display_density": "mdpi",
        "resolution": profile.resolution,
        "language": "zh",
        "timezone": 8,
        "access": "wifi",
        "not_request_sender": 0,
        "carrier": "CHINA MOBILE",
        "mcc_mnc": "46000",
        "rom": profile.rom,
        "rom_version": profile.rom_version,
        "cdid": cdid,
        "sig_hash": "56a962410c494bbaf0b58dba20cae56f",
        "openudid": openudid,
        "clientudid": Uuid::new_v4().to_string(),
        "ipv6_list": [],
        "region": "CN",
        "tz_name": "Asia/Shanghai",
        "tz_offset": 28800,
        "sim_region": "cn",
        "sim_serial_number": [],
        "oaid_may_support": false,
        "req_id": Uuid::new_v4().to_string(),
        "device_platform": "android",
        "custom": {
            "account_region_src": "fallback",
            "account_region": "cn",
            "host_bit": 64,
            "dragon_device_type": "phone"
        },
        "pre_installed_channel": "",
        "apk_first_install_time": now,
        "is_system_app": 0,
        "sdk_flavor": "china",
        "guest_mode": 0
    });

    let body_json = serde_json::to_vec(&json!({
        "magic_tag": "ss_app_log",
        "header": header,
        "_gen_time": now
    }))
    .map_err(|e| e.to_string())?;
    let data = tt_encrypt(&body_json)?;
    let stub = hex::encode_upper(md5_bytes(&data));
    let reg_ua = build_app_ua(&profile, "72232", false);

    let resp: Value = app_http_client()
        .post(REGISTER_URL)
        .header("User-Agent", reg_ua)
        .header("Accept", "application/json")
        .header("Content-Type", "application/octet-stream;tt-data=a")
        .header("log-encode-type", "gzip")
        .header("x-ss-dp", "8662")
        .header("x-ss-req-ticket", now.to_string())
        .header("x-vc-bdturing-sdk-version", "4.0.3.cn")
        .header("lc", "101")
        .header("sdk-version", "2")
        .header("passport-sdk-version", "5051452")
        .header("x-neptune", "-8|50:51:59:30:40:47:49:39")
        .header("x-ss-stub", stub)
        .body(data)
        .send()
        .await
        .map_err(|e| format!("匿名设备注册请求失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析设备注册响应失败: {e}"))?;

    let device_id = extract_id(&resp, "device_id")
        .ok_or_else(|| "匿名设备注册未返回有效 device_id".to_string())?;
    let iid = extract_id(&resp, "install_id")
        .ok_or_else(|| "匿名设备注册未返回有效 install_id".to_string())?;

    let id = DeviceIdentity { device_id, iid, cdid, profile };
    if let Ok(mut w) = device_cache().write() {
        *w = Some(id.clone());
    }
    Ok(id)
}

fn encode_py_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub(crate) fn python_url_encode(pairs: &[(&str, String)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", encode_py_component(k), encode_py_component(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn get_iv(mut value: u32, data: &[u8]) -> u32 {
    for (i, &b) in data.iter().enumerate() {
        let bv = b as u32;
        if (i & 1) == 0 {
            value = (value >> 4) ^ value ^ (value << 6) ^ bv;
        } else {
            value = !((value >> 7) ^ value ^ (bv | (value << 12)));
        }
    }
    value
}

pub(crate) fn branch_of_with_body(query: &str, body: Option<&[u8]>, khronos: u32) -> i32 {
    let q = sm3(query.as_bytes());
    let body_md5 = match body {
        Some(b) if !b.is_empty() => md5_bytes(b),
        _ => [0u8; 16],
    };
    let ts = khronos.to_le_bytes();
    let iv = get_iv(get_iv(get_iv(0x20230928, &q), &body_md5), &ts);
    let low = (iv & 15) as i32;
    low - (((low * 171) >> 9) * 3)
}

fn branch_of(query: &str, khronos: u32) -> i32 {
    branch_of_with_body(query, None, khronos)
}

fn sum_md5(data: &[u8]) -> u32 {
    let mut check: u32 = 0x20220420;
    for i in 0..12 {
        let temp = if (i & 1) == 0 {
            (check >> 3) ^ check
        } else {
            (check >> 5) ^ check
        };
        check = if (i & 1) == 0 {
            (data[i] as u32) ^ (check << 7)
        } else {
            (data[i] as u32) | (check << 11)
        };
        if (i & 1) != 0 {
            check = !check;
        }
        check ^= temp;
    }
    (check | 4) ^ 0x1000000
}

fn hash_f13_branch0(query_sm3: &[u8; 32], body_md5: &[u8; 16], ts_bytes: &[u8; 4], khronos: u32) -> [u8; 20] {
    let iv = get_iv(get_iv(get_iv(0x20230928, query_sm3), body_md5), ts_bytes);
    let low = iv & 15;
    let iv_v0 = ((low * 171) >> 9) as usize;
    let iv_v1_list: [u32; 6] = [0xc4a78580, 0xb3c0fd39, 0xc58c5686, 0xc9aa3ba7, 0xf5a7adf2, 0x963c2ed1];
    let iv_v1 = iv_v1_list[iv_v0];
    let count_v1 = iv_v1.wrapping_add(khronos).wrapping_add(1) & 255;
    let count_v2 = iv_v1.wrapping_add(khronos);
    const TT02: [u32; 64] = [
        0xebb64faf,0x7aadcc2,0xcf3187bf,0xe01138ff,0x6d0bfcff,0x5a30a3be,0xb41ad638,0x34180eb8,
        0xf233eb6f,0xb1a584cc,0xccc30dc7,0x47d1db51,0xd55653de,0x70a84fa1,0x57473c12,0xf76f0288,
        0x2c077f0a,0xda0dcad0,0xfbb86f6c,0xfdc4cf00,0x688a020d,0xe676c6a6,0x8cd6338b,0x1a3c8d0e,
        0xcce8b06b,0x6ad0ed0b,0xa0522717,0xdc71ac83,0x2285db71,0xd5b4dda6,0x736f8650,0x6560306c,
        0x617ce2a6,0xe423417e,0xa40e143,0x544e4032,0x88dffb2a,0x716c1ae0,0x4c467a88,0x5b23bb3,
        0xe1d0b866,0xbaa3dcb8,0xae3374d3,0xc3381a50,0x1702f75b,0xfe6da368,0xf0b4cf48,0x4e0ffbb8,
        0x72aad10d,0x26c53a3d,0xf2bce0f6,0xb4557581,0x4a257fdd,0x8c3182a2,0xab0b3b86,0x3d5dfb14,
        0x4f103634,0xd37b52d7,0x444eff16,0xeb0a33d1,0x6ca86f6e,0x284ba7,0x8387cfa,0x5fb37586,
    ];
    let tt: [u32; 64] = std::array::from_fn(|i| TT02[i].rotate_right(count_v1));
    let n0 = (count_v2.wrapping_add(2)) & 7;
    let seed = [0xfau16, 0x45, 0x61, 0xd7];
    let pad: [u8; 4] = std::array::from_fn(|i| (((seed[i] | (seed[i] << 8)) >> n0) & 255) as u8);

    let mut data = Vec::with_capacity(64);
    data.extend_from_slice(query_sm3);
    data.extend_from_slice(body_md5);
    data.extend_from_slice(ts_bytes);
    data.extend_from_slice(&pad);
    data.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0xa0]);

    let mut di = Vec::with_capacity(128);
    for chunk in data.chunks_exact(4) {
        di.push(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    let mut di0 = di[0];
    for i in 0..112 {
        let di1 = di[i + 1];
        let di14 = di[i + 14];
        let r1 = di1.rotate_left(14) ^ di1.rotate_left(25) ^ (di1 >> 3);
        let r2 = di14.rotate_left(13) ^ di14.rotate_left(15) ^ (di14 >> 10);
        di.push(di0.wrapping_add(di[i + 9]).wrapping_add(r1).wrapping_add(r2));
        di0 = di1;
    }

    let init_raw: [u32; 8] = [
        0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f,
        984304912, 3005047866, 2874125293, 2152413264,
    ];
    let init: [u32; 8] = std::array::from_fn(|i| init_raw[i].rotate_right(count_v2 & 31));
    let chosen_tbl: [[usize; 11]; 6] = [
        [101, 5, 7, 6, 3, 2, 1, 0, 5, 4, 3],
        [96, 0, 6, 7, 5, 3, 2, 1, 5, 4, 4],
        [96, 7, 6, 2, 1, 4, 0, 5, 4, 3, 5],
        [99, 3, 6, 2, 4, 5, 1, 0, 0, 7, 6],
        [96, 0, 5, 6, 7, 3, 1, 2, 5, 4, 4],
        [100, 2, 0, 3, 5, 4, 6, 7, 2, 1, 5],
    ];
    let c = chosen_tbl[iv_v0];
    let mut d = init;
    for i in 0..c[0] {
        let base = iv_v1.wrapping_add(i as u32) as usize;
        let n0v = di[base & 127];
        let n1 = ((d[c[3]] ^ d[c[4]]) & d[c[1]]) ^ d[c[3]];
        let n2 = d[c[1]].rotate_left(26) ^ d[c[1]].rotate_left(21) ^ d[c[1]].rotate_left(7);
        let n4 = n0v.wrapping_add(n1).wrapping_add(n2).wrapping_add(tt[base & 63]).wrapping_add(d[c[5]]);
        let n5 = d[c[2]].rotate_left(30) ^ d[c[2]].rotate_left(19) ^ d[c[2]].rotate_left(10);
        let n6 = (d[c[2]] & d[c[6]]) | ((d[c[2]] | d[c[6]]) & d[c[7]]);
        let n7 = n5.wrapping_add(n6);
        let old = d[c[9]];
        d.rotate_right(1);
        d[c[10]] = n7.wrapping_add(n4);
        d[c[8]] = old.wrapping_add(n4);
    }

    let mut ret = [0u8; 32];
    for i in 0..8 {
        ret[i * 4..i * 4 + 4].copy_from_slice(&d[i].wrapping_add(init[i]).to_be_bytes());
    }
    let mut out = [0u8; 20];
    for i in 0..16 {
        out[i] = ret[i] ^ ret[i + 16];
    }
    let sm = sum_md5(&out[..16]);
    out[16..20].copy_from_slice(&sm.to_le_bytes());
    out
}

fn reverse_bits(v: u8) -> u8 {
    v.reverse_bits()
}

pub(crate) fn x_gorgon_with_body(query: &str, body: Option<&[u8]>, khronos: u32, random: u16) -> String {
    let q_md5 = md5_bytes(query.as_bytes());
    let body_md5 = match body {
        Some(b) if !b.is_empty() => md5_bytes(b),
        _ => [0u8; 16],
    };
    let mut input = Vec::with_capacity(20);
    input.extend_from_slice(&q_md5[..4]);
    input.extend_from_slice(&body_md5[..4]);
    input.extend_from_slice(&[0u8; 4]);
    input.extend_from_slice(&67503104u32.to_le_bytes());
    input.extend_from_slice(&khronos.to_be_bytes());

    let key = [
        0x4au8,
        0x40,
        0x16,
        ((random >> 8) & 255) as u8,
        0x47,
        0x6c,
        0x01,
        (random & 255) as u8,
    ];
    let mut s: [u8; 256] = std::array::from_fn(|i| i as u8);
    let mut j: usize = 0;
    for i in 0..256 {
        j = (j + s[i] as usize + key[i % key.len()] as usize) & 255;
        s[i] = s[j];
    }
    let mut i: usize = 0;
    j = 0;
    let mut out = vec![0u8; input.len()];
    for (idx, &val) in input.iter().enumerate() {
        i = (i + 1) & 255;
        let x = s[i] as usize;
        j = (j + x) & 255;
        let y = s[j];
        s[i] = y;
        out[idx] = val ^ s[((y as usize) + (y as usize)) & 255];
    }
    let orig = out.clone();
    for idx in 0..orig.len() {
        let v = orig[idx].rotate_left(4);
        let next = if idx + 1 < orig.len() { orig[idx + 1] } else { orig[0] };
        out[idx] = !(reverse_bits(next ^ v) ^ 20);
    }

    let mut final_bytes = Vec::with_capacity(6 + out.len());
    final_bytes.extend_from_slice(&[0x84, 0x04, (random & 255) as u8, (random >> 8) as u8, 0x40, 0x01]);
    final_bytes.extend_from_slice(&out);
    hex::encode(final_bytes)
}

pub(crate) fn x_gorgon(query: &str, khronos: u32, random: u16) -> String {
    x_gorgon_with_body(query, None, khronos, random)
}

pub(crate) fn helios(khronos: u32) -> String {
    let random = rand::thread_rng().next_u32();
    let mut data = Vec::with_capacity(8);
    data.extend_from_slice(&random.to_le_bytes());
    data.extend_from_slice(b"8662");
    let ascii = hex::encode(md5_bytes(&data));
    let ab = ascii.as_bytes();
    let mut words: Vec<u64> = (0..4)
        .map(|i| u64::from_le_bytes(ab[i * 8..i * 8 + 8].try_into().unwrap()))
        .collect();
    let mut table = Vec::with_capacity(35);
    table.push(words[0]);
    let mut b0 = words[0];
    let mut b8 = words[1];
    words.drain(0..2);
    for i in 0..34u64 {
        let mut x8 = b8.rotate_right(8).wrapping_add(b0);
        x8 ^= i;
        words.push(x8);
        x8 ^= b0.rotate_right(61);
        table.push(x8);
        b0 = x8;
        b8 = words.remove(0);
    }

    let text = format!("{khronos}-1588093228-8662");
    let tb = text.as_bytes();
    let pad_byte = (16 - (tb.len() % 16)) as u8;
    let total_len = ((tb.len() + 1).div_ceil(16)) * 16;
    let mut pad = vec![pad_byte; total_len];
    pad[..tb.len()].copy_from_slice(tb);

    let mut out = Vec::with_capacity(4 + pad.len());
    out.extend_from_slice(&random.to_le_bytes());
    for chunk in pad.chunks_exact(16) {
        let mut a = u64::from_le_bytes(chunk[..8].try_into().unwrap());
        let mut b = u64::from_le_bytes(chunk[8..16].try_into().unwrap());
        for &t in &table[..34] {
            b = t ^ (a.wrapping_add(b.rotate_right(8)));
            a = b ^ a.rotate_right(61);
        }
        out.extend_from_slice(&a.to_le_bytes());
        out.extend_from_slice(&b.to_le_bytes());
    }
    BASE64.encode(out)
}

fn varint(mut n: u64, out: &mut Vec<u8>) {
    while n > 127 {
        out.push(((n & 127) | 128) as u8);
        n >>= 7;
    }
    out.push(n as u8);
}

fn zigzag(v: i64) -> u64 {
    if v < 0 {
        ((-v) as u64).wrapping_mul(2).wrapping_sub(1)
    } else {
        (v as u64).wrapping_mul(2)
    }
}

fn pf_bytes(out: &mut Vec<u8>, tag: u64, body: &[u8]) {
    if body.is_empty() {
        return;
    }
    varint((tag << 3) | 2, out);
    varint(body.len() as u64, out);
    out.extend_from_slice(body);
}

fn pf_str(out: &mut Vec<u8>, tag: u64, s: &str) {
    pf_bytes(out, tag, s.as_bytes());
}

fn pf_sint(out: &mut Vec<u8>, tag: u64, v: i64) {
    varint(tag << 3, out);
    varint(zigzag(v), out);
}

fn pf_float(out: &mut Vec<u8>, tag: u64, v: f32) {
    varint((tag << 3) | 5, out);
    out.extend_from_slice(&v.to_le_bytes());
}

fn device_proto(device_id: &str, profile: &DeviceProfile) -> Vec<u8> {
    let st = process_state();
    let started = st.started_ms as i64;
    let mut b = Vec::new();
    pf_sint(&mut b, 1, 1);
    pf_sint(&mut b, 2, 2);
    pf_str(&mut b, 3, "8662");
    pf_str(&mut b, 4, device_id);
    pf_str(&mut b, 5, &st.nonce);
    pf_str(&mut b, 6, "!noperm!");
    pf_sint(&mut b, 7, -888888);
    pf_sint(&mut b, 8, -888888);
    pf_sint(&mut b, 9, 3);
    pf_sint(&mut b, 10, -888888);
    pf_str(&mut b, 11, "!notset!");
    pf_str(&mut b, 12, "Asia/Shanghai,8");
    pf_str(&mut b, 13, "zh_CN");
    pf_sint(&mut b, 14, 4);
    for t in 16..=21 {
        pf_float(&mut b, t, 0.0);
    }
    pf_str(&mut b, 22, profile.os_version);
    pf_sint(&mut b, 23, 41);
    pf_sint(&mut b, 24, profile.os_api as i64);
    for t in 25..=28 {
        pf_sint(&mut b, t, started);
    }
    pf_sint(&mut b, 29, -1);
    pf_str(&mut b, 30, profile.device_model);
    pf_str(&mut b, 31, profile.device_brand);
    pf_str(&mut b, 32, profile.device_model);
    pf_str(&mut b, 33, profile.device_model);
    pf_str(&mut b, 34, profile.device_manufacturer);
    pf_str(&mut b, 35, profile.device_brand);
    pf_str(&mut b, 36, profile.device_brand);
    pf_sint(&mut b, 38, 31);
    b
}

struct AesV3 {
    box_slice: [u8; 256],
    con2: [usize; 4],
    order: [usize; 16],
    keys: [[u8; 4]; 12],
}

impl AesV3 {
    fn new(key: &[u8], khronos: u32) -> Self {
        let ws = (khronos & 3) as usize;
        let sb = sbox();
        let mut box_slice = [0u8; 256];
        box_slice.copy_from_slice(&sb[ws * 256..(ws + 1) * 256]);
        let con2_tbl = [[1, 0, 2, 3], [2, 0, 3, 1], [0, 1, 3, 2], [1, 0, 2, 3]];
        let order_tbl = [
            [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
            [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
            [0, 9, 14, 7, 4, 13, 2, 11, 8, 1, 6, 3, 12, 5, 10, 15],
            [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
        ];
        let init_tbl = [0xca025ddcu32, 0x823dc546, 0xc9420583, 0xc298225f];
        let init = init_tbl[ws];
        let init_bytes = init.to_le_bytes();
        let mut expanded = [0u8; 48];
        for i in 0..16 {
            expanded[i] = init_bytes[i % 4] ^ key[i % key.len()];
        }
        let mut rounds: u32 = 8;
        for i in 4..12 {
            let at = 4 * (i - 1);
            let mut a = expanded[at];
            let mut b = expanded[at + 1];
            let mut c = expanded[at + 2];
            let mut d = expanded[at + 3];
            if (i & 3) == 0 {
                let t = (((init >> (rounds & 24)) as u8) ^ box_slice[b as usize]) & 255;
                b = box_slice[c as usize];
                c = box_slice[d as usize];
                d = box_slice[a as usize];
                a = t;
            }
            rounds += 2;
            expanded[at + 4] = a ^ expanded[at - 12];
            expanded[at + 5] = b ^ expanded[at - 11];
            expanded[at + 6] = c ^ expanded[at - 10];
            expanded[at + 7] = d ^ expanded[at - 9];
        }
        let mut keys = [[0u8; 4]; 12];
        for i in 0..12 {
            keys[i].copy_from_slice(&expanded[i * 4..i * 4 + 4]);
        }
        Self {
            box_slice,
            con2: con2_tbl[ws],
            order: order_tbl[ws],
            keys,
        }
    }

    fn aes_mix(rows: &mut [[u8; 4]; 4]) {
        let xt = |x: u8| -> u8 { (x << 1) ^ if (x & 128) != 0 { 0x1b } else { 0 } };
        for i in 0..4 {
            let t = rows[0][i] ^ rows[1][i] ^ rows[2][i] ^ rows[3][i];
            let u = rows[0][i];
            rows[0][i] ^= t ^ xt(rows[0][i] ^ rows[1][i]);
            rows[1][i] ^= t ^ xt(rows[1][i] ^ rows[2][i]);
            rows[2][i] ^= t ^ xt(rows[2][i] ^ rows[3][i]);
            rows[3][i] ^= t ^ xt(rows[3][i] ^ u);
        }
    }

    fn block(&self, val: &[u8]) -> [u8; 16] {
        let mut rows = [[0u8; 4]; 4];
        for i in 0..4 {
            rows[i].copy_from_slice(&val[i * 4..i * 4 + 4]);
        }
        for i in 0..4 {
            for j in 0..4 {
                rows[i][j] ^= self.keys[i][self.con2[j]];
            }
        }
        for round in 1..3 {
            for i in 0..4 {
                for j in 0..4 {
                    rows[i][j] = self.box_slice[rows[i][j] as usize];
                }
            }
            let old = rows;
            for i in 0..4 {
                rows[i] = old[self.con2[i]];
            }
            let flat: [u8; 16] = std::array::from_fn(|k| rows[k / 4][k % 4]);
            for i in 0..16 {
                rows[i / 4][i % 4] = flat[self.order[i]];
            }
            if round == 1 {
                let old2 = rows;
                for i in 0..4 {
                    for j in 0..4 {
                        rows[i][j] = old2[i][self.con2[j]];
                    }
                }
                Self::aes_mix(&mut rows);
            }
            let off = round * 4;
            for i in 0..4 {
                for j in 0..4 {
                    rows[i][j] ^= self.keys[off + i][self.con2[j]];
                }
            }
        }
        for i in 0..4 {
            for j in 0..4 {
                rows[i][j] ^= self.keys[4 + i][j];
            }
        }
        std::array::from_fn(|k| rows[k / 4][k % 4])
    }

    fn encrypt(&self, source: &[u8], iv: &[u8]) -> Vec<u8> {
        let mut plaintext = [0u8; 32];
        for i in 0..31 {
            let at = i * 8;
            let n = ((source[at] >> 4) & 2)
                | (source[at + 1] & 64)
                | ((source[at + 2] >> 2) & 1)
                | ((source[at + 3] << 3) & 128)
                | ((source[at + 4] >> 1) & 4)
                | ((source[at + 5] << 3) & 16)
                | ((source[at + 6] << 5) & 32)
                | ((source[at + 7] >> 4) & 8);
            plaintext[i] = n;
        }
        plaintext[31] = 1;

        let mut key = [0u8; 32];
        let mut prev = [0u8; 16];
        prev.copy_from_slice(&iv[..16]);
        for i in (0..32).step_by(16) {
            let mut xored = [0u8; 16];
            for j in 0..16 {
                xored[j] = plaintext[i + j] ^ prev[j];
            }
            let val = self.block(&xored);
            key[i..i + 16].copy_from_slice(&val);
            prev = val;
        }

        let mut out = Vec::with_capacity(1 + source.len());
        out.push(key[31]);
        let mut body = source.to_vec();
        for i in 0..31 {
            let at = i * 8;
            let k = key[i];
            body[at] = (body[at] & 0xdf) | ((k << 4) & 32);
            body[at + 1] = (body[at + 1] & 0xbf) | (k & 64);
            body[at + 2] = (body[at + 2] & 0xfb) | ((k << 2) & 4);
            body[at + 3] = (body[at + 3] & 0xef) | ((k >> 3) & 16);
            body[at + 4] = (body[at + 4] & 0xf7) | ((k.wrapping_add(k)) & 8);
            body[at + 5] = (body[at + 5] & 0xfd) | ((k >> 3) & 2);
            body[at + 6] = (body[at + 6] & 0xfe) | ((k >> 5) & 1);
            body[at + 7] = (body[at + 7] & 0x7f) | ((k << 4) & 128);
        }
        out.extend_from_slice(&body);
        out
    }
}

fn xmxor(data: &[u8], key: &[u8]) -> Vec<u8> {
    let n = data.len();
    let mut enc = vec![0u8; n];
    for i in 0..n {
        let at = (i * 4) & 28;
        let d0 = key[at];
        let d1 = key[at + 1];
        let mut d2 = data[i].rotate_left(4).wrapping_add(d0);
        d2 = (!d2) ^ d1;
        d2 = d2.rotate_left(3);
        d2 = d2.wrapping_add(d1) ^ d0;
        enc[n - i - 1] = !d2;
    }
    let mut last = enc[n - 1] ^ enc[n - 2];
    let first = enc[0];
    enc[0] = (!last).wrapping_add(first);
    enc[1] = (enc[0] ^ enc[n - 1] ^ 254).wrapping_add(enc[1]);
    enc[2] = enc[2].wrapping_add(last.wrapping_sub(first) ^ enc[1].rotate_left(3) ^ 2);
    for i in 0..n - 4 {
        let temp = enc[i + 2].rotate_left(3) ^ enc[i + 1] ^ ((i + 3) as u8);
        enc[i + 3] = (!temp).wrapping_add(enc[i + 3]);
    }
    last = enc[n - 1] ^ enc[n - 2];
    enc[n - 1] = last;
    let mut sum: u8 = 0;
    for i in 0..n - 1 {
        sum = sum.wrapping_add(enc[i + 1]);
    }
    enc[0] = (enc[0] ^ enc[1]).wrapping_add(sum);
    enc
}

pub(crate) fn build_medusa_with_body(
    query: &str,
    body: Option<&[u8]>,
    khronos: u32,
    device_id: &str,
    version_name: &str,
    profile: &DeviceProfile,
) -> String {
    let body_md5 = match body {
        Some(b) if !b.is_empty() => md5_bytes(b),
        _ => [0u8; 16],
    };
    let query_sm3 = sm3(query.as_bytes());
    let ts = khronos.to_le_bytes();
    let qbt = hash_f13_branch0(&query_sm3, &body_md5, &ts, khronos);

    let mut nested = Vec::new();
    pf_sint(&mut nested, 1, 111);
    pf_sint(&mut nested, 2, 10);
    pf_sint(&mut nested, 3, 694367);
    pf_sint(&mut nested, 5, 586952199);

    let mut rng = rand::thread_rng();
    let msg_rand = rng.next_u32() as i64;
    let env_launch = 100 + (rng.next_u32() % 21) as i64;
    let env_pid = 10001 + (rng.next_u32() % 2000) as i64;

    let mut env13 = Vec::new();
    pf_sint(&mut env13, 1, khronos as i64);
    pf_sint(&mut env13, 2, -2);
    pf_sint(&mut env13, 4, 200);

    let dev_p = device_proto(device_id, profile);
    let mut env = Vec::new();
    pf_sint(&mut env, 1, env_launch);
    pf_sint(&mut env, 2, 146331399);
    pf_sint(&mut env, 3, 146331396);
    pf_sint(&mut env, 5, 7);
    pf_str(&mut env, 6, "v04.06.04.03-bugfix");
    pf_sint(&mut env, 7, env_pid);
    pf_bytes(&mut env, 12, &dev_p);
    pf_bytes(&mut env, 13, &env13);
    pf_str(&mut env, 14, version_name);

    let mut qh_in = Vec::with_capacity(query.len() + 20);
    qh_in.extend_from_slice(query.as_bytes());
    qh_in.extend_from_slice(&body_md5);
    qh_in.extend_from_slice(b"none");
    let query_hash = sm3(&qh_in);

    let header_tag = hex::decode("f7e85ffad7d7dc3bd62ac87057cf6118").unwrap();
    let flag10 = hex::decode("4001000000000000").unwrap();
    let mut msg = Vec::new();
    pf_bytes(&mut msg, 1, &header_tag);
    pf_sint(&mut msg, 2, 3);
    pf_sint(&mut msg, 3, msg_rand);
    pf_str(&mut msg, 4, "8662");
    pf_str(&mut msg, 5, device_id);
    pf_str(&mut msg, 6, "1588093228");
    pf_str(&mut msg, 7, version_name);
    pf_str(&mut msg, 8, "v04.06.04-ml-android");
    pf_sint(&mut msg, 9, 67503104);
    pf_bytes(&mut msg, 10, &flag10);
    pf_sint(&mut msg, 12, khronos as i64);
    pf_bytes(&mut msg, 13, &qbt);
    pf_bytes(&mut msg, 14, &query_sm3[..6]);
    pf_bytes(&mut msg, 15, &nested);
    pf_str(&mut msg, 16, &process_state().nonce);
    pf_sint(&mut msg, 17, khronos as i64);
    pf_bytes(&mut msg, 19, &query_hash);
    pf_str(&mut msg, 20, "none");
    pf_sint(&mut msg, 21, 312);
    pf_bytes(&mut msg, 23, &env);
    pf_str(
        &mut msg,
        24,
        r#"{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}"#,
    );

    let random = rng.next_u32();
    let sign_key = hex::decode(SIGN_KEY_HEX).unwrap();
    let mut kh_in = Vec::with_capacity(sign_key.len() * 2 + 4);
    kh_in.extend_from_slice(&sign_key);
    kh_in.extend_from_slice(&random.to_le_bytes());
    kh_in.extend_from_slice(&sign_key);
    let key_hash = sm3(&kh_in);

    let d1 = (random >> 16) & 255;
    let d2 = !(((d1 << 11) | (random >> 24)) ^ (d1 >> 5) ^ d1);
    let seed = d2.to_le_bytes();

    let mut transformed = Vec::with_capacity(8 + msg.len());
    transformed.extend_from_slice(&flag10);
    transformed.extend_from_slice(&xmxor(&msg, &key_hash));
    transformed.reverse();
    for i in 0..transformed.len() {
        transformed[i] ^= seed[(!i) & 3];
    }

    let check = (((query_sm3[0] & 63) as u32) << 14) | 0x18000001 | (((qbt[0] & 63) as u32) << 8);
    let xm_rand = rng.next_u32();
    let mut packed = Vec::with_capacity(11 + transformed.len());
    packed.push(0x35);
    packed.extend_from_slice(&xm_rand.to_le_bytes());
    packed.extend_from_slice(&check.to_le_bytes());
    packed.extend_from_slice(&transformed);
    packed.push((random >> 16) as u8);
    packed.push((random >> 24) as u8);

    let aes_key = hex::decode(AES_V3_KEY_HEX).unwrap();
    let aes_iv = hex::decode(AES_V3_IV_HEX).unwrap();
    let encrypted = AesV3::new(&aes_key, khronos).encrypt(&packed, &aes_iv);

    let version = hex::decode("03000000f7e85ffad7d7dc3bd62ac87057cf6118").unwrap();
    let mut out = Vec::with_capacity(24 + encrypted.len());
    for i in (0..20).step_by(4) {
        let w = u32::from_le_bytes(version[i..i + 4].try_into().unwrap()) ^ khronos;
        out.extend_from_slice(&w.to_le_bytes());
    }
    out.extend_from_slice(&[(random & 255) as u8, ((random >> 8) & 255) as u8, 0, 1]);
    out.extend_from_slice(&encrypted);
    BASE64.encode(out)
}

fn clean_title(raw: &str) -> String {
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

fn normalize_cover(raw: &str) -> String {
    crate::account::clean_cover(raw)
}

fn is_bare_season_label(title: &str) -> bool {
    static BARE_SEASON_RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = BARE_SEASON_RE.get_or_init(|| {
        regex::Regex::new(r"^(?:第\s*)?[一二三四五六七八九十百零两\d]+\s*[季部期篇]$").unwrap()
    });
    re.is_match(title.trim())
}

fn preserve_search_large_ids(raw: &str) -> String {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(
            r#"("(?:series_id|series_id_str|book_id|book_id_str|item_id|item_id_str|album_id|album_id_str|keyword|vid)"\s*:\s*)(-?\d{16,})(\s*[,}\]])"#,
        )
        .expect("valid search preserve_large_ids regex")
    });
    re.replace_all(raw, r#"$1"$2"$3"#).into_owned()
}

fn extract_drama_item_from_video(
    video: &Value,
    highlight_title: Option<&str>,
    cell_name_fallback: Option<&str>,
    seen: &mut HashSet<String>,
) -> Option<super::hongguo::DramaItem> {
    let ct = video.get("content_type").and_then(|v| v.as_i64()).unwrap_or(1004);
    let album = if ct == 1003 { video.get("album_info") } else { None };
    let detail = video.get("video_detail");
    if ct == 1003 {
        let ep = album
            .and_then(|a| a.get("episode_cnt"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        if ep == 0 {
            return None;
        }
    } else if !((ct == 1004 || ct == 1007)
        && (video.get("series_id").is_some()
            || detail.and_then(|d| d.get("series_id")).is_some()))
    {
        return None;
    }

    let sid_val = if ct == 1003 {
        album
            .and_then(|a| a.get("album_id_str").or_else(|| a.get("album_id")))
            .or_else(|| video.get("series_id"))
    } else {
        video
            .get("series_id_str")
            .or_else(|| video.get("series_id"))
            .or_else(|| detail.and_then(|d| d.get("series_id")))
    };
    let sid = match sid_val {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => return None,
    };
    if sid.is_empty() || sid == "0" || !seen.insert(sid.clone()) {
        return None;
    }
    let full_video_title = album
        .and_then(|a| a.get("title"))
        .or_else(|| video.get("title"))
        .or_else(|| detail.and_then(|d| d.get("series_title")))
        .and_then(|v| v.as_str())
        .map(clean_title)
        .unwrap_or_default();
    let cleaned_highlight = highlight_title.map(clean_title).unwrap_or_default();
    // 系列剧横滑卡（show_type=659 等）的 search_high_light.title.text 仅是「第1季」这类短角标，
    // 而 video.title / video_detail.series_title 才是完整剧名，避免短季标覆盖完整剧名。
    let title = if !cleaned_highlight.is_empty()
        && !(is_bare_season_label(&cleaned_highlight) && !full_video_title.is_empty())
    {
        cleaned_highlight
    } else if !full_video_title.is_empty() {
        full_video_title
    } else {
        cell_name_fallback.map(clean_title).unwrap_or_default()
    };
    if title.is_empty() {
        return None;
    }
    let cover_raw = album
        .and_then(|a| a.get("cover"))
        .or_else(|| video.get("cover"))
        .or_else(|| detail.and_then(|d| d.get("series_cover")))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let episode_count = album
        .and_then(|a| a.get("episode_cnt"))
        .or_else(|| video.get("episode_cnt"))
        .or_else(|| video.get("episode_count"))
        .or_else(|| detail.and_then(|d| d.get("episode_cnt")))
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let heat = album
        .and_then(|a| a.get("heat_text").or_else(|| a.get("hot_text")))
        .or_else(|| video.get("heat_text").or_else(|| video.get("hot_text")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    Some(super::hongguo::DramaItem {
        series_id: sid.clone(),
        series_title: title,
        cover: normalize_cover(cover_raw),
        episode_count,
        tags: Vec::new(),
        episode_label: if episode_count > 0 {
            format!("全{episode_count}集")
        } else if ct == 1007 {
            "即将上线".to_string()
        } else {
            String::new()
        },
        rank: None,
        heat,
        url: format!("https://hongguoduanju.com/detail?series_id={sid}"),
        source: Some("hongguo".to_string()),
    })
}

fn extract_search_results_from_cells(cells: &[Value]) -> Vec<super::hongguo::DramaItem> {
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for cell in cells {
        if let Some(videos) = cell.get("video_data").and_then(|v| v.as_array()) {
            let highlight = cell
                .pointer("/search_high_light/title/text")
                .and_then(|v| v.as_str());
            let cell_name = cell.get("cell_name").and_then(|v| v.as_str());
            for v in videos {
                if let Some(item) = extract_drama_item_from_video(v, highlight, cell_name, &mut seen)
                {
                    results.push(item);
                }
            }
        }

        // 解析折叠在 show_type == 612 的 lynx_data.cell_data[].video_data[] 中的全部系列剧
        if let Some(raw_lynx) = cell.get("lynx_data") {
            let parsed_owned = match raw_lynx {
                Value::String(s) => serde_json::from_str::<Value>(s).ok(),
                Value::Object(_) => None,
                _ => None,
            };
            let lynx_obj = match raw_lynx {
                Value::Object(_) => Some(raw_lynx),
                _ => parsed_owned.as_ref(),
            };
            if let Some(sub_cells) = lynx_obj.and_then(|o| o.get("cell_data")).and_then(|v| v.as_array()) {
                for sub_cell in sub_cells {
                    let sub_highlight = sub_cell
                        .pointer("/search_high_light/title/text")
                        .and_then(|v| v.as_str());
                    if let Some(sub_videos) = sub_cell.get("video_data").and_then(|v| v.as_array()) {
                        for v in sub_videos {
                            if let Some(item) =
                                extract_drama_item_from_video(v, sub_highlight, None, &mut seen)
                            {
                                results.push(item);
                            }
                        }
                    }
                }
            }
        }
    }
    results
}

/// 使用 V5 74532 协议签名读取请求（附带国内区海外直连请求头 `x-tt-store-region: cn` / `did`）。
pub(crate) fn signed_v5_read_request(
    host: &str,
    api_path: &str,
    extra_params: &[(&str, String)],
    identity: &DeviceIdentity,
) -> Result<SignedRequest, String> {
    let profile = identity.profile;
    let mut pairs: Vec<(&str, String)> = extra_params.to_vec();
    pairs.extend([
        ("ac", "wifi".into()),
        ("channel", "update_64".into()),
        ("aid", "8662".into()),
        ("app_name", "novelread".into()),
        ("version_code", "74532".into()),
        ("version_name", "7.4.5.32".into()),
        ("device_platform", "android".into()),
        ("os", "android".into()),
        ("ssmix", "a".into()),
        ("device_type", profile.device_model.into()),
        ("device_brand", profile.device_brand.into()),
        ("language", "zh".into()),
        ("os_api", profile.os_api.to_string()),
        ("os_version", profile.os_version.into()),
        ("manifest_version_code", "74532".into()),
        ("resolution", profile.resolution_star.into()),
        ("dpi", profile.density_dpi.to_string()),
        ("update_version_code", "74532".into()),
        ("host_abi", "arm64-v8a".into()),
        ("dragon_device_type", "phone".into()),
        ("pv_player", "74532".into()),
        ("compliance_status", "0".into()),
        ("need_personal_recommend", "1".into()),
        ("player_so_load", "1".into()),
        ("is_android_pad_screen", "0".into()),
        ("iid", identity.iid.clone()),
        ("device_id", identity.device_id.clone()),
        ("cdid", identity.cdid.clone()),
        ("ts", (now_ms() / 1000).to_string()),
    ]);
    let base_url = format!("https://{host}{api_path}");
    let signed = crate::playback_v5::sign_playback_v5(
        &base_url,
        &pairs,
        None,
        &profile,
        crate::playback_v5::DEFAULT_FIELD21,
    )?;
    let headers = vec![
        ("User-Agent".into(), build_app_ua(&profile, "74532", false)),
        (
            "Accept".into(),
            "application/json; charset=utf-8,application/x-protobuf".into(),
        ),
        ("x-xs-from-web".into(), "0".into()),
        ("sdk-version".into(), "2".into()),
        ("passport-sdk-version".into(), "6031190".into()),
        ("x-ss-dp".into(), "8662".into()),
        ("x-khronos".into(), signed.khronos),
        ("x-helios".into(), signed.helios),
        ("x-medusa".into(), signed.medusa),
        ("x-tt-store-region".into(), "cn".into()),
        ("x-tt-store-region-src".into(), "did".into()),
    ];
    Ok(SignedRequest {
        url: signed.url,
        headers,
        body: None,
    })
}

async fn send_signed_get_json(signed: &SignedRequest) -> Result<Value, String> {
    let mut req = app_http_client().get(&signed.url);
    for (k, v) in &signed.headers {
        req = req.header(k.as_str(), v.as_str());
    }
    let text = req
        .send()
        .await
        .map_err(|e| format!("App 请求失败: {e}"))?
        .text()
        .await
        .map_err(|e| format!("读取 App 响应失败: {e}"))?;
    serde_json::from_str::<Value>(&preserve_search_large_ids(&text))
        .map_err(|e| format!("解析 App JSON 失败: {e}"))
}

async fn search_app_single_page(
    kw: &str,
    pg: u32,
    cursor: Option<SearchCursor>,
    identity: &DeviceIdentity,
) -> Result<super::hongguo::SearchResponse, String> {
    let profile = identity.profile;
    let offset = cursor
        .as_ref()
        .and_then(|c| c.next_offset)
        .unwrap_or((pg - 1) * 20);

    let mut search_params: Vec<(&str, String)> = vec![
        ("query", kw.chars().take(80).collect()),
        ("count", "20".into()),
        ("tab_type", "11".into()),
        ("bookshelf_search_plan", "4".into()),
        ("use_correct", "true".into()),
        ("user_is_login", "0".into()),
    ];
    if let Some(c) = &cursor {
        if !c.search_id.is_empty() {
            search_params.push(("search_id", c.search_id.clone()));
        }
        if !c.passback.is_empty() {
            search_params.push(("passback", c.passback.clone()));
        }
    }
    search_params.push(("offset", offset.to_string()));

    // 1. 优先单次 V5 74532 主搜直连（附带国内区海外直连请求头），提速并提升预告季与多季召回率
    let mut payload_opt: Option<Value> = None;
    if let Ok(signed_v5) = signed_v5_read_request(
        "api5-normal-lq.fqnovel.com",
        "/reading/bookapi/search/tab/v",
        &search_params,
        identity,
    ) {
        if let Ok(v5_payload) = send_signed_get_json(&signed_v5).await {
            let code_ok = v5_payload.get("code").and_then(|v| v.as_i64()).unwrap_or(0) == 0;
            let has_tabs = v5_payload
                .get("search_tabs")
                .or_else(|| v5_payload.pointer("/data/search_tabs"))
                .and_then(|v| v.as_array())
                .is_some();
            if code_ok && has_tabs {
                payload_opt = Some(v5_payload);
            }
        }
    }

    // 2. V5 不可用时平滑回退旧版 72232 签名链路
    let payload: Value = if let Some(p) = payload_opt {
        p
    } else {
        let search_ua = build_app_ua(&profile, "72232", false);
        let now_ticket = now_ms();
        let khronos = (now_ticket / 1000) as u32;
        let mut base_pairs: Vec<(&str, String)> = vec![
            ("ac", "wifi".into()),
            ("channel", "update_64".into()),
            ("aid", "8662".into()),
            ("app_name", "novelread".into()),
            ("version_code", "72232".into()),
            ("version_name", "7.2.2.32".into()),
            ("device_platform", "android".into()),
            ("os", "android".into()),
            ("ssmix", "a".into()),
            ("device_type", profile.device_model.into()),
            ("device_brand", profile.device_brand.into()),
            ("language", "zh".into()),
            ("os_api", profile.os_api.to_string()),
            ("os_version", profile.os_version.into()),
            ("manifest_version_code", "72232".into()),
            ("resolution", profile.resolution_star.into()),
            ("dpi", profile.density_dpi.to_string()),
            ("update_version_code", "72232".into()),
            ("host_abi", "arm64-v8a".into()),
            ("dragon_device_type", "phone".into()),
            ("pv_player", "72232".into()),
            ("compliance_status", "0".into()),
            ("need_personal_recommend", "1".into()),
            ("player_so_load", "1".into()),
            ("is_android_pad_screen", "0".into()),
            ("iid", identity.iid.clone()),
            ("device_id", identity.device_id.clone()),
            ("cdid", identity.cdid.clone()),
        ];
        base_pairs.extend(search_params);

        let mut request_ticket = now_ticket;
        let mut query = String::new();
        let mut found = false;
        for n in 0..128u64 {
            request_ticket = now_ticket + n;
            let mut pairs = base_pairs.clone();
            pairs.push(("ts", khronos.to_string()));
            pairs.push(("_rticket", request_ticket.to_string()));
            query = python_url_encode(&pairs);
            if branch_of(&query, khronos) == 0 {
                found = true;
                break;
            }
        }
        if !found {
            return Err("无法生成 App 搜索签名".to_string());
        }

        let url = format!("{SEARCH_API}?{query}");
        let random16 = (rand::thread_rng().next_u32() & 0xffff) as u16;
        let raw_text = app_http_client()
            .get(&url)
            .header("User-Agent", search_ua)
            .header("Accept", "application/json; charset=utf-8,application/x-protobuf")
            .header("x-ss-req-ticket", request_ticket.to_string())
            .header("x-tt-request-tag", "t=0;n=0")
            .header("sdk-version", "2")
            .header("passport-sdk-version", "50561")
            .header("x-xs-from-web", "0")
            .header("x-khronos", khronos.to_string())
            .header("x-ladon", BASE64.encode(khronos.to_be_bytes()))
            .header("x-argus", BASE64.encode(khronos.to_le_bytes()))
            .header("x-gorgon", x_gorgon(&query, khronos, random16))
            .header("x-helios", helios(khronos))
            .header(
                "x-medusa",
                build_medusa_with_body(&query, None, khronos, &identity.device_id, "7.2.2.32", &profile),
            )
            .header("x-tt-store-region", "cn")
            .header("x-tt-store-region-src", "did")
            .header("x-tt-dt", "")
            .send()
            .await
            .map_err(|e| format!("App 搜索请求失败: {e}"))?
            .text()
            .await
            .map_err(|e| format!("读取 App 搜索响应失败: {e}"))?;
        serde_json::from_str::<Value>(&preserve_search_large_ids(&raw_text))
            .map_err(|e| format!("解析 App 搜索响应失败: {e}"))?
    };

    if payload.get("code").and_then(|v| v.as_i64()).unwrap_or(0) != 0 {
        return Err("App 搜索返回业务错误".to_string());
    }

    let tabs = payload
        .get("search_tabs")
        .or_else(|| payload.pointer("/data/search_tabs"))
        .and_then(|v| v.as_array())
        .ok_or_else(|| "App 搜索数据结构异常".to_string())?;
    let tab = tabs
        .iter()
        .find(|t| t.get("tab_type").and_then(|v| v.as_i64()) == Some(11))
        .ok_or_else(|| "App 搜索未返回短剧结果".to_string())?;

    let results = tab
        .get("data")
        .and_then(|v| v.as_array())
        .map(|cells| extract_search_results_from_cells(cells))
        .unwrap_or_default();

    let has_more = tab.get("has_more").and_then(|v| v.as_bool()).unwrap_or(false) && pg < 50;
    let next_cursor = SearchCursor {
        search_id: tab.get("search_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        passback: tab.get("passback").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        next_offset: tab.get("next_offset").and_then(|v| v.as_u64()).map(|n| n as u32),
    };

    Ok(super::hongguo::SearchResponse {
        success: true,
        keyword: kw.to_string(),
        results,
        page: pg,
        has_more,
        cursor: Some(next_cursor),
    })
}

pub async fn search_app(
    keyword: &str,
    page: u32,
    cursor: Option<SearchCursor>,
) -> Result<super::hongguo::SearchResponse, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Err("请输入搜索关键词".to_string());
    }
    let pg = page.clamp(1, 50);
    let is_first_page = pg == 1 && cursor.is_none();
    let identity = get_device_identity().await?;
    let mut resp = search_app_single_page(kw, pg, cursor, &identity).await?;

    // 综合页签第 1 页常因系列折叠/小说卡只吐出 4~5 条剧集，自动补拉第 2 页提升多季剧首屏召回率
    if is_first_page && resp.has_more && resp.results.len() < 12 {
        if let Ok(page2) = search_app_single_page(kw, 2, resp.cursor.clone(), &identity).await {
            let mut seen: HashSet<String> = resp.results.iter().map(|r| r.series_id.clone()).collect();
            for item in page2.results {
                if seen.insert(item.series_id.clone()) {
                    resp.results.push(item);
                }
            }
            resp.has_more = page2.has_more;
            resp.cursor = page2.cursor;
        }
    }

    Ok(resp)
}

fn parse_search_suggestions(payload: &Value) -> Vec<super::hongguo::SearchSuggestItem> {
    let data = payload
        .get("data")
        .filter(|v| v.is_object())
        .unwrap_or(payload);
    let rows = data
        .get("query_result_v2")
        .and_then(|v| v.as_array())
        .filter(|a| !a.is_empty())
        .or_else(|| data.get("sug_list").and_then(|v| v.as_array()))
        .or_else(|| data.get("suggest_list").and_then(|v| v.as_array()))
        .or_else(|| data.get("data_list").and_then(|v| v.as_array()))
        .or_else(|| data.get("items").and_then(|v| v.as_array()));

    let mut seen = HashSet::new();
    let mut items = Vec::new();
    if let Some(arr) = rows {
        for row in arr {
            if !row.is_object() {
                continue;
            }
            let book = row
                .get("book_info")
                .or_else(|| row.get("video_detail"))
                .or_else(|| row.get("series_info"))
                .unwrap_or(row);
            let sid_raw = book
                .get("series_id_str")
                .or_else(|| book.get("series_id"))
                .or_else(|| book.get("book_id_str"))
                .or_else(|| book.get("book_id"))
                .or_else(|| row.get("series_id"))
                .or_else(|| row.get("book_id"))
                .or_else(|| row.get("keyword"))
                .map(|v| match v {
                    Value::String(s) => s.trim().to_string(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                })
                .unwrap_or_default();
            let series_id = if sid_raw.len() >= 6
                && sid_raw.len() <= 30
                && sid_raw.chars().all(|c| c.is_ascii_digit())
            {
                sid_raw
            } else {
                String::new()
            };
            let text_raw = row
                .get("name")
                .or_else(|| row.get("content"))
                .or_else(|| row.get("word"))
                .or_else(|| row.get("query"))
                .or_else(|| book.get("series_title"))
                .or_else(|| book.get("book_name"))
                .or_else(|| book.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let text = clean_title(text_raw);
            if text.is_empty() {
                continue;
            }
            let key = format!("{series_id}:{text}");
            if !seen.insert(key) {
                continue;
            }
            let cover_raw = row
                .get("pic_url")
                .or_else(|| book.get("series_cover"))
                .or_else(|| book.get("thumb_url"))
                .or_else(|| book.get("cover"))
                .or_else(|| row.get("cover"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let subtitle_raw = row
                .get("sug_abstract")
                .or_else(|| row.get("sub_title"))
                .or_else(|| row.get("tag"))
                .or_else(|| book.get("category"))
                .or_else(|| book.get("tags_text"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let kind = if series_id.is_empty() { "keyword" } else { "series" };
            items.push(super::hongguo::SearchSuggestItem {
                text,
                series_id,
                cover: normalize_cover(cover_raw),
                subtitle: clean_title(subtitle_raw),
                kind: kind.to_string(),
            });
            if items.len() >= 10 {
                break;
            }
        }
    }
    if items.is_empty() {
        if let Some(arr) = data.get("query_result").and_then(|v| v.as_array()) {
            for raw in arr {
                let text = raw.as_str().map(clean_title).unwrap_or_default();
                if text.is_empty() || !seen.insert(format!(":{text}")) {
                    continue;
                }
                items.push(super::hongguo::SearchSuggestItem {
                    text,
                    series_id: String::new(),
                    cover: String::new(),
                    subtitle: String::new(),
                    kind: "keyword".to_string(),
                });
                if items.len() >= 10 {
                    break;
                }
            }
        }
    }
    items
}

/// 实时线上搜索联想（`/reading/bookapi/search/suggest/v`，支持短剧与未上线预告季联想）。
pub async fn fetch_search_suggest(
    keyword: &str,
) -> Result<super::hongguo::SearchSuggestResponse, String> {
    let q = keyword.trim();
    if q.is_empty() {
        return Ok(super::hongguo::SearchSuggestResponse {
            success: true,
            items: Vec::new(),
        });
    }
    let identity = get_device_identity().await?;
    let params: Vec<(&str, String)> = vec![
        ("query", q.chars().take(60).collect()),
        ("tab_type", "11".into()),
    ];

    if let Ok(signed) = signed_v5_read_request(
        "api5-normal-lq.fqnovel.com",
        "/reading/bookapi/search/suggest/v",
        &params,
        &identity,
    ) {
        if let Ok(payload) = send_signed_get_json(&signed).await {
            let items = parse_search_suggestions(&payload);
            if !items.is_empty() {
                return Ok(super::hongguo::SearchSuggestResponse {
                    success: true,
                    items,
                });
            }
        }
    }

    if let Ok(signed) = signed_account_request(
        "api5-normal-lq.fqnovel.com",
        "/reading/bookapi/search/suggest/v",
        &params,
        &identity,
        None,
        false,
        &[("x-tt-store-region", "cn"), ("x-tt-store-region-src", "did")],
    ) {
        if let Ok(payload) = send_signed_get_json(&signed).await {
            return Ok(super::hongguo::SearchSuggestResponse {
                success: true,
                items: parse_search_suggestions(&payload),
            });
        }
    }

    Ok(super::hongguo::SearchSuggestResponse {
        success: true,
        items: Vec::new(),
    })
}

pub(crate) struct SignedRequest {
    pub(crate) url: String,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) body: Option<Vec<u8>>,
}

pub(crate) fn signed_account_request(
    host: &str,
    api_path: &str,
    extra_params: &[(&str, String)],
    identity: &DeviceIdentity,
    payload: Option<&[u8]>,
    gzip: bool,
    extra_headers: &[(&str, &str)],
) -> Result<SignedRequest, String> {
    let write = payload.is_some();
    let version_code = if write { "73932" } else { "72232" };
    let version_name = if write { "7.3.9.32" } else { "7.2.2.32" };
    let profile = identity.profile;
    let body: Option<Vec<u8>> = match payload {
        Some(raw) if gzip => Some(gzip_bytes(raw)?),
        Some(raw) => Some(raw.to_vec()),
        None => None,
    };
    let khronos = (now_ms() / 1000) as u32;
    let ticket_base = now_ms();

    let mut base_pairs: Vec<(&str, String)> = extra_params.to_vec();
    base_pairs.extend([
        ("ac", "wifi".into()),
        ("channel", "update_64".into()),
        ("aid", "8662".into()),
        ("app_name", "novelread".into()),
        ("version_code", version_code.into()),
        ("version_name", version_name.into()),
        ("device_platform", "android".into()),
        ("os", "android".into()),
        ("ssmix", "a".into()),
        ("device_type", profile.device_model.into()),
        ("device_brand", profile.device_brand.into()),
        ("language", "zh".into()),
        ("os_api", profile.os_api.to_string()),
        ("os_version", profile.os_version.into()),
        ("manifest_version_code", version_code.into()),
        ("resolution", profile.resolution_star.into()),
        ("dpi", profile.density_dpi.to_string()),
        ("update_version_code", version_code.into()),
        ("host_abi", "arm64-v8a".into()),
        ("dragon_device_type", "phone".into()),
        ("pv_player", version_code.into()),
        ("compliance_status", "0".into()),
        ("need_personal_recommend", "1".into()),
        ("player_so_load", "1".into()),
        ("is_android_pad_screen", "0".into()),
        ("iid", identity.iid.clone()),
        ("device_id", identity.device_id.clone()),
        ("cdid", identity.cdid.clone()),
    ]);

    let mut request_ticket = ticket_base;
    let mut query = String::new();
    let mut found = false;
    for n in 0..128u64 {
        request_ticket = ticket_base + n;
        let mut pairs = base_pairs.clone();
        pairs.push(("ts", khronos.to_string()));
        pairs.push(("_rticket", request_ticket.to_string()));
        query = python_url_encode(&pairs);
        if branch_of_with_body(&query, body.as_deref(), khronos) == 0 {
            found = true;
            break;
        }
    }
    if !found {
        return Err("无法生成账号请求签名".to_string());
    }

    let url = format!("https://{host}{api_path}?{query}");
    let random16 = (rand::thread_rng().next_u32() & 0xffff) as u16;
    let mut headers = vec![
        ("User-Agent".into(), build_app_ua(&profile, version_code, false)),
        ("Accept".into(), "application/json; charset=utf-8,application/x-protobuf".into()),
        ("x-ss-req-ticket".into(), request_ticket.to_string()),
        ("x-tt-request-tag".into(), "t=0;n=0".into()),
        ("sdk-version".into(), "2".into()),
        ("passport-sdk-version".into(), "50561".into()),
        ("x-xs-from-web".into(), "0".into()),
        ("x-khronos".into(), khronos.to_string()),
        ("x-ladon".into(), BASE64.encode(khronos.to_be_bytes())),
        ("x-argus".into(), BASE64.encode(khronos.to_le_bytes())),
        ("x-gorgon".into(), x_gorgon_with_body(&query, body.as_deref(), khronos, random16)),
        ("x-helios".into(), helios(khronos)),
        (
            "x-medusa".into(),
            build_medusa_with_body(&query, body.as_deref(), khronos, &identity.device_id, version_name, &profile),
        ),
        ("x-tt-dt".into(), String::new()),
    ];
    if let Some(ref b) = body {
        headers.push(("Content-Type".into(), "application/json; charset=utf-8".into()));
        headers.push(("x-ss-stub".into(), hex::encode_upper(md5_bytes(b))));
        if gzip {
            headers.push(("Content-Encoding".into(), "gzip".into()));
        }
    }
    for (k, v) in extra_headers {
        if !v.is_empty() {
            headers.push(((*k).to_string(), (*v).to_string()));
        }
    }
    Ok(SignedRequest { url, headers, body })
}

fn sorted_encode_map(mut pairs: Vec<(String, String)>) -> String {
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    pairs
        .into_iter()
        .map(|(k, v)| format!("{}={}", encode_py_component(&k), encode_py_component(&v)))
        .collect::<Vec<_>>()
        .join("&")
}

pub(crate) fn signed_passport_request(
    host: &str,
    api_path: &str,
    form: Option<&[(String, String)]>,
    session_env: Option<&[(String, String)]>,
    identity: &DeviceIdentity,
    csrf_token: &str,
    token: &str,
    cookie: &str,
) -> Result<SignedRequest, String> {
    let is_post = api_path != "/passport/account/info/v2/";
    let include_app_in_form = matches!(
        api_path,
        "/passport/mobile/send_code/v1/" | "/passport/mobile/sms_login/"
    );
    let version_code = "73932";
    let version_name = "7.3.9.32";
    let profile = identity.profile;
    let now = now_ms();
    let khronos = (now / 1000) as u32;

    let app_device: Vec<(String, String)> = vec![
        ("ac".into(), "wifi".into()),
        ("channel".into(), "update_64".into()),
        ("aid".into(), "8662".into()),
        ("app_name".into(), "novelread".into()),
        ("version_code".into(), version_code.into()),
        ("version_name".into(), version_name.into()),
        ("device_platform".into(), "android".into()),
        ("os".into(), "android".into()),
        ("ssmix".into(), "a".into()),
        ("device_type".into(), profile.device_model.into()),
        ("device_brand".into(), profile.device_brand.into()),
        ("language".into(), "zh".into()),
        ("os_api".into(), profile.os_api.to_string()),
        ("os_version".into(), profile.os_version.into()),
        ("manifest_version_code".into(), version_code.into()),
        ("resolution".into(), profile.resolution_star.into()),
        ("dpi".into(), profile.density_dpi.to_string()),
        ("update_version_code".into(), version_code.into()),
        ("host_abi".into(), "arm64-v8a".into()),
        ("dragon_device_type".into(), "phone".into()),
        ("pv_player".into(), version_code.into()),
        ("compliance_status".into(), "0".into()),
        ("need_personal_recommend".into(), "1".into()),
        ("player_so_load".into(), "1".into()),
        ("is_android_pad_screen".into(), "0".into()),
        ("rom_version".into(), "W528JS release-keys".into()),
        ("iid".into(), identity.iid.clone()),
        ("device_id".into(), identity.device_id.clone()),
        ("cdid".into(), identity.cdid.clone()),
    ];

    let sdk_query: Vec<(String, String)> = vec![
        ("passport-sdk-version".into(), "5051452".into()),
        ("use_new_token_expire_rule".into(), "true".into()),
        ("cronet_version".into(), "8d40f833_2026-03-03".into()),
        ("ttnet_version".into(), "4.2.243.31-douyin".into()),
        ("use_store_region_cookie".into(), "1".into()),
    ];

    let mut request_ticket = now;
    let mut query = String::new();
    let mut body: Option<Vec<u8>> = None;
    let mut found = false;

    for n in 0..256u64 {
        request_ticket = now + n;
        let mut q_map = app_device.clone();
        q_map.push(("_rticket".into(), request_ticket.to_string()));
        q_map.push(("ts".into(), khronos.to_string()));
        q_map.extend(sdk_query.clone());
        query = sorted_encode_map(q_map);

        body = if is_post {
            let mut f_map: Vec<(String, String)> = Vec::new();
            if include_app_in_form {
                f_map.extend(app_device.clone());
                f_map.push(("_rticket".into(), request_ticket.to_string()));
                f_map.push(("ts".into(), khronos.to_string()));
                if let Some(env_pairs) = session_env {
                    f_map.extend(env_pairs.to_vec());
                }
            }
            if let Some(f_pairs) = form {
                f_map.extend(f_pairs.to_vec());
            }
            Some(sorted_encode_map(f_map).into_bytes())
        } else {
            None
        };

        if branch_of_with_body(&query, body.as_deref(), khronos) == 0 {
            found = true;
            break;
        }
    }
    if !found {
        return Err("无法生成账号登录签名".to_string());
    }

    let url = format!("https://{host}{api_path}?{query}");
    let random16 = (rand::thread_rng().next_u32() & 0xffff) as u16;
    let mut trace_a = [0u8; 16];
    let mut trace_b = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut trace_a);
    rand::thread_rng().fill_bytes(&mut trace_b);
    let trace_id = format!("00-{}-{}-01", hex::encode(trace_a), hex::encode(trace_b));

    let mut headers = vec![
        ("User-Agent".into(), build_app_ua(&profile, version_code, false)),
        ("Accept".into(), "application/json; charset=utf-8,application/x-protobuf".into()),
        ("x-ss-dp".into(), "8662".into()),
        ("x-ss-req-ticket".into(), request_ticket.to_string()),
        ("x-tt-request-tag".into(), "t=0;n=1".into()),
        ("x-tt-trace-id".into(), trace_id),
        ("passport-sdk-version".into(), "5051452".into()),
        ("sdk-version".into(), "2".into()),
        ("x-xs-from-web".into(), "0".into()),
        ("x-vc-bdturing-sdk-version".into(), "4.0.3.cn".into()),
        ("lc".into(), "101".into()),
        ("x-tt-store-region".into(), "cn".into()),
        ("x-tt-store-region-src".into(), "did".into()),
        ("x-khronos".into(), khronos.to_string()),
        ("x-ladon".into(), BASE64.encode(khronos.to_be_bytes())),
        ("x-argus".into(), BASE64.encode(khronos.to_le_bytes())),
        ("x-gorgon".into(), x_gorgon_with_body(&query, body.as_deref(), khronos, random16)),
        ("x-helios".into(), helios(khronos)),
        (
            "x-medusa".into(),
            build_medusa_with_body(&query, body.as_deref(), khronos, &identity.device_id, version_name, &profile),
        ),
        ("x-tt-dt".into(), String::new()),
    ];
    if let Some(ref b) = body {
        headers.push((
            "Content-Type".into(),
            "application/x-www-form-urlencoded; charset=UTF-8".into(),
        ));
        headers.push(("x-ss-stub".into(), hex::encode_upper(md5_bytes(b))));
    }
    if !csrf_token.is_empty() {
        headers.push(("x-tt-passport-csrf-token".into(), csrf_token.to_string()));
    }
    if !token.is_empty() {
        headers.push(("x-tt-token".into(), token.to_string()));
    }
    if !cookie.is_empty() {
        headers.push(("Cookie".into(), cookie.to_string()));
    }
    Ok(SignedRequest { url, headers, body })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_search_results_includes_lynx_seasons_and_dedupes() {
        let lynx_payload = json!({
            "cell_id": 1002,
            "show_type": 612,
            "cell_name": "系列剧",
            "cell_data": [
                {
                    "cell_id": 0,
                    "show_type": 531,
                    "video_data": [
                        {
                            "series_id": "7713254734773095448",
                            "title": "双界递援，与大夏共抗兽灾",
                            "content_type": 1004,
                            "episode_cnt": 101
                        },
                        {
                            "series_id": "7718351089203956760",
                            "title": "双界递援，与大夏共抗兽灾第二季",
                            "content_type": 1004,
                            "episode_cnt": 97
                        },
                        {
                            "series_id": "7722071472956509246",
                            "title": "双界递援，与大夏共抗兽灾第三季",
                            "content_type": 1004,
                            "episode_cnt": 131
                        }
                    ]
                }
            ]
        });
        let cells = vec![
            json!({
                "show_type": 369,
                "video_data": [
                    {
                        "series_id": "7713254734773095448",
                        "title": "双界递援，与大夏共抗兽灾",
                        "content_type": 1004,
                        "episode_cnt": 101
                    }
                ]
            }),
            json!({
                "show_type": 612,
                "cell_name": "系列剧",
                "lynx_data": lynx_payload.to_string()
            }),
        ];

        let results = extract_search_results_from_cells(&cells);
        assert_eq!(results.len(), 3);
        assert_eq!(results[0].series_title, "双界递援，与大夏共抗兽灾");
        assert_eq!(results[0].episode_count, 101);
        assert_eq!(results[1].series_title, "双界递援，与大夏共抗兽灾第二季");
        assert_eq!(results[1].episode_count, 97);
        assert_eq!(results[2].series_title, "双界递援，与大夏共抗兽灾第三季");
        assert_eq!(results[2].episode_count, 131);
    }

    #[test]
    fn test_bare_season_highlight_does_not_override_full_title() {
        let cells = vec![json!({
            "show_type": 659,
            "search_high_light": { "title": { "text": "第1季" } },
            "video_data": [
                {
                    "series_id": "7713254734773095448",
                    "title": "双界递援，与大夏共抗兽灾",
                    "content_type": 1004,
                    "episode_cnt": 101
                }
            ]
        })];
        let results = extract_search_results_from_cells(&cells);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].series_title, "双界递援，与大夏共抗兽灾");
    }

    #[test]
    fn test_parse_search_suggestions_v2_and_fallback() {
        let payload_v2 = json!({
            "code": 0,
            "data": {
                "query_result_v2": [
                    {
                        "name": "双界递援，与大夏共抗兽灾第二季",
                        "keyword": "7718351089203956760",
                        "sug_abstract": "97集 · 玄幻",
                        "pic_url": "https://example.com/a.webp"
                    },
                    {
                        "name": "双界递援"
                    }
                ]
            }
        });
        let items = parse_search_suggestions(&payload_v2);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].series_id, "7718351089203956760");
        assert_eq!(items[0].kind, "series");
        assert_eq!(items[1].kind, "keyword");

        let payload_plain = json!({
            "code": 0,
            "data": { "query_result": ["公路求生榜一", "公路求生榜一第五季"] }
        });
        let items2 = parse_search_suggestions(&payload_plain);
        assert_eq!(items2.len(), 2);
        assert_eq!(items2[1].text, "公路求生榜一第五季");
    }

    #[test]
    fn test_extract_search_results_reads_all_videos_in_same_cell() {
        let cells = vec![json!({
            "show_type": 369,
            "video_data": [
                {
                    "series_id": "7675661582424083480",
                    "title": "国师定大明",
                    "content_type": 1004,
                    "episode_cnt": 128
                },
                {
                    "series_id": "7681926723696331801",
                    "title": "国师定大明第二季",
                    "content_type": 1004,
                    "episode_cnt": 66
                }
            ]
        })];
        let results = extract_search_results_from_cells(&cells);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].series_title, "国师定大明");
        assert_eq!(results[1].series_title, "国师定大明第二季");
    }

    #[tokio::test]
    #[ignore]
    async fn verify_guoshidingdaming_live() {
        let sr = search_app("国师定大明", 1, None).await.expect("search_app failed");
        println!("search_app page1 merged: {} items, has_more={}", sr.results.len(), sr.has_more);
        let matched: Vec<_> = sr.results.iter().filter(|r| r.series_title.contains("国师定大明")).collect();
        println!("search_app matched 国师定大明: {} items", matched.len());
        for r in &matched {
            println!("  sr: sid={} title={:?} ep={}", r.series_id, r.series_title, r.episode_count);
        }

        let seasons = crate::app_playback::fetch_series_seasons("7722839471921581080", "国师定大明第十二季")
            .await
            .expect("fetch_series_seasons failed");
        println!("fetch_series_seasons returned {} seasons:", seasons.len());
        for s in &seasons {
            println!("  s{}: label={:?} sid={} title={:?} ep={} current={}", s.season_index, s.label, s.series_id, s.series_title, s.episode_count, s.current);
        }
        assert!(seasons.len() >= 12, "expected >= 12 seasons, got {}", seasons.len());
    }
}
