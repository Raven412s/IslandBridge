import type { RefObject } from 'react';
import { useEffect, useRef } from 'react';

export function useInteractiveRects(
  ref: RefObject<HTMLElement | null>,
  deps: ReadonlyArray<unknown>,
): void {
  const lastKeyRef = useRef<string>('');

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined' || !window.islandBridge) return;

    let rafId = 0;

    const sendRect = (): void => {
      const node = ref.current;
      if (!node || !window.islandBridge) return;
      const r = node.getBoundingClientRect();
      const rect = {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
      const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (key === lastKeyRef.current) return;
      lastKeyRef.current = key;
      void window.islandBridge.setInteractiveRects([rect]);
    };

    const schedule = (): void => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(sendRect);
    };

    schedule();

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    observer?.observe(el);
    window.addEventListener('resize', schedule);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, ...deps]);
}
