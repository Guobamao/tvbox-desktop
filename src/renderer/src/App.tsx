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
  const [openHomePicker, setOpenHomePicker] = useState(false)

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
  const homeElement = noSources ? (
    <FirstRun onPresetSynced={() => setOpenHomePicker(true)} />
  ) : (
    <Home
      autoOpenPicker={openHomePicker}
      onPickerAutoOpened={() => setOpenHomePicker(false)}
    />
  )

  return (
    <div className="app-shell">
      <Sidebar />
      <div className="app-main">
        <TopBar />
        <main className="app-content">
          <Routes>
            <Route path="/" element={homeElement} />
            <Route path="/search" element={<Search />} />
            <Route path="/detail/:siteKey/:vodId" element={<Detail />} />
            <Route path="/play/:siteKey/:vodId/:lineIndex/:epIndex" element={<Player />} />
            <Route path="/live" element={<Live />} />
            <Route path="/library" element={<Library />} />
            <Route path="/sites" element={<Sites />} />
            <Route path="/netdisk" element={<Netdisk />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={homeElement} />
          </Routes>
        </main>
      </div>
      <Toasts />
    </div>
  )
}

/** 首次启动：还没有任何配置源，引导用户先导入订阅或一键添加内置模板 */
function FirstRun({ onPresetSynced }: { onPresetSynced: () => void }): JSX.Element {
  const presets = useApp((s) => s.presets)
  const addPreset = useApp((s) => s.addPreset)
  const [busy, setBusy] = useState('')

  return (
    <div className="page">
      <div className="first-run">
        <div className="first-run-logo">T</div>
        <h1 className="first-run-title">欢迎使用 TVBox Desktop</h1>
        <p className="first-run-desc">
          不内置任何影视站点内容。添加配置源即可开始搜索与观看；如需播放 4K 网盘资源，可再前往「网盘账号」扫码登录。
        </p>
        <div className="first-run-actions">
          <NavLink to="/settings" className="btn btn-primary">
            导入订阅配置
          </NavLink>
          <NavLink to="/netdisk" className="btn">
            登录网盘账号（可选）
          </NavLink>
        </div>

        {presets.length ? (
          <div className="first-run-presets">
            <div className="first-run-presets-title">或者一键添加内置影视源</div>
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
                    try {
                      await addPreset(preset.id)
                      if (useApp.getState().sites.some((s) => s.enabled && !s.unsupported)) {
                        onPresetSynced()
                      }
                    } finally {
                      setBusy('')
                    }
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
              <b>添加配置源</b>
              <div className="text-3 fs-12">一键添加上方内置影视源，或前往设置导入自己的订阅 / 本地 JSON</div>
            </div>
          </div>
          <div className="first-run-step">
            <span className="first-run-num">2</span>
            <div>
              <b>登录网盘账号（可选）</b>
              <div className="text-3 fs-12">在「网盘账号」扫码登录夸克 / UC / 阿里 / 百度网盘，解锁 4K 原画播放</div>
            </div>
          </div>
          <div className="first-run-step">
            <span className="first-run-num">3</span>
            <div>
              <b>搜索并开始观看</b>
              <div className="text-3 fs-12">支持多源聚合搜索、广告过滤、弹幕与外部播放器硬解</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
