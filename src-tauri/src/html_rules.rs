//! 网页规则站 HTML 选择器与取值表达式解析模块（兼容 TVBox `selector&&attr||fallback` 语法）

use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use std::sync::OnceLock;
use url::Url;

/// 单条候选取值规则（CSS 选择器与按序尝试的属性名列表）
#[derive(Debug, Clone, PartialEq)]
pub struct RulePart {
    pub selector: String,
    pub args: Vec<String>,
}

/// 将规则表达式按 `||` 与 `&&` 拆分为候选分支列表
pub fn parse_rule(rule: Option<&str>) -> Vec<RulePart> {
    let Some(rule) = rule else {
        return Vec::new();
    };
    rule.split("||")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|part| {
            let segs: Vec<&str> = part.split("&&").map(str::trim).filter(|s| !s.is_empty()).collect();
            let selector = segs.first().copied().unwrap_or("").to_string();
            let mut args = Vec::new();
            for seg in segs.iter().skip(1) {
                for a in seg.split(',') {
                    let t = a.trim();
                    if !t.is_empty() {
                        args.push(t.to_string());
                    }
                }
            }
            RulePart { selector, args }
        })
        .collect()
}

/// 返回规则首分支的 CSS 选择器部分
pub fn rule_selector(rule: Option<&str>) -> String {
    parse_rule(rule)
        .into_iter()
        .next()
        .map(|p| p.selector)
        .unwrap_or_default()
}

/// 将相对 URL 或协议相对 URL 补全为绝对地址
pub fn absolutize(raw: &str, base: &str) -> String {
    let value = raw.trim();
    if value.is_empty() {
        return String::new();
    }
    let lower = value.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("data:") {
        return value.to_string();
    }
    if value.starts_with("//") {
        return format!("https:{value}");
    }
    Url::parse(base)
        .ok()
        .and_then(|b| b.join(value).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| value.to_string())
}

/// 折叠连续空白字符并去除首尾空格
pub fn collapse_ws(text: &str) -> String {
    static WS_RE: OnceLock<Regex> = OnceLock::new();
    WS_RE
        .get_or_init(|| Regex::new(r"\s+").unwrap())
        .replace_all(text, " ")
        .trim()
        .to_string()
}

/// 从单个元素读取指定属性或伪属性（`Text`/`Html`/`outerHtml`）
fn read_arg(el: ElementRef<'_>, arg: &str, base: &str) -> String {
    let key = arg.trim();
    let lower = key.to_ascii_lowercase();
    if lower == "text" || lower == "textnodes" {
        return collapse_ws(&el.text().collect::<String>());
    }
    if lower == "html" || lower == "innerhtml" {
        return el.inner_html().trim().to_string();
    }
    if lower == "outerhtml" {
        return el.html().trim().to_string();
    }
    let raw = el
        .value()
        .attr(key)
        .or_else(|| el.value().attr(&lower))
        .unwrap_or("")
        .trim();
    if raw.is_empty() {
        return String::new();
    }
    if lower == "href" || lower == "src" || lower.ends_with("src") || lower.ends_with("-url") {
        absolutize(raw, base)
    } else {
        raw.to_string()
    }
}

/// 在指定元素范围内按规则提取首个非空值
pub fn extract(el: ElementRef<'_>, rule: Option<&str>, base: &str, fallback: &[&str]) -> String {
    let parts = parse_rule(rule);
    let branches = if parts.is_empty() {
        vec![RulePart {
            selector: String::new(),
            args: fallback.iter().map(|s| s.to_string()).collect(),
        }]
    } else {
        parts
    };

    for part in branches {
        let target = if part.selector.is_empty() {
            Some(el)
        } else {
            Selector::parse(&part.selector)
                .ok()
                .and_then(|sel| el.select(&sel).next())
        };
        let Some(node) = target else {
            continue;
        };
        let args: Vec<&str> = if part.args.is_empty() {
            fallback.to_vec()
        } else {
            part.args.iter().map(String::as_str).collect()
        };
        for arg in args {
            let val = read_arg(node, arg, base);
            if !val.is_empty() {
                return val;
            }
        }
    }
    String::new()
}

/// 在指定作用域元素内按规则首选择器返回全部匹配子节点
pub fn select_all<'a>(scope: ElementRef<'a>, rule: Option<&str>) -> Vec<ElementRef<'a>> {
    let sel_str = rule_selector(rule);
    if sel_str.is_empty() {
        return Vec::new();
    }
    Selector::parse(&sel_str)
        .ok()
        .map(|sel| scope.select(&sel).collect())
        .unwrap_or_default()
}

/// 解析 HTML 文档并在根节点上匹配 CSS 选择器
pub fn select_doc<'a>(doc: &'a Html, selector: &str) -> Vec<ElementRef<'a>> {
    Selector::parse(selector.trim())
        .ok()
        .map(|sel| doc.select(&sel).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rules_and_extracts_attrs_with_fallback() {
        let html = Html::parse_fragment(
            r#"<div class="card"><a class="title" href="/detail/1.html"> 凡人修仙传 </a><img data-src="//img.example/a.jpg" /></div>"#,
        );
        let card = select_doc(&html, ".card")[0];
        assert_eq!(
            extract(card, Some(".missing&&Text||.title&&Text"), "https://site.example/", &["Text"]),
            "凡人修仙传"
        );
        assert_eq!(
            extract(card, Some("a&&href"), "https://site.example/search?wd=1", &["href"]),
            "https://site.example/detail/1.html"
        );
        assert_eq!(
            extract(card, Some("img&&data-src,src"), "https://site.example/", &["src"]),
            "https://img.example/a.jpg"
        );
    }
}
