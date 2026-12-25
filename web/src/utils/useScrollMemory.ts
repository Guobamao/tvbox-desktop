import { useLayoutEffect } from 'react';

const scrollPositions = new Map<string, number>();

/** 跨路由同步保存与恢复主内容容器滚动位置，避免卸载高度坍塌覆盖 */
export function useScrollMemory(key: string) {
  useLayoutEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;

    const saved = scrollPositions.get(key);
    scroller.scrollTop = typeof saved === 'number' && saved > 0 ? saved : 0;

    let currentY = scroller.scrollTop;
    const onScroll = () => {
      currentY = scroller.scrollTop;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      scrollPositions.set(key, currentY);
    };
  }, [key]);
}
