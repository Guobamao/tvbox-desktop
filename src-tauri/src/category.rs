//! 分类浏览模块，按首页来源原始分类树生成大类/子分类目录并支持叶子分类展开与交错合并

use crate::cms::{as_array, build_cms_browse_url, build_cms_url, is_cms_ok, CmsQuery};
use crate::http::{parse_loose_json, HttpClient, RequestOptions};
use crate::search::cms_item_to_vod;
use crate::settings::get_settings;
use crate::sites::{get_sites, resolve_header};
use crate::sources::SourceManager;
use crate::spider::{spider_category, spider_home, DomainPool};
use crate::store::Store;
use crate::types::{
    CategoryBucket, CategoryPage, CategorySiteIds, CategorySub, Site, SiteClass, SiteSearchResult,
    Vod,
};
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 分类树缓存有效期（10 分钟）
const CLASS_TTL: Duration = Duration::from_secs(10 * 60);
/// 单页分类浏览默认返回上限
const PAGE_LIMIT: usize = 30;

/// 分类树缓存条目
struct ClassCacheEntry {
    at: Instant,
    classes: Vec<SiteClass>,
}

/// 分类缓存与代次号状态句柄
#[derive(Clone)]
pub struct CategoryCache {
    inner: Arc<Mutex<(u64, HashMap<String, ClassCacheEntry>)>>,
}

impl Default for CategoryCache {
    fn default() -> Self {
        Self::new()
    }
}

impl CategoryCache {
    /// 创建空的分类树缓存
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new((0, HashMap::new()))),
        }
    }

    /// 清空缓存并递增代次号以丢弃过期在途请求结果
    pub fn clear(&self) {
        let mut guard = self.inner.lock().unwrap();
        guard.0 += 1;
        guard.1.clear();
    }
}

/// 过滤非影视作品类垃圾分类名
fn is_skipped_class(name: &str) -> bool {
    static SKIP_RE: OnceLock<Regex> = OnceLock::new();
    SKIP_RE
        .get_or_init(|| Regex::new(r"(解说|演员|明星|资讯|新闻|预告|花絮|伦理|福利|写真|片花|榜单)").unwrap())
        .is_match(name)
}

/// 读取 JSON 节点中的字符串值并裁剪空白
fn field_str(raw: &Value, keys: &[&str]) -> String {
    for &k in keys {
        if let Some(v) = raw.get(k) {
            let s = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if !s.is_empty() {
                return s;
            }
        }
    }
    String::new()
}

/// 将接口返回的 `class` 数组归一化为 `SiteClass` 列表
pub fn normalize_classes(raw: Option<&Value>) -> Vec<SiteClass> {
    as_array(raw)
        .into_iter()
        .filter_map(|item| {
            let id = field_str(item, &["type_id", "id", "tid"]);
            let name = field_str(item, &["type_name", "name", "title"]);
            if id.is_empty() || name.is_empty() {
                return None;
            }
            let pid = field_str(item, &["type_pid", "pid"]);
            Some(SiteClass {
                id,
                name,
                pid: if pid.is_empty() { "0".into() } else { pid },
            })
        })
        .collect()
}

/// 递归收集指定分类节点下的全部叶子分类 ID
pub fn leaf_ids(classes: &[SiteClass], root_id: &str) -> Vec<String> {
    let children: Vec<&SiteClass> = classes.iter().filter(|c| c.pid == root_id).collect();
    if children.is_empty() {
        return vec![root_id.to_string()];
    }
    children
        .into_iter()
        .flat_map(|c| leaf_ids(classes, &c.id))
        .collect()
}

/// 加载并缓存单个站点的原始分类树
async fn load_classes(
    cache: &CategoryCache,
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    site: &Site,
) -> Vec<SiteClass> {
    let gen = {
        let guard = cache.inner.lock().unwrap();
        if let Some(entry) = guard.1.get(&site.key) {
            if entry.at.elapsed() < CLASS_TTL {
                return entry.classes.clone();
            }
        }
        guard.0
    };

    let classes = if site.site_type.is_spider() {
        spider_home(domains, sources, store, http, site)
            .await
            .map(|h| h.classes)
            .unwrap_or_default()
    } else {
        let url = build_cms_url(
            site,
            CmsQuery {
                ac: Some("list"),
                ..Default::default()
            },
        );
        let headers = resolve_header(sources, store, site, &url);
        let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
        match http
            .fetch_text(
                &url,
                RequestOptions {
                    headers,
                    timeout_secs: Some(timeout),
                    ..Default::default()
                },
            )
            .await
        {
            Ok(text) => parse_loose_json::<Value>(&text)
                .ok()
                .filter(is_cms_ok)
                .map(|v| normalize_classes(v.get("class")))
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    };

    let mut guard = cache.inner.lock().unwrap();
    // 期间若更换过配置源（代次变化），丢弃过期分类结果
    if guard.0 == gen {
        guard.1.insert(
            site.key.clone(),
            ClassCacheEntry {
                at: Instant::now(),
                classes: classes.clone(),
            },
        );
    }
    classes
}

/// 按当前选中首页来源的原始分类树生成大类与子分类目录
pub async fn list_categories(
    cache: &CategoryCache,
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
) -> Vec<CategoryBucket> {
    let settings = get_settings(store);
    let selected_key = settings
        .home_sites
        .first()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if selected_key.is_empty() {
        return Vec::new();
    }
    let Some(site) = get_sites(sources, domains, store).into_iter().find(|s| {
        s.key == selected_key
            && s.enabled
            && s.unsupported.is_none()
            && (s.site_type.is_cms() || s.site_type.is_spider())
    }) else {
        return Vec::new();
    };

    let classes = load_classes(cache, sources, domains, store, http, &site).await;
    if classes.is_empty() {
        return Vec::new();
    }

    let id_set: HashSet<&str> = classes.iter().map(|c| c.id.as_str()).collect();
    let mut children_by_pid: HashMap<&str, Vec<&SiteClass>> = HashMap::new();
    for c in &classes {
        if !c.pid.is_empty() && c.pid != "0" && id_set.contains(c.pid.as_str()) {
            children_by_pid.entry(c.pid.as_str()).or_default().push(c);
        }
    }

    let mut buckets = Vec::new();
    let mut seen_names = HashSet::new();
    for root in classes
        .iter()
        .filter(|c| c.pid.is_empty() || c.pid == "0" || !id_set.contains(c.pid.as_str()))
    {
        if root.name.is_empty() || is_skipped_class(&root.name) || !seen_names.insert(root.name.clone()) {
            continue;
        }
        let direct_children: Vec<&&SiteClass> = children_by_pid
            .get(root.id.as_str())
            .map(|v| {
                v.iter()
                    .filter(|c| !c.name.is_empty() && !is_skipped_class(&c.name))
                    .collect()
            })
            .unwrap_or_default();

        if !direct_children.is_empty() {
            let subs: Vec<CategorySub> = direct_children
                .into_iter()
                .filter_map(|child| {
                    let ids = leaf_ids(&classes, &child.id);
                    if ids.is_empty() {
                        return None;
                    }
                    Some(CategorySub {
                        name: child.name.clone(),
                        sites: vec![CategorySiteIds {
                            site_key: site.key.clone(),
                            site_name: site.name.clone(),
                            type_ids: ids,
                        }],
                    })
                })
                .collect();
            if !subs.is_empty() {
                buckets.push(CategoryBucket {
                    name: root.name.clone(),
                    subs,
                });
            }
        } else {
            buckets.push(CategoryBucket {
                name: root.name.clone(),
                subs: vec![CategorySub {
                    name: root.name.clone(),
                    sites: vec![CategorySiteIds {
                        site_key: site.key.clone(),
                        site_name: site.name.clone(),
                        type_ids: vec![root.id.clone()],
                    }],
                }],
            });
        }
    }
    buckets
}

/// 交替穿插多个子分类的影片列表并按 `vod_id` 去重
fn interleave(lists: &[Vec<Vod>]) -> Vec<Vod> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let depth = lists.iter().map(|l| l.len()).max().unwrap_or(0);
    for i in 0..depth {
        for list in lists {
            if let Some(vod) = list.get(i) {
                if seen.insert(vod.vod_id.clone()) {
                    out.push(vod.clone());
                }
            }
        }
    }
    out
}

/// 请求单个子分类在指定页码下的影片列表
async fn browse_one(
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    type_ids: &[String],
    page: usize,
) -> (SiteSearchResult, usize) {
    let started = Instant::now();
    if site.site_type.is_spider() {
        let tid = type_ids.first().map(String::as_str).unwrap_or("1");
        return match spider_category(domains, sources, store, http, site, tid, page).await {
            Ok(res) => {
                let ms = started.elapsed().as_millis() as u64;
                let list: Vec<Vod> = res.list.into_iter().take(PAGE_LIMIT).collect();
                let ok = !list.is_empty();
                let msg = if ok {
                    format!("返回 {} 条", list.len())
                } else {
                    "这个分类下没有返回内容".into()
                };
                (
                    SiteSearchResult {
                        site_key: site.key.clone(),
                        site_name: site.name.clone(),
                        ok,
                        ms,
                        message: msg,
                        list,
                    },
                    res.page_count,
                )
            }
            Err(e) => (
                SiteSearchResult {
                    site_key: site.key.clone(),
                    site_name: site.name.clone(),
                    ok: false,
                    ms: started.elapsed().as_millis() as u64,
                    message: e,
                    list: Vec::new(),
                },
                0,
            ),
        };
    }

    let url = build_cms_browse_url(site, "detail", type_ids, page);
    let headers = resolve_header(sources, store, site, &url);
    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let text = match http
        .fetch_text(
            &url,
            RequestOptions {
                headers,
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await
    {
        Ok(t) => t,
        Err(e) => {
            return (
                SiteSearchResult {
                    site_key: site.key.clone(),
                    site_name: site.name.clone(),
                    ok: false,
                    ms: started.elapsed().as_millis() as u64,
                    message: e,
                    list: Vec::new(),
                },
                0,
            );
        }
    };
    let ms = started.elapsed().as_millis() as u64;
    let payload: Value = match parse_loose_json(&text) {
        Ok(v) => v,
        Err(e) => {
            return (
                SiteSearchResult {
                    site_key: site.key.clone(),
                    site_name: site.name.clone(),
                    ok: false,
                    ms,
                    message: e,
                    list: Vec::new(),
                },
                0,
            );
        }
    };
    if !is_cms_ok(&payload) {
        let msg = payload
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("接口返回异常");
        return (
            SiteSearchResult {
                site_key: site.key.clone(),
                site_name: site.name.clone(),
                ok: false,
                ms,
                message: format!("接口返回异常：{msg}"),
                list: Vec::new(),
            },
            0,
        );
    }
    let list: Vec<Vod> = as_array(payload.get("list"))
        .into_iter()
        .take(PAGE_LIMIT)
        .map(|v| cms_item_to_vod(v, site))
        .collect();
    let reported = payload
        .get("pagecount")
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .map(|n| n as usize)
        .unwrap_or(0);
    let page_count = if reported > 0 {
        reported
    } else if !list.is_empty() {
        page + 1
    } else {
        page
    };
    let ok = !list.is_empty();
    let msg = if ok {
        format!("返回 {} 条", list.len())
    } else {
        "这个分类下没有返回内容".into()
    };
    (
        SiteSearchResult {
            site_key: site.key.clone(),
            site_name: site.name.clone(),
            ok,
            ms,
            message: msg,
            list,
        },
        page_count,
    )
}

/// 浏览指定大类及可选子分类的某一页
pub async fn browse_category(
    cache: &CategoryCache,
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    bucket: &str,
    sub: &str,
    page: usize,
) -> Result<CategoryPage, String> {
    let categories = list_categories(cache, sources, domains, store, http).await;
    let target = categories
        .iter()
        .find(|c| c.name == bucket)
        .ok_or_else(|| format!("没有找到「{bucket}」这个分类"))?;
    let picked: Vec<&CategorySub> = if sub.is_empty() {
        target.subs.iter().collect()
    } else {
        target.subs.iter().filter(|s| s.name == sub).collect()
    };
    if picked.is_empty() {
        return Err(format!("「{bucket}」下没有「{sub}」这个子分类"));
    }

    let all_sites = get_sites(sources, domains, store);
    let by_key: HashMap<String, Site> = all_sites.into_iter().map(|s| (s.key.clone(), s)).collect();

    let mut per_site: HashMap<String, (String, Vec<SiteSearchResult>, Vec<usize>)> = HashMap::new();
    for s in picked {
        for entry in &s.sites {
            let Some(site) = by_key.get(&entry.site_key) else {
                continue;
            };
            let (res, pc) = browse_one(sources, domains, store, http, site, &entry.type_ids, page).await;
            let slot = per_site
                .entry(entry.site_key.clone())
                .or_insert_with(|| (entry.site_name.clone(), Vec::new(), Vec::new()));
            slot.1.push(res);
            if pc > 0 {
                slot.2.push(pc);
            }
        }
    }

    let mut results = Vec::new();
    let mut site_depths = Vec::new();
    for (site_key, (site_name, items, depths)) in per_site {
        let lists: Vec<Vec<Vod>> = items
            .iter()
            .filter(|r| r.ok)
            .map(|r| r.list.clone())
            .collect();
        let merged: Vec<Vod> = interleave(&lists).into_iter().take(PAGE_LIMIT).collect();
        if merged.is_empty() {
            let first_err = items.into_iter().find(|r| !r.ok).unwrap_or(SiteSearchResult {
                site_key,
                site_name,
                ok: false,
                ms: 0,
                message: "这个分类下没有返回内容".into(),
                list: Vec::new(),
            });
            results.push(first_err);
            continue;
        }
        if let Some(&min_depth) = depths.iter().min() {
            site_depths.push(min_depth);
        }
        results.push(SiteSearchResult {
            site_key,
            site_name,
            ok: true,
            ms: items.iter().map(|r| r.ms).max().unwrap_or(0),
            message: format!("返回 {} 条", merged.len()),
            list: merged,
        });
    }

    let page_count = site_depths.into_iter().max().unwrap_or(page).max(page);
    Ok(CategoryPage {
        page,
        page_count,
        bucket: bucket.to_string(),
        sub: sub.to_string(),
        results,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_parent_class_to_leaf_ids() {
        let classes = vec![
            SiteClass { id: "1".into(), name: "电影".into(), pid: "0".into() },
            SiteClass { id: "6".into(), name: "动作片".into(), pid: "1".into() },
            SiteClass { id: "7".into(), name: "喜剧片".into(), pid: "1".into() },
        ];
        assert_eq!(leaf_ids(&classes, "1"), vec!["6".to_string(), "7".to_string()]);
        assert_eq!(leaf_ids(&classes, "6"), vec!["6".to_string()]);
    }
}
