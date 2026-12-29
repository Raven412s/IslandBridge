import { Download } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link
          href="#top"
          className="inline-flex items-center gap-2.5 font-display text-sm font-semibold tracking-tight text-foreground"
        >
          <span className="size-2.5 rounded-full bg-signal" aria-hidden="true" />
          <span>IslandBridge</span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-7 text-sm text-muted-foreground sm:flex"
        >
          <a href="#features" className="transition-colors hover:text-foreground">
            Capabilities
          </a>
          <a href="#matrix" className="transition-colors hover:text-foreground">
            Devices
          </a>
          <a href="#install" className="transition-colors hover:text-foreground">
            Install
          </a>
        </nav>

        <Button asChild size="sm">
          <a href="#downloads">
            <Download className="size-3.5" />
            <span>Downloads</span>
          </a>
        </Button>
      </div>
    </header>
  );
}
