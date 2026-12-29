import { Menu, nativeImage, Tray } from 'electron';

export interface TrayManagerOptions {
  iconPath: string;
  isVisible: () => boolean;
  isFullscreenHidePaused: () => boolean;
  onToggleVisible: () => void;
  onTogglePauseFullscreenHide: (paused: boolean) => void;
  onOpenNotesFolder: () => void;
  onRotatePairingPin: () => void;
  onQuit: () => void;
}

export class TrayManager {
  private readonly options: TrayManagerOptions;
  private tray: Tray | null = null;

  constructor(options: TrayManagerOptions) {
    this.options = options;
  }

  create(): void {
    if (this.tray !== null) {
      return;
    }

    const baseImage = nativeImage.createFromPath(this.options.iconPath);
    const trayImage = baseImage.isEmpty()
      ? baseImage
      : baseImage.resize({ width: 16, height: 16 });

    const tray = new Tray(trayImage);
    tray.setToolTip('IslandBridge');
    tray.on('click', () => {
      this.options.onToggleVisible();
      this.refreshMenu();
    });

    this.tray = tray;
    this.refreshMenu();
  }

  refreshMenu(): void {
    if (this.tray === null) {
      return;
    }

    const visible = this.options.isVisible();
    const paused = this.options.isFullscreenHidePaused();

    const menu = Menu.buildFromTemplate([
      {
        label: visible ? 'Hide Island' : 'Show Island',
        click: () => {
          this.options.onToggleVisible();
          this.refreshMenu();
        },
      },
      {
        label: 'Pause Fullscreen Auto-Hide',
        type: 'checkbox',
        checked: paused,
        click: (menuItem) => {
          this.options.onTogglePauseFullscreenHide(menuItem.checked);
          this.refreshMenu();
        },
      },
      { type: 'separator' },
      {
        label: 'Open Notes Folder',
        click: () => {
          this.options.onOpenNotesFolder();
        },
      },
      {
        label: 'Rotate Pairing PIN',
        click: () => {
          this.options.onRotatePairingPin();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          this.options.onQuit();
        },
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    if (this.tray !== null) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
