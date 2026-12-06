import { useEffect, useState } from 'react'
import { NavLink, Route, Routes } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { Toasts } from '@/components/Toasts'
import { Icon } from '@/components/icons'
import { useApp } from '@/store/useApp'
import { Home } from '@/pages/Home'
import { Search } from '@/pages/Search'
import { Detail } from '@/pages/Detail'
import { Player } from '@/pages/Player'
import { Live } from '@/pages/Live'
import { Library } from '@/pages/Library'
import { Netdisk } from '@/pages/Netdisk'
import { Sites } from '@/pages/Sites'
import { Settings } from '@/pages/Settings'
import '@/styles/pages.css'

export default function App(): JSX.Element {
  const ready = useApp((s) => s.ready)
  const init = useApp((s) => s.init)
  const sources = useApp((s) => s.sources)

  useEffect(() => {
    void init()
  }, [init])

  if (!ready) {
    return (
      <div className="boot">
        <div className="boot-logo">T</div>
        <div className="boot-text">正在加载本地配置…</div>
      </div>
    )
  }

  const noSources = sources.length === 0

  return (
    <div className="app-shell">
      <Sidebar />
      <div className="app-main">
        <TopBar />
        <main className="app-content">
          <Routes>
            <Route path="/" element={noSources ? <FirstRun /> : <Home />} />
            <Route path="/search" element={<Search />} />
            <Route path="/detail/:siteKey/:vodId" element={<Detail />} />
            <Route path="/play/:siteKey/:vodId/:lineIndex/:epIndex" element={<Player />} />
            <Route path="/live" element={<Live />} />
            <Route path="/library" element={<Library />} />
            <Route path="/sites" element={<Sites />} />
            <Route path="/netdisk" element={<Netdisk />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={noSources ? <FirstRun /> : <Home />} />
          </Routes>
        </main>
      </div>
      <Toasts />
    </div>
  )
}

/** 首次启动：还没有任何配置源，直接引导到配置页而不是给一个空壳 */
function FirstRun(): JSX.Element {
  const presets = useApp((s) => s.presets)
  const addPreset = useApp((s) => s.addPreset)
  const [busy, setBusy] = useState('')

  return (
    <div className="page">
      <div className="first-run">
        <div className="first-run-logo">T</div>
        <h1 className="first-run-title">欢迎使用 TVBox Desktop</h1>
        <p className="first-run-desc">
          这是一个纯白极简的 Windows 4K 影视聚合客户端。不内置任何影视站点内容，
          请先在「网盘账号」扫码登录夸克 / UC / 阿里 / 百度网盘，再导入网盘蜘蛛订阅或添加下方 4K 模板，即可体验原画与转码播放。
        </p>
        <div className="first-run-actions">
          <NavLink to="/netdisk" className="btn btn-primary">
            前往网盘账号登录
          </NavLink>
          <NavLink to="/settings" className="btn">
            导入订阅配置
          </NavLink>
          <NavLink to="/sites" className="btn">
            查看影视源
          </NavLink>
        </div>

        {presets.length ? (
          <div className="first-run-presets">
            <div className="first-run-presets-title">或者一键添加 4K 网盘蜘蛛预设模板</div>
            {presets.map((preset) => (
              <div className="preset-row" key={preset.id}>
                <div className="grow">
                  <div className="list-row-title">{preset.name}</div>
                  <div className="list-row-sub">{preset.desc}</div>
                </div>
                <span className="tag tag-outline">
                  {preset.siteCount} 个站点
                  {preset.liveCount ? ` · ${preset.liveCount} 个直播源` : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy === preset.id}
                  onClick={async () => {
                    setBusy(preset.id)
                    await addPreset(preset.id)
                    setBusy('')
                  }}
                >
                  {busy === preset.id ? <span className="spin" /> : <Icon name="plus" size={13} />}
                  添加
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="first-run-steps">
          <div className="first-run-step">
            <span className="first-run-num">1</span>
            <div>
              <b>登录网盘账号</b>
              <div className="text-3 fs-12">在「网盘账号」扫码登录夸克 / UC / 阿里 / 百度网盘</div>
            </div>
          </div>
          <div className="first-run-step">
            <span className="first-run-num">2</span>
            <div>
              <b>导入 4K 蜘蛛订阅</b>
              <div className="text-3 fs-12">添加上方网盘预设模板，或导入自己的 JSON 订阅</div>
            </div>
          </div>
          <div className="first-run-step">
            <span className="first-run-num">3</span>
            <div>
              <b>搜索并 4K 播放</b>
              <div className="text-3 fs-12">按需单集转存不占空间，支持内嵌转码与外部 4K 硬解</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
