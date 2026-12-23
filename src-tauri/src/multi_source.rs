use crate::hongguo::{
    BrowseResponse, DramaItem, EpisodeItem, GenreOption, PlayUrlResponse, SearchResponse,
    SeriesDetailResponse,
};
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

const XIFAN_API: &str = "https://xifan-api-cn.youlishipin.com";
const HEMA_ORIGIN: &str = "https://www.kuaikaw.cn";

fn http_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
            .timeout(Duration::from_secs(10))
            .gzip(true)
            .build()
            .expect("failed to build multi_source client")
    })
}

fn plain_text(raw: &str) -> String {
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"<[^>]*>").unwrap());
    re.replace_all(raw, "").trim().to_string()
}

fn safe_https(raw: &str) -> String {
    let s = raw.trim();
    if s.starts_with("https://") {
        s.to_string()
    } else {
        String::new()
    }
}

async fn xifan_get(path: &str, params: &[(&str, String)]) -> Result<Value, String> {
    let mut query: Vec<(&str, String)> = params.to_vec();
    query.push(("version", "2001001".to_string()));
    query.push(("androidVersionCode", "28".to_string()));
    let resp = http_client()
        .get(format!("{XIFAN_API}{path}"))
        .query(&query)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("西饭请求失败: {e}"))?;
    let data: Value = resp
        .json()
        .await
        .map_err(|e| format!("西饭响应解析失败: {e}"))?;
    if data.get("ret").and_then(|v| v.as_i64()) != Some(0) {
        return Err("西饭返回数据异常".to_string());
    }
    data.get("result")
        .cloned()
        .ok_or_else(|| "西饭未返回有效结果".to_string())
}

fn xifan_contents(result: &Value) -> Vec<&Value> {
    let mut out = Vec::new();
    if let Some(elements) = result.get("elements").and_then(|v| v.as_array()) {
        for el in elements {
            if let Some(contents) = el.get("contents").and_then(|v| v.as_array()) {
                for c in contents {
                    out.push(c);
                }
            }
        }
    }
    out
}

fn normalize_xifan_items(result: &Value) -> Vec<DramaItem> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for c in xifan_contents(result) {
        let Some(vo) = c.get("duanjuVo") else {
            continue;
        };
        let src = vo.get("source").and_then(|v| v.as_str()).unwrap_or("");
        let did = vo
            .get("duanjuId")
            .map(|v| {
                v.as_str()
                    .map(String::from)
                    .unwrap_or_else(|| v.to_string().trim_matches('"').to_string())
            })
            .unwrap_or_default();
        let title = plain_text(vo.get("title").and_then(|v| v.as_str()).unwrap_or(""));
        if src.is_empty() || did.is_empty() || title.is_empty() {
            continue;
        }
        let sid = format!("xifan:{src}:{did}");
        if !seen.insert(sid.clone()) {
            continue;
        }
        let ep_cnt = vo.get("total").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let tags = vo
            .get("categories")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(plain_text))
                    .filter(|s| !s.is_empty())
                    .take(4)
                    .collect()
            })
            .unwrap_or_default();
        out.push(DramaItem {
            series_id: sid,
            series_title: title,
            cover: safe_https(vo.get("coverImageUrl").and_then(|v| v.as_str()).unwrap_or("")),
            episode_count: ep_cnt,
            tags,
            episode_label: if ep_cnt > 0 {
                format!("共 {ep_cnt} 集")
            } else {
                String::new()
            },
            rank: None,
            heat: String::new(),
            url: String::new(),
            source: Some("xifan".to_string()),
        });
    }
    out
}

pub async fn browse_xifan(genre: &str, page: u32) -> Result<BrowseResponse, String> {
    let pg = page.max(1);
    let cat_res = xifan_get(
        "/xifan/drama/portalPage",
        &[("reqType", "duanjuCategory".to_string())],
    )
    .await?;
    let mut genres: Vec<(GenreOption, i64, i64)> = Vec::new();
    let mut seen = HashSet::new();
    for c in xifan_contents(&cat_res) {
        let Some(cat) = c.get("categoryItemVo") else {
            continue;
        };
        let subs: Vec<&Value> = cat
            .get("subCategories")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().collect())
            .unwrap_or_else(|| vec![cat]);
        for s in subs {
            let cid = s.get("categoryId").and_then(|v| v.as_i64()).unwrap_or(0);
            let label = plain_text(s.get("oppoCategory").and_then(|v| v.as_str()).unwrap_or(""));
            if cid <= 0 || label.is_empty() {
                continue;
            }
            let slug = format!("{cid}-{}", hex::encode(label.as_bytes()));
            if !seen.insert(slug.clone()) {
                continue;
            }
            let ver = s.get("version").and_then(|v| v.as_i64()).unwrap_or(1);
            genres.push((GenreOption { slug, label }, cid, ver));
        }
    }
    if genres.is_empty() {
        return Err("西饭暂无可用分类".to_string());
    }
    let selected = genres
        .iter()
        .find(|(g, _, _)| !genre.is_empty() && g.slug == genre)
        .or_else(|| genres.iter().find(|(g, _, _)| g.label == "都市"))
        .unwrap_or(&genres[0]);
    let list_res = xifan_get(
        "/xifan/drama/portalPage",
        &[
            ("reqType", "aggregationPage".to_string()),
            ("offset", ((pg - 1) * 30).to_string()),
            ("categoryId", selected.1.to_string()),
            ("categoryNames", selected.0.label.clone()),
            ("categoryVersion", selected.2.to_string()),
        ],
    )
    .await?;
    let results = normalize_xifan_items(&list_res);
    let has_more = list_res.get("hasMore").and_then(|v| v.as_bool()) == Some(true) && !results.is_empty();
    let total = results.len() as u32;
    Ok(BrowseResponse {
        success: true,
        results,
        page: pg,
        total,
        total_pages: if has_more { pg + 1 } else { pg },
        genres: genres.into_iter().map(|(g, _, _)| g).collect(),
        source_url: String::new(),
    })
}

pub async fn search_xifan(keyword: &str, page: u32) -> Result<SearchResponse, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Err("请输入搜索关键词".to_string());
    }
    let pg = page.max(1);
    let res = xifan_get(
        "/xifan/search/getSearchList",
        &[("keyword", kw.to_string()), ("pageIndex", pg.to_string())],
    )
    .await?;
    let results = normalize_xifan_items(&res);
    let has_more = res.get("hasMore").and_then(|v| v.as_bool()) == Some(true) && !results.is_empty();
    Ok(SearchResponse {
        success: true,
        keyword: kw.to_string(),
        results,
        page: pg,
        has_more,
        cursor: None,
    })
}

pub async fn get_xifan_detail(series_id: &str) -> Result<SeriesDetailResponse, String> {
    let parts: Vec<&str> = series_id.split(':').collect();
    if parts.len() != 3 || parts[0] != "xifan" {
        return Err("西饭剧集编号无效".to_string());
    }
    let res = xifan_get(
        "/xifan/drama/getDuanjuInfo",
        &[("source", parts[1].to_string()), ("duanjuId", parts[2].to_string())],
    )
    .await?;
    let title = plain_text(res.get("title").and_then(|v| v.as_str()).unwrap_or("未命名短剧"));
    let cover = safe_https(res.get("coverImageUrl").and_then(|v| v.as_str()).unwrap_or(""));
    let intro = plain_text(
        res.get("summary")
            .or_else(|| res.get("intro"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );
    let list = res
        .get("episodeList")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "西饭分集列表为空".to_string())?;
    let mut episodes: Vec<EpisodeItem> = list
        .iter()
        .enumerate()
        .filter_map(|(i, ep)| {
            let eid = ep
                .get("episodeId")
                .map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string().trim_matches('"').to_string()))?;
            let idx = ep.get("index").and_then(|v| v.as_u64()).unwrap_or((i + 1) as u64) as u32;
            let unlock = ep.get("unlock").and_then(|v| v.as_bool()).unwrap_or(false);
            let t = plain_text(ep.get("title").and_then(|v| v.as_str()).unwrap_or(""));
            Some(EpisodeItem {
                index: idx,
                vid: format!("{series_id}:{eid}"),
                title: if t.is_empty() { format!("第 {idx} 集") } else { t },
                cover: cover.clone(),
                web_available: Some(unlock),
            })
        })
        .collect();
    episodes.sort_by_key(|e| e.index);
    let total = episodes.len();
    Ok(SeriesDetailResponse {
        success: true,
        series_id: series_id.to_string(),
        series_title: title,
        cover,
        intro,
        episode_count: total as u32,
        total,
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
        tags: Vec::new(),
        actors: Vec::new(),
    })
}

pub async fn get_xifan_play_url(vid: &str) -> Result<PlayUrlResponse, String> {
    let parts: Vec<&str> = vid.split(':').collect();
    if parts.len() != 4 || parts[0] != "xifan" {
        return Err("西饭分集编号无效".to_string());
    }
    let res = xifan_get(
        "/xifan/drama/getDuanjuInfo",
        &[("source", parts[1].to_string()), ("duanjuId", parts[2].to_string())],
    )
    .await?;
    let ep = res
        .get("episodeList")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter().find(|x| {
                x.get("episodeId")
                    .map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string().trim_matches('"').to_string()))
                    .as_deref()
                    == Some(parts[3])
            })
        })
        .ok_or_else(|| "未找到该分集".to_string())?;
    if ep.get("unlock").and_then(|v| v.as_bool()) != Some(true) {
        return Err("该集暂需解锁，请在西饭官方端观看".to_string());
    }
    let url = safe_https(ep.get("playUrl").and_then(|v| v.as_str()).unwrap_or(""));
    if url.is_empty() {
        return Err("西饭未返回有效播放地址".to_string());
    }
    Ok(PlayUrlResponse {
        success: true,
        url,
        vid: vid.to_string(),
        source: "xifan".to_string(),
        codec: "h264".to_string(),
        has_spade_a: false,
        referer: String::new(),
        spade_a: None,
        local_path: None,
        width: 0,
        height: 0,
        definition: String::new(),
        quality_label: String::new(),
    })
}

fn parse_next_data(html: &str) -> Result<Value, String> {
    let re = Regex::new(r#"(?is)<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#).unwrap();
    let cap = re.captures(html).ok_or_else(|| "河马页面数据异常".to_string())?;
    let parsed: Value = serde_json::from_str(cap.get(1).unwrap().as_str())
        .map_err(|_| "河马目录数据解析失败".to_string())?;
    parsed
        .pointer("/props/pageProps")
        .cloned()
        .ok_or_else(|| "河马目录数据异常".to_string())
}

fn normalize_hema_books(books: Option<&Vec<Value>>) -> Vec<DramaItem> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let Some(arr) = books else {
        return out;
    };
    for b in arr {
        let bid = b
            .get("bookId")
            .map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string().trim_matches('"').to_string()))
            .unwrap_or_default();
        let title = plain_text(b.get("bookName").and_then(|v| v.as_str()).unwrap_or(""));
        if bid.is_empty() || title.is_empty() {
            continue;
        }
        let sid = format!("hema:{bid}");
        if !seen.insert(sid.clone()) {
            continue;
        }
        let ep_cnt = b.get("totalChapterNum").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let tags = b
            .get("bookTypeThree")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(plain_text))
                    .filter(|s| !s.is_empty())
                    .take(4)
                    .collect()
            })
            .unwrap_or_default();
        out.push(DramaItem {
            series_id: sid,
            series_title: title,
            cover: safe_https(b.get("coverWap").and_then(|v| v.as_str()).unwrap_or("")),
            episode_count: ep_cnt,
            tags,
            episode_label: if ep_cnt > 0 {
                format!("共 {ep_cnt} 集")
            } else {
                String::new()
            },
            rank: None,
            heat: String::new(),
            url: format!("{HEMA_ORIGIN}/drama/{bid}"),
            source: Some("hema".to_string()),
        });
    }
    out
}

async fn hema_get_html(path: &str) -> Result<String, String> {
    http_client()
        .get(format!("{HEMA_ORIGIN}{path}"))
        .header("Accept", "text/html")
        .header("pname", "www.kuaikaw.cn")
        .header("Origin", HEMA_ORIGIN)
        .header("Referer", format!("{HEMA_ORIGIN}/"))
        .send()
        .await
        .map_err(|e| format!("河马请求失败: {e}"))?
        .text()
        .await
        .map_err(|e| format!("河马读取失败: {e}"))
}

pub async fn browse_hema(genre: &str, page: u32) -> Result<BrowseResponse, String> {
    let pg = page.max(1);
    let slug = if genre.is_empty() { "0" } else { genre };
    let first_html = hema_get_html("/browse").await?;
    let first_data = parse_next_data(&first_html)?;
    let mut genres = Vec::new();
    let mut seen = HashSet::new();
    if let Some(arr) = first_data.get("typeThreeList").and_then(|v| v.as_array()) {
        for item in arr {
            let label = plain_text(item.get("name").and_then(|v| v.as_str()).unwrap_or(""));
            let ids: Vec<String> = item
                .get("typeThreeIds")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .map(|x| x.as_str().map(String::from).unwrap_or_else(|| x.to_string().trim_matches('"').to_string()))
                        .collect()
                })
                .unwrap_or_default();
            if ids.is_empty() || label.is_empty() {
                continue;
            }
            let s = ids.join("-");
            if s != "0" && seen.insert(s.clone()) {
                genres.push(GenreOption { slug: s, label });
            }
        }
    }
    let path = if slug == "0" && pg == 1 {
        "/browse".to_string()
    } else if pg > 1 {
        format!("/browse/{slug}/{pg}")
    } else {
        format!("/browse/{slug}")
    };
    let (html, data) = if path == "/browse" {
        (first_html, first_data)
    } else {
        let h = hema_get_html(&path).await?;
        let d = parse_next_data(&h)?;
        (h, d)
    };
    let results = normalize_hema_books(data.get("bookList").and_then(|v| v.as_array()));
    let next_marker = format!("/browse/{slug}/{}", pg + 1);
    let has_more = !results.is_empty() && html.contains(&next_marker);
    let total = results.len() as u32;
    Ok(BrowseResponse {
        success: true,
        results,
        page: pg,
        total,
        total_pages: if has_more { pg + 1 } else { pg },
        genres,
        source_url: format!("{HEMA_ORIGIN}{path}"),
    })
}

pub async fn search_hema(keyword: &str, page: u32) -> Result<SearchResponse, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Err("请输入搜索关键词".to_string());
    }
    let pg = page.max(1);
    let resp: Value = http_client()
        .post(format!("{HEMA_ORIGIN}/seo/video/6007"))
        .header("Accept", "application/json")
        .header("pname", "www.kuaikaw.cn")
        .header("Origin", HEMA_ORIGIN)
        .header("Referer", format!("{HEMA_ORIGIN}/"))
        .json(&serde_json::json!({ "sourceType": 1, "keyword": kw, "index": pg }))
        .send()
        .await
        .map_err(|e| format!("河马搜索失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("河马搜索解析失败: {e}"))?;
    if resp.get("retCode").and_then(|v| v.as_i64()) != Some(0) {
        return Err("河马搜索返回异常".to_string());
    }
    let data = resp.get("data").cloned().unwrap_or(Value::Null);
    let results = normalize_hema_books(data.get("bookList").and_then(|v| v.as_array()));
    let has_more = data.get("isMore").and_then(|v| v.as_i64()) == Some(1) && !results.is_empty();
    Ok(SearchResponse {
        success: true,
        keyword: kw.to_string(),
        results,
        page: pg,
        has_more,
        cursor: None,
    })
}

pub async fn get_hema_detail(series_id: &str) -> Result<SeriesDetailResponse, String> {
    let parts: Vec<&str> = series_id.split(':').collect();
    if parts.len() != 2 || parts[0] != "hema" {
        return Err("河马剧集编号无效".to_string());
    }
    let html = hema_get_html(&format!("/drama/{}", parts[1])).await?;
    let data = parse_next_data(&html)?;
    let info = data.get("bookInfoVo").cloned().unwrap_or(Value::Null);
    let title = plain_text(info.get("bookName").and_then(|v| v.as_str()).unwrap_or("未命名短剧"));
    let cover = safe_https(info.get("coverWap").and_then(|v| v.as_str()).unwrap_or(""));
    let intro = plain_text(
        info.get("introduction")
            .or_else(|| info.get("abstract"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );
    let mut episodes: Vec<EpisodeItem> = data
        .get("chapterList")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .filter_map(|(i, ep)| {
                    let cid = ep.get("chapterId").map(|v| {
                        v.as_str()
                            .map(String::from)
                            .unwrap_or_else(|| v.to_string().trim_matches('"').to_string())
                    })?;
                    let idx = ep
                        .get("chapterIndex")
                        .and_then(|v| v.as_u64())
                        .unwrap_or((i + 1) as u64) as u32;
                    let is_free = ep.get("isCharge").and_then(|v| v.as_str()) == Some("0");
                    let t = plain_text(ep.get("chapterName").and_then(|v| v.as_str()).unwrap_or(""));
                    Some(EpisodeItem {
                        index: idx,
                        vid: format!("{series_id}:{cid}"),
                        title: if t.is_empty() { format!("第 {idx} 集") } else { t },
                        cover: cover.clone(),
                        web_available: Some(is_free),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    episodes.sort_by_key(|e| e.index);
    let total = episodes.len();
    Ok(SeriesDetailResponse {
        success: true,
        series_id: series_id.to_string(),
        series_title: title,
        cover,
        intro,
        episode_count: total as u32,
        total,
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
        tags: Vec::new(),
        actors: Vec::new(),
    })
}

pub async fn get_hema_play_url(vid: &str) -> Result<PlayUrlResponse, String> {
    let parts: Vec<&str> = vid.split(':').collect();
    if parts.len() != 3 || parts[0] != "hema" {
        return Err("河马分集编号无效".to_string());
    }
    let html = hema_get_html(&format!("/drama/{}", parts[1])).await?;
    let data = parse_next_data(&html)?;
    let ep = data
        .get("chapterList")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter().find(|c| {
                c.get("chapterId")
                    .map(|v| {
                        v.as_str()
                            .map(String::from)
                            .unwrap_or_else(|| v.to_string().trim_matches('"').to_string())
                    })
                    .as_deref()
                    == Some(parts[2])
            })
        })
        .ok_or_else(|| "未找到该分集".to_string())?;
    if ep.get("isCharge").and_then(|v| v.as_str()) != Some("0") {
        return Err("该集暂需解锁，请在河马官方端观看".to_string());
    }
    let v720 = ep
        .pointer("/chapterVideoVo/mp4720p")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let vmp4 = ep
        .pointer("/chapterVideoVo/mp4")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let url = {
        let u = safe_https(v720);
        if u.is_empty() { safe_https(vmp4) } else { u }
    };
    if url.is_empty() {
        return Err("河马未返回有效播放地址".to_string());
    }
    Ok(PlayUrlResponse {
        success: true,
        url,
        vid: vid.to_string(),
        source: "hema".to_string(),
        codec: "h264".to_string(),
        has_spade_a: false,
        referer: format!("{HEMA_ORIGIN}/"),
        spade_a: None,
        local_path: None,
        width: 0,
        height: 0,
        definition: String::new(),
        quality_label: String::new(),
    })
}
