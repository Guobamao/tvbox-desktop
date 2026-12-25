import type { Vod } from '@/types';
import { PosterImage } from './PosterImage';

interface VodCardProps {
  vod: Vod;
  showSite?: boolean;
  onClick: () => void;
}

export function VodCard({ vod, showSite = false, onClick }: VodCardProps) {
  return (
    <article className="poster-card" onClick={onClick}>
      <div className="poster-frame">
        <PosterImage
          src={vod.vod_pic}
          alt={vod.vod_name}
          className="poster-art w-full h-full object-cover transition-transform duration-500"
        />
        {vod.vod_remarks && (
          <div className="absolute top-2.5 right-2.5 max-w-[82%] truncate px-2 py-0.5 rounded-md text-[10.5px] font-medium text-white/95 bg-black/58 backdrop-blur-md border border-white/12">
            {vod.vod_remarks}
          </div>
        )}
        {vod.vod_score && vod.vod_score !== '0' && vod.vod_score !== '0.0' && (
          <div className="absolute bottom-2 left-2 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold text-amber-300 bg-black/60 backdrop-blur-md">
            {vod.vod_score}
          </div>
        )}
      </div>
      <h3 className="mt-2.5 text-[13.5px] font-medium truncate px-0.5" style={{ color: 'var(--text-primary)' }}>
        {vod.vod_name}
      </h3>
      {showSite && (
        <div className="mt-1 flex items-center justify-between gap-2 px-0.5">
          <span
            className="px-2 py-0.5 rounded-md text-[11px] truncate max-w-[75%]"
            style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
          >
            {vod.siteName}
          </span>
          {vod.vod_year && (
            <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
              {vod.vod_year}
            </span>
          )}
        </div>
      )}
    </article>
  );
}
