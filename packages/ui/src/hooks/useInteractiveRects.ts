import type { RefObject } from 'react';
import { useCallback, useEffect, useRef } from 'react';

const HIT_TEST_PAD_PX = 4;

/**
 * Computes the element's untransformed layout box relative to the viewport so
 * Framer Motion CSS scale transforms during `layout` animations never lock
 * the Electron click-through region to a shrunk frame-1 sliver.
 */
function measureLayoutRect(el: HTMLElement): { x: number; y: number; width: number; height: number } {
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  if (width > 0 && height > 0) {
    let x = 0;
    let y = 0;
    let node: HTMLElement | null = el;
    while (node) {
      x += node.offsetLeft - node.scrollLeft;
      y += node.offsetTop - node.scrollTop;
      node = node.offsetParent as HTMLElement | null;
    }
    return {
      x: Math.max(0, Math.round(x) - HIT_TEST_PAD_PX),
      y: Math.max(0, Math.round(y) - HIT_TEST_PAD_PX),
      width: Math.round(width) + HIT_TEST_PAD_PX * 2,
      height: Math.round(height) + HIT_TEST_PAD_PX * 2,
    };
  }

  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

export function useInteractiveRects(
  ref: RefObject<HTMLElement | null>,
  deps: ReadonlyArray<unknown>,
): () => void {
  const lastKeyRef = useRef<string>('');

  const sendRectNow = useCallback((): void => {
    const node = ref.current;
    if (!node || typeof window === 'undefined' || !window.islandBridge) return;
    const rect = measureLayoutRect(node);
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;
    void window.islandBridge.setInteractiveRects([rect]);
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined' || !window.islandBridge) return;

    let rafId = 0;

    const schedule = (): void => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(sendRectNow);
    };

    sendRectNow();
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
  }, [ref, sendRectNow, ...deps]);

  return sendRectNow;
}
