import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { EmptyState } from '@/components/EmptyState';
import { useAppStore } from '@/store/appStore';
import { ACCENT_PALETTE } from '@/utils/media';

type CommandCategory = '影片' | '页面' | '设置' | '影视源';

interface CommandItem {
  id: string;
  category: CommandCategory;
  title: string;
  subtitle?: string;
  keywords?: string;
  badge?: string;
  run: () => void;
}

function highlightMatch(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark
        className="rounded px-0.5 font-semibold"
        style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
      >
        {text.slice(idx, idx + q.length)}
      </mark>
      {text.slice(idx + q.length)}
    </>
  );
}

const CATEGORY_ORDER: CommandCategory[] = ['影片', '页面', '设置', '影视源'];

export function CommandPalette() {
  const navigate = useNavigate();
  const open = useAppStore((s) => s.commandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const library = useAppStore((s) => s.library);
  const sources = useAppStore((s) => s.sources);
  const sites = useAppStore((s) => s.sites);
  const settings = useAppStore((s) => s.settings);
  const searchResults = useAppStore((s) => s.searchState.results);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const setSearchState = useAppStore((s) => s.setSearchState);
  const showToast = useAppStore((s) => s.showToast);

  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIdx(0);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const close = () => setOpen(false);
    const list: CommandItem[] = [];

    // 1. Pages
    const pages: Array<{ id: string; title: string; subtitle: string; path: string; keywords: string }> = [
      { id: 'page-home', title: '首页', subtitle: '沉浸式推荐与继续观看', path: '/', keywords: 'home 推荐 轮播' },
      { id: 'page-search', title: '聚合搜索', subtitle: '跨站点并发检索影片', path: '/search', keywords: 'search 查找 搜索' },
      { id: 'page-fav', title: '我的收藏', subtitle: `${library.favorites.length} 部收藏影片`, path: '/library', keywords: 'favorite 收藏 片单' },
      { id: 'page-recent', title: '最近观看', subtitle: `${library.history.length} 组观看历史`, path: '/library?tab=recent', keywords: 'history 历史 续播 记录' },
      { id: 'page-sources', title: '影视源管理', subtitle: `${sources.length} 个订阅 · ${sites.length} 个站点`, path: '/sources', keywords: 'source site 订阅 站点 测速' },
      { id: 'page-netdisk', title: '网盘账号', subtitle: '扫码登录、原画直连与防爆盘缓存', path: '/netdisk', keywords: 'netdisk 夸克 阿里 uc 百度 缓存' },
      { id: 'page-settings', title: '系统设置', subtitle: '主题外观、弹幕、网盘缓存与网络', path: '/settings', keywords: 'settings 偏好 外观 主题' },
    ];
    for (const p of pages) {
      list.push({
        id: p.id,
        category: '页面',
        title: p.title,
        subtitle: p.subtitle,
        keywords: p.keywords,
        run: () => {
          close();
          navigate(p.path);
        },
      });
    }

    // 2. Local media (favorites, history, cached search results)
    const seenVod = new Set<string>();
    for (const f of library.favorites.slice(0, 30)) {
      const k = `${f.siteKey}::${f.vodId}`;
      if (seenVod.has(k)) continue;
      seenVod.add(k);
      list.push({
        id: `fav-${k}`,
        category: '影片',
        title: f.name,
        subtitle: `收藏 · ${f.siteName}`,
        badge: f.remarks || '收藏',
        keywords: `${f.siteName} ${f.remarks || ''}`,
        run: () => {
          close();
          navigate(`/detail/${encodeURIComponent(f.siteKey)}/${encodeURIComponent(f.vodId)}`);
        },
      });
    }
    for (const g of library.history.slice(0, 30)) {
      const latest = g.items[0];
      if (!latest) continue;
      const k = `${latest.siteKey}::${latest.vodId}`;
      if (seenVod.has(k)) continue;
      seenVod.add(k);
      list.push({
        id: `his-${k}`,
        category: '影片',
        title: g.name,
        subtitle: `历史 · ${latest.epName} · ${latest.siteName}`,
        badge: '续播',
        keywords: `${latest.siteName} ${latest.epName}`,
        run: () => {
          close();
          navigate(
            `/player/${encodeURIComponent(latest.siteKey)}/${encodeURIComponent(latest.vodId)}?line=${latest.lineIndex}&ep=${latest.epIndex}`,
          );
        },
      });
    }
    for (const sr of searchResults) {
      if (!sr.ok) continue;
      for (const v of sr.list.slice(0, 12)) {
        const k = `${v.siteKey}::${v.vod_id}`;
        if (seenVod.has(k)) continue;
        seenVod.add(k);
        list.push({
          id: `sr-${k}`,
          category: '影片',
          title: v.vod_name,
          subtitle: `${sr.siteName}${v.vod_year ? ` · ${v.vod_year}` : ''}`,
          badge: v.vod_remarks || '搜索缓存',
          keywords: `${sr.siteName} ${v.vod_remarks || ''}`,
          run: () => {
            close();
            navigate(`/detail/${encodeURIComponent(v.siteKey)}/${encodeURIComponent(v.vod_id)}`, {
              state: { vod: v },
            });
          },
        });
      }
    }

    // 3. Settings quick toggles & actions
    const settingsItems: CommandItem[] = [
      {
        id: 'set-theme-dark',
        category: '设置',
        title: '切换为深色主题',
        subtitle: '外观模式',
        badge: settings.theme === 'dark' ? '当前' : undefined,
        keywords: 'dark theme 夜晚 黑色 主题',
        run: () => {
          close();
          void updateSettings({ theme: 'dark' }).then(() => showToast('已切换为深色主题'));
        },
      },
      {
        id: 'set-theme-light',
        category: '设置',
        title: '切换为浅色主题',
        subtitle: '外观模式',
        badge: settings.theme === 'light' ? '当前' : undefined,
        keywords: 'light theme 明亮 白色 主题',
        run: () => {
          close();
          void updateSettings({ theme: 'light' }).then(() => showToast('已切换为浅色主题'));
        },
      },
      {
        id: 'set-theme-system',
        category: '设置',
        title: '主题跟随系统',
        subtitle: '外观模式',
        badge: settings.theme === 'system' ? '当前' : undefined,
        keywords: 'system auto 自动 主题',
        run: () => {
          close();
          void updateSettings({ theme: 'system' }).then(() => showToast('主题已设为跟随系统'));
        },
      },
      {
        id: 'set-autoplay',
        category: '设置',
        title: settings.autoPlayNext ? '关闭播完自动连播' : '开启播完自动连播',
        subtitle: '播放设置',
        badge: settings.autoPlayNext ? '已开启' : '已关闭',
        keywords: 'autoplay 连播 下一集',
        run: () => {
          close();
          const next = !settings.autoPlayNext;
          void updateSettings({ autoPlayNext: next }).then(() =>
            showToast(next ? '已开启播完自动连播' : '已关闭播完自动连播'),
          );
        },
      },
      {
        id: 'set-danmaku',
        category: '设置',
        title: settings.danmaku.enabled ? '默认关闭弹幕' : '默认开启弹幕',
        subtitle: '弹幕设置',
        badge: settings.danmaku.enabled ? '已开启' : '已关闭',
        keywords: 'danmaku 弹幕 开关',
        run: () => {
          close();
          const next = !settings.danmaku.enabled;
          void updateSettings({ danmaku: { enabled: next } }).then(() =>
            showToast(next ? '已默认开启弹幕' : '已默认关闭弹幕'),
          );
        },
      },
      {
        id: 'set-filter-ads',
        category: '设置',
        title: settings.filterAds ? '关闭 M3U8 广告过滤' : '开启 M3U8 广告过滤',
        subtitle: '播放设置',
        badge: settings.filterAds ? '已开启' : '已关闭',
        keywords: 'ads m3u8 广告 过滤',
        run: () => {
          close();
          const next = !settings.filterAds;
          void updateSettings({ filterAds: next }).then(() =>
            showToast(next ? '已开启 M3U8 广告过滤' : '已关闭 M3U8 广告过滤'),
          );
        },
      },
    ];
    for (const sw of ACCENT_PALETTE) {
      settingsItems.push({
        id: `set-accent-${sw.hex}`,
        category: '设置',
        title: `强调色：${sw.name}`,
        subtitle: sw.hex,
        badge: settings.accent.toLowerCase() === sw.hex.toLowerCase() ? '当前' : undefined,
        keywords: `accent color 强调色 ${sw.name} ${sw.hex}`,
        run: () => {
          close();
          void updateSettings({ accent: sw.hex }).then(() => showToast(`已切换强调色：${sw.name}`));
        },
      });
    }
    list.push(...settingsItems);

    // 4. Sources & enabled sites
    for (const src of sources) {
      list.push({
        id: `src-${src.id}`,
        category: '影视源',
        title: src.name,
        subtitle: `订阅源 · ${src.siteCount} 个站点`,
        keywords: src.url,
        run: () => {
          close();
          navigate('/sources');
        },
      });
    }
    for (const site of sites.filter((s) => s.enabled && !s.unsupported).slice(0, 40)) {
      const isHome = settings.homeSites[0] === site.key;
      list.push({
        id: `site-${site.key}`,
        category: '影视源',
        title: site.name,
        subtitle: `切换为首页源 · ${site.sourceName}`,
        badge: isHome ? '当前首页' : '设为首页',
        keywords: `${site.sourceName} ${site.key}`,
        run: () => {
          close();
          void updateSettings({ homeSites: [site.key] }).then(() => {
            showToast(`已切换首页源：${site.name}`);
            navigate('/');
          });
        },
      });
    }

    return list;
  }, [library, sources, sites, settings, searchResults, navigate, updateSettings, showToast, setOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = !q
      ? allItems.filter((it) => it.category === '页面' || it.category === '设置').slice(0, 12)
      : allItems.filter((it) =>
          `${it.title} ${it.subtitle || ''} ${it.keywords || ''} ${it.category}`
            .toLowerCase()
            .includes(q),
        );

    const grouped = CATEGORY_ORDER.flatMap((cat) => matched.filter((it) => it.category === cat));
    return grouped.slice(0, 36);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    itemRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) setActiveIdx((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[activeIdx];
      if (target) {
        target.run();
      } else if (query.trim()) {
        setSearchState({ keyword: query.trim() });
        setOpen(false);
        navigate('/search');
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全局搜索命令面板"
      className="fixed inset-0 z-[90] flex items-start justify-center pt-[14vh] px-4 modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className="w-full max-w-[600px] modal-panel surface-glass-strong overflow-hidden flex flex-col max-h-[68vh]"
        onKeyDown={handleKeyDown}
      >
        {/* Search Input Header */}
        <div
          className="flex items-center gap-3 px-4 py-3.5 shrink-0"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
            style={{ color: 'var(--accent)' }}
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7.5" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索影片、页面、设置项或影视源..."
            className="flex-1 bg-transparent outline-none text-[14.5px]"
            style={{ color: 'var(--text-primary)' }}
          />
          <kbd
            className="px-2 py-0.5 rounded-md font-mono text-[11px] shrink-0"
            style={{ background: 'var(--chip-bg)', color: 'var(--text-muted)', border: '1px solid var(--border-subtle)' }}
          >
            Esc
          </kbd>
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto p-2 min-h-[160px]">
          {filtered.length > 0 ? (
            filtered.map((item, idx) => {
              const showHeader = idx === 0 || filtered[idx - 1].category !== item.category;
              const isActive = idx === activeIdx;
              return (
                <div key={item.id}>
                  {showHeader && (
                    <div
                      className="px-3 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {item.category}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => item.run()}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left cursor-pointer transition-colors"
                    style={{
                      background: isActive ? 'var(--accent-soft)' : 'transparent',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-medium truncate">
                        {highlightMatch(item.title, query)}
                      </div>
                      {item.subtitle && (
                        <div className="text-[11.5px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                          {highlightMatch(item.subtitle, query)}
                        </div>
                      )}
                    </div>
                    {item.badge && (
                      <span
                        className="px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0"
                        style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          ) : (
            <EmptyState
              compact
              icon={
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7.5" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
              }
              title="未找到匹配结果"
              description={query.trim() ? `本地无「${query.trim()}」匹配项，可直接前往聚合搜索检索全站` : '尝试输入关键词搜索'}
              actions={
                query.trim()
                  ? [
                      {
                        label: `全站搜索「${query.trim().slice(0, 12)}」`,
                        primary: true,
                        onClick: () => {
                          setSearchState({ keyword: query.trim() });
                          setOpen(false);
                          navigate('/search');
                        },
                      },
                    ]
                  : undefined
              }
            />
          )}
        </div>

        {/* Footer Key Hints */}
        <div
          className="px-4 py-2 flex items-center justify-between text-[11px] shrink-0"
          style={{ borderTop: '1px solid var(--divider)', color: 'var(--text-muted)' }}
        >
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>Enter 确认</span>
            <span>Esc 关闭</span>
          </div>
          <span>Ctrl + K 唤起 / 收起</span>
        </div>
      </div>
    </div>
  );
}
