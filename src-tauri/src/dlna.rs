//! 轻量纯 Rust DLNA / UPnP 投屏协议栈（SSDP 发现 + LAN 解密代理 + AVTransport SOAP 控制）。
//! 零新增外部 crate 依赖，直接复用 `tokio` / `reqwest` / `regex` / `url` / `uuid`。

use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

const SSDP_MULTICAST_ADDR: &str = "239.255.255.250:1900";
const AV_TRANSPORT_URN: &str = "urn:schemas-upnp-org:service:AVTransport:1";
const DLNA_PROTOCOL_INFO: &str =
    "http-get:*:video/mp4:DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000";
const MAX_CAST_ROUTES: usize = 8;
const CAST_ROUTE_TTL: Duration = Duration::from_secs(2 * 60 * 60);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DlnaDevice {
    pub udn: String,
    pub friendly_name: String,
    pub manufacturer: String,
    pub model_name: String,
    pub location: String,
    pub host: String,
    pub av_transport_control_url: String,
    pub rendering_control_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DlnaCastSession {
    pub device_name: String,
    pub control_url: String,
    pub cast_url: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DlnaPlaybackStatus {
    pub transport_state: String,
    pub position_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone)]
struct CastRouteEntry {
    created_at: Instant,
    route_path: String,
    query: String,
}

fn cast_routes() -> &'static RwLock<HashMap<String, CastRouteEntry>> {
    static MAP: OnceLock<RwLock<HashMap<String, CastRouteEntry>>> = OnceLock::new();
    MAP.get_or_init(|| RwLock::new(HashMap::new()))
}

fn lan_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(6))
            .build()
            .expect("failed to build dlna lan http client")
    })
}

fn desc_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(3))
            .build()
            .expect("failed to build dlna desc http client")
    })
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 16);
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn xml_unescape(raw: &str) -> String {
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn extract_tag(xml: &str, tag: &str) -> Option<String> {
    let pattern = format!(r"(?is)<(?:[A-Za-z0-9_.-]+:)?{tag}(?:\s[^>]*)?>([\s\S]*?)</(?:[A-Za-z0-9_.-]+:)?{tag}\s*>");
    let re = Regex::new(&pattern).ok()?;
    let cap = re.captures(xml)?;
    let inner = cap.get(1)?.as_str().trim();
    if inner.is_empty() {
        None
    } else {
        Some(xml_unescape(inner))
    }
}

fn parse_device_description(location: &str, xml: &str) -> Option<DlnaDevice> {
    let base = url::Url::parse(location).ok()?;
    let host = base.host_str().unwrap_or("").to_string();
    let svc_re = Regex::new(r"(?is)<(?:[A-Za-z0-9_.-]+:)?service(?:\s[^>]*)?>([\s\S]*?)</(?:[A-Za-z0-9_.-]+:)?service\s*>").ok()?;

    let mut av_control = String::new();
    let mut rc_control = String::new();
    for cap in svc_re.captures_iter(xml) {
        let block = &cap[1];
        let stype = extract_tag(block, "serviceType").unwrap_or_default();
        let ctrl_raw = extract_tag(block, "controlURL").unwrap_or_default();
        if ctrl_raw.is_empty() {
            continue;
        }
        let abs_url = base
            .join(&ctrl_raw)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| ctrl_raw.clone());
        let lower = stype.to_ascii_lowercase();
        if lower.contains("avtransport") && av_control.is_empty() {
            av_control = abs_url;
        } else if lower.contains("renderingcontrol") && rc_control.is_empty() {
            rc_control = abs_url;
        }
    }

    if av_control.is_empty() {
        return None;
    }

    let friendly_name = extract_tag(xml, "friendlyName")
        .unwrap_or_else(|| if host.is_empty() { "DLNA 电视".to_string() } else { format!("电视 ({host})") });
    let manufacturer = extract_tag(xml, "manufacturer").unwrap_or_default();
    let model_name = extract_tag(xml, "modelName").unwrap_or_default();
    let udn = extract_tag(xml, "UDN").unwrap_or_else(|| av_control.clone());

    Some(DlnaDevice {
        udn,
        friendly_name,
        manufacturer,
        model_name,
        location: location.to_string(),
        host,
        av_transport_control_url: av_control,
        rendering_control_url: rc_control,
    })
}

fn parse_ssdp_location(raw: &str) -> Option<String> {
    for line in raw.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("location") {
                let loc = v.trim();
                if loc.starts_with("http://") || loc.starts_with("https://") {
                    return Some(loc.to_string());
                }
            }
        }
    }
    None
}

fn msearch_packet(st: &str) -> String {
    format!(
        "M-SEARCH * HTTP/1.1\r\nHOST: {SSDP_MULTICAST_ADDR}\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: {st}\r\n\r\n"
    )
}

pub async fn discover_devices() -> Result<Vec<DlnaDevice>, String> {
    let socket = tokio::net::UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("无法初始化局域网扫描端口: {e}"))?;
    let _ = socket.set_broadcast(true);
    let _ = socket.set_multicast_loop_v4(false);

    let target: SocketAddr = SSDP_MULTICAST_ADDR
        .parse()
        .map_err(|e| format!("无效的组播地址: {e}"))?;
    let queries = [
        msearch_packet("urn:schemas-upnp-org:service:AVTransport:1"),
        msearch_packet("urn:schemas-upnp-org:device:MediaRenderer:1"),
    ];

    for round in 0..2 {
        for q in &queries {
            let _ = socket.send_to(q.as_bytes(), target).await;
        }
        if round == 0 {
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
    }

    let mut locations: HashSet<String> = HashSet::new();
    let deadline = tokio::time::Instant::now() + Duration::from_millis(2300);
    let mut buf = vec![0u8; 4096];

    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        let remain = deadline - now;
        match tokio::time::timeout(remain, socket.recv_from(&mut buf)).await {
            Ok(Ok((n, _peer))) if n > 0 => {
                let text = String::from_utf8_lossy(&buf[..n]);
                if let Some(loc) = parse_ssdp_location(&text) {
                    locations.insert(loc);
                }
            }
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }

    if locations.is_empty() {
        return Ok(Vec::new());
    }

    let mut join_set = tokio::task::JoinSet::new();
    for loc in locations {
        join_set.spawn(async move {
            let resp = desc_client().get(&loc).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let xml = resp.text().await.ok()?;
            parse_device_description(&loc, &xml)
        });
    }

    let mut devices: Vec<DlnaDevice> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(dev)) = res {
            let dedup_key = if dev.udn.is_empty() {
                dev.av_transport_control_url.clone()
            } else {
                dev.udn.clone()
            };
            if seen_keys.insert(dedup_key) {
                devices.push(dev);
            }
        }
    }

    devices.sort_by(|a, b| a.friendly_name.cmp(&b.friendly_name));
    Ok(devices)
}

fn resolve_lan_ip_for_peer(peer_host: &str) -> Result<String, String> {
    let try_connect = |addr: &str| -> Option<IpAddr> {
        let sock = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
        sock.connect(addr).ok()?;
        let ip = sock.local_addr().ok()?.ip();
        if ip.is_loopback() || ip.is_unspecified() {
            None
        } else {
            Some(ip)
        }
    };

    let peer_clean = peer_host.trim();
    let candidate = if !peer_clean.is_empty() {
        let addr_str = format!("{peer_clean}:1900");
        try_connect(&addr_str).or_else(|| try_connect("8.8.8.8:80"))
    } else {
        try_connect("8.8.8.8:80")
    };

    match candidate {
        Some(IpAddr::V4(v4)) => Ok(v4.to_string()),
        Some(IpAddr::V6(v6)) => Ok(format!("[{v6}]")),
        None => Err("未检测到可用的局域网 Wi-Fi IP，请确认设备与电视处于同一局域网".to_string()),
    }
}

fn ensure_lan_cast_server() -> Result<u16, String> {
    static PORT: OnceLock<u16> = OnceLock::new();
    if let Some(&p) = PORT.get() {
        if p > 0 {
            return Ok(p);
        }
    }
    let (tx, rx) = std::sync::mpsc::channel::<Result<u16, String>>();
    std::thread::spawn(move || {
        let rt = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
        {
            Ok(r) => r,
            Err(e) => {
                let _ = tx.send(Err(format!("创建投屏代理运行时失败: {e}")));
                return;
            }
        };
        rt.block_on(async move {
            let listener = match tokio::net::TcpListener::bind("0.0.0.0:0").await {
                Ok(l) => l,
                Err(e) => {
                    let _ = tx.send(Err(format!("启动局域网投屏代理失败: {e}")));
                    return;
                }
            };
            let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
            if port == 0 {
                let _ = tx.send(Err("局域网投屏代理端口分配失败".to_string()));
                return;
            }
            let _ = tx.send(Ok(port));
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    continue;
                };
                tokio::spawn(async move {
                    let _ = handle_lan_cast_client(stream).await;
                });
            }
        });
    });
    let port = rx
        .recv()
        .map_err(|_| "启动局域网投屏代理超时".to_string())??;
    let _ = PORT.set(port);
    Ok(port)
}

async fn handle_lan_cast_client(mut stream: tokio::net::TcpStream) -> std::io::Result<()> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let mut reader = BufReader::new(&mut stream);
    let mut request_line = String::new();
    match tokio::time::timeout(Duration::from_secs(10), reader.read_line(&mut request_line)).await {
        Ok(Ok(n)) if n > 0 => {}
        _ => return Ok(()),
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("").to_string();

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        match tokio::time::timeout(Duration::from_secs(10), reader.read_line(&mut line)).await {
            Ok(Ok(n)) if n > 0 && line != "\r\n" && line != "\n" => {
                if let Some((k, v)) = line.split_once(':') {
                    if k.trim().eq_ignore_ascii_case("range") {
                        range_header = Some(v.trim().to_string());
                    }
                }
            }
            _ => break,
        }
    }

    if method == "OPTIONS" {
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }
    if method != "GET" && method != "HEAD" {
        stream
            .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    let (path_only, _) = target.split_once('?').unwrap_or((target.as_str(), ""));
    let token = path_only
        .strip_prefix("/cast/")
        .and_then(|rest| rest.split('/').next())
        .unwrap_or("");
    if token.is_empty() {
        stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    let entry_opt = {
        cast_routes().read().ok().and_then(|g| {
            let e = g.get(token)?;
            if e.created_at.elapsed() > CAST_ROUTE_TTL {
                None
            } else {
                Some(e.clone())
            }
        })
    };
    let Some(entry) = entry_opt else {
        stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    };

    crate::ffmpeg::serve_stream_route(
        &mut stream,
        &method,
        &entry.route_path,
        &entry.query,
        range_header.as_deref(),
        true,
    )
    .await
}

fn register_cast_url(media_url: &str, peer_host: &str) -> Result<String, String> {
    let trimmed = media_url.trim();
    if trimmed.is_empty() {
        return Err("无效的投屏媒体地址".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| format!("解析媒体地址失败: {e}"))?;
    let host_is_local = matches!(
        parsed.host_str(),
        Some("127.0.0.1") | Some("localhost") | Some("::1")
    );

    let (route_path, query) = if host_is_local
        && matches!(parsed.path(), "/cenc" | "/local" | "/proxy")
    {
        (parsed.path().to_string(), parsed.query().unwrap_or("").to_string())
    } else if matches!(parsed.scheme(), "http" | "https") {
        let enc_url: String = url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect();
        let enc_ref: String =
            url::form_urlencoded::byte_serialize(b"https://novelquickapp.com/").collect();
        (
            "/proxy".to_string(),
            format!("url={enc_url}&ref={enc_ref}"),
        )
    } else {
        return Err("不支持的投屏媒体协议".to_string());
    };

    let lan_ip = resolve_lan_ip_for_peer(peer_host)?;
    let lan_port = ensure_lan_cast_server()?;
    let token = uuid::Uuid::new_v4().simple().to_string();

    if let Ok(mut map) = cast_routes().write() {
        map.retain(|_, v| v.created_at.elapsed() <= CAST_ROUTE_TTL);
        if map.len() >= MAX_CAST_ROUTES {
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
            CastRouteEntry {
                created_at: Instant::now(),
                route_path,
                query,
            },
        );
    }

    Ok(format!("http://{lan_ip}:{lan_port}/cast/{token}/video.mp4"))
}

fn build_didl_metadata(title: &str, cast_url: &str) -> String {
    let safe_title = xml_escape(title);
    let safe_url = xml_escape(cast_url);
    format!(
        r#"<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="0" parentID="-1" restricted="1"><dc:title>{safe_title}</dc:title><upnp:class>object.item.videoItem</upnp:class><res protocolInfo="{DLNA_PROTOCOL_INFO}">{safe_url}</res></item></DIDL-Lite>"#
    )
}

async fn soap_call(control_url: &str, action: &str, body_inner: &str) -> Result<String, String> {
    let envelope = format!(
        r#"<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{action} xmlns:u="{AV_TRANSPORT_URN}">{body_inner}</u:{action}></s:Body></s:Envelope>"#
    );
    let soap_action = format!("\"{AV_TRANSPORT_URN}#{action}\"");
    let resp = lan_client()
        .post(control_url)
        .header("Content-Type", r#"text/xml; charset="utf-8""#)
        .header("SOAPACTION", soap_action)
        .body(envelope)
        .send()
        .await
        .map_err(|e| format!("连接电视投屏服务失败（{action}）: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取电视响应失败（{action}）: {e}"))?;
    if !status.is_success() {
        let desc = extract_tag(&text, "errorDescription").unwrap_or_default();
        return Err(if desc.is_empty() {
            format!("电视拒绝了指令 {action}（HTTP {}）", status.as_u16())
        } else {
            format!("电视拒绝了指令 {action}: {desc}")
        });
    }
    Ok(text)
}

pub fn format_hms(sec: f64) -> String {
    let total = sec.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    format!("{h:02}:{m:02}:{s:02}")
}

pub fn parse_hms(raw: &str) -> f64 {
    let clean = raw.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case("NOT_IMPLEMENTED") {
        return 0.0;
    }
    let parts: Vec<&str> = clean.split(':').collect();
    if parts.len() == 3 {
        let h = parts[0].trim().parse::<f64>().unwrap_or(0.0);
        let m = parts[1].trim().parse::<f64>().unwrap_or(0.0);
        let s = parts[2].trim().parse::<f64>().unwrap_or(0.0);
        return (h * 3600.0 + m * 60.0 + s).max(0.0);
    }
    if parts.len() == 2 {
        let m = parts[0].trim().parse::<f64>().unwrap_or(0.0);
        let s = parts[1].trim().parse::<f64>().unwrap_or(0.0);
        return (m * 60.0 + s).max(0.0);
    }
    clean.parse::<f64>().unwrap_or(0.0).max(0.0)
}

pub async fn cast_media(
    control_url: &str,
    device_host: &str,
    device_name: &str,
    media_url: &str,
    title: &str,
    seek_sec: f64,
) -> Result<DlnaCastSession, String> {
    let cast_url = register_cast_url(media_url, device_host)?;
    let safe_title = if title.trim().is_empty() {
        "红果短剧"
    } else {
        title.trim()
    };
    let didl = build_didl_metadata(safe_title, &cast_url);
    let set_uri_body = format!(
        "<InstanceID>0</InstanceID><CurrentURI>{}</CurrentURI><CurrentURIMetaData>{}</CurrentURIMetaData>",
        xml_escape(&cast_url),
        xml_escape(&didl)
    );

    // 切换影片前先发 Stop，部分旧电视需要复位状态
    let _ = soap_call(control_url, "Stop", "<InstanceID>0</InstanceID>").await;
    soap_call(control_url, "SetAVTransportURI", &set_uri_body).await?;
    soap_call(control_url, "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>").await?;

    if seek_sec > 3.0 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let target = format_hms(seek_sec);
        let seek_body = format!(
            "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{target}</Target>"
        );
        let _ = soap_call(control_url, "Seek", &seek_body).await;
    }

    Ok(DlnaCastSession {
        device_name: device_name.to_string(),
        control_url: control_url.to_string(),
        cast_url,
        title: safe_title.to_string(),
    })
}

pub async fn control_media(control_url: &str, action: &str, value_sec: Option<f64>) -> Result<(), String> {
    match action.trim().to_ascii_lowercase().as_str() {
        "play" => {
            soap_call(control_url, "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>").await?;
            Ok(())
        }
        "pause" => {
            soap_call(control_url, "Pause", "<InstanceID>0</InstanceID>").await?;
            Ok(())
        }
        "stop" => {
            soap_call(control_url, "Stop", "<InstanceID>0</InstanceID>").await?;
            Ok(())
        }
        "seek" => {
            let target = format_hms(value_sec.unwrap_or(0.0));
            let body = format!(
                "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{target}</Target>"
            );
            soap_call(control_url, "Seek", &body).await?;
            Ok(())
        }
        other => Err(format!("不支持的投屏指令: {other}")),
    }
}

pub async fn get_status(control_url: &str) -> Result<DlnaPlaybackStatus, String> {
    let (ti_res, pi_res) = tokio::join!(
        soap_call(control_url, "GetTransportInfo", "<InstanceID>0</InstanceID>"),
        soap_call(control_url, "GetPositionInfo", "<InstanceID>0</InstanceID>")
    );

    let transport_state = ti_res
        .ok()
        .and_then(|xml| extract_tag(&xml, "CurrentTransportState"))
        .unwrap_or_else(|| "UNKNOWN".to_string());
    let (position_sec, duration_sec) = match pi_res {
        Ok(xml) => {
            let pos = extract_tag(&xml, "RelTime")
                .map(|s| parse_hms(&s))
                .unwrap_or(0.0);
            let dur = extract_tag(&xml, "TrackDuration")
                .map(|s| parse_hms(&s))
                .unwrap_or(0.0);
            (pos, dur)
        }
        Err(_) => (0.0, 0.0),
    };

    Ok(DlnaPlaybackStatus {
        transport_state,
        position_sec,
        duration_sec,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_device_description_and_relative_url() {
        let xml = r#"
        <root xmlns="urn:schemas-upnp-org:device-1-0">
          <device>
            <friendlyName>客厅电视 &amp; 盒子</friendlyName>
            <manufacturer>Xiaomi</manufacturer>
            <modelName>MiTV-AX</modelName>
            <UDN>uuid:1234-5678</UDN>
            <serviceList>
              <service>
                <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
                <controlURL>/upnp/control/render</controlURL>
              </service>
              <service>
                <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
                <controlURL>/upnp/control/avtransport</controlURL>
              </service>
            </serviceList>
          </device>
        </root>"#;
        let dev = parse_device_description("http://192.168.1.88:49152/desc.xml", xml)
            .expect("should parse device");
        assert_eq!(dev.friendly_name, "客厅电视 & 盒子");
        assert_eq!(dev.host, "192.168.1.88");
        assert_eq!(dev.udn, "uuid:1234-5678");
        assert_eq!(
            dev.av_transport_control_url,
            "http://192.168.1.88:49152/upnp/control/avtransport"
        );
        assert_eq!(
            dev.rendering_control_url,
            "http://192.168.1.88:49152/upnp/control/render"
        );
    }

    #[test]
    fn test_hms_and_didl_escape() {
        assert_eq!(format_hms(0.0), "00:00:00");
        assert_eq!(format_hms(3725.9), "01:02:05");
        assert!((parse_hms("01:02:05.5") - 3725.5).abs() < 0.001);
        assert_eq!(parse_hms("NOT_IMPLEMENTED"), 0.0);

        let didl = build_didl_metadata("A&B <第1集>", "http://192.168.1.2:9000/cast/abc/video.mp4");
        assert!(didl.contains("A&amp;B &lt;第1集&gt;"));
        assert!(didl.contains("object.item.videoItem"));
        assert!(didl.contains("http://192.168.1.2:9000/cast/abc/video.mp4"));
    }
}
