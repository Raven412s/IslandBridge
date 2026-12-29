'use client';

import { Download, ShieldAlert, Smartphone, TerminalSquare } from 'lucide-react';
import { CopyButton } from '@/components/checksum-copy';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import type { ReleaseManifest } from '@/lib/release-types';

interface DownloadDeckProps {
  manifest: ReleaseManifest;
}

export function DownloadDeck({ manifest }: DownloadDeckProps) {
  const installer = manifest.artifacts.find((a) => a.id === 'windows-installer');
  const portable = manifest.artifacts.find((a) => a.id === 'windows-portable');
  const apk = manifest.artifacts.find((a) => a.id === 'android-apk');

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {/* Windows Tauri v2 + Rust */}
      <article className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <TerminalSquare className="size-4 text-signal" />
                <h3 className="text-lg font-semibold text-foreground">
                  Windows Desktop
                </h3>
              </div>
              <p className="text-sm text-muted-foreground">
                Native Tauri v2 + Rust build for Windows 10 and 11 (x64). Reuses existing paired devices and Markdown notes automatically.
              </p>
            </div>
            <Badge variant="default">v{manifest.version}</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>{installer ? `Installer ${installer.sizeLabel}` : 'Run sync-downloads to package'}</span>
            {portable && <span>Standalone {portable.sizeLabel}</span>}
            <span>Requires WebView2</span>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {installer ? (
              <Button asChild size="lg">
                <a href={installer.url} download={installer.fileName}>
                  <Download className="size-4" />
                  <span>Download Windows installer</span>
                </a>
              </Button>
            ) : (
              <Button size="lg" disabled>
                Installer pending build
              </Button>
            )}

            {portable && (
              <Button asChild variant="outline" size="lg">
                <a href={portable.url} download={portable.fileName}>
                  <span>Portable .exe</span>
                </a>
              </Button>
            )}
          </div>
        </div>

        {installer && (
          <div className="mt-6 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">SHA-256 ({installer.fileName})</p>
                <p className="truncate font-mono text-[11px] text-foreground/85">
                  {installer.sha256}
                </p>
              </div>
              <CopyButton value={installer.sha256} label="Copy hash" />
            </div>
          </div>
        )}
      </article>

      {/* Android Kotlin APK */}
      <article className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Smartphone className="size-4 text-signal" />
                <h3 className="text-lg font-semibold text-foreground">
                  Android Companion
                </h3>
              </div>
              <p className="text-sm text-muted-foreground">
                Native Kotlin APK with Room offline retry queue, Share Sheet receiver, built-in hold-to-drag browser, and gesture-safe edge overlay.
              </p>
            </div>
            <Badge variant="verified">Android 10+</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>{apk ? `APK ${apk.sizeLabel}` : 'APK pending sync'}</span>
            <span>Tested on One UI 15 and MIUI 10</span>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            {apk ? (
              <Button asChild size="lg" variant="secondary">
                <a href={apk.url} download={apk.fileName}>
                  <Download className="size-4" />
                  <span>Download Android APK</span>
                </a>
              </Button>
            ) : (
              <Button size="lg" variant="secondary" disabled>
                APK pending sync
              </Button>
            )}

            <Dialog>
              <DialogTrigger asChild>
                <Button variant="ghost" size="sm">
                  <ShieldAlert className="size-3.5 text-caution" />
                  <span>Play Protect note</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Sideloading on Android 14 / 15</DialogTitle>
                  <DialogDescription>
                    Because IslandBridge includes an optional cross-app edge drag accessibility service (with window content reading disabled), Google Play Protect may pause sideloaded installs opened from Samsung My Files.
                  </DialogDescription>
                </DialogHeader>
                <ol className="mt-4 space-y-2.5 text-sm text-foreground/90">
                  <li>1. Open Google Play Store, tap your profile icon, then Play Protect.</li>
                  <li>2. Temporarily toggle off &ldquo;Scan apps with Play Protect&rdquo;.</li>
                  <li>3. Install <span className="font-mono text-xs">IslandBridge-Android.apk</span> from My Files.</li>
                  <li>4. Re-enable Play Protect immediately after installation finishes.</li>
                </ol>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {apk && (
          <div className="mt-6 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">SHA-256 ({apk.fileName})</p>
                <p className="truncate font-mono text-[11px] text-foreground/85">
                  {apk.sha256}
                </p>
              </div>
              <CopyButton value={apk.sha256} label="Copy hash" />
            </div>
          </div>
        )}
      </article>
    </div>
  );
}
