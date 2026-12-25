import { useEffect, useState } from 'react';

interface ScrollDockProps {
  subtle?: boolean;
}

export function ScrollDock({ subtle = false }: ScrollDockProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;
    const onScroll = () => setVisible(scroller.scrollTop > 260);
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, []);

  const scrollToTop = () => {
    document.getElementById('app-scroll-container')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const scrollToBottom = () => {
    const el = document.getElementById('app-scroll-container');
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  return (
    <div className={`scroll-dock ${subtle ? 'subtle' : ''} ${visible ? 'visible' : ''}`}>
      <div className={`rounded-full p-1 flex flex-col items-center gap-0.5 ${subtle ? 'scroll-dock-pill-subtle' : 'glass-surface gap-1'}`}>
        <button
          type="button"
          title="回到顶部"
          aria-label="回到顶部"
          onClick={scrollToTop}
          className={`${subtle ? 'w-8 h-8' : 'w-9 h-9'} rounded-full flex items-center justify-center hover:bg-[var(--win-btn-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] cursor-pointer transition-colors`}
          style={{ color: 'var(--text-primary)' }}
        >
          <svg width={subtle ? 14 : 16} height={subtle ? 14 : 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
        </button>
        <div className="w-4 h-[1px]" style={{ background: 'var(--border-subtle)' }} />
        <button
          type="button"
          title="直达底部"
          aria-label="直达底部"
          onClick={scrollToBottom}
          className={`${subtle ? 'w-8 h-8' : 'w-9 h-9'} rounded-full flex items-center justify-center hover:bg-[var(--win-btn-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] cursor-pointer transition-colors`}
          style={{ color: 'var(--text-primary)' }}
        >
          <svg width={subtle ? 14 : 16} height={subtle ? 14 : 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M19 12l-7 7-7-7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
