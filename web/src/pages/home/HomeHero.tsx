import type { Dispatch, RefObject, SetStateAction } from 'react';
import { PosterImage } from '@/components/PosterImage';
import type { HistoryItem, Site, Vod, VodDetail } from '@/types';
import { analyzeWatchState } from '@/utils/media';

export type HeroMediaEntry = { mode: 'landscape-hd' | 'card' | 'failed'; ratio?: number };

export interface HomeHeroProps {
  heroItems: Vod[];
  safeHeroIdx: number;
  setHeroIdx: (idx: number) => void;
  setHeroPaused: (paused: boolean) => void;
  heroDetails: Record<string, VodDetail>;
  heroMedia: Record<string, HeroMediaEntry>;
  heroBackdrops: Record<string, string>;
  heroBackdropsReady: Record<string, boolean>;
  setHeroBackdrops: Dispatch<SetStateAction<Record<string, string>>>;
  setHeroBackdropsReady: Dispatch<SetStateAction<Record<string, boolean>>>;
  handleHeroImageLoad: (key: string, info: { width: number; height: number }) => void;
  handleHeroImageError: (key: string) => void;
  makeVodKey: (siteKey: string, vodId: string) => string;
  sanitizeSynopsis: (raw?: string) => string;
  findLatestHistory: (siteKey: string, vodId: string) => HistoryItem | null;
  launchPlay: (
    siteKey: string,
    vodId: string,
    opts?: { historyItem?: HistoryItem | null; detail?: VodDetail },
  ) => Promise<void>;
  openVodDetail: (vod: Vod) => void;
  activeSite: Site | null;
  activeSiteKey: string;
  enabledSites: Site[];
  loadingHome: boolean;
  siteMenuOpen: boolean;
  setSiteMenuOpen: Dispatch<SetStateAction<boolean>>;
  siteMenuRef: RefObject<HTMLDivElement | null>;
  selectHomeSite: (key: string) => Promise<void>;
  onManageSources: () => void;
}

export function HomeHero({
  heroItems,
  safeHeroIdx,
  setHeroIdx,
  setHeroPaused,
  heroDetails,
  heroMedia,
  heroBackdrops,
  heroBackdropsReady,
  setHeroBackdrops,
  setHeroBackdropsReady,
  handleHeroImageLoad,
  handleHeroImageError,
  makeVodKey,
  sanitizeSynopsis,
  findLatestHistory,
  launchPlay,
  openVodDetail,
  activeSite,
  activeSiteKey,
  enabledSites,
  loadingHome,
  siteMenuOpen,
  setSiteMenuOpen,
  siteMenuRef,
  selectHomeSite,
  onManageSources,
}: HomeHeroProps) {
  return (
    <section
      className="hero-wrapper"
      onMouseEnter={() => setHeroPaused(true)}
      onMouseLeave={() => setHeroPaused(false)}
    >
      <div className="hero-container">
        {heroItems.length > 0 ? (
          <>
            {heroItems.map((item, idx) => {
              const key = makeVodKey(item.siteKey, item.vod_id);
              const isActive = idx === safeHeroIdx;
              const detail = heroDetails[key];
              const media = heroMedia[key];
              const isLandscapeHd = media?.mode === 'landscape-hd';
              const isFailed = media?.mode === 'failed';
              const cardAspect =
                media?.ratio && media.ratio > 0.45 && media.ratio < 1.85 ? media.ratio : 2 / 3;

              const year = detail?.vod_year || item.vod_year;
              const typeName = detail?.type_name || item.type_name;
              const rawScore = detail?.vod_score || item.vod_score;
              const score = rawScore && rawScore !== '0' && rawScore !== '0.0' ? rawScore : '';
              const remarks = detail?.vod_remarks || item.vod_remarks;
              const synopsis = sanitizeSynopsis(detail?.vod_content);
              const posterPic = detail?.vod_pic || item.vod_pic;
              const tmdbBackdrop = heroBackdrops[key];
              const tmdbReady = Boolean(tmdbBackdrop && heroBackdropsReady[key]);

              const metaParts = [year, typeName, remarks].filter(Boolean);
              const latestHistory = findLatestHistory(item.siteKey, item.vod_id);
              const watchState = latestHistory ? analyzeWatchState(latestHistory, detail) : null;
              const playLabel = watchState?.nextEp
                ? '播放下一集'
                : watchState && !watchState.epCompleted && latestHistory
                  ? '继续播放'
                  : '立即播放';

              return (
                <div
                  key={key}
                  aria-hidden={!isActive}
                  className={`hero-slide ${isActive ? 'active' : ''}`}
                >
                  {/* Base Artwork Layer (stays visible until TMDB 16:9 still finishes loading) */}
                  {isLandscapeHd ? (
                    <div className={`absolute inset-0 overflow-hidden bg-[#0B0D12] hero-base-fade ${tmdbReady ? 'is-replaced' : ''}`}>
                      <PosterImage
                        src={posterPic}
                        alt={item.vod_name}
                        hideFallbackText
                        loading={idx === 0 ? 'eager' : 'lazy'}
                        className={`w-full h-full object-cover object-[center_22%] ${isActive ? 'hero-bg-drift' : ''}`}
                        onImageLoad={(info) => handleHeroImageLoad(key, info)}
                        onImageError={() => handleHeroImageError(key)}
                      />
                    </div>
                  ) : (
                    <div className={`hero-portrait-backdrop hero-base-fade ${tmdbReady ? 'is-replaced' : ''}`}>
                      <div className="hero-portrait-ambient">
                        <PosterImage
                          src={posterPic}
                          alt={item.vod_name}
                          hideFallbackText
                          className="w-full h-full object-cover"
                          loading={idx === 0 ? 'eager' : 'lazy'}
                        />
                      </div>
                      <div className="hero-portrait-vignette" />
                      {!isFailed && (
                        <div
                          className={`hero-portrait-poster-wrap ${isActive ? 'hero-bg-drift' : ''}`}
                          style={{ aspectRatio: `${cardAspect}` }}
                        >
                          <PosterImage
                            src={posterPic}
                            alt={item.vod_name}
                            hideFallbackText
                            loading={idx === 0 ? 'eager' : 'lazy'}
                            className="w-full h-full object-cover"
                            onImageLoad={(info) => handleHeroImageLoad(key, info)}
                            onImageError={() => handleHeroImageError(key)}
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* TMDB 16:9 Crossfade Layer (fades in smoothly only after image decode completes) */}
                  {tmdbBackdrop && (
                    <div className={`hero-tmdb-layer ${tmdbReady ? 'is-ready' : ''}`}>
                      <PosterImage
                        key={tmdbBackdrop}
                        src={tmdbBackdrop}
                        alt={item.vod_name}
                        hideFallbackText
                        loading={idx === 0 ? 'eager' : 'lazy'}
                        className={`w-full h-full object-cover object-[center_22%] ${isActive ? 'hero-bg-drift' : ''}`}
                        onImageLoad={() => {
                          setHeroBackdropsReady((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
                        }}
                        onImageError={() => {
                          setHeroBackdrops((prev) => {
                            const next = { ...prev };
                            delete next[key];
                            return next;
                          });
                          setHeroBackdropsReady((prev) => {
                            const next = { ...prev };
                            delete next[key];
                            return next;
                          });
                        }}
                      />
                    </div>
                  )}

                  {/* Dual Stacked Gradient Fade Layers (smooth opacity crossfade on theme switch) */}
                  <div className="hero-fade hero-fade-dark" />
                  <div className="hero-fade hero-fade-light" />

                  {/* Editorial Foreground Content */}
                  <div className="absolute inset-0 z-10 flex flex-col justify-end px-6 lg:px-12 pb-10 lg:pb-12 pointer-events-none">
                    <div className="max-w-[560px] pointer-events-auto">
                      {/* Meta Row: Score + Year / Type / Quality */}
                      {(score || metaParts.length > 0) && (
                        <div className="flex flex-wrap items-center gap-2.5 mb-3 text-[13px] font-medium text-white/85">
                          {score && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-400/20 border border-amber-300/30 text-amber-200 text-[12px] font-semibold">
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                              </svg>
                              <span>{score}</span>
                            </span>
                          )}
                          {metaParts.map((part, i) => (
                            <span key={`${part}-${i}`} className="inline-flex items-center gap-2.5">
                              {i > 0 && <span className="opacity-45">·</span>}
                              <span className="truncate max-w-[200px]">{part}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      <h1 className="text-[36px] sm:text-[46px] lg:text-[52px] font-bold tracking-tight text-white leading-[1.08] mb-3.5 line-clamp-2 drop-shadow-[0_4px_24px_rgba(0,0,0,0.45)]">
                        {item.vod_name}
                      </h1>

                      {synopsis && (
                        <p className="text-[14px] leading-[1.6] text-white/78 line-clamp-2 mb-6 max-w-[500px]">
                          {synopsis}
                        </p>
                      )}

                      <div className={`flex items-center gap-3 ${synopsis ? '' : 'mt-6'}`}>
                        <button
                          type="button"
                          onClick={() => void launchPlay(item.siteKey, item.vod_id, { historyItem: latestHistory, detail })}
                          className="inline-flex items-center gap-2.5 px-7 py-3 rounded-full bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[14.5px] font-semibold shadow-[0_8px_24px_rgba(59,130,246,0.38)] transition-all active:scale-[0.98] cursor-pointer"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M6 4l15 8-15 8V4z" />
                          </svg>
                          <span>{playLabel}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openVodDetail(item)}
                          className="inline-flex items-center gap-1.5 px-6 py-3 rounded-full bg-white/14 hover:bg-white/22 text-white text-[14.5px] font-medium backdrop-blur-xl border border-white/18 transition-all active:scale-[0.98] cursor-pointer"
                        >
                          <span>详情</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        ) : (
          <div
            className="relative w-full h-full flex flex-col items-center justify-center text-center px-6 pt-12"
            style={{ background: 'linear-gradient(135deg, #0F172A 0%, #1E293B 58%, #0B0D12 100%)' }}
          >
            <div className="home-hero-empty-fade" aria-hidden="true" />
            <div className="relative z-10 flex flex-col items-center">
              <h2 className="text-[24px] font-semibold text-white mb-2">
                {activeSite ? (loadingHome ? `正在加载「${activeSite.name}」...` : '暂无推荐影片') : '未选择首页来源'}
              </h2>
              <p className="text-[14px] text-slate-300/80 mb-6">
                {activeSite ? '可尝试切换其他首页来源或直接搜索影片' : '请选择一个已启用站点作为首页片库'}
              </p>
              {!activeSite && (
                <div className="flex flex-wrap items-center justify-center gap-3 relative" ref={siteMenuRef}>
                  {enabledSites.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSiteMenuOpen((v) => !v)}
                      className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[13.5px] font-medium transition-all active:scale-[0.98] cursor-pointer"
                      style={{ boxShadow: '0 6px 18px rgba(59, 130, 246, 0.28)' }}
                    >
                      选择首页来源
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onManageSources}
                    className="px-5 py-2.5 rounded-full bg-white/14 hover:bg-white/22 text-white text-[13.5px] font-medium backdrop-blur-xl border border-white/18 transition-all cursor-pointer"
                  >
                    管理影视源
                  </button>

                  {siteMenuOpen && enabledSites.length > 0 && (
                    <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2.5 w-64 max-h-60 overflow-y-auto rounded-2xl surface-glass-strong p-2.5 z-40 text-left">
                      <div className="space-y-0.5">
                        {enabledSites.map((s) => (
                          <button
                            key={s.key}
                            type="button"
                            onClick={() => void selectHomeSite(s.key)}
                            className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13px] hover:bg-[var(--chip-hover)] cursor-pointer transition-colors"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            <span className="truncate">{s.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Subtle Bottom-Center Carousel Dots */}
        {heroItems.length > 1 && (
          <div className="absolute left-1/2 -translate-x-1/2 bottom-5 flex items-center gap-2 z-20">
            {heroItems.map((item, i) => (
              <button
                key={`dot-${item.siteKey}-${item.vod_id}`}
                type="button"
                aria-label={`切换到第 ${i + 1} 部推荐：${item.vod_name}`}
                onClick={() => setHeroIdx(i)}
                className={`h-[5px] rounded-full transition-all duration-300 cursor-pointer ${
                  i === safeHeroIdx
                    ? 'w-7 bg-white/90'
                    : 'w-[5px] bg-white/35 hover:bg-white/60'
                }`}
              />
            ))}
          </div>
        )}

        {/* Bottom-Right Home Site Switcher (hidden when no site selected to avoid duplicating empty-state button) */}
        {activeSite && (
          <div className="absolute right-6 lg:right-9 bottom-5 z-20" ref={siteMenuRef}>
            <button
              type="button"
              onClick={() => setSiteMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium text-white/90 hover:text-white bg-black/38 hover:bg-black/56 backdrop-blur-xl border border-white/14 transition-all cursor-pointer"
            >
              <span>来源：{activeSite.name}</span>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {siteMenuOpen && (
              <div className="absolute right-0 bottom-10 w-64 max-h-72 overflow-y-auto rounded-2xl surface-glass-strong p-2.5 z-40">
                <div className="flex items-center justify-between px-2 py-1 mb-1">
                  <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    切换首页来源
                  </span>
                  <span className="text-[11px] opacity-60" style={{ color: 'var(--text-secondary)' }}>
                    Esc
                  </span>
                </div>
                <div className="space-y-0.5">
                  {enabledSites.map((s) => {
                    const selected = s.key === activeSiteKey;
                    return (
                      <button
                        key={s.key}
                        type="button"
                        onClick={() => void selectHomeSite(s.key)}
                        className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13px] hover:bg-[var(--chip-hover)] cursor-pointer transition-colors"
                        style={{
                          color: selected ? 'var(--accent-text)' : 'var(--text-primary)',
                          background: selected ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <span className="truncate">{s.name}</span>
                        {selected && (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </button>
                    );
                  })}
                  {enabledSites.length === 0 && (
                    <div className="px-2.5 py-4 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      暂无可用站点，请前往「影视源」启用
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
