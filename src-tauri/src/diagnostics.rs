//! 播放与网络综合诊断模块。

use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

fn diag_client() -> &'static Client {
    crate::app_search::app_http_client()
}

fn direct_loopback_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .expect("failed to build loopback client")
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticItem {
    pub id: String,
    pub label: String,
    pub status: String, // ok | warn | error
    pub detail: String,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticsReport {
    pub checked_at: u64,
    pub overall: String, // ok | warn | error
    pub summary: String,
    pub advice: Vec<String>,
    pub fingerprint: crate::app_search::DeviceFingerprintInfo,
    pub proxy_detected: bool,
    pub proxy_summary: String,
    pub cache_files: usize,
    pub cache_bytes: u64,
    pub items: Vec<DiagnosticItem>,
}

async fn probe_url(id: &str, label: &str, url: &str, use_no_proxy: bool) -> DiagnosticItem {
    let start = Instant::now();
    let client = if use_no_proxy {
        direct_loopback_client()
    } else {
        diag_client()
    };
    let resp = client
        .get(url)
        .timeout(Duration::from_secs(if use_no_proxy { 3 } else { 6 }))
        .send()
        .await;
    let latency_ms = start.elapsed().as_millis() as u64;
    match resp {
        Ok(r) => {
            let code = r.status().as_u16();
            let is_api_root_404 = code == 404 && matches!(id, "hg_app" | "xifan");
            if code < 400 || code == 405 || is_api_root_404 {
                DiagnosticItem {
                    id: id.to_string(),
                    label: label.to_string(),
                    status: "ok".to_string(),
                    detail: if is_api_root_404 {
                        "连接正常（接口可达）".to_string()
                    } else {
                        format!("连接正常（{code}）")
                    },
                    latency_ms,
                }
            } else {
                DiagnosticItem {
                    id: id.to_string(),
                    label: label.to_string(),
                    status: if code == 403 || code == 429 { "warn" } else { "error" }.to_string(),
                    detail: if code == 403 || code == 429 {
                        format!("触发访问受限（{code}），建议切换设备指纹或稍后重试")
                    } else {
                        format!("响应异常（{code}）")
                    },
                    latency_ms,
                }
            }
        }
        Err(e) => DiagnosticItem {
            id: id.to_string(),
            label: label.to_string(),
            status: "error".to_string(),
            detail: format!("无法连接：{e}"),
            latency_ms,
        },
    }
}

pub async fn run_playback_diagnostics() -> DiagnosticsReport {
    let fp = crate::app_search::get_device_fingerprint_info();
    let port = crate::ffmpeg::ensure_local_stream_server();
    let cache = crate::ffmpeg::get_transcode_cache_stats();
    let ffmpeg = crate::ffmpeg::get_ffmpeg_status().await;

    let proxy_vars: Vec<&str> = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]
        .into_iter()
        .filter(|k| std::env::var(k).map(|v| !v.trim().is_empty()).unwrap_or(false))
        .collect();
    let proxy_detected = !proxy_vars.is_empty();
    let no_proxy_ok = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .map(|v| v.contains("127.0.0.1") || v.contains("localhost"))
        .unwrap_or(false);
    let proxy_summary = if proxy_detected {
        if no_proxy_ok {
            "检测到系统代理，已包含本机直连规则".to_string()
        } else {
            "检测到系统代理，若本地播放失败建议为本机回环地址设置直连".to_string()
        }
    } else {
        "未检测到环境变量代理（直连网络）".to_string()
    };

    let loopback_url = format!("http://127.0.0.1:{port}/health");
    let (local_res, hg_web, hg_app, xifan, hema, updater_node) = tokio::join!(
        probe_url("loopback", "本地流媒体服务", &loopback_url, true),
        probe_url("hg_web", "红果官网片源", "https://hongguoduanju.com/", false),
        probe_url("hg_app", "红果全集服务", "https://api5-normal-sinfonlineb.fqnovel.com/", false),
        probe_url("xifan", "西饭短剧片源", "https://xifan-api-cn.youlishipin.com/", false),
        probe_url("hema", "河马短剧片源", "https://www.kuaikaw.cn/", false),
        probe_url(
            "updater",
            "首选热更新加速节点",
            "https://gcore.jsdelivr.net/gh/yingyinwu-com/hongguo-tauri@main/latest.json",
            false
        ),
    );

    let ffmpeg_item = DiagnosticItem {
        id: "ffmpeg".to_string(),
        label: "视频转码组件".to_string(),
        status: if ffmpeg.available { "ok" } else { "warn" }.to_string(),
        detail: if ffmpeg.available {
            format!("已就绪（{}）", ffmpeg.version)
        } else {
            "未安装，遇到仅高清兼容编码视频黑屏时可在「偏好设置」按需下载".to_string()
        },
        latency_ms: 0,
    };

    let fp_item = DiagnosticItem {
        id: "fingerprint".to_string(),
        label: "当前匿名设备指纹".to_string(),
        status: if fp.registered { "ok" } else { "warn" }.to_string(),
        detail: format!(
            "{} {}（{}） · {} · 池 {}/{}",
            fp.brand, fp.model, fp.os_version, fp.device_id_masked, fp.profile_index, fp.profile_total
        ),
        latency_ms: 0,
    };

    let items = vec![
        fp_item,
        local_res,
        ffmpeg_item,
        hg_web,
        hg_app,
        xifan,
        hema,
        updater_node,
    ];

    let has_err = items.iter().any(|i| i.status == "error" && matches!(i.id.as_str(), "loopback" | "hg_web" | "hg_app"));
    let has_warn = items.iter().any(|i| i.status == "warn");

    let mut advice = Vec::new();
    if items.iter().any(|i| i.id == "hg_app" && i.status != "ok") {
        advice.push("可先点击「切换设备指纹」清空旧设备状态与受限缓存后重试播放。".to_string());
        advice.push("若切换设备指纹后仍提示无法播放，说明当前网络 IP 也可能受限，请稍等片刻或切换网络/代理后再试。".to_string());
    }
    if proxy_detected && !no_proxy_ok {
        advice.push("检测到代理环境，请确认代理工具未拦截 127.0.0.1 本地回环地址。".to_string());
    }
    if !ffmpeg.available {
        advice.push("遇到有声无画面/黑屏剧集时，请前往「偏好设置」按需下载转码组件并开启自动转码。".to_string());
    }
    if advice.is_empty() {
        advice.push("核心播放链路状态良好；如偶发单集拉取失败，直接点击播放报错里的「切换设备指纹」即可快速恢复。".to_string());
    }

    let overall = if has_err {
        "error"
    } else if has_warn {
        "warn"
    } else {
        "ok"
    };
    let summary = match overall {
        "ok" => "各项播放与更新服务均运行正常".to_string(),
        "warn" => "整体可用，部分节点或可选组件存在提醒".to_string(),
        _ => "检测到核心播放链路异常，请参考下方建议处理".to_string(),
    };

    DiagnosticsReport {
        checked_at: crate::app_search::now_ms(),
        overall: overall.to_string(),
        summary,
        advice,
        fingerprint: fp,
        proxy_detected,
        proxy_summary,
        cache_files: cache.files,
        cache_bytes: cache.bytes,
        items,
    }
}
