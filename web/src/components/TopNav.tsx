import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '@/api/tauri';
import { useAppStore } from '@/store/appStore';

const ROOT_PATHS = new Set(['/', '/library', '/sources', '/netdisk']);

const NAV_TABS = [
  { path: '/', label: '首页' },
  { path: '/library', label: '收藏' },
  { path: '/sources', label: '影视源' },
  { path: '/netdisk', label: '网盘' },
];

export function TopNav() {
  const location = useLocation();
  const navigate = useNavigate();
  const pinned = useAppStore((s) => s.pinned);
  const togglePin = useAppStore((s) => s.togglePin);
  const playerHeader = useAppStore((s) => s.playerHeader);
  const sourcesCount = useAppStore((s) => s.sources.length);
  const [scrolled, setScrolled] = useState(false);

  const isHome = location.pathname === '/';
  const isHomeWithHero = isHome && sourcesCount > 0;
  const isDetail = location.pathname.startsWith('/detail');
  const isPlayer = location.pathname.startsWith('/player');
  const isSearch = location.pathname.startsWith('/search');
  const isSettings = location.pathname.startsWith('/settings');

  const isRootTab = ROOT_PATHS.has(location.pathname);
  const historyIdx = typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;
  const canGoBack = historyIdx > 0;
  const showBackBtn = !isRootTab;

  const handleGoBack = () => {
    if (canGoBack) navigate(-1);
    else navigate('/');
  };

  const goRoute = (target: string) => {
    if (location.pathname !== target) navigate(target);
  };

  useEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;
    const onScroll = () => setScrolled(scroller.scrollTop > 20);
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [location.pathname]);

  const navClass = [
    'top-nav flex items-center justify-between px-5',
    isPlayer ? 'player-top' : !isHome && !isDetail ? 'solid-top' : '',
    isHomeWithHero ? 'home-hero-top' : '',
    !isPlayer && scrolled ? 'scrolled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <header
      className={navClass}
      data-tauri-drag-region
      onMouseDown={(e) => {
        if (e.button === 0 && e.target === e.currentTarget) {
          void api.window.startDragging();
        }
      }}
    >
      {/* Left: Back button (whenever history exists or on detail/player) + Brand or Player title */}
      <div className="flex items-center gap-3 min-w-[180px] max-w-[40%]">
        {showBackBtn && (
          <button
            type="button"
            title="返回上一页 (Alt+←)"
            onClick={handleGoBack}
            className="w-8 h-8 rounded-full glass-surface flex items-center justify-center shrink-0 transition-transform hover:scale-105 active:scale-95 cursor-pointer"
            style={{ color: 'var(--text-primary)' }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 12H5" />
              <path d="M12 19l-7-7 7-7" />
            </svg>
          </button>
        )}

        {!isPlayer ? (
          <button
            type="button"
            onClick={() => goRoute('/')}
            className="flex items-center gap-2.5 text-left shrink-0 cursor-pointer"
          >
            <div
              className="w-8 h-8 rounded-[9px] flex items-center justify-center"
              style={{ background: 'var(--accent)', boxShadow: '0 4px 14px var(--accent-glow)' }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="5" width="18" height="13" rx="3" />
                <path d="M8 21h8" />
                <path d="M10.5 9.5l4 2.5-4 2.5v-5z" fill="#FFFFFF" stroke="none" />
              </svg>
            </div>
            <span className="text-[16px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              TVBox
            </span>
          </button>
        ) : (
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {playerHeader?.title || '正在播放'}
            </span>
            {playerHeader?.lineName && (
              <span
                className="hidden md:inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-medium shrink-0"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
              >
                {playerHeader.lineName}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Center: 4-tab frosted pill nav (hidden in player mode) */}
      {!isPlayer && (
        <nav className="nav-segment-track hidden sm:flex items-center p-1 rounded-full gap-0.5" aria-label="主导航">
          {NAV_TABS.map((tab) => {
            const active =
              tab.path === '/' ? location.pathname === '/' : location.pathname.startsWith(tab.path);
            return (
              <button
                key={tab.path}
                type="button"
                onClick={() => goRoute(tab.path)}
                className={`nav-item px-5 py-1.5 rounded-full text-[13px] font-medium cursor-pointer ${active ? 'active' : ''}`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      )}

      {/* Right: Search + Settings + Pin + Window Controls */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          title="聚合搜索 (Ctrl+K)"
          onClick={() => goRoute('/search')}
          className={`player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-all hover:bg-white/10 cursor-pointer ${isSearch ? 'top-icon-active' : ''}`}
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7.5" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
        </button>

        <button
          type="button"
          title="设置"
          onClick={() => goRoute('/settings')}
          className={`player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-all hover:bg-white/10 cursor-pointer ${isSettings ? 'top-icon-active' : ''}`}
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        <button
          type="button"
          title={pinned ? '取消窗口置顶' : '窗口置顶'}
          onClick={() => void togglePin()}
          className={`player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-all hover:bg-white/10 cursor-pointer ${pinned ? 'top-icon-active' : ''}`}
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 17v5" />
            <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
          </svg>
        </button>

        <div className="h-4 w-[1px] mx-1.5" style={{ background: 'var(--border-subtle)' }} />

        <div className="flex items-center gap-0.5">
          <button type="button" className="win-ctrl cursor-pointer" title="最小化" onClick={() => void api.window.minimize()}>
            <svg width="12" height="12" viewBox="0 0 12 12">
              <line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
          <button type="button" className="win-ctrl cursor-pointer" title="最大化 / 还原" onClick={() => void api.window.toggleMaximize()}>
            <svg width="11" height="11" viewBox="0 0 12 12">
              <rect x="2" y="2" width="8" height="8" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </button>
          <button type="button" className="win-ctrl win-close cursor-pointer" title="关闭" onClick={() => void api.window.close()}>
            <svg width="11" height="11" viewBox="0 0 12 12">
              <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
