import { Download, Lock, Smartphone, Wifi } from 'lucide-react';
import { CopyButton } from '@/components/checksum-copy';
import { DownloadDeck } from '@/components/download-deck';
import { IslandStage } from '@/components/island-stage';
import { SiteHeader } from '@/components/site-header';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import rawManifest from '@/lib/release-manifest.json';
import type { ReleaseManifest } from '@/lib/release-types';

const manifest = rawManifest as ReleaseManifest;

const FIREWALL_CMD =
  'netsh advfirewall firewall add rule name="IslandBridge LAN (TCP 47821)" dir=in action=allow protocol=TCP localport=47821 profile=private,public';

const ARCHITECTURE_ROWS = [
  {
    title: 'Edge-aware incoming drops',
    detail:
      'Every paired phone or tablet owns a physical screen edge. Transfers pause in an ask-every-time offer card, stream in 4 MB Content-Range chunks with zero ZIP bundling, verify SHA-256 before moving into place, and drag out copy-safe.',
    spec: 'TCP 47821, 4 MB chunks',
  },
  {
    title: 'Native Windows media controls',
    detail:
      'Direct WinRT GSMTC session polling tracks active playback across Opera, Opera GX, Chrome, Edge, Firefox, Brave, Spotify, and VLC without spawning background PowerShell sidecars.',
    spec: 'WinRT GSMTC, 750 ms poll',
  },
  {
    title: 'Dual-persisted Markdown notes',
    detail:
      'Notes survive restarts, crashes, and app reinstalls. Every entry is stored as plain Markdown with YAML frontmatter and local image attachments inside both internal storage and your chosen folder (OneDrive friendly).',
    spec: 'UTF-8 .md with frontmatter',
  },
  {
    title: 'Offline Android queue and discovery',
    detail:
      'When the laptop sleeps or disconnects, files persist in Room on Android and auto-drain with exponential backoff once mDNS or UDP discovery finds your laptop back on Wi-Fi or mobile hotspot.',
    spec: 'mDNS + UDP 47822, Room DB',
  },
];

const INSTALL_STEPS = [
  {
    step: '1',
    title: 'Install IslandBridge on Windows',
    body: 'Run the NSIS setup executable above (or launch the standalone binary). Your Tab Island appears centered at the top edge without a taskbar icon or drop shadow.',
  },
  {
    step: '2',
    title: 'Sideload the Android APK',
    body: 'Transfer IslandBridge-Android.apk to your phone or tablet and install it. On Android 15 devices using Samsung My Files, review the Play Protect note inside the Downloads card.',
  },
  {
    step: '3',
    title: 'Pair over QR or 6-digit PIN',
    body: 'Open Devices inside the Island and click the QR code to enlarge it until scanned. Manual pairing also displays the copyable TLS SHA-256 fingerprint right on the card.',
  },
  {
    step: '4',
    title: 'Share or drag files across',
    body: 'Send straight from Samsung Gallery or My Files via Share Sheet, use the built-in 2-second hold-to-drag browser, or enable the gesture-safe edge overlay.',
  },
];

export default function HomePage() {
  const installer = manifest.artifacts.find((a) => a.id === 'windows-installer');
  const apk = manifest.artifacts.find((a) => a.id === 'android-apk');

  return (
    <div id="top" className="min-h-screen bg-background text-foreground">
      <SiteHeader />

      <main className="mx-auto max-w-6xl px-4 pb-24 sm:px-6">
        {/* Hero: interactive spatial stage first, headline + direct download CTAs */}
        <section className="pt-8 pb-16 sm:pt-12 sm:pb-24">
          <div className="mb-8 max-w-3xl space-y-4">
            <h1 className="text-4xl leading-[1.06] font-semibold text-foreground sm:text-5xl lg:text-[3.5rem]">
              Move files across the edge you actually sit beside.
            </h1>
            <p className="max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
              IslandBridge links Android phones and tablets to a floating, shadow-free Tab Island on Windows. Stream multi-gigabyte folders over LAN, control browser media natively, and keep portable Markdown notes pinned above your desktop.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button asChild size="lg">
                <a
                  href={installer?.url ?? '#downloads'}
                  download={installer?.fileName}
                >
                  <Download className="size-4" />
                  <span>Download for Windows</span>
                </a>
              </Button>
              <Button asChild size="lg" variant="outline">
                <a href={apk?.url ?? '#downloads'} download={apk?.fileName}>
                  <Smartphone className="size-4" />
                  <span>Download Android APK</span>
                </a>
              </Button>
            </div>
          </div>

          <IslandStage />
        </section>

        {/* Downloads */}
        <section id="downloads" className="scroll-mt-20 border-t border-border py-16 sm:py-20">
          <div className="mb-8 max-w-xl space-y-2">
            <h2 className="text-2xl font-semibold text-foreground sm:text-3xl">
              Direct downloads
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Built directly from this repository with SHA-256 checksums generated at package time. No cloud account, telemetry, or relay servers required.
            </p>
          </div>
          <DownloadDeck manifest={manifest} />
        </section>

        {/* Architecture Flow: asymmetric 2-column with open hairline rows */}
        <section id="features" className="scroll-mt-20 border-t border-border py-16 sm:py-20">
          <div className="grid gap-10 lg:grid-cols-[minmax(0,340px)_1fr] lg:gap-16">
            <div className="space-y-4 lg:sticky lg:top-24 lg:self-start">
              <h2 className="text-2xl font-semibold text-foreground sm:text-3xl">
                Built for local networks and huge files
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Instead of compressing folders into fragile ZIP archives or bouncing through third-party servers, IslandBridge streams directly from device storage to your chosen Windows drive.
              </p>
              <div className="flex flex-col gap-2 pt-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-2">
                  <Lock className="size-3.5 text-signal" />
                  <span>Self-signed ECDSA P-256 pinned TLS</span>
                </span>
                <span className="inline-flex items-center gap-2">
                  <Wifi className="size-3.5 text-signal" />
                  <span>Home Wi-Fi and Windows Mobile Hotspot</span>
                </span>
              </div>
            </div>

            <div className="divide-y divide-border border-t border-b border-border">
              {ARCHITECTURE_ROWS.map((row) => (
                <div key={row.title} className="grid gap-3 py-6 sm:grid-cols-[1fr_auto] sm:items-start sm:gap-8">
                  <div className="space-y-1.5">
                    <h3 className="text-base font-semibold text-foreground">{row.title}</h3>
                    <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">
                      {row.detail}
                    </p>
                  </div>
                  <span className="font-mono text-xs text-muted-foreground sm:text-right sm:pt-1 whitespace-nowrap">
                    {row.spec}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Real Hardware Matrix & Electron -> Rust Shift */}
        <section id="matrix" className="scroll-mt-20 border-t border-border py-16 sm:py-20">
          <div className="grid gap-14 lg:grid-cols-2">
            <div className="space-y-5">
              <div className="space-y-1.5">
                <h2 className="text-2xl font-semibold text-foreground">
                  Verified Android behavior
                </h2>
                <p className="text-sm text-muted-foreground">
                  Honest capabilities from real physical device testing.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2.5 pr-4 font-medium">Device</th>
                      <th className="py-2.5 pr-4 font-medium">Share &amp; Send tab</th>
                      <th className="py-2.5 font-medium">Cross-app edge drag</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    <tr>
                      <td className="py-3 pr-4">
                        <p className="font-medium text-foreground">Galaxy Tab A9</p>
                        <p className="text-xs text-muted-foreground">SM-X115, Android 15</p>
                      </td>
                      <td className="py-3 pr-4 text-verified">Supported</td>
                      <td className="py-3 text-verified">Supported</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4">
                        <p className="font-medium text-foreground">Redmi Note 7S</p>
                        <p className="text-xs text-muted-foreground">Android 10, MIUI</p>
                      </td>
                      <td className="py-3 pr-4 text-verified">Supported</td>
                      <td className="py-3 text-muted-foreground">
                        Blocked by MIUI multi-select
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-5">
              <div className="space-y-1.5">
                <h2 className="text-2xl font-semibold text-foreground">
                  Desktop engine transition
                </h2>
                <p className="text-sm text-muted-foreground">
                  Prototyped in Electron for rapid UI iteration, then rewritten in Rust + Tauri v2 using the exact same data directory and wire protocol.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="py-2.5 pr-4 font-medium">Subsystem</th>
                      <th className="py-2.5 pr-4 font-medium">Electron MVP</th>
                      <th className="py-2.5 font-medium">Tauri v2 + Rust</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    <tr>
                      <td className="py-3 pr-4 text-foreground">Installer / Binary</td>
                      <td className="py-3 pr-4 text-muted-foreground">Electron runtime</td>
                      <td className="py-3 text-foreground">2.53 MB setup / 7.04 MB exe</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 text-foreground">Host process memory</td>
                      <td className="py-3 pr-4 text-muted-foreground">Node + Chromium</td>
                      <td className="py-3 text-foreground">32.6 MB WS / 7.2 MB private*</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 text-foreground">Media controls</td>
                      <td className="py-3 pr-4 text-muted-foreground">PowerShell sidecar</td>
                      <td className="py-3 text-foreground">Native WinRT GSMTC</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 text-foreground">Fullscreen hide</td>
                      <td className="py-3 pr-4 text-muted-foreground">PowerShell polling</td>
                      <td className="py-3 text-foreground">Native Win32 API</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 text-foreground">Drag-out export</td>
                      <td className="py-3 pr-4 text-muted-foreground">Electron startDrag</td>
                      <td className="py-3 text-foreground">OLE DROPEFFECT_COPY</td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 text-foreground">Pairing migration</td>
                      <td className="py-3 pr-4 text-muted-foreground">%LOCALAPPDATA%</td>
                      <td className="py-3 text-verified">Zero re-pairing</td>
                    </tr>
                  </tbody>
                </table>
                <p className="mt-2.5 text-xs text-muted-foreground">
                  *Measured on the Rust host process alone during smoke test; Windows WebView2 renders in its shared system runtime.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Sequential Install Guide + Troubleshooting */}
        <section id="install" className="scroll-mt-20 border-t border-border py-16 sm:py-20">
          <div className="mb-10 max-w-xl space-y-2">
            <h2 className="text-2xl font-semibold text-foreground sm:text-3xl">
              Setup walkthrough
            </h2>
            <p className="text-sm text-muted-foreground">
              Four steps from download to your first cross-screen transfer.
            </p>
          </div>

          <ol className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {INSTALL_STEPS.map((item) => (
              <li key={item.step} className="space-y-2.5 border-t border-border pt-4">
                <span className="font-display text-sm font-semibold text-signal">
                  0{item.step}
                </span>
                <h3 className="text-base font-semibold text-foreground">{item.title}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">{item.body}</p>
              </li>
            ))}
          </ol>

          <div className="mt-14 max-w-3xl">
            <Accordion type="single" collapsible>
              <AccordionItem value="firewall">
                <AccordionTrigger>Allowing TCP port 47821 through Windows Firewall</AccordionTrigger>
                <AccordionContent className="space-y-3">
                  <p>
                    Windows may block incoming LAN connections when switching networks or using Mobile Hotspot. Run this rule in an elevated PowerShell window:
                  </p>
                  <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-3.5">
                    <code className="break-all font-mono text-xs text-foreground/90">
                      {FIREWALL_CMD}
                    </code>
                    <CopyButton value={FIREWALL_CMD} label="Copy" />
                  </div>
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="vpn">
                <AccordionTrigger>Using IslandBridge alongside a VPN</AccordionTrigger>
                <AccordionContent>
                  IslandBridge detects WireGuard, Wintun, Tailscale, Proton, Mullvad, OpenVPN, and similar adapters without altering your routing table. Enable LAN bypass or split tunneling in your VPN client, or connect both devices over Windows Mobile Hotspot.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="reinstall">
                <AccordionTrigger>Keeping notes safe across updates or reinstalls</AccordionTrigger>
                <AccordionContent>
                  Point the Notes settings card at any folder on your drive (including OneDrive). Each note is written as standard Markdown with YAML frontmatter and an adjacent attachments directory, so your notes stay readable outside the app forever.
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-8 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="inline-flex items-center gap-2 text-foreground/90">
            <span className="size-2 rounded-full bg-signal" aria-hidden="true" />
            <span>IslandBridge v{manifest.version} — local Android to Windows bridge</span>
          </p>
          <p>Direct LAN transfers, zero cloud storage, full local ownership</p>
        </div>
      </footer>
    </div>
  );
}
