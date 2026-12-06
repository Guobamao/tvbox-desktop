import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { ConfigSource, SourcePresetInfo } from '@shared/types'
import { addSource, listSources } from './sources'

/**
 * 网盘 4K 蜘蛛源推荐预设模板。
 *
 * 移除了旧版内置苹果 CMS 预设与首启自动安装逻辑：全新启动时进入引导页，
 * 由用户自行导入网盘蜘蛛订阅或手动点击添加此模板。
 *
 * 点「添加」时会把配置内容落到 <数据目录>/presets/<id>.json，
 * 而不是引用仓库里的 samples/，这样仓库删了、应用换台机器也能继续用。
 */
export interface SourcePreset {
  id: string
  name: string
  desc: string
  /** 给界面显示用：这个订阅里有几个站点 */
  siteCount: number
  /** 给界面显示用：这个订阅里有几个直播源 */
  liveCount: number
  config: {
    format: string
    name: string
    note: string
    sites: Record<string, unknown>[]
    lives: Record<string, unknown>[]
    tvboxDesktop?: Record<string, unknown>
  }
}

const NETDISK_4K_TEMPLATE: SourcePreset = {
  id: 'netdisk-4k',
  name: '4K 网盘蜘蛛源模板（玩偶 / 木偶 / 多多 / 花卷 / 虎斑 / 傻样 / 八零）',
  desc: '原生 TypeScript 蜘蛛模板，支持多备用域名自动故障切换与夸克/UC/阿里/百度网盘 4K 原画及转码播放。使用前请在「网盘账号」页扫码登录对应网盘。',
  siteCount: 7,
  liveCount: 0,
  config: {
    format: 'tvbox-desktop/1',
    name: '4K 网盘蜘蛛源模板',
    note: '原生网盘蜘蛛配置示例。每个站点可在 ext.site 中配置多个备用域名，主域名不可达时自动切换；若上游站更换域名，可在配置源中修改 ext.site 或在 data/spiders/ 放入外置 JS 规则热更新。',
    sites: [
      {
        key: 'wogg_4k',
        name: '玩偶 4K',
        type: 'netdisk_spider',
        api: 'csp_Wogg',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'wogg',
          site: [
            'https://www.wogg.live',
            'https://woggpan.888484.xyz',
            'https://wogg.xxooo.cf'
          ]
        }
      },
      {
        key: 'muou_4k',
        name: '木偶 4K',
        type: 'netdisk_spider',
        api: 'csp_Muou',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'fishcloud',
          site: [
            'https://www.muoua.top',
            'https://333.333291.xyz',
            'https://666.666291.xyz',
            'https://123.666291.xyz'
          ]
        }
      },
      {
        key: 'duoduo_4k',
        name: '多多 4K',
        type: 'netdisk_spider',
        api: 'csp_Duoduo',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'fishcloud',
          site: [
            'https://tv.yydsys.top',
            'https://tv.214521.xyz',
            'https://tv.yydsys.cc'
          ]
        }
      },
      {
        key: 'huajuan_4k',
        name: '花卷 4K',
        type: 'netdisk_spider',
        api: 'csp_Huajuan',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'fishcloud',
          site: [
            'https://www.hjzhencai.top',
            'https://www.huanjuanwp.shop'
          ]
        }
      },
      {
        key: 'huban_4k',
        name: '虎斑 4K',
        type: 'netdisk_spider',
        api: 'csp_Huban',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'fishcloud',
          site: [
            'http://xhban.xyz',
            'http://38.76.197.172:16969'
          ]
        }
      },
      {
        key: 'shayang_4k',
        name: '傻样 4K',
        type: 'netdisk_spider',
        api: 'csp_Shayang',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'fishcloud',
          site: [
            'http://xsayang.fun',
            'http://38.76.197.172:12521'
          ]
        }
      },
      {
        key: 'baling_4k',
        name: '八零 4K',
        type: 'netdisk_spider',
        api: 'csp_Baling',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        ext: {
          template: 'fishcloud',
          site: [
            'https://woog.430520.xyz',
            'https://woog.nxog.eu.org',
            'https://ogkk.nxog.eu.org'
          ]
        }
      }
    ],
    lives: [],
    tvboxDesktop: {
      home: {
        sections: [
          { title: '玩偶 4K · 推荐更新', site: 'wogg_4k' },
          { title: '木偶 4K · 推荐更新', site: 'muou_4k' },
          { title: '多多 4K · 推荐更新', site: 'duoduo_4k' }
        ]
      }
    }
  }
}

export const SOURCE_PRESETS: SourcePreset[] = [NETDISK_4K_TEMPLATE]

export function listPresets(): SourcePresetInfo[] {
  return SOURCE_PRESETS.map(({ id, name, desc, siteCount, liveCount }) => ({
    id,
    name,
    desc,
    siteCount,
    liveCount
  }))
}

/** 把预设落成数据目录里的一个本地配置文件，再注册成配置源 */
export async function addPreset(id: string): Promise<ConfigSource> {
  const preset = SOURCE_PRESETS.find((p) => p.id === id)
  if (!preset) throw new Error('没有这个内置订阅模板')

  const dir = join(app.getPath('userData'), 'presets')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${preset.id}.json`)
  writeFileSync(file, JSON.stringify(preset.config, null, 2), 'utf8')

  const existing = await listSources()
  const already = existing.find((s) => s.url === file)
  if (already) throw new Error('这个订阅模板已经添加过了')
  return addSource({ name: preset.name, url: file, kind: 'file' })
}

/** 同步本地内置预设文件时，用最新内置模板覆盖磁盘文件，避免版本升级后旧预设滞留 */
export function refreshPresetFile(url: string): string | null {
  const dir = join(app.getPath('userData'), 'presets')
  const norm = url.toLowerCase()
  const preset = SOURCE_PRESETS.find((p) => join(dir, `${p.id}.json`).toLowerCase() === norm)
  if (!preset) return null
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${preset.id}.json`), JSON.stringify(preset.config, null, 2), 'utf8')
  return preset.name
}

