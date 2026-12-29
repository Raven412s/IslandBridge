import { IslandApp } from '@islandbridge/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './base.css';
import './global.d';
import { createTauriBridge } from './tauri-bridge';

window.islandBridge = createTauriBridge();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <IslandApp />
    </StrictMode>,
  );
}
