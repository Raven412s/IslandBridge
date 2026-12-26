import type {
  DeviceEdge,
  NetworkDiagnostics,
  NotesConfig,
  PairedDevice,
  PairingInfo,
} from '@islandbridge/shared';
import { useEffect, useState } from 'react';
import { copyToClipboard, edgeArrow, edgeLabel } from '../utils/format';
import {
  IconCheck,
  IconChevronDown,
  IconClose,
  IconCopy,
  IconDevices,
  IconFolder,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconWarning,
} from './Icons';

export interface DevicesSettingsTabProps {
  pairing: PairingInfo | null;
  devices: PairedDevice[];
  diagnostics: NetworkDiagnostics | null;
  favorites: string[];
  notesConfig: NotesConfig | null;
  fullscreenHide: boolean;
  onRotatePin: () => Promise<void>;
  onUpdateEdge: (deviceId: string, edge: DeviceEdge) => Promise<void>;
  onUnpair: (deviceId: string) => Promise<void>;
  onAddFavorite: () => Promise<void>;
  onRemoveFavorite: (dir: string) => Promise<void>;
  onChooseExternalNotes: () => Promise<void>;
  onOpenNotesFolder: () => Promise<void>;
  onToggleFullscreenHide: (enabled: boolean) => Promise<void>;
  onOpenQrModal: () => void;
}

const EDGES: DeviceEdge[] = ['top', 'left', 'right', 'bottom'];

export function DevicesSettingsTab({
  pairing,
  devices,
  diagnostics,
  favorites,
  notesConfig,
  fullscreenHide,
  onRotatePin,
  onUpdateEdge,
  onUnpair,
  onAddFavorite,
  onRemoveFavorite,
  onChooseExternalNotes,
  onOpenNotesFolder,
  onToggleFullscreenHide,
  onOpenQrModal,
}: DevicesSettingsTabProps) {
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(devices[0]?.id ?? null);
  const [copiedField, setCopiedField] = useState<'pin' | 'url' | 'fp' | 'fw' | null>(null);

  useEffect(() => {
    if (devices.length === 0) {
      setSelectedDeviceId(null);
      return;
    }
    if (!selectedDeviceId || !devices.some((d) => d.id === selectedDeviceId)) {
      setSelectedDeviceId(devices[0]!.id);
    }
  }, [devices, selectedDeviceId]);

  const selectedDevice = devices.find((d) => d.id === selectedDeviceId) ?? null;

  const handleCopy = (text: string, which: 'pin' | 'url' | 'fp' | 'fw'): void => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedField(which);
      window.setTimeout(() => {
        setCopiedField((curr) => (curr === which ? null : curr));
      }, 1500);
    });
  };

  return (
    <div className="ib-devices-layout">
      {diagnostics?.vpnDetected && (
        <div className="ib-card ib-card--warning ib-stack" style={{ gap: 4 }} role="alert">
          <div className="ib-row" style={{ gap: 6 }}>
            <IconWarning size={14} style={{ color: 'var(--ib-warning)' }} />
            <strong style={{ fontSize: 12.5, color: '#fef3c7' }}>
              VPN detected ({diagnostics.vpnInterfaces.join(', ') || 'active tunnel'})
            </strong>
          </div>
          <span className="ib-muted" style={{ fontSize: 11.5 }}>
            {diagnostics.recommendedHint ??
              'Local LAN discovery may be blocked. Split-tunnel local traffic or pause VPN while pairing.'}
          </span>
        </div>
      )}

      {/* Hero Pairing Card */}
      <div className="ib-pair-hero">
        {pairing?.qrDataUrl ? (
          <button
            type="button"
            className="ib-qr-btn ib-qr-btn--hero"
            onClick={onOpenQrModal}
            aria-label="Enlarge pairing QR code"
            title="Click to open large scannable QR popup"
          >
            <img className="ib-qr ib-qr--hero" src={pairing.qrDataUrl} alt="Pairing QR" />
            <span className="ib-qr-btn__hint">Enlarge</span>
          </button>
        ) : (
          <div className="ib-qr-placeholder">No QR</div>
        )}

        <div className="ib-pair-hero__info">
          <div className="ib-row ib-row--between" style={{ gap: 8 }}>
            <div className="ib-stack" style={{ gap: 1 }}>
              <span className="ib-section-title" style={{ margin: 0 }}>
                Pair new device
              </span>
              <span className="ib-pin ib-pin--hero">{pairing?.pairingPin ?? '------'}</span>
            </div>
            <div className="ib-row" style={{ gap: 5 }}>
              {pairing?.pairingPin && (
                <button
                  type="button"
                  className="ib-btn ib-btn--sm"
                  onClick={() => handleCopy(pairing.pairingPin, 'pin')}
                >
                  {copiedField === 'pin' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                  {copiedField === 'pin' ? 'Copied' : 'PIN'}
                </button>
              )}
              <button
                type="button"
                className="ib-btn ib-btn--sm"
                onClick={() => void onRotatePin()}
              >
                <IconRefresh size={11} />
                Rotate
              </button>
            </div>
          </div>

          <div className="ib-pair-meta-grid">
            {pairing && pairing.hostCandidates.length > 0 && (
              <span className="ib-chip ib-chip--accent" style={{ fontFamily: 'var(--ib-mono)', fontSize: 10.5 }}>
                {pairing.hostCandidates[0]}:{pairing.port}
              </span>
            )}
            {pairing?.sendUrl && (
              <button
                type="button"
                className="ib-chip ib-chip--btn"
                title={pairing.sendUrl}
                onClick={() => handleCopy(pairing.sendUrl!, 'url')}
              >
                {copiedField === 'url' ? <IconCheck size={10} /> : <IconCopy size={10} />}
                <span>{copiedField === 'url' ? 'URL copied' : '/send link'}</span>
              </button>
            )}
          </div>

          {pairing?.certFingerprintSha256 && (
            <div className="ib-code-box">
              <code title={pairing.certFingerprintSha256}>
                SHA-256: {pairing.certFingerprintSha256}
              </code>
              <button
                type="button"
                className="ib-btn ib-btn--sm"
                onClick={() => handleCopy(pairing.certFingerprintSha256, 'fp')}
              >
                {copiedField === 'fp' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                {copiedField === 'fp' ? 'Copied' : 'Copy'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Connected Devices & Visual Desk Map */}
      <div className="ib-card ib-stack" style={{ gap: 10 }}>
        <div className="ib-row ib-row--between">
          <div className="ib-row" style={{ gap: 6 }}>
            <h3 className="ib-section-title" style={{ margin: 0 }}>
              Connected devices
            </h3>
            <span className="ib-chip">{devices.length}</span>
          </div>
          {selectedDevice && (
            <button
              type="button"
              className="ib-btn ib-btn--sm ib-btn--danger"
              onClick={() => void onUnpair(selectedDevice.id)}
            >
              <IconTrash size={11} />
              Unpair
            </button>
          )}
        </div>

        {devices.length === 0 ? (
          <div className="ib-empty" style={{ padding: '16px 12px' }}>
            <IconDevices size={22} style={{ opacity: 0.55 }} />
            <span className="ib-muted">No devices paired yet. Click the QR code above to scan from Android.</span>
          </div>
        ) : (
          <div className="ib-desk-split">
            <div className="ib-device-list">
              {devices.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className="ib-device-row"
                  data-active={d.id === selectedDeviceId}
                  onClick={() => setSelectedDeviceId(d.id)}
                >
                  <span className="ib-dot ib-dot--success" style={{ width: 7, height: 7 }} />
                  <span className="ib-device-row__info">
                    <span className="ib-device-row__name">{d.name}</span>
                    <span className="ib-device-row__sub">
                      {d.type} · enters from {edgeLabel(d.edge).toLowerCase()}
                    </span>
                  </span>
                  <span className="ib-chip ib-chip--accent">{edgeArrow(d.edge)}</span>
                </button>
              ))}
            </div>

            {selectedDevice && (
              <div className="ib-desk-map-v2" aria-label={`Desk side for ${selectedDevice.name}`}>
                {EDGES.map((edge) => (
                  <button
                    key={edge}
                    type="button"
                    className={`ib-desk-edge ib-desk-edge--${edge}`}
                    data-active={selectedDevice.edge === edge}
                    onClick={() => void onUpdateEdge(selectedDevice.id, edge)}
                  >
                    {edgeLabel(edge)}
                  </button>
                ))}
                <div className="ib-laptop-glyph" aria-hidden="true">
                  <div className="ib-laptop-glyph__screen">
                    <span>Laptop</span>
                  </div>
                  <div className="ib-laptop-glyph__base" />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Preferences Group */}
      <div className="ib-settings-group">
        <div className="ib-setting-row">
          <div className="ib-setting-row__text">
            <strong>Favorite drop folders</strong>
            <span className="ib-subtle">
              {favorites.length === 0 ? 'Asked on every transfer' : `${favorites.length} pinned`}
            </span>
          </div>
          <button type="button" className="ib-btn ib-btn--sm" onClick={() => void onAddFavorite()}>
            <IconPlus size={11} />
            Add
          </button>
        </div>

        {favorites.length > 0 && (
          <div className="ib-setting-chips">
            {favorites.map((dir) => (
              <span key={dir} className="ib-chip" title={dir}>
                <IconFolder size={11} />
                <span style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {dir}
                </span>
                <button
                  type="button"
                  className="ib-icon-btn"
                  style={{ width: 15, height: 15 }}
                  aria-label={`Remove ${dir}`}
                  onClick={() => void onRemoveFavorite(dir)}
                >
                  <IconClose size={10} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="ib-setting-divider" />

        <div className="ib-setting-row">
          <div className="ib-setting-row__text">
            <div className="ib-row" style={{ gap: 6 }}>
              <strong>External notes folder</strong>
              {notesConfig?.externalDir && (
                <span className={`ib-chip ${notesConfig.externalAvailable ? 'ib-chip--success' : 'ib-chip--warning'}`}>
                  {notesConfig.externalAvailable ? 'Synced' : 'Offline'}
                </span>
              )}
            </div>
            <span className="ib-subtle" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {notesConfig?.externalDir ?? 'Internal storage only'}
            </span>
          </div>
          <div className="ib-row" style={{ gap: 5 }}>
            <button type="button" className="ib-btn ib-btn--sm" onClick={() => void onChooseExternalNotes()}>
              Choose…
            </button>
            <button
              type="button"
              className="ib-btn ib-btn--sm"
              aria-label="Open notes folder"
              onClick={() => void onOpenNotesFolder()}
            >
              <IconFolder size={11} />
            </button>
          </div>
        </div>

        <div className="ib-setting-divider" />

        <label className="ib-setting-row" style={{ cursor: 'pointer' }}>
          <div className="ib-setting-row__text">
            <strong>Auto-hide in fullscreen</strong>
            <span className="ib-subtle">Hides island during games or fullscreen video</span>
          </div>
          <span className="ib-switch">
            <input
              type="checkbox"
              checked={fullscreenHide}
              onChange={(e) => void onToggleFullscreenHide(e.target.checked)}
            />
            <span className="ib-switch__track" />
          </span>
        </label>

        {diagnostics?.firewallCommand && (
          <>
            <div className="ib-setting-divider" />
            <details className="ib-disclosure">
              <summary className="ib-disclosure__summary">
                <span>Windows Firewall rule (Private &amp; Public)</span>
                <IconChevronDown size={13} />
              </summary>
              <div className="ib-code-box" style={{ marginTop: 6 }}>
                <code title={diagnostics.firewallCommand}>{diagnostics.firewallCommand}</code>
                <button
                  type="button"
                  className="ib-btn ib-btn--sm"
                  onClick={() => handleCopy(diagnostics.firewallCommand, 'fw')}
                >
                  {copiedField === 'fw' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                  {copiedField === 'fw' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
