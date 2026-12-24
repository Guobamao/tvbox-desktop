//! 苹果CMS（MacCMS V10）接口 URL 构造与响应归一化工具

use crate::types::Site;
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;
use url::form_urlencoded;

/// CMS 接口查询参数
#[derive(Debug, Clone, Default)]
pub struct CmsQuery<'a> {
    pub ac: Option<&'a str>,
    pub wd: Option<&'a str>,
    pub pg: Option<usize>,
    pub t: Option<&'a str>,
    pub ids: Option<&'a str>,
}

/// 判断模板中是否含有任意已知占位符
fn has_any_placeholder(api: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"\{(ac|wd|kw|key|keyword|pg|page|t|type|typeid|class|ids|id|h)\}").unwrap()
    });
    re.is_match(api)
}

/// 对字符串做 URL 编码
fn encode(val: &str) -> String {
    form_urlencoded::byte_serialize(val.as_bytes()).collect()
}

/// 根据基地址模式或占位符模板模式构建 CMS 请求地址
pub fn build_cms_url(site: &Site, query: CmsQuery<'_>) -> String {
    static AC_RE: OnceLock<Regex> = OnceLock::new();
    static WD_RE: OnceLock<Regex> = OnceLock::new();
    static PG_RE: OnceLock<Regex> = OnceLock::new();
    static T_RE: OnceLock<Regex> = OnceLock::new();
    static IDS_RE: OnceLock<Regex> = OnceLock::new();
    static H_RE: OnceLock<Regex> = OnceLock::new();
    static HAS_IDS_RE: OnceLock<Regex> = OnceLock::new();

    let api = site.api.as_str();
    let mut url = api.to_string();
    let mut templated = false;

    let slots: [(&Regex, Option<String>); 5] = [
        (AC_RE.get_or_init(|| Regex::new(r"\{ac\}").unwrap()), query.ac.map(encode)),
        (
            WD_RE.get_or_init(|| Regex::new(r"\{(wd|kw|key|keyword)\}").unwrap()),
            query.wd.map(encode),
        ),
        (
            PG_RE.get_or_init(|| Regex::new(r"\{(pg|page)\}").unwrap()),
            query.pg.map(|p| p.to_string()),
        ),
        (
            T_RE.get_or_init(|| Regex::new(r"\{(t|type|typeid|class)\}").unwrap()),
            query.t.map(encode),
        ),
        (
            IDS_RE.get_or_init(|| Regex::new(r"\{(ids|id)\}").unwrap()),
            query.ids.map(encode),
        ),
    ];

    for (re, val) in slots {
        if re.is_match(&url) {
            templated = true;
            let rep = val.as_deref().unwrap_or("");
            url = re.replace_all(&url, rep).into_owned();
        }
    }

    if templated {
        let mut out = H_RE
            .get_or_init(|| Regex::new(r"\{h\}").unwrap())
            .replace_all(&url, "")
            .into_owned();
        // 模板未提供 {ids} 槽位时，详情请求仍须追加 ids 参数
        if let Some(ids) = query.ids {
            if !HAS_IDS_RE
                .get_or_init(|| Regex::new(r"[?&]ids=").unwrap())
                .is_match(&out)
            {
                let sep = if out.contains('?') {
                    if out.ends_with('?') || out.ends_with('&') {
                        ""
                    } else {
                        "&"
                    }
                } else {
                    "?"
                };
                out = format!("{out}{sep}ids={}", encode(ids));
            }
        }
        return out;
    }

    let mut ser = form_urlencoded::Serializer::new(String::new());
    if let Some(ac) = query.ac {
        ser.append_pair("ac", ac);
    }
    if let Some(wd) = query.wd {
        ser.append_pair("wd", wd);
    }
    if let Some(pg) = query.pg {
        ser.append_pair("pg", &pg.to_string());
    }
    if let Some(t) = query.t.filter(|s| !s.is_empty()) {
        ser.append_pair("t", t);
    }
    if let Some(ids) = query.ids {
        ser.append_pair("ids", ids);
    }
    let qs = ser.finish();
    if qs.is_empty() {
        return api.to_string();
    }
    let sep = if api.contains('?') {
        if api.ends_with('?') || api.ends_with('&') {
            ""
        } else {
            "&"
        }
    } else {
        "?"
    };
    format!("{api}{sep}{qs}")
}

/// 构造分类浏览请求 URL，模板式接口仅填充首个叶子分类 ID
pub fn build_cms_browse_url(site: &Site, ac: &str, types: &[String], pg: usize) -> String {
    let api = site.api.as_str();
    if has_any_placeholder(api) {
        return build_cms_url(
            site,
            CmsQuery {
                ac: Some(ac),
                t: types.first().map(String::as_str),
                pg: Some(pg),
                ..Default::default()
            },
        );
    }
    let mut ser = form_urlencoded::Serializer::new(String::new());
    ser.append_pair("ac", ac);
    for t in types.iter().filter(|s| !s.is_empty()) {
        ser.append_pair("t", t);
    }
    ser.append_pair("pg", &pg.to_string());
    let qs = ser.finish();
    let sep = if api.contains('?') {
        if api.ends_with('?') || api.ends_with('&') {
            ""
        } else {
            "&"
        }
    } else {
        "?"
    };
    format!("{api}{sep}{qs}")
}

/// 判断 CMS 接口响应码是否表示成功
pub fn is_cms_ok(payload: &Value) -> bool {
    let Some(obj) = payload.as_object() else {
        return false;
    };
    match obj.get("code") {
        None | Some(Value::Null) => true,
        Some(v) => {
            let s = match v {
                Value::String(s) => s.to_ascii_lowercase(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => return false,
            };
            s.is_empty() || matches!(s.as_str(), "1" | "true" | "ok" | "success" | "200")
        }
    }
}

/// 将数组或单个对象值统一转换为切片数组
pub fn as_array(value: Option<&Value>) -> Vec<&Value> {
    match value {
        Some(Value::Array(arr)) => arr.iter().collect(),
        Some(v @ Value::Object(_)) => vec![v],
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::SiteType;
    use serde_json::json;

    fn site_with(api: &str) -> Site {
        Site {
            key: "s".into(),
            name: "测试".into(),
            site_type: SiteType::Code(3),
            api: api.into(),
            ext: None,
            jar: None,
            searchable: true,
            quick_search: true,
            filterable: true,
            player_type: 1,
            categories: None,
            style: None,
            header: None,
            timeout: None,
            source_id: "src".into(),
            source_name: "源".into(),
            enabled: true,
            rules: None,
            spider_template: None,
            sites: None,
            active_site: None,
            health: None,
            unsupported: None,
        }
    }

    #[test]
    fn builds_base_and_template_cms_urls() {
        let base = site_with("https://cms.example/api.php/provide/vod");
        assert_eq!(
            build_cms_url(
                &base,
                CmsQuery {
                    ac: Some("detail"),
                    wd: Some("凡人"),
                    pg: Some(1),
                    ..Default::default()
                }
            ),
            "https://cms.example/api.php/provide/vod?ac=detail&wd=%E5%87%A1%E4%BA%BA&pg=1"
        );

        let tpl = site_with("https://cms.example/api?ac={ac}&t={t}&pg={pg}&wd={wd}");
        assert_eq!(
            build_cms_url(
                &tpl,
                CmsQuery {
                    ac: Some("detail"),
                    ids: Some("42"),
                    ..Default::default()
                }
            ),
            "https://cms.example/api?ac=detail&t=&pg=&wd=&ids=42"
        );
        assert!(is_cms_ok(&json!({ "code": 1 })));
        assert!(is_cms_ok(&json!({ "code": "ok" })));
        assert!(!is_cms_ok(&json!({ "code": 0, "msg": "err" })));
    }
}
