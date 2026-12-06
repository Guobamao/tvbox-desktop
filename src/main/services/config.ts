import { app } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import type {
  ConfigSource,
  HeaderRule,
  HtmlRules,
  LiveSource,
  ParseItem,
  ParsedConfig,
  Site,
  SiteType
} from '@shared/types'
import { fetchJson } from './http'

/**
 * 配置解析层：同时吃 TVBox 兼容方言与本项目简洁方言。
 * 设计原则是「只做覆盖不做新增语义」——扩展字段对安卓 TVBox 无副作用。
 */

const STRING_TYPE_MAP: Record<string, SiteType> = {
  cms: 3,
  maccms: 3,
  apple: 3,
  apples: 3,
  '苹果cms': 3,
  api: 4,
  json: 4,
  html: 1,
  web: 1,
  rule: 1,
  rules: 1,
  page: 1,
  spider: 0,
  jar: 0,
  aggregate: 0,
  other: 2,
  netdisk_spider: 'netdisk_spider',
  netdisk: 'netdisk_spider',
  pan: 'netdisk_spider',
  js_spider: 'js_spider',
  js: 'js_spider',
  t4: 't4'
}

/** 内置 csp_* 蜘蛛名到原生模板名的映射（不区分大小写） */
const CSP_TEMPLATE_MAP: Record<string, string> = {
  csp_wogg: 'wogg',
  csp_wogg4k: 'wogg',
  csp_woggpan: 'wogg',
  csp_fishcloud: 'fishcloud',
  csp_muou: 'fishcloud',
  csp_mogg: 'fishcloud',
  csp_labi: 'fishcloud',
  csp_zhizhen: 'fishcloud',
  csp_duoduo: 'fishcloud',
  csp_erxiao: 'fishcloud',
  csp_huban: 'fishcloud',
  csp_huajuan: 'fishcloud',
  csp_shayang: 'fishcloud',
  csp_baling: 'fishcloud',
  csp_ouge: 'fishcloud',
  csp_xiaomi: 'fishcloud'
}

/** 稳定短哈希，用于在没有 key 时生成站点标识 */
function shortHash(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

function normalizeHttpUrl(raw: string): string {
  const s = raw.trim().replace(/\/+$/, '')
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  if (/^[\w.-]+\.[a-z]{2,}/i.test(s)) return `https://${s}`
  return ''
}

function parseExtObject(rawExt: unknown): Record<string, any> | null {
  if (!rawExt) return null
  if (typeof rawExt === 'object' && !Array.isArray(rawExt)) return rawExt as Record<string, any>
  if (typeof rawExt === 'string') {
    const trimmed = rawExt.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, any>
        }
      } catch {
        // 不是 JSON 字符串，继续按纯字符串处理
      }
    }
  }
  return null
}

/** 解析 ext.site / ext.domains / ext 中的多备用域名数组（主域名在前，去重） */
export function parseExtSites(rawExt: unknown, rawApi = ''): string[] {
  const candidates: string[] = []
  const pushVal = (v: unknown): void => {
    if (!v) return
    if (Array.isArray(v)) {
      for (const item of v) pushVal(item)
      return
    }
    if (typeof v === 'string') {
      for (const part of v.split(/[,\n|;]+/)) {
        const u = normalizeHttpUrl(part)
        if (u) candidates.push(u)
      }
    }
  }

  const extObj = parseExtObject(rawExt)
  if (extObj) {
    pushVal(extObj.site)
    pushVal(extObj.sites)
    pushVal(extObj.domains)
    pushVal(extObj.domain)
    pushVal(extObj.url)
  } else if (typeof rawExt === 'string') {
    const trimmed = rawExt.trim()
    if (/^https?:\/\//i.test(trimmed) || /^[\w.-]+\.[a-z]{2,}/i.test(trimmed)) {
      pushVal(trimmed)
    }
  }

  // 若 api 本身也是 http(s) 地址且 ext 没给域名（如某些 T4/网盘改写），兜底收进列表
  if (!candidates.length && /^https?:\/\//i.test(rawApi)) {
    const u = normalizeHttpUrl(rawApi)
    if (u) candidates.push(u)
  }

  return Array.from(new Set(candidates))
}

function findLocalJsSpider(candidates: string[]): string | undefined {
  try {
    const dir = join(app.getPath('userData'), 'spiders')
    if (!existsSync(dir)) return undefined
    for (const raw of candidates) {
      const base = raw.trim().replace(/\.js$/i, '')
      if (!base) continue
      const name = `${base}.js`
      if (existsSync(join(dir, name))) return name
    }
  } catch {
    // 单元测试或 app 未就绪时忽略
  }
  return undefined
}

function normalizeApi(raw: string): string {
  const api = (raw ?? '').trim()
  if (!api) return ''
  if (/^https?:\/\//i.test(api)) return api
  if (/^(proxy|file|assets|clan|to)`?:\/\//i.test(api)) return api
  if (/^csp_/i.test(api) || /\.js$/i.test(api)) return api
  // 形如 cms1.example.com/api.php/provide/vod/ 的裸域名
  if (/^[\w.-]+\.[a-z]{2,}/i.test(api)) return `https://${api}`
  return api
}

function resolveSpiderClassification(
  rawType: unknown,
  api: string,
  key: string,
  extObj: Record<string, any> | null,
  rules?: HtmlRules
): { type: SiteType; spiderTemplate?: string; unsupported?: string } {
  const apiLower = api.trim().toLowerCase()
  const extTemplate =
    typeof extObj?.template === 'string' ? extObj.template.trim().toLowerCase() : undefined
  const isCspApi = /^csp_/i.test(apiLower)
  const typeKey = typeof rawType === 'string' ? rawType.trim().toLowerCase() : ''

  // 1. 显式外置 JS 规则或 .js 路径
  if (typeKey === 'js_spider' || typeKey === 'js' || /\.js(\?|$)/i.test(apiLower)) {
    const jsName = /\.js$/i.test(api) ? api : findLocalJsSpider([api, key])
    return { type: 'js_spider', spiderTemplate: jsName || api }
  }

  // 2. 显式 T4 远程协议
  if (typeKey === 't4') {
    return { type: 't4' }
  }

  // 3. 原生网盘蜘蛛：显式声明 netdisk_spider / ext.template / 命中 csp_* 模板
  if (typeKey === 'netdisk_spider' || typeKey === 'netdisk' || typeKey === 'pan') {
    const tpl = extTemplate || CSP_TEMPLATE_MAP[apiLower] || 'fishcloud'
    return { type: 'netdisk_spider', spiderTemplate: tpl }
  }

  // 4. 修正 TVBox 中 type: 3 + api: csp_* 的历史误判（绝不能当成苹果 CMS）
  if (isCspApi) {
    if (extTemplate && (extTemplate === 'wogg' || extTemplate === 'fishcloud')) {
      return { type: 'netdisk_spider', spiderTemplate: extTemplate }
    }
    const mappedTpl = CSP_TEMPLATE_MAP[apiLower]
    if (mappedTpl) {
      return { type: 'netdisk_spider', spiderTemplate: mappedTpl }
    }
    const localJs = findLocalJsSpider([api, key])
    if (localJs) {
      return { type: 'js_spider', spiderTemplate: localJs }
    }
    return {
      type: 0,
      unsupported: `该站点为未适配的 Java Spider（${api}），桌面端不依赖 .jar/.so`
    }
  }

  // 5. 若 ext.template 指定了已知模板，也视为网盘蜘蛛
  if (extTemplate === 'wogg' || extTemplate === 'fishcloud') {
    return { type: 'netdisk_spider', spiderTemplate: extTemplate }
  }

  // 6. 传统站点类型归类（苹果CMS / 网页规则 / CMS变体 / 未知）
  if (typeof rawType === 'number' && [0, 1, 2, 3, 4].includes(rawType)) {
    return { type: rawType as SiteType }
  }
  if (typeKey) {
    const mapped = STRING_TYPE_MAP[typeKey]
    if (mapped !== undefined) return { type: mapped }
    const asNum = Number(typeKey)
    if (Number.isInteger(asNum) && asNum >= 0 && asNum <= 4) {
      return { type: asNum as SiteType }
    }
    return { type: 2 }
  }
  if (rules && (rules.list || rules.search)) return { type: 1 }
  if (/provide\/vod|api\.php|\/vod\//i.test(api)) return { type: 3 }
  if (api) return { type: 4 }
  return { type: 2 }
}

function flag(raw: unknown, fallback = false): boolean {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw === 'boolean') return raw
  const n = Number(raw)
  if (!Number.isNaN(n)) return n !== 0
  const s = String(raw).toLowerCase()
  return s === 'true' || s === 'yes' || s === '1'
}

function normalizeRules(raw: unknown): HtmlRules | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = r[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return undefined
  }
  const rules: HtmlRules = {
    list: pick('list', 'vodList', 'listRule'),
    name: pick('name', 'vodName', 'title'),
    link: pick('link', 'vodLink', 'href'),
    pic: pick('pic', 'vodPic', 'image'),
    remarks: pick('remarks', 'vodRemarks', 'note'),
    search: pick('search', 'searchUrl'),
    detailName: pick('detailName'),
    detailContent: pick('detailContent', 'content'),
    playList: pick('playList', 'playFrom'),
    playItem: pick('playItem', 'playUrl')
  }
  const cleaned = Object.fromEntries(
    Object.entries(rules).filter(([, v]) => typeof v === 'string' && v)
  ) as HtmlRules
  return Object.keys(cleaned).length ? cleaned : undefined
}

export interface SiteNormalizeContext {
  sourceId: string
  sourceName: string
  defaults?: { timeout?: number; header?: Record<string, string> }
}

export function normalizeSite(input: unknown, ctx: SiteNormalizeContext): Site | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, any>
  const name = String(raw.name ?? raw.title ?? '').trim()
  const api = normalizeApi(String(raw.api ?? raw.url ?? raw.ext?.api ?? ''))
  if (!name && !api) return null

  const extObj = parseExtObject(raw.ext)
  const rules = normalizeRules(raw.rules ?? extObj?.rules)
  const key = String(raw.key ?? raw.id ?? `csp_${shortHash(`${name}|${api}`)}`).trim()
  const classified = resolveSpiderClassification(raw.type, api, key, extObj, rules)
  const type = classified.type
  const sites =
    type === 'netdisk_spider' || type === 'js_spider'
      ? parseExtSites(raw.ext, /^https?:\/\//i.test(api) ? api : '')
      : undefined

  const site: Site = {
    key,
    name: name || key,
    type,
    api,
    ext: typeof raw.ext === 'string' ? raw.ext : raw.ext ? JSON.stringify(raw.ext) : undefined,
    jar: typeof raw.jar === 'string' ? raw.jar : undefined,
    searchable: flag(raw.searchable, true),
    quickSearch: flag(raw.quickSearch, flag(raw.searchable, true)),
    filterable: flag(raw.filterable, type === 3 || type === 4 || type === 'netdisk_spider' || type === 't4'),
    playerType: Number(raw.playerType ?? 1) || 1,
    categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
    style:
      raw.style && typeof raw.style === 'object'
        ? { type: raw.style.type, ratio: Number(raw.style.ratio) || undefined }
        : undefined,
    header: {
      ...(ctx.defaults?.header ?? {}),
      ...(raw.header && typeof raw.header === 'object' ? raw.header : {})
    },
    timeout: Number(raw.timeout) || ctx.defaults?.timeout,
    sourceId: ctx.sourceId,
    sourceName: ctx.sourceName,
    enabled: flag(raw.enabled, true),
    rules,
    spiderTemplate: classified.spiderTemplate,
    sites: sites?.length ? sites : undefined
  }
  if (!Object.keys(site.header ?? {}).length) delete site.header

  // 桌面端不支持的能力，显式标注原因，UI 上灰显而不是静默丢弃
  if (classified.unsupported) {
    site.unsupported = classified.unsupported
    site.searchable = false
    site.quickSearch = false
  } else if (type === 'netdisk_spider') {
    if (!site.sites?.length) {
      site.unsupported = '网盘蜘蛛缺少站点域名（请在 ext.site 配置至少一个网址）'
      site.searchable = false
      site.quickSearch = false
    }
  } else if (type === 'js_spider') {
    if (!site.spiderTemplate && !site.api) {
      site.unsupported = '缺少外置 JS 规则路径'
      site.searchable = false
      site.quickSearch = false
    }
  } else if (type === 't4') {
    if (!/^https?:\/\//i.test(site.api)) {
      site.unsupported = 'T4 站点需要 http(s):// 接口地址'
      site.searchable = false
      site.quickSearch = false
    }
  } else if (!site.api || /^(proxy|assets|file|clan|to):/i.test(site.api)) {
    site.unsupported = '该站点依赖内置 Spider 或本地资源，桌面端无法直接请求'
    site.searchable = false
    site.quickSearch = false
  } else if (type === 0) {
    site.unsupported = '需要配套 Spider（jar/dex），桌面端无法运行'
    site.searchable = false
    site.quickSearch = false
  } else if (type === 2) {
    site.unsupported = '未知站点类型，暂不支持'
    site.searchable = false
    site.quickSearch = false
  }
  return site
}

function normalizeParses(raw: unknown): ParseItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item): ParseItem | null => {
      if (!item || typeof item !== 'object') return null
      const p = item as Record<string, any>
      const url = String(p.url ?? '').trim()
      if (!url) return null
      return {
        name: String(p.name ?? '未命名解析'),
        type: Number(p.type ?? 1) || 1,
        url,
        ext: p.ext
      }
    })
    .filter((x): x is ParseItem => x !== null)
}

function normalizeLives(raw: unknown): LiveSource[] {
  if (!Array.isArray(raw)) return []
  const out: LiveSource[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({ name: '直播源', type: 0, url: item })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const l = item as Record<string, any>
    const url = String(l.url ?? '').trim()
    if (!url || /^(proxy|assets|clan|file|to):/i.test(url)) continue
    out.push({
      name: String(l.name ?? '直播源'),
      type: l.type ?? 0,
      url,
      epg: l.epg ? String(l.epg) : undefined
    })
  }
  return out
}

function normalizeHeaderRules(raw: unknown): HeaderRule[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item): HeaderRule | null => {
      if (!item || typeof item !== 'object') return null
      const h = item as Record<string, any>
      if (!h.host || !h.header) return null
      return { host: String(h.host), header: h.header as Record<string, string> }
    })
    .filter((x): x is HeaderRule => x !== null)
}

/** 把任意一份配置 JSON 归一化成内部结构 */
export function parseConfig(rawInput: unknown, ctx: SiteNormalizeContext): ParsedConfig {
  const raw = (rawInput ?? {}) as Record<string, any>
  const ext = (raw.tvboxDesktop ?? {}) as Record<string, any>
  const settings = (raw.settings ?? {}) as Record<string, any>

  const defaults = {
    timeout: Number(ext.timeout ?? settings.timeout ?? ctx.defaults?.timeout) || undefined,
    header: {
      ...(ctx.defaults?.header ?? {}),
      ...(raw.header && typeof raw.header === 'object' ? raw.header : {})
    }
  }

  const sitesRaw = Array.isArray(raw.sites) ? raw.sites : []
  const seen = new Set<string>()
  const sites: Site[] = []
  for (const item of sitesRaw) {
    const site = normalizeSite(item, { ...ctx, defaults })
    if (!site) continue
    if (seen.has(site.key)) continue
    seen.add(site.key)
    sites.push(site)
  }

  return {
    name: String(raw.name ?? ext.name ?? ctx.sourceName ?? '未命名配置'),
    notice: raw.notice ? String(raw.notice) : undefined,
    sites,
    parses: normalizeParses(raw.parses),
    lives: normalizeLives(raw.lives),
    flags: Array.isArray(raw.flags) ? raw.flags.map(String) : [],
    headers: normalizeHeaderRules(raw.headers ?? settings.headers),
    theme: (raw.theme ?? ext.theme) as ParsedConfig['theme'],
    externalPlayer: (raw.externalPlayer ?? ext.externalPlayer) as ParsedConfig['externalPlayer'],
    home: (raw.home ?? ext.home) as ParsedConfig['home'],
    raw: rawInput
  }
}

/** 拉取（或读取本地）一份配置源，返回归一化结果 */
export async function loadConfigSource(
  source: Pick<ConfigSource, 'id' | 'name' | 'url' | 'kind'>,
  timeout = 20
): Promise<ParsedConfig> {
  let json: unknown
  if (source.kind === 'file') {
    const text = await fs.readFile(source.url, 'utf-8')
    json = JSON.parse(text.replace(/^\uFEFF/, ''))
  } else {
    json = await fetchJson(source.url, { timeout })
  }
  return parseConfig(json, { sourceId: source.id, sourceName: source.name, defaults: { timeout } })
}
