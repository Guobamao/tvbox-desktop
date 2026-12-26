import type { ReactNode } from 'react';
import { PosterImage } from './PosterImage';

export interface VodCardProps {
  pic?: string;
  title: string;
  remarks?: string;
  score?: string;
  /** 底部单行副标题（无 meta 时渲染，空串占位以对齐同行卡片） */
  subtitle?: string;
  /** 底部自定义信息行（优先级高于 subtitle） */
  meta?: ReactNode;
  onClick: () => void;
  /** 传入后在悬停操作条渲染主「播放」按钮 */
  onPlay?: () => void;
  /** 悬停操作条主/次详情按钮文案（传入后显示悬停操作条） */
  detailLabel?: string;
  /** 右上角移除按钮（如取消收藏）；启用后 remarks 自动移至左上角 */
  onRemove?: () => void;
  removeTitle?: string;
  removeLabel?: string;
}

export function VodCard({
  pic,
  title,
  remarks,
  score,
  subtitle,
  meta,
  onClick,
  onPlay,
  detailLabel,
  onRemove,
  removeTitle,
  removeLabel,
}: VodCardProps) {
  const hasScore = Boolean(score && score !== '0' && score !== '0.0');
  const showActions = Boolean(onPlay || detailLabel);

  return (
    <article className="poster-card">
      <div
        role="button"
        tabIndex={0}
        className="poster-frame focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onClick();
          }
        }}
      >
        <PosterImage src={pic ?? ''} alt={title} className="poster-art" />

        {remarks && (
          <div
            className={`absolute top-2.5 ${
              onRemove ? 'left-2.5 max-w-[68%]' : 'right-2.5 max-w-[78%]'
            } truncate px-2 py-0.5 rounded-md text-[10.5px] font-medium text-white/95 bg-black/58 backdrop-blur-md border border-white/12 pointer-events-none`}
          >
            {remarks}
          </div>
        )}

        {hasScore && !onRemove && (
          <div className="absolute top-2.5 left-2.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold text-amber-200 bg-black/58 backdrop-blur-md pointer-events-none">
            {score}
          </div>
        )}

        {onRemove && (
          <button
            type="button"
            title={removeTitle || '移除'}
            aria-label={removeLabel || removeTitle || `移除 ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/50 hover:bg-red-500/85 text-white/90 flex items-center justify-center backdrop-blur-md transition-colors cursor-pointer"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" aria-hidden="true">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        )}

        {showActions && (
          <div className="poster-actions">
            {onPlay && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPlay();
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-full bg-white text-[#0B0D12] hover:bg-white/90 text-[12px] font-semibold transition-colors cursor-pointer"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M6 4l15 8-15 8V4z" />
                </svg>
                <span>播放</span>
              </button>
            )}
            {detailLabel && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClick();
                }}
                className={
                  onPlay
                    ? 'flex-1 inline-flex items-center justify-center h-8 rounded-full bg-white/16 hover:bg-white/26 text-white text-[12px] font-medium backdrop-blur-md border border-white/18 transition-colors cursor-pointer'
                    : 'flex-1 inline-flex items-center justify-center h-8 rounded-full bg-white text-[#0B0D12] hover:bg-white/90 text-[12px] font-semibold transition-colors cursor-pointer'
                }
              >
                {detailLabel}
              </button>
            )}
          </div>
        )}
      </div>

      <h3
        className="mt-2.5 text-[13.5px] font-medium truncate px-0.5 cursor-pointer"
        style={{ color: 'var(--text-primary)' }}
        onClick={onClick}
      >
        {title}
      </h3>

      {meta !== undefined ? (
        meta
      ) : subtitle !== undefined ? (
        <div className="mt-0.5 text-[12px] truncate px-0.5 min-h-[18px]" style={{ color: 'var(--text-muted)' }}>
          {subtitle || '\u00A0'}
        </div>
      ) : null}
    </article>
  );
}
