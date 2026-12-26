// Minimal placeholder renderer for Task 7; Task 8 swaps this to mount <IslandApp /> from @islandbridge/ui.
const root = document.getElementById('root');

if (root) {
  root.style.display = 'flex';
  root.style.justifyContent = 'center';
  root.style.alignItems = 'flex-start';
  root.style.paddingTop = '8px';

  const pill = document.createElement('div');
  pill.style.display = 'inline-flex';
  pill.style.alignItems = 'center';
  pill.style.gap = '8px';
  pill.style.padding = '8px 16px';
  pill.style.borderRadius = '999px';
  pill.style.background = 'rgba(15, 18, 25, 0.9)';
  pill.style.border = '1px solid rgba(255, 255, 255, 0.14)';
  pill.style.color = '#f1f5f9';
  pill.style.fontSize = '13px';
  pill.style.fontWeight = '600';
  pill.style.userSelect = 'none';

  const dot = document.createElement('span');
  dot.style.width = '8px';
  dot.style.height = '8px';
  dot.style.borderRadius = '50%';
  dot.style.background = '#38bdf8';

  const label = document.createElement('span');
  label.textContent = 'IslandBridge';

  pill.append(dot, label);
  root.appendChild(pill);

  const reportInteractiveRect = (): void => {
    const r = pill.getBoundingClientRect();
    void window.islandBridge?.setInteractiveRects([
      { x: r.x, y: r.y, width: r.width, height: r.height },
    ]);
  };

  requestAnimationFrame(reportInteractiveRect);
  window.addEventListener('resize', reportInteractiveRect);
}
