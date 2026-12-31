use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

const SITE_ORIGIN: &str = "https://hongguoduanju.com";
const WEB_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

fn http_client() -> &'static Client {
    static DIRECT: OnceLock<Client> = OnceLock::new();
    static SYSTEM: OnceLock<Client> = OnceLock::new();
    if crate::ffmpeg::is_bypass_proxy_direct() {
        DIRECT.get_or_init(|| {
            Client::builder()
                .no_proxy()
                .user_agent(WEB_UA)
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build direct reqwest client")
        })
    } else {
        SYSTEM.get_or_init(|| {
            Client::builder()
                .user_agent(WEB_UA)
                .timeout(Duration::from_secs(12))
                .gzip(true)
                .build()
                .expect("failed to build reqwest client")
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DramaItem {
    pub series_id: String,
    pub series_title: String,
    pub cover: String,
    pub episode_count: u32,
    pub tags: Vec<String>,
    pub episode_label: String,
    pub rank: Option<u32>,
    pub heat: String,
    pub url: String,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GenreOption {
    pub slug: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowseResponse {
    pub success: bool,
    pub results: Vec<DramaItem>,
    pub page: u32,
    pub total: u32,
    pub total_pages: u32,
    pub genres: Vec<GenreOption>,
    pub source_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResponse {
    pub success: bool,
    pub keyword: String,
    pub results: Vec<DramaItem>,
    pub page: u32,
    pub has_more: bool,
    pub cursor: Option<super::app_search::SearchCursor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchSuggestItem {
    pub text: String,
    pub series_id: String,
    pub cover: String,
    pub subtitle: String,
    pub kind: String, // "series" | "keyword"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchSuggestResponse {
    pub success: bool,
    pub items: Vec<SearchSuggestItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpisodeItem {
    pub index: u32,
    pub vid: String,
    pub title: String,
    pub cover: String,
    pub web_available: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeriesDetailResponse {
    pub success: bool,
    pub series_id: String,
    pub series_title: String,
    pub cover: String,
    pub intro: String,
    pub episode_count: u32,
    pub total: usize,
    pub episodes: Vec<EpisodeItem>,
    #[serde(default)]
    pub content_type: i32,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub author_id: String,
    #[serde(default)]
    pub score: String,
    #[serde(default)]
    pub status_text: String,
    #[serde(default)]
    pub is_multi_season: bool,
    #[serde(default)]
    pub season_index: u32,
    #[serde(default)]
    pub album_id: String,
    #[serde(default)]
    pub related_novel_title: String,
    #[serde(default)]
    pub related_novel_book_id: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub actors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeasonItem {
    pub series_id: String,
    pub series_title: String,
    pub season_index: u32,
    pub label: String,
    pub episode_count: u32,
    pub cover: String,
    pub upcoming: bool,
    pub current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdaptationItem {
    pub series_id: String,
    pub series_title: String,
    pub cover: String,
    pub episode_count: u32,
    pub format_label: String, // 漫剧 | 真人短剧 | AI 剧
    pub kind: String,         // season | same_novel | same_title
    pub heat: String,
    pub current: bool,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelatedWorksResponse {
    pub success: bool,
    pub novel_title: String,
    pub novel_book_id: String,
    pub seasons: Vec<SeasonItem>,
    pub adaptations: Vec<AdaptationItem>,
    pub author_works: Vec<DramaItem>,
    pub recommends: Vec<DramaItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewReleaseItem {
    pub series_id: String,
    pub series_title: String,
    pub cover: String,
    pub episode_count: u32,
    pub episode_label: String,
    pub tags: Vec<String>,
    pub heat: String,
    pub kind: String,          // real | comic | ai
    pub online: bool,
    pub expected_text: String,
    pub release_date: String,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewReleaseResponse {
    pub success: bool,
    pub date: String,
    pub kind: String,
    pub dates: Vec<String>,
    pub items: Vec<NewReleaseItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlayUrlResponse {
    pub success: bool,
    pub url: String,
    pub vid: String,
    pub source: String,
    pub codec: String,
    pub has_spade_a: bool,
    pub referer: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spade_a: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_path: Option<String>,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub definition: String,
    #[serde(default)]
    pub quality_label: String,
}

fn normalize_cover_url(raw: &str) -> String {
    crate::account::clean_cover(raw)
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// 从 SSR HTML 中安全提取 `_ROUTER_DATA = { ... }` JSON 对象（不执行任何脚本）
fn read_router_data(html: &str) -> Result<Value, String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?:window\.)?_ROUTER_DATA\s*=\s*\{").unwrap());
    let m = re
        .find(html)
        .ok_or_else(|| "来源页面未返回 _ROUTER_DATA 目录数据".to_string())?;
    let start = m.end() - 1;
    let bytes = html.as_bytes();
    let mut depth: i32 = 0;
    let mut quoted = false;
    let mut escaped = false;
    let mut end_idx = None;

    for (i, &b) in bytes.iter().enumerate().skip(start) {
        if quoted {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                quoted = false;
            }
        } else {
            match b {
                b'"' => quoted = true,
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        end_idx = Some(i);
                        break;
                    }
                }
                _ => {}
            }
        }
    }

    let end = end_idx.ok_or_else(|| "来源目录数据不完整".to_string())?;
    serde_json::from_str(&html[start..=end]).map_err(|e| format!("解析目录 JSON 失败: {e}"))
}

fn is_valid_id(id: &str) -> bool {
    id.len() >= 6 && id.chars().all(|c| c.is_ascii_digit())
}

fn extract_tags(value: &Value) -> Vec<String> {
    value
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| t.as_str().map(|s| s.to_string()))
                .take(4)
                .collect()
        })
        .unwrap_or_default()
}

pub async fn browse_list(category: &str, genre: &str, page: u32) -> Result<BrowseResponse, String> {
    let categories = ["real-drama", "comic-drama", "ai-drama"];
    let rankings = ["hot-drama", "hot-real-drama", "hot-comic-drama", "hot-ai-drama"];
    let is_ranking = rankings.contains(&category);
    if !categories.contains(&category) && !is_ranking {
        return Err("无效的目录分类".to_string());
    }
    let pg = page.max(1);
    let mut url = format!(
        "{SITE_ORIGIN}/{}/{category}",
        if is_ranking { "rank" } else { "category" }
    );
    if !is_ranking && !genre.is_empty() && genre.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        url.push('/');
        url.push_str(genre);
    }
    if pg > 1 {
        url.push_str(&format!("?page={pg}"));
    }

    let html = http_client()
        .get(&url)
        .header("Referer", format!("{SITE_ORIGIN}/"))
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
        .map_err(|e| format!("请求红果目录失败: {e}"))?
        .text()
        .await
        .map_err(|e| format!("读取红果目录响应失败: {e}"))?;

    if is_ranking {
        parse_ranking(&html, category, pg, &url)
    } else {
        parse_catalog(&html, category, pg, &url)
    }
}

fn parse_catalog(html: &str, category: &str, page: u32, source_url: &str) -> Result<BrowseResponse, String> {
    let router = read_router_data(html)?;
    let loader = router
        .get("loaderData")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "未找到 loaderData".to_string())?;

    let data = loader
        .values()
        .find(|v| {
            v.get("categoryRoute")
                .and_then(|cr| cr.get("contentType"))
                .and_then(|t| t.as_str())
                == Some(category)
        })
        .ok_or_else(|| "来源目录暂不可用".to_string())?;

    let mut seen = HashSet::new();
    let mut results = Vec::new();
    if let Some(list) = data.get("recommendList").and_then(|v| v.as_array()) {
        for item in list {
            let sid = item.get("series_id").and_then(|v| v.as_str()).unwrap_or("");
            let title = item.get("series_name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if !is_valid_id(sid) || title.is_empty() || !seen.insert(sid.to_string()) {
                continue;
            }
            let cover = item.get("series_cover").and_then(|v| v.as_str()).unwrap_or("");
            let episode_count = item.get("episode_cnt").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            let episode_label = item
                .get("episode_right_text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            results.push(DramaItem {
                series_id: sid.to_string(),
                series_title: title.to_string(),
                cover: normalize_cover_url(cover),
                episode_count,
                tags: extract_tags(item),
                episode_label,
                rank: None,
                heat: String::new(),
                url: format!("{SITE_ORIGIN}/detail?series_id={sid}"),
                source: Some("hongguo".to_string()),
            });
        }
    }

    let mut genres = Vec::new();
    if let Some(selectors) = data.get("selectorList").and_then(|v| v.as_array()) {
        for row in selectors {
            if let Some(items) = row.get("items").and_then(|v| v.as_array()) {
                for g in items {
                    let slug = g.get("selector_item_id").and_then(|v| v.as_str()).unwrap_or("");
                    let label = g.get("show_name").and_then(|v| v.as_str()).unwrap_or("");
                    if !slug.is_empty() && !label.is_empty() {
                        genres.push(GenreOption {
                            slug: slug.to_string(),
                            label: label.to_string(),
                        });
                    }
                }
            }
        }
    }

    let pagination = data.get("pagination");
    let cur_page = pagination
        .and_then(|p| p.get("pageNum"))
        .and_then(|v| v.as_u64())
        .map(|n| n as u32)
        .unwrap_or(page);
    let total = pagination
        .and_then(|p| p.get("total"))
        .and_then(|v| v.as_u64())
        .unwrap_or(results.len() as u64) as u32;
    let total_pages = pagination
        .and_then(|p| p.get("totalPages"))
        .and_then(|v| v.as_u64())
        .unwrap_or(1) as u32;

    Ok(BrowseResponse {
        success: true,
        results,
        page: cur_page,
        total,
        total_pages,
        genres,
        source_url: source_url.to_string(),
    })
}

fn parse_ranking(html: &str, category: &str, page: u32, source_url: &str) -> Result<BrowseResponse, String> {
    let script_re = Regex::new(r#"(?is)<script\b([^>]*)>"#).unwrap();
    let args_re = Regex::new(r#"data-fn-args=(?:"([^"]*)"|'([^']*)')"#).unwrap();
    let target_key = format!("rank_{category}/page");

    let mut data: Option<Value> = None;
    for cap in script_re.captures_iter(html) {
        let attrs = &cap[1];
        if !attrs.contains("mergeLoaderData") {
            continue;
        }
        if let Some(arg_cap) = args_re.captures(attrs) {
            let raw = arg_cap.get(1).or_else(|| arg_cap.get(2)).map(|m| m.as_str()).unwrap_or("");
            let decoded = decode_html_entities(raw);
            if let Ok(args) = serde_json::from_str::<Value>(&decoded) {
                if args.get(0).and_then(|v| v.as_str()) == Some(target_key.as_str()) {
                    if let Some(items) = args.get(1).and_then(|v| v.as_array()) {
                        for entry in items {
                            if entry.get("key").and_then(|v| v.as_str()) == Some("content") {
                                if let Some(s) = entry
                                    .get("routerDataFnArgs")
                                    .and_then(|a| a.get(0))
                                    .and_then(|v| v.as_str())
                                {
                                    if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                                        data = Some(parsed);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if data.is_some() {
            break;
        }
    }

    let mut seen = HashSet::new();
    let mut results = Vec::new();
    if let Some(list) = data.as_ref().and_then(|d| d.get("rankList")).and_then(|v| v.as_array()) {
        for item in list {
            let sid = item.get("seriesId").and_then(|v| v.as_str()).unwrap_or("");
            let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
            let rank = item.get("rank").and_then(|v| v.as_u64()).map(|r| r as u32);
            if !is_valid_id(sid) || title.is_empty() || !seen.insert(sid.to_string()) {
                continue;
            }
            let cover = item.get("cover").and_then(|v| v.as_str()).unwrap_or("");
            let episode_count = item
                .get("episodeVids")
                .and_then(|v| v.as_array())
                .map(|a| a.len() as u32)
                .unwrap_or(0);
            let heat = item
                .get("heatText")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let episode_label = item
                .get("episode_right_text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            results.push(DramaItem {
                series_id: sid.to_string(),
                series_title: title.to_string(),
                cover: normalize_cover_url(cover),
                episode_count,
                tags: extract_tags(item),
                episode_label,
                rank,
                heat,
                url: format!("{SITE_ORIGIN}/detail?series_id={sid}"),
                source: Some("hongguo".to_string()),
            });
        }
    }

    if results.is_empty() {
        let article_re = Regex::new(r#"(?is)<article\b[^>]*>([\s\S]*?)</article>"#).unwrap();
        let sid_re = Regex::new(r#"series_id=(\d{6,})"#).unwrap();
        let h_re = Regex::new(r#"(?is)<h[1-6]\b[^>]*>([\s\S]*?)</h[1-6]>"#).unwrap();
        let aria_re = Regex::new(r#"aria-label="查看([^"]+)""#).unwrap();
        let img_re = Regex::new(r#"(?i)<img\b[^>]*\bsrc="([^"]+)""#).unwrap();
        let tag_re = Regex::new(r#"<[^>]*>"#).unwrap();
        let heat_re = Regex::new(r#"([\d.,]+\s*[万亿]?\s*热度)"#).unwrap();
        let mut rank_counter: u32 = 0;

        for cap in article_re.captures_iter(html) {
            let block = &cap[1];
            let sid = match sid_re.captures(block) {
                Some(c) => c[1].to_string(),
                None => continue,
            };
            if !seen.insert(sid.clone()) {
                continue;
            }
            let raw_title = h_re
                .captures(block)
                .map(|c| tag_re.replace_all(&c[1], "").to_string())
                .or_else(|| aria_re.captures(block).map(|c| c[1].to_string()))
                .unwrap_or_default();
            let title = decode_html_entities(raw_title.trim());
            if title.is_empty() {
                continue;
            }
            rank_counter += 1;
            let cover = img_re
                .captures(block)
                .map(|c| normalize_cover_url(&decode_html_entities(&c[1])))
                .unwrap_or_default();
            let heat = heat_re
                .captures(block)
                .map(|c| c[1].trim().to_string())
                .unwrap_or_default();
            results.push(DramaItem {
                series_id: sid.clone(),
                series_title: title,
                cover,
                episode_count: 0,
                tags: Vec::new(),
                episode_label: String::new(),
                rank: Some(rank_counter),
                heat,
                url: format!("{SITE_ORIGIN}/detail?series_id={sid}"),
                source: Some("hongguo".to_string()),
            });
        }
    }

    Ok(BrowseResponse {
        success: true,
        total: results.len() as u32,
        results,
        page,
        total_pages: 1,
        genres: Vec::new(),
        source_url: source_url.to_string(),
    })
}

#[allow(dead_code)]
pub async fn search_hongguo(keyword: &str, page: u32) -> Result<SearchResponse, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Err("请输入搜索关键词".to_string());
    }
    let pg = page.max(1);
    let url = format!("{SITE_ORIGIN}/api/search/result");
    let resp = http_client()
        .get(&url)
        .query(&[("aid", "8662"), ("query", kw), ("page", &pg.to_string())])
        .header("Referer", format!("{SITE_ORIGIN}/"))
        .header("Accept", "application/json, text/plain, */*")
        .header("Accept-Language", "zh-CN,zh;q=0.9")
        .send()
        .await
        .map_err(|e| format!("搜索请求失败: {e}"))?;
    let status = resp.status();
    if status.as_u16() == 403 || status.as_u16() == 444 {
        return Err(format!("网页搜索被拦截（HTTP {}）", status.as_u16()));
    }
    if !status.is_success() {
        return Err(format!("搜索接口异常（HTTP {}）", status.as_u16()));
    }
    let raw_text = resp
        .text()
        .await
        .map_err(|e| format!("读取搜索结果失败: {e}"))?;
    if raw_text.trim_start().starts_with('<') {
        return Err("网页搜索返回异常页面（可能触发校验）".to_string());
    }
    let data: Value = serde_json::from_str(&raw_text)
        .map_err(|e| format!("解析搜索结果失败: {e}"))?;

    let mut seen = HashSet::new();
    let mut results = Vec::new();
    let list_candidates = data
        .pointer("/data/search_list")
        .or_else(|| data.pointer("/data/list"))
        .or_else(|| data.get("search_list"))
        .or_else(|| data.get("list"))
        .and_then(|v| v.as_array());

    if let Some(items) = list_candidates {
        for raw in items {
            let info = raw
                .get("video_data")
                .or_else(|| raw.get("series_info"))
                .unwrap_or(raw);
            let sid_str = info
                .get("series_id")
                .or_else(|| raw.get("series_id"))
                .map(|v| match v {
                    Value::String(s) => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => String::new(),
                })
                .unwrap_or_default();
            let title = info
                .get("series_name")
                .or_else(|| info.get("title"))
                .or_else(|| raw.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if !is_valid_id(&sid_str) || title.is_empty() || !seen.insert(sid_str.clone()) {
                continue;
            }
            let cover = info
                .get("series_cover")
                .or_else(|| info.get("cover"))
                .or_else(|| raw.get("cover"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let episode_count = info
                .get("episode_cnt")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as u32;
            let episode_label = info
                .get("episode_right_text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let heat = info
                .get("heat_text")
                .or_else(|| info.get("hot_text"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            results.push(DramaItem {
                series_id: sid_str.clone(),
                series_title: title.to_string(),
                cover: normalize_cover_url(cover),
                episode_count,
                tags: extract_tags(info),
                episode_label,
                rank: None,
                heat,
                url: format!("{SITE_ORIGIN}/detail?series_id={sid_str}"),
                source: Some("hongguo".to_string()),
            });
        }
    }

    let has_more = data
        .pointer("/data/has_more")
        .or_else(|| data.get("has_more"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    Ok(SearchResponse {
        success: true,
        keyword: kw.to_string(),
        results,
        page: pg,
        has_more,
        cursor: None,
    })
}

pub async fn fetch_series_detail(series_id: &str) -> Result<SeriesDetailResponse, String> {
    let sid = series_id.trim();
    if !is_valid_id(sid) {
        return Err("无效的剧集 ID".to_string());
    }
    let url = format!("{SITE_ORIGIN}/player/{sid}");
    let resp = http_client()
        .get(&url)
        .header("Referer", format!("{SITE_ORIGIN}/"))
        .send()
        .await
        .map_err(|e| format!("获取剧集详情失败: {e}"))?;
    let status = resp.status();
    if status.as_u16() == 403 || status.as_u16() == 444 {
        return Err(format!("剧集详情网页被拦截（HTTP {}）", status.as_u16()));
    }
    if !status.is_success() {
        return Err(format!("剧集详情网页异常（HTTP {}）", status.as_u16()));
    }
    let html = resp
        .text()
        .await
        .map_err(|e| format!("读取剧集详情失败: {e}"))?;

    let router = read_router_data(&html)?;
    let data = router
        .pointer("/loaderData/player_(series_id)/(vid)/page")
        .or_else(|| router.pointer("/loaderData/player_(series_id)/page"))
        .or_else(|| {
            router
                .get("loaderData")
                .and_then(|l| l.as_object())
                .and_then(|obj| obj.values().find(|v| v.get("seriesDetail").is_some()))
        })
        .ok_or_else(|| "未在页面中找到剧集详情数据".to_string())?;

    let detail = data.get("seriesDetail").unwrap_or(data);
    let series_title = detail
        .get("series_name")
        .or_else(|| detail.get("series_title"))
        .and_then(|v| v.as_str())
        .unwrap_or("未命名短剧")
        .trim()
        .to_string();
    let cover = detail
        .get("series_cover")
        .and_then(|v| v.as_str())
        .map(normalize_cover_url)
        .unwrap_or_default();
    let intro = detail
        .get("series_intro")
        .or_else(|| detail.get("abstract"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let episode_count = detail
        .get("episode_cnt")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let web_accessible = data
        .get("webAccessibleEpisodes")
        .or_else(|| detail.get("web_accessible_episodes"))
        .and_then(|v| v.as_u64())
        .map(|n| n as u32);

    let mut episodes = Vec::new();
    let vid_list = detail
        .get("vid_list")
        .or_else(|| data.get("vidList"))
        .or_else(|| detail.get("episode_vids"))
        .and_then(|v| v.as_array());

    if let Some(vids) = vid_list {
        for (idx, v) in vids.iter().enumerate() {
            let vid = match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Object(obj) => obj
                    .get("vid")
                    .or_else(|| obj.get("item_id"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                _ => String::new(),
            };
            if vid.is_empty() {
                continue;
            }
            let ep_num = (idx + 1) as u32;
            episodes.push(EpisodeItem {
                index: ep_num,
                vid,
                title: format!("第 {ep_num} 集"),
                cover: cover.clone(),
                web_available: web_accessible.map(|limit| (idx as u32) < limit),
            });
        }
    }

    Ok(SeriesDetailResponse {
        success: true,
        series_id: sid.to_string(),
        series_title,
        cover,
        intro,
        episode_count: if episode_count > 0 { episode_count } else { episodes.len() as u32 },
        total: episodes.len(),
        episodes,
        content_type: 0,
        author: String::new(),
        author_id: String::new(),
        score: String::new(),
        status_text: String::new(),
        is_multi_season: false,
        season_index: 0,
        album_id: String::new(),
        related_novel_title: String::new(),
        related_novel_book_id: String::new(),
        tags: extract_tags(detail),
        actors: Vec::new(),
    })
}

pub async fn fetch_play_url(series_id: &str, vid: &str) -> Result<PlayUrlResponse, String> {
    let sid = series_id.trim();
    let vid = vid.trim();
    if vid.is_empty() {
        return Err("无效的分集 ID".to_string());
    }
    let candidates = if is_valid_id(sid) {
        vec![
            format!("{SITE_ORIGIN}/player/{sid}/{vid}"),
            format!("{SITE_ORIGIN}/player/_/{vid}"),
        ]
    } else {
        vec![format!("{SITE_ORIGIN}/player/_/{vid}")]
    };

    let ld_re = Regex::new(r#"(?is)<script\b([^>]*)>([\s\S]*?)</script\s*>"#).unwrap();

    for page_url in candidates {
        let resp = http_client()
            .get(&page_url)
            .header("Referer", format!("{SITE_ORIGIN}/"))
            .send()
            .await;
        let html = match resp {
            Ok(r) => match r.text().await {
                Ok(t) => t,
                Err(_) => continue,
            },
            Err(_) => continue,
        };

        for cap in ld_re.captures_iter(&html) {
            let attrs = &cap[1];
            if !attrs.to_lowercase().contains("application/ld+json") {
                continue;
            }
            if let Ok(obj) = serde_json::from_str::<Value>(&cap[2]) {
                if obj.get("@type").and_then(|v| v.as_str()) != Some("VideoObject") {
                    continue;
                }
                if let Some(content_url) = obj.get("contentUrl").and_then(|v| v.as_str()) {
                    let clean = normalize_cover_url(content_url);
                    if clean.starts_with("https://") || clean.starts_with("http://") {
                        return Ok(PlayUrlResponse {
                            success: true,
                            url: clean,
                            vid: vid.to_string(),
                            source: "web".to_string(),
                            codec: "h264".to_string(),
                            has_spade_a: false,
                            referer: format!("{SITE_ORIGIN}/"),
                            spade_a: None,
                            local_path: None,
                            width: 0,
                            height: 0,
                            definition: String::new(),
                            quality_label: "网页".to_string(),
                        });
                    }
                }
            }
        }
    }

    Err("网页端暂未提供该集明文播放直链".to_string())
}
