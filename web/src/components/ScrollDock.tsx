import { useEffect, useState } from 'react';

export function ScrollDock() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;
    const onScroll = () => setVisible(scroller.scrollTop > 180);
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
    <div className={`scroll-dock ${visible ? 'visible' : ''}`}>
      <div className="glass-surface rounded-full p-1 flex flex-col items-center gap-1">
        <button
          type="button"
          title="回到顶部"
          onClick={scrollToTop}
          className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/15 cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
        </button>
        <div className="w-5 h-[1px]" style={{ background: 'var(--border-subtle)' }} />
        <button
          type="button"
          title="直达底部"
          onClick={scrollToBottom}
          className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/15 cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 5v14M19 12l-7 7-7-7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
