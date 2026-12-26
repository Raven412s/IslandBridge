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
  IconClose,
  IconCopy,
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
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedFp, setCopiedFp] = useState(false);
  const [copiedFirewall, setCopiedFirewall] = useState(false);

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

  const handleCopy = (text: string, which: 'url' | 'fp' | 'fw'): void => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) return;
      if (which === 'url') {
        setCopiedUrl(true);
        window.setTimeout(() => setCopiedUrl(false), 1500);
      } else if (which === 'fp') {
        setCopiedFp(true);
        window.setTimeout(() => setCopiedFp(false), 1500);
      } else {
        setCopiedFirewall(true);
        window.setTimeout(() => setCopiedFirewall(false), 1500);
      }
    });
  };

  return (
    <div className="ib-stack" style={{ gap: 10 }}>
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

      {/* Pairing */}
      <div className="ib-card">
        <h3 className="ib-section-title">Pair device</h3>
        <div className="ib-pairing-grid">
          {pairing?.qrDataUrl ? (
            <button
              type="button"
              className="ib-qr-btn"
              onClick={onOpenQrModal}
              aria-label="Enlarge pairing QR code"
              title="Click to open large scannable QR popup"
            >
              <img className="ib-qr" src={pairing.qrDataUrl} alt="Pairing QR" />
              <span className="ib-qr-btn__hint">Enlarge</span>
            </button>
          ) : (
            <div
              className="ib-qr"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(255,255,255,0.06)',
                color: 'var(--ib-text-subtle)',
                fontSize: 11,
                textAlign: 'center',
              }}
            >
              No QR
            </div>
          )}

          <div className="ib-stack" style={{ gap: 6, minWidth: 0 }}>
            <div className="ib-row ib-row--between">
              <div>
                <div className="ib-subtle">Pairing PIN</div>
                <div className="ib-pin">{pairing?.pairingPin ?? '------'}</div>
              </div>
              <button
                type="button"
                className="ib-btn ib-btn--sm"
                onClick={() => void onRotatePin()}
              >
                <IconRefresh size={11} />
                Rotate
              </button>
            </div>

            {pairing?.sendUrl && (
              <div className="ib-code-box">
                <code title={pairing.sendUrl}>{pairing.sendUrl}</code>
                <button
                  type="button"
                  className="ib-btn ib-btn--sm"
                  onClick={() => handleCopy(pairing.sendUrl!, 'url')}
                >
                  {copiedUrl ? <IconCheck size={11} /> : <IconCopy size={11} />}
                  {copiedUrl ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}

            {pairing && pairing.hostCandidates.length > 0 && (
              <span className="ib-subtle">
                LAN: {pairing.hostCandidates.join(', ')}:{pairing.port}
              </span>
            )}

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
                  {copiedFp ? <IconCheck size={11} /> : <IconCopy size={11} />}
                  {copiedFp ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Desk Edge Map & Paired Devices */}
      <div className="ib-card ib-stack" style={{ gap: 8 }}>
        <div className="ib-row ib-row--between">
          <h3 className="ib-section-title" style={{ margin: 0 }}>
            Paired devices &amp; desk side
          </h3>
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
          <span className="ib-subtle">No devices paired yet. Scan the QR code from your tablet or phone.</span>
        ) : (
          <>
            <div className="ib-row ib-row--wrap" style={{ gap: 6 }}>
              {devices.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`ib-chip ib-chip--btn ${d.id === selectedDeviceId ? 'ib-chip--accent' : ''}`}
                  onClick={() => setSelectedDeviceId(d.id)}
                >
                  <span>{d.name}</span>
                  <span className="ib-subtle">{edgeArrow(d.edge)}</span>
                </button>
              ))}
            </div>

            {selectedDevice && (
              <div className="ib-desk-map" aria-label={`Desk side for ${selectedDevice.name}`}>
                {EDGES.map((edge) => (
                  <div key={edge} className={`ib-desk-map__${edge}`}>
                    <button
                      type="button"
                      className="ib-btn ib-btn--sm ib-edge-btn"
                      data-active={selectedDevice.edge === edge}
                      onClick={() => void onUpdateEdge(selectedDevice.id, edge)}
                    >
                      {edgeLabel(edge)}
                    </button>
                  </div>
                ))}
                <div className="ib-desk-map__center">Laptop</div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Favorite Folders */}
      <div className="ib-card ib-stack" style={{ gap: 6 }}>
        <div className="ib-row ib-row--between">
          <h3 className="ib-section-title" style={{ margin: 0 }}>
            Favorite drop folders
          </h3>
          <button type="button" className="ib-btn ib-btn--sm" onClick={() => void onAddFavorite()}>
            <IconPlus size={11} />
            Add folder
          </button>
        </div>
        {favorites.length === 0 ? (
          <span className="ib-subtle">No pinned folders yet. You will still be asked on every transfer.</span>
        ) : (
          <div className="ib-row ib-row--wrap" style={{ gap: 6 }}>
            {favorites.map((dir) => (
              <span key={dir} className="ib-chip" title={dir}>
                <IconFolder size={11} />
                <span style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {dir}
                </span>
                <button
                  type="button"
                  className="ib-icon-btn"
                  style={{ width: 16, height: 16 }}
                  aria-label={`Remove ${dir}`}
                  onClick={() => void onRemoveFavorite(dir)}
                >
                  <IconClose size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Notes storage & Fullscreen auto-hide */}
      <div className="ib-card ib-stack" style={{ gap: 8 }}>
        <div className="ib-row ib-row--between">
          <div style={{ minWidth: 0 }}>
            <h3 className="ib-section-title" style={{ margin: 0 }}>
              External notes folder
            </h3>
            <span className="ib-subtle" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {notesConfig?.externalDir ?? 'Internal storage only'}
            </span>
          </div>
          <div className="ib-row" style={{ gap: 5 }}>
            {notesConfig?.externalDir && (
              <span className={`ib-chip ${notesConfig.externalAvailable ? 'ib-chip--success' : 'ib-chip--warning'}`}>
                {notesConfig.externalAvailable ? 'Synced' : 'Offline'}
              </span>
            )}
            <button type="button" className="ib-btn ib-btn--sm" onClick={() => void onChooseExternalNotes()}>
              Choose folder…
            </button>
            <button type="button" className="ib-btn ib-btn--sm" onClick={() => void onOpenNotesFolder()}>
              <IconFolder size={11} />
            </button>
          </div>
        </div>

        <label className="ib-row ib-row--between" style={{ cursor: 'pointer', fontSize: 12 }}>
          <span>Auto-hide island during fullscreen apps</span>
          <input
            type="checkbox"
            checked={fullscreenHide}
            onChange={(e) => void onToggleFullscreenHide(e.target.checked)}
            style={{ accentColor: 'var(--ib-accent)' }}
          />
        </label>
      </div>

      {/* Firewall helper */}
      {diagnostics?.firewallCommand && (
        <div className="ib-card ib-stack" style={{ gap: 5 }}>
          <h3 className="ib-section-title" style={{ margin: 0 }}>
            Windows Firewall rule (Private &amp; Public)
          </h3>
          <div className="ib-code-box">
            <code title={diagnostics.firewallCommand}>{diagnostics.firewallCommand}</code>
            <button
              type="button"
              className="ib-btn ib-btn--sm"
              onClick={() => handleCopy(diagnostics.firewallCommand, 'fw')}
            >
              {copiedFirewall ? <IconCheck size={11} /> : <IconCopy size={11} />}
              {copiedFirewall ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
