import { useLayoutEffect, useRef } from 'react';

const scrollPositions = new Map<string, number>();

/** 跨路由同步保存与恢复主内容容器滚动位置，避免卸载高度坍塌或异步加载截断覆盖 */
export function useScrollMemory(key: string, ready = true) {
  const restoredKeyRef = useRef<string | null>(null);
  const currentYRef = useRef<number>(scrollPositions.get(key) ?? 0);

  // 挂载/切换页面时先绑定滚动监听并按目标位置初次恢复（不把被夹紧的值写回记忆）
  useLayoutEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;

    const target = scrollPositions.get(key) ?? 0;
    currentYRef.current = target;
    restoredKeyRef.current = null;

    scroller.scrollTop = target > 0 ? target : 0;
    if (ready && (target === 0 || Math.abs(scroller.scrollTop - target) <= 2)) {
      restoredKeyRef.current = key;
    }

    let userScrolling = false;
    const markUserIntent = () => {
      userScrolling = true;
    };
    const onScroll = () => {
      // 尚未完成目标位置恢复前，忽略容器高度变化引发的被动滚动夹紧，避免污染原记忆
      if (restoredKeyRef.current !== key && !userScrolling) return;
      currentYRef.current = scroller.scrollTop;
      scrollPositions.set(key, scroller.scrollTop);
    };

    scroller.addEventListener('wheel', markUserIntent, { passive: true });
    scroller.addEventListener('touchstart', markUserIntent, { passive: true });
    scroller.addEventListener('pointerdown', markUserIntent, { passive: true });
    scroller.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      scroller.removeEventListener('wheel', markUserIntent);
      scroller.removeEventListener('touchstart', markUserIntent);
      scroller.removeEventListener('pointerdown', markUserIntent);
      scroller.removeEventListener('scroll', onScroll);
      scrollPositions.set(key, currentYRef.current);
    };
  }, [key]);

  // 异步数据就绪后补一次精确恢复（若首帧因高度不足被浏览器夹紧）
  useLayoutEffect(() => {
    if (!ready || restoredKeyRef.current === key) return;
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;

    const target = scrollPositions.get(key) ?? 0;
    scroller.scrollTop = target > 0 ? target : 0;
    restoredKeyRef.current = key;
    currentYRef.current = scroller.scrollTop;
  }, [key, ready]);
}
