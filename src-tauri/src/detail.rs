//! 影片详情抓取与 CMS 播放线路/剧集拆分模块

use crate::cms::{as_array, build_cms_url, is_cms_ok, CmsQuery};
use crate::html_rules::{collapse_ws, extract, select_all, select_doc};
use crate::http::{parse_loose_json, HttpClient, RequestOptions};
use crate::netdisk::NetdiskManager;
use crate::search::cms_item_to_vod;
use crate::settings::get_settings;
use crate::sites::{get_site, resolve_header};
use crate::sources::SourceManager;
use crate::spider::{spider_detail, DomainPool};
use crate::store::Store;
use crate::types::{Episode, Line, Site, VodDetail};
use regex::Regex;
use scraper::Html;
use serde_json::Value;
use std::sync::OnceLock;

/// 解析苹果CMS `vod_play_from` / `vod_play_url` 为线路与剧集列表
pub fn parse_lines(from: &str, url: &str, note: &str) -> Vec<Line> {
    let froms: Vec<&str> = from.split("$$$").collect();
    let groups: Vec<&str> = url.split("$$$").collect();
    let notes: Vec<&str> = note.split("$$$").collect();
    let mut lines = Vec::new();

    for (gi, group) in groups.iter().enumerate() {
        let name = froms
            .get(gi)
            .copied()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| notes.get(gi).copied().filter(|s| !s.trim().is_empty()))
            .map(str::trim)
            .map(str::to_string)
            .unwrap_or_else(|| format!("线路{}", gi + 1));

        let mut episodes = Vec::new();
        for segment in group.split('#') {
            let seg = segment.trim();
            if seg.is_empty() {
                continue;
            }
            let (ep_name, ep_url) = match seg.find('$') {
                Some(idx) => (seg[..idx].trim(), seg[idx + 1..].trim()),
                None => ("", seg),
            };
            if ep_url.is_empty() {
                continue;
            }
            let index = episodes.len();
            episodes.push(Episode {
                name: if ep_name.is_empty() {
                    format!("第{}集", index + 1)
                } else {
                    ep_name.to_string()
                },
                url: ep_url.to_string(),
                index,
                size: None,
                provider: None,
            });
        }
        if !episodes.is_empty() {
            lines.push(Line { name, episodes });
        }
    }
    lines
}

/// 去除文本中的 HTML 标签
fn strip_html_tags(input: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    TAG_RE
        .get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
        .replace_all(input, "")
        .trim()
        .to_string()
}

/// 获取苹果CMS 站点影片详情
async fn detail_cms(
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    vod_id: &str,
) -> Result<VodDetail, String> {
    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let url = build_cms_url(
        site,
        CmsQuery {
            ac: Some("detail"),
            ids: Some(vod_id),
            ..Default::default()
        },
    );
    let headers = resolve_header(sources, store, site, &url);
    let text = http
        .fetch_text(
            &url,
            RequestOptions {
                headers,
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await?;
    let payload: Value = parse_loose_json(&text)?;
    if !is_cms_ok(&payload) {
        let msg = payload
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("code 非成功");
        return Err(format!("接口返回异常：{msg}"));
    }
    let raw = as_array(payload.get("list"))
        .into_iter()
        .next()
        .ok_or_else(|| "接口没有返回该影片的详情".to_string())?;
    let base = cms_item_to_vod(raw, site);
    let content = raw
        .get("vod_content")
        .or_else(|| raw.get("vod_blurb"))
        .and_then(Value::as_str)
        .map(strip_html_tags)
        .unwrap_or_default();
    let from = raw.get("vod_play_from").and_then(Value::as_str).unwrap_or("");
    let play_url = raw.get("vod_play_url").and_then(Value::as_str).unwrap_or("");
    let note = raw.get("vod_play_note").and_then(Value::as_str).unwrap_or("");

    Ok(VodDetail {
        vod_id: base.vod_id,
        vod_name: base.vod_name,
        vod_pic: base.vod_pic,
        vod_remarks: base.vod_remarks,
        vod_year: base.vod_year,
        vod_area: base.vod_area,
        vod_actor: base.vod_actor,
        vod_director: base.vod_director,
        type_name: base.type_name,
        vod_score: base.vod_score,
        vod_content: content,
        site_key: base.site_key,
        site_name: base.site_name,
        source_id: base.source_id,
        lines: parse_lines(from, play_url, note),
        netdisk_notices: None,
    })
}

/// 获取网页规则站影片详情
async fn detail_html(
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    vod_id: &str,
) -> Result<VodDetail, String> {
    if !vod_id.to_ascii_lowercase().starts_with("http") {
        return Err("该网页规则站没有解析出可用的详情页地址".to_string());
    }
    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let headers = resolve_header(sources, store, site, vod_id);
    let text = http
        .fetch_text(
            vod_id,
            RequestOptions {
                headers,
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await?;
    let doc = Html::parse_document(&text);
    let rules = site.rules.clone().unwrap_or_default();
    let scope = select_doc(&doc, "body")
        .into_iter()
        .next()
        .unwrap_or_else(|| doc.root_element());

    let name = {
        let n = extract(scope, rules.detail_name.as_deref(), vod_id, &["Text"]);
        if !n.is_empty() {
            n
        } else {
            select_doc(&doc, "h1")
                .into_iter()
                .next()
                .or_else(|| select_doc(&doc, "title").into_iter().next())
                .map(|el| collapse_ws(&el.text().collect::<String>()))
                .unwrap_or_default()
        }
    };
    let content = collapse_ws(&extract(
        scope,
        rules.detail_content.as_deref(),
        vod_id,
        &["Text"],
    ));
    let pic = extract(
        scope,
        rules.pic.as_deref(),
        vod_id,
        &["data-src", "data-original", "src"],
    );

    let mut lines = Vec::new();
    let containers = select_all(scope, rules.play_list.as_deref());
    if !containers.is_empty() && rules.play_item.is_some() {
        for (i, node) in containers.into_iter().enumerate() {
            let mut episodes = Vec::new();
            for a in select_all(node, rules.play_item.as_deref()) {
                let url = a.value().attr("href").unwrap_or("").trim();
                if url.is_empty() {
                    continue;
                }
                let label = collapse_ws(&a.text().collect::<String>());
                let index = episodes.len();
                episodes.push(Episode {
                    name: if label.is_empty() {
                        format!("第{}集", index + 1)
                    } else {
                        label
                    },
                    url: url.to_string(),
                    index,
                    size: None,
                    provider: None,
                });
            }
            if !episodes.is_empty() {
                let label = node
                    .value()
                    .attr("data-name")
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("线路{}", i + 1));
                lines.push(Line {
                    name: label,
                    episodes,
                });
            }
        }
    }
    if lines.is_empty() && rules.play_item.is_some() {
        let mut episodes = Vec::new();
        for a in select_all(scope, rules.play_item.as_deref()) {
            let url = a.value().attr("href").unwrap_or("").trim();
            if url.is_empty() {
                continue;
            }
            let label = collapse_ws(&a.text().collect::<String>());
            let index = episodes.len();
            episodes.push(Episode {
                name: if label.is_empty() {
                    format!("第{}集", index + 1)
                } else {
                    label
                },
                url: url.to_string(),
                index,
                size: None,
                provider: None,
            });
        }
        if !episodes.is_empty() {
            lines.push(Line {
                name: "默认线路".to_string(),
                episodes,
            });
        }
    }

    if name.is_empty() && lines.is_empty() {
        return Err("详情页没有解析出内容，规则可能已失效".to_string());
    }

    Ok(VodDetail {
        vod_id: vod_id.to_string(),
        vod_name: if name.is_empty() { vod_id.to_string() } else { name },
        vod_pic: pic,
        vod_remarks: String::new(),
        vod_year: String::new(),
        vod_area: String::new(),
        vod_actor: String::new(),
        vod_director: String::new(),
        type_name: String::new(),
        vod_score: String::new(),
        vod_content: content,
        site_key: site.key.clone(),
        site_name: site.name.clone(),
        source_id: site.source_id.clone(),
        lines,
        netdisk_notices: None,
    })
}

/// 根据站点类型分发并获取影片详情
pub async fn get_vod_detail(
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    netdisk: &NetdiskManager,
    site_key: &str,
    vod_id: &str,
) -> Result<VodDetail, String> {
    let site = get_site(sources, domains, store, site_key)
        .ok_or_else(|| "站点不存在或已被禁用".to_string())?;
    if let Some(reason) = &site.unsupported {
        return Err(reason.clone());
    }
    if vod_id.is_empty() {
        return Err("缺少影片 id".to_string());
    }
    if site.site_type.is_spider() {
        return spider_detail(domains, sources, store, http, netdisk, &site, vod_id).await;
    }
    if site.site_type.is_cms() {
        return detail_cms(sources, store, http, &site, vod_id).await;
    }
    if site.site_type.is_html() {
        return detail_html(sources, store, http, &site, vod_id).await;
    }
    Err("该类型暂不支持获取详情".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_maccms_play_lines_and_episodes() {
        let lines = parse_lines(
            "线路A$$$线路B",
            "第1集$https://a/1.m3u8#第2集$https://a/2.m3u8$$$正片$https://b/1.mp4",
            "",
        );
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].name, "线路A");
        assert_eq!(lines[0].episodes.len(), 2);
        assert_eq!(lines[0].episodes[1].url, "https://a/2.m3u8");
        assert_eq!(lines[1].name, "线路B");
        assert_eq!(lines[1].episodes[0].name, "正片");
    }
}
