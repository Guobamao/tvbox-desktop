import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { EmptyState } from '@/components/EmptyState'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/icons'
import { mergeResults, useApp } from '@/store/useApp'

/** 跨详情页往返保留搜索页筛选、滚动位置与已处理的强制刷新标记 */
const savedSearchUi = {
  wd: '',
  siteFilter: null as string | null,
  scrollTop: 0,
  handledForce: 0
}

export function Search(): JSX.Element {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const sites = useApp((s) => s.sites)
  const search = useApp((s) => s.search)
  const runSearch = useApp((s) => s.runSearch)
  const clearSearch = useApp((s) => s.clearSearch)
  const filterCommentary = useApp((s) => s.settings?.filterCommentary ?? true)
  const updateSettings = useApp((s) => s.updateSettings)

  const wdParam = params.get('wd') ?? ''
  const forceToken = (location.state as { forceSearch?: number } | null)?.forceSearch ?? 0
  const [siteFilter, setSiteFilter] = useState<string | null>(() =>
    savedSearchUi.wd === wdParam ? savedSearchUi.siteFilter : null
  )

  const usable = useMemo(
    () => sites.filter((s) => s.enabled && s.searchable && !s.unsupported),
    [sites]
  )

  useEffect(() => {
    if (wdParam) {
      savedSearchUi.wd = wdParam
      savedSearchUi.siteFilter = siteFilter
    }
  }, [wdParam, siteFilter])

  // 顶部搜索框进来时自动开搜；从详情页返回相同关键词且已有缓存结果时直接复用，不重搜
  useEffect(() => {
    if (!wdParam || !usable.length) return
    const isForced = forceToken > 0 && forceToken !== savedSearchUi.handledForce
    const cur = useApp.getState().search
    const hasReusableCache = cur.wd === wdParam && (cur.running || cur.results.length > 0)

    if (isForced || !hasReusableCache) {
      if (isForced) savedSearchUi.handledForce = forceToken
      savedSearchUi.wd = wdParam
      savedSearchUi.siteFilter = null
      savedSearchUi.scrollTop = 0
      setSiteFilter(null)
      document.querySelector('.app-content')?.scrollTo({ top: 0 })
      void runSearch(wdParam)
    } else {
      savedSearchUi.wd = wdParam
      setSiteFilter(savedSearchUi.siteFilter)
      const targetTop = savedSearchUi.scrollTop
      if (targetTop > 0) {
        requestAnimationFrame(() => {
          const container = document.querySelector('.app-content')
          if (container) container.scrollTop = targetTop
        })
      }
    }
  }, [wdParam, usable.length, forceToken, runSearch])

  // 记录搜索结果页滚动位置，返回时可回到原位
  useEffect(() => {
    if (!wdParam) return
    const container = document.querySelector('.app-content')
    if (!container) return
    const onScroll = (): void => {
      savedSearchUi.scrollTop = container.scrollTop
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      savedSearchUi.scrollTop = container.scrollTop
      container.removeEventListener('scroll', onScroll)
    }
  }, [wdParam])

  const { merged, hidden } = useMemo(
    () =>
      mergeResults(search.results, {
        keyword: search.wd,
        filterCommentary
      }),
    [search.results, search.wd, filterCommentary]
  )

  const visible = useMemo(() => {
    if (!siteFilter) return merged
    return merged.flatMap((v) => {
      if (!v.allSiteKeys.includes(siteFilter)) return []
      const picked =
        v.siteKey === siteFilter ? v : v.alternatives.find((a) => a.siteKey === siteFilter)
      if (!picked) return []
      return [{ ...picked, vod_pic: picked.vod_pic || v.vod_pic, allSiteKeys: [picked.siteKey], alternatives: [] }]
    })
  }, [merged, siteFilter])

  const okSites = search.results.filter((r) => r.ok)
  const failedSites = search.results.filter((r) => !r.ok)
  const hitCount = okSites.reduce((sum, r) => sum + r.list.length, 0)
  const progressTotal = search.total || usable.length

  function clearResults(): void {
    savedSearchUi.wd = ''
    savedSearchUi.siteFilter = null
    savedSearchUi.scrollTop = 0
    clearSearch()
    setSiteFilter(null)
    setParams({}, { replace: true })
  }

  function refreshSearch(): void {
    if (!wdParam || !usable.length) return
    savedSearchUi.wd = wdParam
    savedSearchUi.siteFilter = null
    savedSearchUi.scrollTop = 0
    setSiteFilter(null)
    document.querySelector('.app-content')?.scrollTo({ top: 0 })
    void runSearch(wdParam)
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="page-title">聚合搜索</div>
          <div className="page-sub">
            {wdParam
              ? `「${search.wd || wdParam}」· ${okSites.length}/${progressTotal} 个站点有响应 · 命中 ${hitCount} 条 · 合并后 ${merged.length} 部${
                  hidden ? ` · 已挡掉 ${hidden} 条解说` : ''
                }`
              : '在顶部搜索框输入片名即可聚合搜索全部已启用影视源'}
          </div>
        </div>
        <div className="page-actions">
          {search.running ? (
            <span className="text-3 fs-13 hstack" style={{ gap: 8 }}>
              <span className="spin" />
              正在搜索 {search.done}/{progressTotal}
            </span>
          ) : null}
          {wdParam ? (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={search.running}
                onClick={refreshSearch}
              >
                <Icon name="refresh" size={13} /> 重新搜索
              </button>
              <button type="button" className="btn btn-sm" onClick={clearResults}>
                清空结果
              </button>
            </>
          ) : null}
          <button
            type="button"
            className={`chip ${filterCommentary ? 'active' : ''}`}
            title="隐藏「XX解说 / 一口气看完」这类和正片同名的二创短片"
            onClick={() => void updateSettings({ filterCommentary: !filterCommentary })}
          >
            <Icon name="filter" size={13} /> 过滤解说
            {hidden ? <span className="chip-count">{hidden}</span> : null}
          </button>
        </div>
      </div>

      {!usable.length ? (
        <EmptyState
          icon={<Icon name="screen-off" size={26} />}
          title="没有可用的影视源"
          desc="先到「设置」导入配置源，再到「影视源」页启用对应站点。"
          actions={
            <Link className="btn btn-primary" to="/sites">
              前往影视源
            </Link>
          }
        />
      ) : !wdParam ? (
        <EmptyState
          icon={<Icon name="search" size={26} />}
          title="输入片名开始聚合搜索"
          desc="分类浏览已合并到首页，可直接去首页按类型挑选影片。"
          actions={
            <Link className="btn btn-primary" to="/">
              返回首页
            </Link>
          }
        />
      ) : (
        <>
          <div className="chips" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className={`chip ${siteFilter === null ? 'active' : ''}`}
              onClick={() => setSiteFilter(null)}
            >
              全部站点
              <span className="chip-count">{merged.length}</span>
            </button>
            {search.results.map((r) => (
              <button
                key={r.siteKey}
                type="button"
                className={`chip ${siteFilter === r.siteKey ? 'active' : ''}`}
                onClick={() => setSiteFilter(siteFilter === r.siteKey ? null : r.siteKey)}
                title={r.ok ? `用时 ${r.ms}ms` : r.message}
              >
                <span className={`dot ${r.ok && r.list.length ? 'ok' : r.ok ? '' : 'bad'}`} />
                {r.siteName}
                <span className="chip-count">{r.list.length}</span>
              </button>
            ))}
          </div>

          {search.running || search.results.length ? (
            visible.length ? (
              <div className="poster-grid">
                {visible.map((vod) => (
                  <VodCard key={`${vod.siteKey}-${vod.vod_id}`} vod={vod} />
                ))}
              </div>
            ) : (
              <EmptyState
                title={search.running ? '正在加载…' : '这里还没有内容'}
                desc={
                  search.running
                    ? '还有站点在返回数据，结果会陆续出现。'
                    : '换个关键词试试，或者检查站点是否可用。'
                }
              />
            )
          ) : null}

          {!search.running && search.results.length && failedSites.length ? (
            <details className="failed-sites">
              <summary>
                {failedSites.length} 个站点没有返回结果
                <span className="text-3 fs-12">（点开看原因）</span>
              </summary>
              <div className="list">
                {failedSites.map((r) => (
                  <div className="list-row" key={r.siteKey}>
                    <div className="list-row-main">
                      <div className="list-row-title">{r.siteName}</div>
                      <div className="list-row-sub">{r.message}</div>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </>
      )}
    </div>
  )
}
