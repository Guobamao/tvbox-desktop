import { lazy, Suspense, useEffect, useState } from 'react';
import { HashRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { CommandPalette } from '@/components/CommandPalette';
import { ConfirmModal } from '@/components/ConfirmModal';
import { Toast } from '@/components/Toast';
import { TopNav } from '@/components/TopNav';
import { HomePage } from '@/pages/HomePage';
import { applyVisualTheme, useAppStore } from '@/store/appStore';
import type { VodDetail } from '@/types';

const DetailPage = lazy(() => import('@/pages/DetailPage').then((m) => ({ default: m.DetailPage })));
const LibraryPage = lazy(() => import('@/pages/LibraryPage').then((m) => ({ default: m.LibraryPage })));
const NetdiskPage = lazy(() => import('@/pages/NetdiskPage').then((m) => ({ default: m.NetdiskPage })));
const PlayerPage = lazy(() => import('@/pages/PlayerPage').then((m) => ({ default: m.PlayerPage })));
const SearchPage = lazy(() => import('@/pages/SearchPage').then((m) => ({ default: m.SearchPage })));
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const SourcesPage = lazy(() => import('@/pages/SourcesPage').then((m) => ({ default: m.SourcesPage })));

interface ActivePlayerTarget {
  siteKey: string;
  vodId: string;
  line: number;
  ep: number;
  detail?: VodDetail;
}

const ROOT_PATHS = new Set(['/', '/library', '/sources', '/netdisk']);

function parsePlayerPath(pathname: string, search: string): Omit<ActivePlayerTarget, 'detail'> | null {
  const m = pathname.match(/^\/player\/([^/]+)\/([^/]+)$/);
  if (!m) return null;
  const sp = new URLSearchParams(search);
  return {
    siteKey: decodeURIComponent(m[1]),
    vodId: decodeURIComponent(m[2]),
    line: Math.max(0, Number(sp.get('line')) || 0),
    ep: Math.max(0, Number(sp.get('ep')) || 0),
  };
}

function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const init = useAppStore((s) => s.init);
  const settings = useAppStore((s) => s.settings);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const [activePlayer, setActivePlayer] = useState<ActivePlayerTarget | null>(null);

  const parsedPlayer = parsePlayerPath(location.pathname, location.search);
  const isPlayerVisible = parsedPlayer !== null;
  const isHome = location.pathname === '/';
  const isImmersive =
    isHome || location.pathname.startsWith('/detail');

  useEffect(() => {
    if (ROOT_PATHS.has(location.pathname)) {
      setActivePlayer(null);
      return;
    }
    if (!parsedPlayer) return;
    const navDetail = (location.state as { detail?: VodDetail } | null)?.detail;
    setActivePlayer((prev) => {
      const sameTarget =
        prev &&
        prev.siteKey === parsedPlayer.siteKey &&
        prev.vodId === parsedPlayer.vodId &&
        prev.line === parsedPlayer.line &&
        prev.ep === parsedPlayer.ep;
      if (sameTarget) return prev;
      return {
        ...parsedPlayer,
        detail:
          navDetail ??
          (prev && prev.siteKey === parsedPlayer.siteKey && prev.vodId === parsedPlayer.vodId
            ? prev.detail
            : undefined),
      };
    });
  }, [location.pathname, location.search, location.state]);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (settings.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => applyVisualTheme('system', settings.accent, settings.density);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [settings.theme, settings.accent, settings.density]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!useAppStore.getState().commandPaletteOpen);
      } else if (e.altKey && e.key === 'ArrowLeft') {
        if (ROOT_PATHS.has(location.pathname)) return;
        const idx = typeof window.history.state?.idx === 'number' ? window.history.state.idx : 0;
        if (idx > 0) {
          e.preventDefault();
          navigate(-1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, location.pathname]);

  return (
    <>
      <div className="ambient-bg" />
      <div className="app-shell">
        <TopNav />
        <div
          id="app-scroll-container"
          className={`app-scroll-main ${isImmersive ? 'immersive' : ''} ${isHome ? 'home-scroll-hidden' : ''} ${isPlayerVisible ? 'no-scroll' : ''}`}
        >
          <Suspense fallback={null}>
            <Routes>
              <Route path="/" element={<HomePage />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/detail/:siteKey/:vodId" element={<DetailPage />} />
              <Route path="/player/:siteKey/:vodId" element={null} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/sources" element={<SourcesPage />} />
              <Route path="/netdisk" element={<NetdiskPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Routes>
            {activePlayer && (
              <PlayerPage
                siteKey={activePlayer.siteKey}
                vodId={activePlayer.vodId}
                lineIndex={activePlayer.line}
                epIndex={activePlayer.ep}
                initialDetail={activePlayer.detail}
                visible={isPlayerVisible}
              />
            )}
          </Suspense>
        </div>
      </div>
      <ConfirmModal />
      <CommandPalette />
      <Toast />
    </>
  );
}

export function App() {
  return (
    <HashRouter>
      <AppShell />
    </HashRouter>
  );
}
