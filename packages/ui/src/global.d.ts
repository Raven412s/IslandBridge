import type { IslandBridge } from '@islandbridge/shared';

declare global {
  interface Window {
    islandBridge: IslandBridge;
  }
}

declare module '*.css';

export {};
