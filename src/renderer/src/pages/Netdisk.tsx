import { useEffect, useState } from 'react'
import type { NetdiskAccountStatus, NetdiskProviderId, NetdiskSettings } from '@shared/types'
import { QrLoginModal } from '@/components/QrLoginModal'
import { Switch } from '@/components/Switch'
import { Icon } from '@/components/icons'
import { useApp } from '@/store/useApp'
import { formatBytes, relativeTime } from '@/utils/format'

export function Netdisk(): JSX.Element {
  const accounts = useApp((s) => s.netdiskAccounts)
  const refreshNetdisk = useApp((s) => s.refreshNetdisk)
  const settings = useApp((s) => s.settings)
  const updateSettings = useApp((s) => s.updateSettings)
  const notify = useApp((s) => s.notify)

  const [checking, setChecking] = useState<string>('')
  const [cleaning, setCleaning] = useState<string>('')
  const [modal, setModal] = useState<{
    provider: NetdiskProviderId
    name: string
    mode: 'qr' | 'manual'
  } | null>(null)

  const [draft, setDraft] = useState<NetdiskSettings>(
    settings?.netdisk ?? {
      cacheDirName: 'TVBoxDesktop_Cache',
      maxCacheFiles: 10,
      cleanOnQuit: true,
      preferTranscodeEmbedded: true
    }
  )

  useEffect(() => {
    if (settings?.netdisk) setDraft(settings.netdisk)
  }, [settings?.netdisk])

  useEffect(() => {
    void refreshNetdisk()
  }, [refreshNetdisk])

  const check = async (provider?: NetdiskProviderId): Promise<void> => {
    setChecking(provider ?? 'all')
    try {
      const next = await window.api.netdisk.check(provider)
      useApp.setState({ netdiskAccounts: next })
      notify(provider ? '账号状态已更新' : '全部网盘状态检测完成', 'success')
    } catch (err) {
      notify((err as Error).message, 'danger')
    } finally {
      setChecking('')
    }
  }

  const clean = async (provider?: NetdiskProviderId): Promise<void> => {
    setCleaning(provider ?? 'all')
    try {
      const res = await window.api.netdisk.cleanCache(provider)
      await refreshNetdisk()
      if (res.errors.length) {
        notify(`已清理 ${res.removed} 个缓存文件（部分失败：${res.errors[0]}）`, 'warn')
      } else {
        notify(`已清理 ${res.removed} 个临时转存文件`, 'success')
      }
    } catch (err) {
      notify((err as Error).message, 'danger')
    } finally {
      setCleaning('')
    }
  }

  const logout = async (acc: NetdiskAccountStatus): Promise<void> => {
    if (!window.confirm(`确定退出「${acc.name}」登录并清除本地凭证吗？`)) return
    const next = await window.api.netdisk.logout(acc.provider)
    useApp.setState({ netdiskAccounts: next })
    notify(`已退出${acc.name}`, 'success')
  }

  const copyConfig = async (acc: NetdiskAccountStatus): Promise<void> => {
    try {
      const res = await window.api.netdisk.copyConfig(acc.provider)
      notify(`已复制${res.label}（${res.length} 字符），请妥善保管勿泄露`, 'success')
    } catch (err) {
      notify((err as Error).message, 'danger')
    }
  }

  const exportConfig = async (): Promise<void> => {
    try {
      const res = await window.api.netdisk.exportConfig()
      if (res.canceled) return
      notify(`已导出 ${res.count} 个网盘配置到 ${res.filePath}`, 'success')
    } catch (err) {
      notify((err as Error).message, 'danger')
    }
  }

  const importConfig = async (): Promise<void> => {
    try {
      const res = await window.api.netdisk.importConfig()
      if (res.canceled) return
      useApp.setState({ netdiskAccounts: res.accounts })
      if (res.imported.length) {
        notify(
          `已导入：${res.imported.join('、')}${res.skipped.length ? `（跳过 ${res.skipped.length} 项）` : ''}`,
          'success'
        )
      } else {
        notify('文件中没有可导入的有效网盘凭证', 'warn')
      }
    } catch (err) {
      notify(`导入失败：${(err as Error).message}`, 'danger')
    }
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(settings?.netdisk)
  const primary = accounts.filter((a) => a.supported)
  const extensions = accounts.filter((a) => !a.supported)

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">网盘账号</div>
          <div className="page-sub">
            扫码或粘贴凭证登录主流 4K 网盘；浏览详情不转存，播放单集按需缓存并自动防爆盘清理
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm" onClick={() => void importConfig()}>
            <Icon name="folder" size={14} /> 导入配置
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void exportConfig()}>
            <Icon name="download" size={14} /> 导出配置
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(checking)}
            onClick={() => void check()}
          >
            {checking === 'all' ? <span className="spin" /> : <Icon name="refresh" size={14} />} 检测全部状态
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(cleaning)}
            onClick={() => void clean()}
          >
            {cleaning === 'all' ? <span className="spin" /> : <Icon name="trash" size={14} />} 一键清理缓存
          </button>
        </div>
      </div>

      <div className="netdisk-grid">
        {primary.map((acc) => {
          const pct =
            acc.totalBytes && acc.totalBytes > 0 && acc.usedBytes !== undefined
              ? Math.min(100, Math.round((acc.usedBytes / acc.totalBytes) * 100))
              : null
          return (
            <div className="panel panel-body-pad netdisk-card" key={acc.provider}>
              <div className="netdisk-card-head">
                <div className="hstack" style={{ gap: 8 }}>
                  <span
                    className={`dot ${
                      acc.loggedIn ? 'ok' : acc.expired ? 'bad' : ''
                    }`}
                  />
                  <span className="list-row-title">{acc.name}</span>
                  {acc.vipType ? <span className="tag tag-accent">{acc.vipType}</span> : null}
                </div>
                {acc.loggedIn ? (
                  <span className="tag tag-success">已登录</span>
                ) : acc.expired ? (
                  <span className="tag tag-danger">已过期</span>
                ) : (
                  <span className="tag tag-outline">未登录</span>
                )}
              </div>

              <div className="netdisk-card-body">
                {acc.loggedIn || acc.expired ? (
                  <>
                    <div className="fs-13">
                      账号：<b>{acc.nickname || '已认证用户'}</b>
                      {acc.credentialHint ? (
                        <span className="text-3 fs-12 mono" style={{ marginLeft: 8 }}>
                          {acc.credentialHint}
                        </span>
                      ) : null}
                    </div>
                    {pct !== null ? (
                      <div>
                        <div className="hstack fs-12 text-3" style={{ justifyContent: 'space-between' }}>
                          <span>空间使用</span>
                          <span className="mono">
                            {formatBytes(acc.usedBytes)} / {formatBytes(acc.totalBytes)} ({pct}%)
                          </span>
                        </div>
                        <div className="space-bar">
                          <span style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    ) : null}
                    <div className="fs-12 text-3">
                      缓存文件：{acc.cacheFileCount} 个（/{acc.cacheDirName}）
                      {acc.checkedAt ? ` · 检测于 ${relativeTime(acc.checkedAt)}` : ''}
                    </div>
                    {acc.error ? <div className="fs-12 text-danger">{acc.error}</div> : null}
                  </>
                ) : (
                  <div className="fs-13 text-3">
                    登录后即可直接浏览{acc.name} 4K 分享目录并获取原画直链 / 官方转码流。
                  </div>
                )}
              </div>

              <div className="netdisk-card-foot">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setModal({ provider: acc.provider, name: acc.name, mode: 'qr' })}
                >
                  <Icon name="qrcode" size={13} /> {acc.loggedIn ? '重新扫码' : '扫码登录'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setModal({ provider: acc.provider, name: acc.name, mode: 'manual' })}
                >
                  手动配置
                </button>
                {(acc.loggedIn || acc.expired || acc.credentialHint) && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void copyConfig(acc)}
                    >
                      <Icon name="link" size={13} /> 复制配置
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={checking === acc.provider}
                      onClick={() => void check(acc.provider)}
                    >
                      检测
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={cleaning === acc.provider}
                      onClick={() => void clean(acc.provider)}
                    >
                      清缓存
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => void logout(acc)}
                    >
                      退出
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <section className="section" style={{ marginTop: 24 }}>
        <div className="section-head">
          <div className="section-title">防爆盘与 4K 播放策略</div>
          <div className="section-more">{dirty ? '有未保存的修改' : '已保存'}</div>
        </div>
        <div className="panel panel-body-pad">
          <div className="form-row">
            <div className="field">
              <label>临时转存目录名</label>
              <input
                className="input mono"
                value={draft.cacheDirName}
                onChange={(e) => setDraft({ ...draft, cacheDirName: e.target.value })}
              />
              <div className="field-hint">播放单集时会在网盘根目录创建此目录存放临时文件</div>
            </div>
            <div className="field" style={{ maxWidth: 220 }}>
              <label>最大缓存文件数（FIFO 淘汰）</label>
              <input
                className="input"
                type="number"
                min={1}
                max={100}
                value={draft.maxCacheFiles}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    maxCacheFiles: Math.max(1, Math.min(100, Number(e.target.value) || 10))
                  })
                }
              />
              <div className="field-hint">超出数量自动删除最早转存的文件，防止撑爆网盘</div>
            </div>
            <div className="field">
              <label>退出应用自动清缓存</label>
              <div className="hstack" style={{ paddingTop: 6, gap: 10 }}>
                <Switch
                  checked={draft.cleanOnQuit}
                  onChange={(v) => setDraft({ ...draft, cleanOnQuit: v })}
                />
                <span className="fs-13 text-2">{draft.cleanOnQuit ? '退出时自动清理' : '仅手动/超限清理'}</span>
              </div>
            </div>
            <div className="field">
              <label>内嵌播放 MKV/HEVC 策略</label>
              <div className="hstack" style={{ paddingTop: 6, gap: 10 }}>
                <Switch
                  checked={draft.preferTranscodeEmbedded}
                  onChange={(v) => setDraft({ ...draft, preferTranscodeEmbedded: v })}
                />
                <span className="fs-13 text-2">
                  {draft.preferTranscodeEmbedded ? '内嵌优先官方转码流（外部播放器仍用 4K 原画）' : '始终默认原画'}
                </span>
              </div>
            </div>
          </div>
          <div className="hstack" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!dirty}
              onClick={() => void updateSettings({ netdisk: draft }).then(() => notify('策略已保存', 'success'))}
            >
              保存策略
            </button>
          </div>
        </div>
      </section>

      {extensions.length ? (
        <section className="section" style={{ marginTop: 20 }}>
          <div className="section-head">
            <div className="section-title">扩展预留网盘</div>
            <div className="section-more">已预留 Provider 接口，后续版本可直接接入</div>
          </div>
          <div className="panel">
            <div className="list">
              {extensions.map((ext) => (
                <div className="list-row" key={ext.provider}>
                  <div className="list-row-main">
                    <div className="list-row-title">
                      {ext.name}
                      <span className="tag tag-outline">预留扩展</span>
                    </div>
                    <div className="list-row-sub">已支持链接识别并在详情页提示，待接入认证与取链协议</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      {modal ? (
        <QrLoginModal
          provider={modal.provider}
          providerName={modal.name}
          initialMode={modal.mode}
          onClose={() => setModal(null)}
          onSuccess={(acc) => {
            setModal(null)
            void refreshNetdisk()
            notify(`${acc?.name ?? modal.name} 登录成功`, 'success')
          }}
        />
      ) : null}
    </div>
  )
}
