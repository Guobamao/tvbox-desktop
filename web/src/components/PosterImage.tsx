import { useEffect, useState } from 'react';
import { api } from '@/api/tauri';

interface PosterImageProps {
  src?: string;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  loading?: 'lazy' | 'eager';
  hideFallbackText?: boolean;
  onImageLoad?: (info: { width: number; height: number }) => void;
  onImageError?: () => void;
}

const FALLBACK_GRADIENTS = [
  'linear-gradient(135deg, #0F172A 0%, #1E3A8A 60%, #0B0D12 100%)',
  'linear-gradient(135deg, #1E1B4B 0%, #4C1D95 60%, #0B0D12 100%)',
  'linear-gradient(135deg, #064E3B 0%, #0F766E 60%, #0B0D12 100%)',
  'linear-gradient(135deg, #451A03 0%, #B45309 60%, #0B0D12 100%)',
  'linear-gradient(135deg, #3B0764 0%, #9D174D 60%, #0B0D12 100%)',
];

function pickGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length];
}

export function PosterImage({
  src,
  alt,
  className = 'w-full h-full object-cover',
  style,
  loading = 'lazy',
  hideFallbackText = false,
  onImageLoad,
  onImageError,
}: PosterImageProps) {
  const [resolvedUrl, setResolvedUrl] = useState<string>('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!src) {
      setResolvedUrl('');
      onImageError?.();
      return;
    }
    void api.proxyImageUrl(src).then((url) => {
      if (active) setResolvedUrl(url);
    });
    return () => {
      active = false;
    };
  }, [src, onImageError]);

  if (!resolvedUrl || failed) {
    return (
      <div
        className="w-full h-full flex flex-col items-center justify-center p-4 text-center"
        style={{ background: pickGradient(alt) }}
      >
        {!hideFallbackText && (
          <div className="text-[14px] font-semibold text-white/90 line-clamp-2 leading-snug">{alt}</div>
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      loading={loading}
      decoding="async"
      className={className}
      style={style}
      onLoad={(e) => {
        const img = e.currentTarget;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          onImageLoad?.({ width: img.naturalWidth, height: img.naturalHeight });
        }
      }}
      onError={() => {
        setFailed(true);
        onImageError?.();
      }}
    />
  );
}
