//! Windows 免费 HEVC（H.265）视频扩展精确探测与一键安装/修复模块。
//! 精确区分免费版 `Microsoft.HEVCVideoExtension` 与付费版 `Microsoft.HEVCVideoExtensions`，
//! 避免误判导致 `0xc00db3b3` 授权校验失败；安装优先直拉微软官方 FE3 CDN 安装包并回退商店接口。

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tokio::sync::Mutex;

#[cfg(target_os = "windows")]
const HEVC_PRODUCT_ID: &str = "9N4WGH0Z6VHQ";
const HEVC_STORE_URL: &str = "https://apps.microsoft.com/detail/9n4wgh0z6vhq";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HevcSystemStatus {
    pub supported_os: bool,
    pub free_installed: bool,
    pub paid_installed: bool,
    pub hardware_decode: bool,
    pub gpu_info: String,
    pub os_info: String,
    pub status_label: String,
    pub store_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HevcInstallState {
    pub installing: bool,
    pub progress: u32,
    pub status: String,
    pub error: String,
    pub done: bool,
}

fn install_state() -> &'static Mutex<HevcInstallState> {
    static STATE: OnceLock<Mutex<HevcInstallState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(HevcInstallState::default()))
}

pub async fn get_hevc_install_state() -> HevcInstallState {
    install_state().lock().await.clone()
}

#[cfg(not(target_os = "windows"))]
pub async fn probe_hevc_status() -> HevcSystemStatus {
    HevcSystemStatus {
        supported_os: false,
        free_installed: false,
        paid_installed: false,
        hardware_decode: false,
        gpu_info: String::new(),
        os_info: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        status_label: "当前系统由系统内核原生处理视频解码".to_string(),
        store_url: HEVC_STORE_URL.to_string(),
    }
}

#[cfg(not(target_os = "windows"))]
pub async fn start_hevc_install(_replace: bool) -> HevcInstallState {
    HevcInstallState {
        installing: false,
        progress: 0,
        status: String::new(),
        error: "一键安装微软免费 HEVC 扩展仅支持 Windows 10/11".to_string(),
        done: false,
    }
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
    use regex::Regex;
    use reqwest::Client;
    use serde_json::Value;
    use std::process::Stdio;
    use std::time::Duration;
    use tokio::io::AsyncWriteExt;
    use tokio::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const STORE_CATALOG_URL: &str = "https://displaycatalog.mp.microsoft.com/v7.0/products/9N4WGH0Z6VHQ?market=US&languages=en-US,neutral&fieldsTemplate=Details";
    const FE3_URL: &str = "https://fe3.delivery.mp.microsoft.com/ClientWebService/client.asmx";
    const FE3_SECURED_URL: &str = "https://fe3.delivery.mp.microsoft.com/ClientWebService/client.asmx/secured";
    const FE3_NS: &str = r#"xmlns="http://www.microsoft.com/SoftwareDistribution/Server/ClientWebService""#;
    const FE3_DEVICE_ATTRS: &str = "E:BranchReadinessLevel=CBB&amp;CurrentBranch=ni_release&amp;FlightRing=Retail&amp;AttrDataVer=177&amp;InstallLanguage=en-US&amp;OSUILocale=en-US&amp;InstallationType=Client&amp;OSArchitecture=AMD64&amp;IsRetailOS=1&amp;OSVersion=10.0.22621.1&amp;App=WU_STORE&amp;AppVer=10.0.22621.1&amp;TelemetryLevel=1";
    const FE3_INSTALLED_IDS: &str = "1,2,3,11,19,544,549,2359974,2359977,5169044,8788830,23110993,23110994,54341900,54343656,59830006,59830007,59830008,60484010,62450018,62450019,62450020,66027979,66053150,97657898,98822896,98959022,98959023,98959024,98959025,98959026,104433538,104900364,105489019,117765322,129905029,130040031,132387090,132393049,133399034,138537048,140377312,143747671,158941041,158941042,158941043,158941044,159123858,159130928,164836897,164847386,164848327,164852241,164852246,164852252,164852253";

    fn encode_ps_utf16le(script: &str) -> String {
        let utf16: Vec<u8> = script
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        BASE64.encode(utf16)
    }

    async fn run_ps(script: &str, timeout_secs: u64) -> Result<String, String> {
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        let ps = format!("{sys_root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        let encoded = encode_ps_utf16le(script);
        let output = tokio::time::timeout(
            Duration::from_secs(timeout_secs),
            Command::new(&ps)
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-EncodedCommand",
                    &encoded,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .output(),
        )
        .await
        .map_err(|_| "PowerShell 执行超时".to_string())?
        .map_err(|e| format!("启动 PowerShell 失败: {e}"))?;

        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !stdout.is_empty() {
            Ok(stdout)
        } else if output.status.success() {
            Ok(String::new())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(if stderr.is_empty() {
                "PowerShell 返回非零退出码".to_string()
            } else {
                stderr
            })
        }
    }

    pub async fn probe_hevc_status() -> HevcSystemStatus {
        let script = r#"
$free = [bool](Get-AppxPackage -Name 'Microsoft.HEVCVideoExtension' -ErrorAction SilentlyContinue)
$paid = [bool](Get-AppxPackage -Name 'Microsoft.HEVCVideoExtensions' -ErrorAction SilentlyContinue)
$gpu = ''
try {
  $gpus = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name) ($($_.DriverVersion))" }
  $gpu = ($gpus -join '; ')
} catch {}
$os = ''
$build = 0
try {
  $o = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
  $os = "$($o.Caption) Build $($o.BuildNumber)"
  $build = [int]$o.BuildNumber
} catch {}
[PSCustomObject]@{
  free = $free
  paid = $paid
  gpu = $gpu
  os = $os
  build = $build
} | ConvertTo-Json -Compress
"#;
        let parsed = run_ps(script, 8)
            .await
            .ok()
            .and_then(|s| {
                let start = s.find('{')?;
                serde_json::from_str::<Value>(&s[start..]).ok()
            });

        let (free_installed, paid_installed, gpu_info, os_info) = if let Some(v) = parsed {
            (
                v.get("free").and_then(|x| x.as_bool()).unwrap_or(false),
                v.get("paid").and_then(|x| x.as_bool()).unwrap_or(false),
                v.get("gpu").and_then(|x| x.as_str()).unwrap_or("").trim().to_string(),
                v.get("os").and_then(|x| x.as_str()).unwrap_or("Windows").trim().to_string(),
            )
        } else {
            (false, false, String::new(), "Windows".to_string())
        };

        let hardware_decode = free_installed && !gpu_info.is_empty();
        let status_label = if free_installed {
            "已安装微软免费 HEVC 视频扩展（支持硬解）".to_string()
        } else if paid_installed {
            "检测到付费版 HEVC 扩展，易触发授权失败（建议一键修复换装免费版）".to_string()
        } else {
            "未安装微软免费 HEVC 视频扩展（播放部分高清剧集可能黑屏）".to_string()
        };

        HevcSystemStatus {
            supported_os: true,
            free_installed,
            paid_installed,
            hardware_decode,
            gpu_info,
            os_info,
            status_label,
            store_url: HEVC_STORE_URL.to_string(),
        }
    }

    fn xml_unescape(s: &str) -> String {
        s.replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&")
    }

    fn package_version_score(full_name: &str) -> u64 {
        let ver = full_name.split('_').nth(1).unwrap_or("");
        let mut score = 0u64;
        for part in ver.split('.').take(4) {
            let n = part.parse::<u16>().unwrap_or(0) as u64;
            score = (score << 16) | n;
        }
        score
    }

    async fn fe3_soap_call(client: &Client, to: &str, action: &str, body: &str) -> Result<String, String> {
        let msg_id = uuid::Uuid::new_v4().to_string();
        let now = crate::app_search::now_ms() / 1000;
        let created = format_iso_utc(now);
        let expires = format_iso_utc(now + 300);
        let envelope = format!(
            r#"<s:Envelope xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Header><a:Action s:mustUnderstand="1">http://www.microsoft.com/SoftwareDistribution/Server/ClientWebService/{action}</a:Action><a:MessageID>urn:uuid:{msg_id}</a:MessageID><a:To s:mustUnderstand="1">{to}</a:To><o:Security s:mustUnderstand="1" xmlns:o="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><Timestamp xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd"><Created>{created}</Created><Expires>{expires}</Expires></Timestamp><wuws:WindowsUpdateTicketsToken wsu:id="ClientMSA" xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd" xmlns:wuws="http://schemas.microsoft.com/msus/2014/10/WindowsUpdateAuthorization"><TicketType Name="MSA" Version="1.0" Policy="MBI_SSL"><User/></TicketType></wuws:WindowsUpdateTicketsToken></o:Security></s:Header><s:Body>{body}</s:Body></s:Envelope>"#
        );
        let resp = client
            .post(to)
            .header("Content-Type", "application/soap+xml; charset=utf-8")
            .body(envelope)
            .send()
            .await
            .map_err(|e| format!("FE3 {action} 请求失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("FE3 {action} 返回 HTTP {}", resp.status().as_u16()));
        }
        resp.text().await.map_err(|e| format!("读取 FE3 {action} 响应失败: {e}"))
    }

    fn format_iso_utc(secs: u64) -> String {
        // Howard Hinnant civil-from-days 算法，零额外 crate 生成 RFC3339 UTC 时间戳
        let days = (secs / 86_400) as i64;
        let rem = secs % 86_400;
        let hour = rem / 3600;
        let min = (rem % 3600) / 60;
        let sec = rem % 60;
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
        format!("{y:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.000Z")
    }

    fn extract_attr(tag: &str, name: &str) -> Option<String> {
        let pat = format!(r#"{name}="([^"]*)""#);
        let re = Regex::new(&pat).ok()?;
        re.captures(tag).map(|c| c[1].to_string())
    }

    async fn resolve_fe3_download(client: &Client, os_build: u16) -> Result<(String, String), String> {
        let catalog: Value = client
            .get(STORE_CATALOG_URL)
            .send()
            .await
            .map_err(|e| format!("查询微软商店目录失败: {e}"))?
            .json()
            .await
            .map_err(|e| format!("解析微软商店目录失败: {e}"))?;

        let mut category_id = String::new();
        let mut pkgs: Vec<(String, u16)> = Vec::new();
        if let Some(skus) = catalog
            .pointer("/Product/DisplaySkuAvailabilities")
            .and_then(|v| v.as_array())
        {
            for s in skus {
                let props = s.pointer("/Sku/Properties");
                let Some(cat) = props
                    .and_then(|p| p.pointer("/FulfillmentData/WuCategoryId"))
                    .and_then(|v| v.as_str())
                    .filter(|st| !st.is_empty())
                else {
                    continue;
                };
                category_id = cat.to_string();
                if let Some(arr) = props.and_then(|p| p.get("Packages")).and_then(|v| v.as_array()) {
                    for p in arr {
                        let name = p
                            .get("PackageFullName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let mut min_build = 0u16;
                        if let Some(deps) = p.get("PlatformDependencies").and_then(|v| v.as_array()) {
                            for d in deps {
                                let pn = d.get("PlatformName").and_then(|v| v.as_str()).unwrap_or("");
                                if pn == "Windows.Universal" || pn == "Windows.Desktop" {
                                    let mv = d.get("MinVersion").and_then(|v| v.as_u64()).unwrap_or(0);
                                    min_build = (mv >> 16) as u16;
                                }
                            }
                        }
                        if !name.is_empty() {
                            pkgs.push((name, min_build));
                        }
                    }
                }
                break;
            }
        }
        if category_id.is_empty() || pkgs.is_empty() {
            return Err("未在微软商店目录中找到 HEVC 扩展包".to_string());
        }
        pkgs.sort_by_key(|(name, _)| std::cmp::Reverse(package_version_score(name)));

        let now_iso = format_iso_utc(crate::app_search::now_ms() / 1000);
        let cookie_body = format!(
            "<GetCookie {FE3_NS}><oldCookie></oldCookie><lastChange>2015-10-21T17:01:07.1472913Z</lastChange><currentTime>{now_iso}</currentTime><protocolVersion>1.40</protocolVersion></GetCookie>"
        );
        let cookie_xml = fe3_soap_call(client, FE3_URL, "GetCookie", &cookie_body).await?;
        let cookie_re = Regex::new(r"(?s)<EncryptedData>(.*?)</EncryptedData>").unwrap();
        let cookie_data = cookie_re
            .captures(&cookie_xml)
            .map(|c| c[1].trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or("FE3 未返回 cookie")?;

        let mut ids_xml = String::new();
        for id in FE3_INSTALLED_IDS.split(',') {
            ids_xml.push_str(&format!("<int>{id}</int>"));
        }
        let sync_body = format!(
            "<SyncUpdates {FE3_NS}><cookie><Expiration>2045-03-11T02:02:48Z</Expiration><EncryptedData>{cookie_data}</EncryptedData></cookie><parameters><ExpressQuery>false</ExpressQuery><InstalledNonLeafUpdateIDs>{ids_xml}</InstalledNonLeafUpdateIDs><SkipSoftwareSync>false</SkipSoftwareSync><NeedTwoGroupOutOfScopeUpdates>true</NeedTwoGroupOutOfScopeUpdates><FilterAppCategoryIds><CategoryIdentifier><Id>{category_id}</Id></CategoryIdentifier></FilterAppCategoryIds><TreatAppCategoryIdsAsInstalled>true</TreatAppCategoryIdsAsInstalled><AlsoPerformRegularSync>false</AlsoPerformRegularSync><ComputerSpec/><ExtendedUpdateInfoParameters><XmlUpdateFragmentTypes><XmlUpdateFragmentType>Extended</XmlUpdateFragmentType></XmlUpdateFragmentTypes><Locales><string>en-US</string><string>en</string></Locales></ExtendedUpdateInfoParameters><ClientPreferredLanguages><string>en-US</string></ClientPreferredLanguages><ProductsParameters><SyncCurrentVersionOnly>false</SyncCurrentVersionOnly><DeviceAttributes>{FE3_DEVICE_ATTRS}</DeviceAttributes><CallerAttributes>Interactive=1;IsSeeker=0;</CallerAttributes><Products/></ProductsParameters></parameters></SyncUpdates>"
        );
        let sync_xml = fe3_soap_call(client, FE3_URL, "SyncUpdates", &sync_body).await?;

        let update_info_re = Regex::new(r"(?s)<UpdateInfo>\s*<ID>(\d+)</ID>\s*.*?<Xml>(.*?)</Xml>\s*</UpdateInfo>").unwrap();
        let ext_update_re = Regex::new(r"(?s)<Update>\s*<ID>(\d+)</ID>\s*<Xml>(.*?)</Xml>\s*</Update>").unwrap();
        let ident_re = Regex::new(r"<UpdateIdentity\b([^>]*)/?>").unwrap();
        let file_re = Regex::new(r"<File\b([^>]*)/?>").unwrap();

        let mut identities = std::collections::HashMap::<String, (String, String)>::new();
        for cap in update_info_re.captures_iter(&sync_xml) {
            let local_id = cap[1].to_string();
            let inner = xml_unescape(&cap[2]);
            if let Some(ic) = ident_re.captures(&inner) {
                let attrs = &ic[1];
                if let (Some(uid), Some(rev)) = (extract_attr(attrs, "UpdateID"), extract_attr(attrs, "RevisionNumber")) {
                    identities.entry(local_id).or_insert((uid, rev));
                }
            }
        }

        let mut files = std::collections::HashMap::<String, (String, String, String)>::new();
        for cap in ext_update_re.captures_iter(&sync_xml) {
            let local_id = &cap[1];
            let Some((uid, rev)) = identities.get(local_id) else {
                continue;
            };
            let inner = xml_unescape(&cap[2]);
            for fc in file_re.captures_iter(&inner) {
                let attrs = &fc[1];
                if let (Some(pkg), Some(digest)) = (
                    extract_attr(attrs, "InstallerSpecificIdentifier"),
                    extract_attr(attrs, "Digest"),
                ) {
                    files.insert(pkg, (uid.clone(), rev.clone(), digest));
                }
            }
        }

        for (pkg_name, min_build) in pkgs {
            if os_build > 0 && min_build > os_build {
                continue;
            }
            let Some((uid, rev, digest)) = files.get(&pkg_name) else {
                continue;
            };
            let url_body = format!(
                "<GetExtendedUpdateInfo2 {FE3_NS}><updateIDs><UpdateIdentity><UpdateID>{uid}</UpdateID><RevisionNumber>{rev}</RevisionNumber></UpdateIdentity></updateIDs><infoTypes><XmlUpdateFragmentType>FileUrl</XmlUpdateFragmentType><XmlUpdateFragmentType>FileDecryption</XmlUpdateFragmentType></infoTypes><deviceAttributes>{FE3_DEVICE_ATTRS}</deviceAttributes></GetExtendedUpdateInfo2>"
            );
            let url_xml = fe3_soap_call(client, FE3_SECURED_URL, "GetExtendedUpdateInfo2", &url_body).await?;
            let loc_re = Regex::new(r"(?s)<FileLocation>(.*?)</FileLocation>").unwrap();
            let dig_re = Regex::new(r"(?s)<FileDigest>(.*?)</FileDigest>").unwrap();
            let u_re = Regex::new(r"(?s)<Url>(.*?)</Url>").unwrap();
            for lc in loc_re.captures_iter(&url_xml) {
                let block = &lc[1];
                let got_digest = dig_re
                    .captures(block)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().trim())
                    .unwrap_or("");
                if got_digest == digest {
                    if let Some(uc) = u_re.captures(block) {
                        let dl_url = xml_unescape(uc[1].trim());
                        if dl_url.starts_with("https://") || dl_url.starts_with("http://") {
                            return Ok((pkg_name, dl_url));
                        }
                    }
                }
            }
        }

        Err("未获取到匹配的微软官方 HEVC 安装包下载地址".to_string())
    }

    async fn get_os_build() -> u16 {
        let script = "(Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue).BuildNumber";
        run_ps(script, 5)
            .await
            .ok()
            .and_then(|s| s.trim().parse::<u16>().ok())
            .unwrap_or(0)
    }

    async fn set_state(progress: u32, status: &str, error: &str, installing: bool, done: bool) {
        let mut g = install_state().lock().await;
        g.progress = progress;
        g.status = status.to_string();
        g.error = error.to_string();
        g.installing = installing;
        g.done = done;
    }

    pub async fn start_hevc_install(replace: bool) -> HevcInstallState {
        {
            let mut g = install_state().lock().await;
            if g.installing {
                return g.clone();
            }
            *g = HevcInstallState {
                installing: true,
                progress: 3,
                status: if replace {
                    "正在清理冲突的 HEVC 扩展..."
                } else {
                    "正在检测系统 HEVC 扩展状态..."
                }
                .to_string(),
                error: String::new(),
                done: false,
            };
        }

        tokio::spawn(async move {
            if replace {
                let rm = "$ErrorActionPreference='Stop'; try { Get-AppxPackage -Name 'Microsoft.HEVCVideoExtension*' | Remove-AppxPackage; 'done' } catch { 'error ' + $_.Exception.Message }";
                match run_ps(rm, 30).await {
                    Ok(res) if res.contains("done") => {}
                    Ok(res) => {
                        set_state(0, "", &format!("卸载旧扩展失败：{res}"), false, false).await;
                        return;
                    }
                    Err(e) => {
                        set_state(0, "", &format!("卸载旧扩展失败：{e}"), false, false).await;
                        return;
                    }
                }
            } else {
                let check = run_ps("if (Get-AppxPackage -Name 'Microsoft.HEVCVideoExtension') { 'installed' } else { 'missing' }", 10).await;
                if let Ok(res) = check {
                    if res.contains("installed") {
                        set_state(100, "系统已安装微软免费 HEVC 视频扩展", "", false, true).await;
                        return;
                    }
                }
            }

            set_state(10, "正在向微软官方服务器请求免费 HEVC 安装包...", "", true, false).await;
            let client = Client::builder()
                .timeout(Duration::from_secs(120))
                .build()
                .unwrap_or_else(|_| Client::new());
            let build = get_os_build().await;

            let mut sideload_err = String::new();
            match resolve_fe3_download(&client, build).await {
                Ok((pkg_name, dl_url)) => {
                    set_state(22, &format!("正在下载官方安装包：{pkg_name}"), "", true, false).await;
                    let tmp_dir = std::env::temp_dir().join("hongguo-hevc");
                    let _ = tokio::fs::create_dir_all(&tmp_dir).await;
                    let pkg_path = tmp_dir.join(format!("{pkg_name}.appxbundle"));
                    match client.get(&dl_url).send().await {
                        Ok(mut resp) if resp.status().is_success() => {
                            let total = resp.content_length().unwrap_or(0);
                            let mut received = 0u64;
                            let mut ok_write = true;
                            match tokio::fs::File::create(&pkg_path).await {
                                Ok(mut file) => {
                                    while let Ok(Some(chunk)) = resp.chunk().await {
                                        if file.write_all(&chunk).await.is_err() {
                                            ok_write = false;
                                            break;
                                        }
                                        received += chunk.len() as u64;
                                        if total > 0 {
                                            let pct = 22 + ((received as f64 / total as f64) * 63.0) as u32;
                                            set_state(pct.min(85), "正在从微软官方服务器下载免费 HEVC 扩展...", "", true, false).await;
                                        }
                                    }
                                    let _ = file.flush().await;
                                }
                                Err(e) => {
                                    ok_write = false;
                                    sideload_err = format!("创建临时安装包失败：{e}");
                                }
                            }
                            if ok_write && received > 10_240 {
                                set_state(88, "正在安装微软免费 HEVC 视频扩展...", "", true, false).await;
                                let escaped = pkg_path.to_string_lossy().replace('\'', "''");
                                let add_script = format!(
                                    "$ErrorActionPreference='Stop'; try {{ Add-AppxPackage -Path '{escaped}'; 'done' }} catch {{ 'error 0x{{0:X8}}' -f $_.Exception.HResult }}"
                                );
                                match run_ps(&add_script, 60).await {
                                    Ok(res) if res.contains("done") => {
                                        let _ = tokio::fs::remove_dir_all(&tmp_dir).await;
                                        set_state(100, "已安装微软免费 HEVC 视频扩展", "", false, true).await;
                                        return;
                                    }
                                    Ok(res) => sideload_err = format!("安装扩展失败：{res}"),
                                    Err(e) => sideload_err = format!("安装扩展失败：{e}"),
                                }
                            } else if sideload_err.is_empty() {
                                sideload_err = "下载官方安装包不完整".to_string();
                            }
                            let _ = tokio::fs::remove_dir_all(&tmp_dir).await;
                        }
                        Ok(r) => sideload_err = format!("下载官方安装包返回 HTTP {}", r.status().as_u16()),
                        Err(e) => sideload_err = format!("下载官方安装包失败：{e}"),
                    }
                }
                Err(e) => sideload_err = e,
            }

            // 兜底：尝试微软商店 AppInstallManager
            set_state(60, "正在通过微软商店安装免费 HEVC 扩展...", "", true, false).await;
            let store_script = format!(
                r#"
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {{
  $id = '{HEVC_PRODUCT_ID}'
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]
  function Await($op, [Type]$t) {{ $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }}
  $null = [Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallManager, Windows.ApplicationModel.Store.Preview, ContentType = WindowsRuntime]
  $m = New-Object Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallManager
  if (-not (Await ($m.GetIsAppAllowedToInstallAsync($id)) ([bool]))) {{ 'error notallowed'; exit 1 }}
  $items = Await ($m.StartProductInstallAsync($id, '', 'Hongguo', '', $null)) ([System.Collections.Generic.IReadOnlyList[Windows.ApplicationModel.Store.Preview.InstallControl.AppInstallItem]])
  if ($items.Count -eq 0) {{ 'error noitems'; exit 1 }}
  $deadline = (Get-Date).AddMinutes(4)
  while ((Get-Date) -lt $deadline) {{
    $active = $false; $completed = $false; $last = ''
    foreach ($it in $items) {{
      $st = $it.GetCurrentStatus()
      switch ($st.InstallState.ToString()) {{
        'Completed' {{ $completed = $true }}
        'Error' {{ $last = '0x{{0:X8}}' -f $st.ErrorCode.HResult }}
        'Canceled' {{ $last = 'canceled' }}
        default {{ $active = $true }}
      }}
    }}
    if (-not $active) {{
      if ($completed) {{ 'done'; exit 0 }}
      "error $last"; exit 1
    }}
    Start-Sleep -Milliseconds 600
  }}
  'error timeout'; exit 1
}} catch {{
  'error 0x{{0:X8}}' -f $_.Exception.HResult; exit 1
}}
"#
            );
            match run_ps(&store_script, 250).await {
                Ok(res) if res.contains("done") => {
                    set_state(100, "已通过微软商店安装免费 HEVC 视频扩展", "", false, true).await;
                }
                Ok(res) => {
                    set_state(0, "", &format!("安装未成功（直拉：{sideload_err}；商店：{res}），可点击手动打开微软商店安装"), false, false).await;
                }
                Err(e) => {
                    set_state(0, "", &format!("安装未成功（直拉：{sideload_err}；商店：{e}），可点击手动打开微软商店安装"), false, false).await;
                }
            }
        });

        install_state().lock().await.clone()
    }
}

#[cfg(target_os = "windows")]
pub use win_impl::{probe_hevc_status, start_hevc_install};
