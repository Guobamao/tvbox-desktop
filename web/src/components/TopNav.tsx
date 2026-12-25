import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '@/api/tauri';
import { useAppStore } from '@/store/appStore';

const ROOT_PATHS = new Set(['/', '/library', '/sources', '/netdisk']);
const NON_DRAG_SELECTOR = 'button, a, input, select, textarea, nav, [role="button"]';
const DRAG_THRESHOLD_PX = 4;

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
  const theme = useAppStore((s) => s.settings.theme);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const showToast = useAppStore((s) => s.showToast);
  const playerHeader = useAppStore((s) => s.playerHeader);
  const sourcesCount = useAppStore((s) => s.sources.length);
  const [scrolled, setScrolled] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const navTrackRef = useRef<HTMLElement | null>(null);
  const navBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeTabIdxRef = useRef<number>(-1);
  const navDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressNavClickRef = useRef(false);
  const [navDragging, setNavDragging] = useState(false);
  const [navHoverIdx, setNavHoverIdx] = useState<number>(-1);
  const [navThumb, setNavThumb] = useState<{ left: number; width: number; visible: boolean; animate: boolean }>({
    left: 0,
    width: 0,
    visible: false,
    animate: false,
  });

  const isHome = location.pathname === '/';
  const isHomeWithHero = isHome && sourcesCount > 0;
  const isDetail = location.pathname.startsWith('/detail');
  const isPlayer = location.pathname.startsWith('/player');
  const isSearch = location.pathname.startsWith('/search');
  const isSettings = location.pathname.startsWith('/settings');

  const isLightTheme =
    theme === 'light' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: light)').matches);

  const handleToggleTheme = async () => {
    const next = isLightTheme ? 'dark' : 'light';
    try {
      await updateSettings({ theme: next });
      showToast(next === 'light' ? '已切换为浅色主题' : '已切换为深色主题');
    } catch (err) {
      showToast(`主题切换失败：${String(err)}`);
    }
  };

  const activeTabIdx = NAV_TABS.findIndex((tab) =>
    tab.path === '/' ? location.pathname === '/' : location.pathname.startsWith(tab.path),
  );
  activeTabIdxRef.current = activeTabIdx;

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
    const header = headerRef.current;
    if (!scroller || !header) return;

    const SCROLL_RANGE = 120;
    let rafId = 0;

    const applyScrollProgress = () => {
      rafId = 0;
      const y = scroller.scrollTop;
      const progress = Math.min(1, Math.max(0, y / SCROLL_RANGE));
      header.style.setProperty('--nav-scroll', progress.toFixed(3));
      const nextScrolled = y > 24;
      setScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled));
    };

    const onScroll = () => {
      if (rafId === 0) rafId = window.requestAnimationFrame(applyScrollProgress);
    };

    applyScrollProgress();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, [location.pathname]);

  useEffect(() => {
    let active = true;
    const syncMaximized = () => {
      void api.window.isMaximized().then((val) => {
        if (active) setMaximized(val);
      });
    };
    syncMaximized();
    let unlisten: (() => void) | null = null;
    void api.window.onResized(syncMaximized).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      navDragCleanupRef.current?.();
      navDragCleanupRef.current = null;
    };
  }, []);

  const isDragAreaTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return !target.closest(NON_DRAG_SELECTOR);
  };

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    // Only initiate native drag after moving >= 4px so double-click never races with Win32 HTCAPTION dragging
    if (e.button !== 0 || e.detail !== 1 || !isDragAreaTarget(e.target)) return;
    dragCleanupRef.current?.();

    const startX = e.screenX;
    const startY = e.screenY;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };

    const onMove = (ev: MouseEvent) => {
      if ((ev.buttons & 1) === 0) {
        cleanup();
        return;
      }
      if (
        Math.abs(ev.screenX - startX) >= DRAG_THRESHOLD_PX ||
        Math.abs(ev.screenY - startY) >= DRAG_THRESHOLD_PX
      ) {
        cleanup();
        void api.window.startDragging();
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || !isDragAreaTarget(e.target)) return;
    dragCleanupRef.current?.();
    void api.window.toggleMaximize();
  };

  const handleActiveTabPointerDown = (e: React.PointerEvent<HTMLButtonElement>, idx: number) => {
    if (e.button !== 0 || idx !== activeTabIdx || isPlayer) return;
    const track = navTrackRef.current;
    if (!track) return;

    navDragCleanupRef.current?.();

    const startX = e.clientX;
    const trackRect = track.getBoundingClientRect();
    const metrics = NAV_TABS.map((_, i) => {
      const btn = navBtnRefs.current[i];
      if (!btn) return null;
      return {
        idx: i,
        left: btn.offsetLeft,
        width: btn.offsetWidth,
        center: btn.offsetLeft + btn.offsetWidth / 2,
      };
    }).filter((m): m is { idx: number; left: number; width: number; center: number } => m !== null);

    if (metrics.length === 0) return;
    const startMetric = metrics.find((m) => m.idx === idx);
    if (!startMetric) return;

    const firstMetric = metrics[0];
    const lastMetric = metrics[metrics.length - 1];
    const pointerOffsetInPill = startX - trackRect.left - startMetric.left;
    let draggingActive = false;
    let targetIdx = idx;

    const computeInterpolatedThumb = (desiredCenter: number) => {
      const clampedCenter = Math.max(firstMetric.center, Math.min(lastMetric.center, desiredCenter));

      let segStart = firstMetric;
      let segEnd = lastMetric;
      for (let i = 0; i < metrics.length - 1; i += 1) {
        if (clampedCenter >= metrics[i].center && clampedCenter <= metrics[i + 1].center) {
          segStart = metrics[i];
          segEnd = metrics[i + 1];
          break;
        }
      }

      const span = Math.max(1, segEnd.center - segStart.center);
      const t = Math.max(0, Math.min(1, (clampedCenter - segStart.center) / span));
      const width = segStart.width + (segEnd.width - segStart.width) * t;
      const left = clampedCenter - width / 2;

      let closest = segStart;
      let minDist = Math.abs(clampedCenter - segStart.center);
      for (const m of metrics) {
        const d = Math.abs(clampedCenter - m.center);
        if (d < minDist) {
          minDist = d;
          closest = m;
        }
      }

      return { left, width, closestIdx: closest.idx };
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      if (navDragCleanupRef.current === cleanup) navDragCleanupRef.current = null;
    };

    const snapToMetric = (snapIdx: number) => {
      const m = metrics.find((x) => x.idx === snapIdx) || startMetric;
      setNavThumb({
        left: m.left,
        width: m.width,
        visible: true,
        animate: true,
      });
    };

    const onMove = (ev: PointerEvent) => {
      if (!draggingActive) {
        if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX) return;
        draggingActive = true;
        suppressNavClickRef.current = true;
        setNavDragging(true);
        setNavHoverIdx(idx);
      }

      const desiredLeft = ev.clientX - trackRect.left - pointerOffsetInPill;
      const desiredCenter = desiredLeft + startMetric.width / 2;
      const { left, width, closestIdx } = computeInterpolatedThumb(desiredCenter);
      targetIdx = closestIdx;
      setNavHoverIdx(closestIdx);
      setNavThumb({
        left,
        width,
        visible: true,
        animate: false,
      });
    };

    const finishDrag = (commit: boolean) => {
      cleanup();
      if (!draggingActive) return;

      const finalIdx = commit ? targetIdx : idx;
      setNavDragging(false);
      setNavHoverIdx(-1);
      snapToMetric(finalIdx);

      // Clear click suppression after current event loop tick
      window.setTimeout(() => {
        suppressNavClickRef.current = false;
      }, 0);

      if (commit && finalIdx !== activeTabIdxRef.current) {
        goRoute(NAV_TABS[finalIdx].path);
      }
    };

    const onUp = () => finishDrag(true);
    const onCancel = () => finishDrag(false);

    navDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  };

  // Measure active tab pill position; enable slide transition once initial placement has painted
  useLayoutEffect(() => {
    if (isPlayer || activeTabIdx < 0) {
      setNavThumb((cur) => (cur.visible || cur.animate ? { ...cur, visible: false, animate: false } : cur));
      return;
    }

    const btn = navBtnRefs.current[activeTabIdx];
    if (!btn || btn.offsetWidth === 0) return;

    const nextLeft = btn.offsetLeft;
    const nextWidth = btn.offsetWidth;
    setNavThumb((cur) => ({
      left: nextLeft,
      width: nextWidth,
      visible: true,
      // Keep transition active across tab switches; skip animation only when appearing from hidden
      animate: cur.visible ? true : false,
    }));

    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setNavThumb((cur) => (cur.visible && !cur.animate ? { ...cur, animate: true } : cur));
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [activeTabIdx, isPlayer]);

  // Re-sync thumb geometry only when the nav track itself resizes (independent of tab switches)
  useEffect(() => {
    if (isPlayer) return;
    const track = navTrackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    let skipInitial = true;
    const ro = new ResizeObserver(() => {
      if (skipInitial) {
        skipInitial = false;
        return;
      }
      const idx = activeTabIdxRef.current;
      if (idx < 0) return;
      const btn = navBtnRefs.current[idx];
      if (!btn || btn.offsetWidth === 0) return;
      const nextLeft = btn.offsetLeft;
      const nextWidth = btn.offsetWidth;
      setNavThumb((cur) =>
        cur.left === nextLeft && cur.width === nextWidth && cur.visible
          ? cur
          : { ...cur, left: nextLeft, width: nextWidth, visible: true },
      );
    });
    ro.observe(track);
    return () => ro.disconnect();
  }, [isPlayer]);

  const navClass = [
    'top-nav flex items-center justify-between px-5 select-none',
    isPlayer ? 'player-top' : !isHome && !isDetail ? 'solid-top' : '',
    isHomeWithHero ? 'home-hero-top' : '',
    !isPlayer && scrolled ? 'scrolled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <header
      ref={headerRef}
      className={navClass}
      onMouseDown={handleHeaderMouseDown}
      onDoubleClick={handleHeaderDoubleClick}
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
        <nav
          ref={navTrackRef}
          className={`nav-segment-track relative hidden sm:flex items-center p-1 rounded-full gap-0.5 ${
            navDragging ? 'is-dragging' : ''
          }`}
          aria-label="主导航"
        >
          <span
            aria-hidden="true"
            className={`nav-segment-thumb ${navDragging ? 'is-dragging' : navThumb.animate ? 'is-animated' : ''}`}
            style={{
              width: `${navThumb.width}px`,
              transform: `translate3d(${navThumb.left}px, 0, 0)${navDragging ? ' scale(1.08)' : ''}`,
              opacity: navThumb.visible ? 1 : 0,
            }}
          />
          {NAV_TABS.map((tab, idx) => {
            const active = idx === activeTabIdx;
            const isDragTarget = navDragging && idx === navHoverIdx;
            return (
              <button
                key={tab.path}
                ref={(el) => {
                  navBtnRefs.current[idx] = el;
                }}
                type="button"
                onPointerDown={(e) => handleActiveTabPointerDown(e, idx)}
                onClick={() => {
                  if (suppressNavClickRef.current) return;
                  goRoute(tab.path);
                }}
                className={`nav-item relative z-[1] px-5 py-1.5 rounded-full text-[13px] font-medium ${
                  active ? 'active' : 'cursor-pointer'
                } ${isDragTarget ? 'is-drag-target' : ''}`}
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
          title="聚合搜索（Ctrl+K 全局命令面板）"
          onClick={() => goRoute('/search')}
          className={`player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-all hover:bg-[var(--win-btn-hover)] cursor-pointer ${isSearch ? 'top-icon-active' : ''}`}
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7.5" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
        </button>

        <button
          type="button"
          title={isLightTheme ? '切换为深色主题' : '切换为浅色主题'}
          aria-label={isLightTheme ? '切换为深色主题' : '切换为浅色主题'}
          onClick={() => void handleToggleTheme()}
          className="player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-colors hover:bg-[var(--win-btn-hover)] active:scale-90 cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          <span className="theme-icon-stack" aria-hidden="true">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.95"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`theme-icon-layer ${isLightTheme ? 'is-active' : ''}`}
            >
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.95"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`theme-icon-layer ${!isLightTheme ? 'is-active' : ''}`}
            >
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
            </svg>
          </span>
        </button>

        <button
          type="button"
          title="设置"
          onClick={() => goRoute('/settings')}
          className={`player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-all hover:bg-[var(--win-btn-hover)] cursor-pointer ${isSettings ? 'top-icon-active' : ''}`}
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
          className={`player-icon-btn w-8 h-8 rounded-full flex items-center justify-center transition-all hover:bg-[var(--win-btn-hover)] cursor-pointer ${pinned ? 'top-icon-active' : ''}`}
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
          <button
            type="button"
            className="win-ctrl cursor-pointer"
            title={maximized ? '向下还原' : '最大化'}
            aria-label={maximized ? '向下还原' : '最大化'}
            onClick={() => void api.window.toggleMaximize()}
          >
            {maximized ? (
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="2" y="3.5" width="6.5" height="6.5" rx="1.1" fill="none" stroke="currentColor" strokeWidth="1.25" />
                <path d="M4 3.5V2.6c0-.6.5-1.1 1.1-1.1h4.3c.6 0 1.1.5 1.1 1.1v4.3c0 .6-.5 1.1-1.1 1.1H8.5" fill="none" stroke="currentColor" strokeWidth="1.25" />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="2" y="2" width="8" height="8" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            )}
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
