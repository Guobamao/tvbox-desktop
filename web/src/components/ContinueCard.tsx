import { PosterImage } from '@/components/PosterImage';
import type { HistoryGroup, HistoryItem, VodDetail } from '@/types';
import {
  analyzeWatchState,
  cleanEpisodeLabel,
  formatDuration,
  formatRelativeTime,
  formatRemainingMinutes,
} from '@/utils/media';

export interface ContinueCardProps {
  group: HistoryGroup;
  detail?: VodDetail;
  onPlay: (latest: HistoryItem, detail?: VodDetail) => void;
  /** Optional remove action (Library history view places badges top-left and × top-right) */
  onRemove?: (groupKey: string) => void;
  showSourceCount?: boolean;
}

export function ContinueCard({
  group,
  detail,
  onPlay,
  onRemove,
  showSourceCount = false,
}: ContinueCardProps) {
  const latest = group.items[0];
  if (!latest) return null;

  const state = analyzeWatchState(latest, detail);
  const isCompletedCard = state.seriesCompleted;
  const hasNextEp = state.nextEp !== null;
  const hoverLabel = hasNextEp ? '播放下一集' : isCompletedCard ? '重新观看' : '继续播放';
  const relTime = formatRelativeTime(latest.updatedAt);

  const cleanEp = cleanEpisodeLabel(latest.epName);
  const cleanNextEp = state.nextEp ? cleanEpisodeLabel(state.nextEp.epName) : '';
  const statusText = hasNextEp
    ? [`下一集 · ${cleanNextEp}`, relTime].filter(Boolean).join(' · ')
    : isCompletedCard
      ? [cleanEp, '已看完', relTime].filter(Boolean).join(' · ')
      : state.validDuration
        ? [cleanEp, formatRemainingMinutes(state.remainingSec), relTime].filter(Boolean).join(' · ')
        : [cleanEp, latest.position > 0 ? `已看 ${formatDuration(latest.position)}` : '', relTime]
            .filter(Boolean)
            .join(' · ');

  return (
    <article
      role="button"
      tabIndex={0}
      className="continue-card group aspect-video focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      onClick={() => onPlay(latest, detail)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay(latest, detail);
        }
      }}
    >
      <PosterImage
        src={group.pic || latest.pic}
        alt={group.name}
        hideFallbackText
        className="continue-art w-full h-full object-cover object-[center_24%]"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-black/32 to-black/10" />

      {onRemove ? (
        <>
          <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 pointer-events-none">
            {isCompletedCard && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white/95 bg-white/18 backdrop-blur-md border border-white/18">
                已看完
              </span>
            )}
            {showSourceCount && group.items.length > 1 && (
              <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium text-white/90 bg-black/50 backdrop-blur-md border border-white/12">
                {group.items.length} 个来源
              </span>
            )}
          </div>
          <button
            type="button"
            title="移除记录"
            aria-label={`移除 ${group.name} 观看记录`}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(group.key);
            }}
            className="absolute top-2.5 right-2.5 z-10 w-7 h-7 rounded-full bg-black/45 hover:bg-red-500/85 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-md opacity-70 group-hover:opacity-100 transition-all cursor-pointer"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </>
      ) : (
        <>
          {isCompletedCard && (
            <div className="absolute top-3 right-3 px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white/90 bg-white/16 backdrop-blur-md border border-white/18">
              已看完
            </div>
          )}
          {hasNextEp && (
            <div className="absolute top-3 right-3 px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white/95 bg-black/50 backdrop-blur-md border border-white/18">
              上集已看完
            </div>
          )}
        </>
      )}

      <div className="continue-play-overlay absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/92 text-[#0B0D12] text-[12.5px] font-semibold shadow-[0_8px_24px_rgba(0,0,0,0.42)]">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 4l15 8-15 8V4z" />
          </svg>
          <span>{hoverLabel}</span>
        </div>
      </div>

      <div className="absolute left-3.5 right-3.5 bottom-3.5">
        <div className="text-[14.5px] font-semibold text-white truncate drop-shadow-sm">
          {group.name}
        </div>
        <div className="text-[12px] text-white/75 mt-0.5 truncate">{statusText}</div>
      </div>

      {state.validDuration && (
        <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-white/18">
          <div
            className="h-full transition-all duration-300"
            style={{
              width: isCompletedCard || hasNextEp ? '100%' : `${state.progressPct}%`,
              background: isCompletedCard ? 'rgba(255, 255, 255, 0.45)' : 'var(--accent)',
            }}
          />
        </div>
      )}
    </article>
  );
}
