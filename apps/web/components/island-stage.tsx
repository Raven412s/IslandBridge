'use client';

import {
  Check,
  ChevronUp,
  FolderDown,
  Laptop,
  Music,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Smartphone,
  StickyNote,
  Tablet,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

type EdgeSide = 'left' | 'right';

interface DemoTask {
  id: string;
  label: string;
  done: boolean;
}

const DEFAULT_TASKS: DemoTask[] = [
  { id: 't1', label: 'Bring laptop notes folder to OneDrive', done: true },
  { id: 't2', label: 'Set Galaxy Tab A9 edge to Left', done: false },
  { id: 't3', label: 'Test 3.2 GB raw footage resume over hotspot', done: false },
];

export function IslandStage() {
  const [expanded, setExpanded] = useState(true);
  const [activeTab, setActiveTab] = useState('drops');
  const [edgePulse, setEdgePulse] = useState<EdgeSide | null>(null);
  const [transfer, setTransfer] = useState<{
    device: string;
    edge: EdgeSide;
    file: string;
    sizeLabel: string;
    progress: number;
    status: 'active' | 'done';
  } | null>({
    device: 'Galaxy Tab A9',
    edge: 'left',
    file: 'trip-footage-raw.mp4',
    sizeLabel: '1.84 GB',
    progress: 100,
    status: 'done',
  });
  const [isPlaying, setIsPlaying] = useState(true);
  const [positionSec, setPositionSec] = useState(92);
  const [tasks, setTasks] = useState<DemoTask[]>(DEFAULT_TASKS);
  const [newTask, setNewTask] = useState('');
  const [deviceEdges, setDeviceEdges] = useState<Record<string, EdgeSide>>({
    tab: 'left',
    phone: 'right',
  });
  const [offsetX, setOffsetX] = useState(0);

  const dragRef = useRef<{ startX: number; baseOffset: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('ib_web_demo_tasks');
      if (saved) {
        const parsed = JSON.parse(saved) as DemoTask[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTasks(parsed);
        }
      }
    } catch {
      // Ignore storage errors in sandboxed iframes.
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem('ib_web_demo_tasks', JSON.stringify(tasks));
    } catch {
      // Ignore storage errors.
    }
  }, [tasks]);

  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      setPositionSec((p) => (p >= 244 ? 0 : p + 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isPlaying]);

  useEffect(() => {
    if (!transfer || transfer.status !== 'active') return;
    const id = window.setInterval(() => {
      setTransfer((prev) => {
        if (!prev || prev.status !== 'active') return prev;
        const next = Math.min(100, prev.progress + 9);
        return {
          ...prev,
          progress: next,
          status: next >= 100 ? 'done' : 'active',
        };
      });
    }, 160);
    return () => window.clearInterval(id);
  }, [transfer]);

  function simulateDrop(edge: EdgeSide) {
    const device = edge === 'left' ? 'Galaxy Tab A9' : 'Redmi Note 7S';
    const file = edge === 'left' ? 'mountain-raw-batch (14 files)' : 'scan-receipt.pdf';
    const sizeLabel = edge === 'left' ? '2.42 GB' : '4.6 MB';
    setEdgePulse(edge);
    setExpanded(true);
    setActiveTab('drops');
    setTransfer({
      device,
      edge,
      file,
      sizeLabel,
      progress: 8,
      status: 'active',
    });
    window.setTimeout(() => setEdgePulse(null), 1500);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('button, input')) return;
    dragRef.current = { startX: e.clientX, baseOffset: offsetX };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    const maxShift = Math.min(160, ((stageRef.current?.clientWidth ?? 640) - 320) / 2);
    const next = Math.max(
      -Math.max(0, maxShift),
      Math.min(Math.max(0, maxShift), dragRef.current.baseOffset + (e.clientX - dragRef.current.startX)),
    );
    setOffsetX(next);
  }

  function handlePointerUp() {
    dragRef.current = null;
  }

  function formatTime(sec: number) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function toggleTask(id: string) {
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  }

  function addTask(e: React.FormEvent) {
    e.preventDefault();
    const text = newTask.trim();
    if (!text) return;
    setTasks((prev) => [...prev, { id: `t-${Date.now()}`, label: text, done: false }]);
    setNewTask('');
  }

  return (
    <div className="space-y-4">
      <div
        ref={stageRef}
        className="relative overflow-hidden rounded-2xl border border-border bg-card/70 px-3 pt-4 pb-6 sm:px-6 sm:pb-8"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 0%, oklch(0.745 0.145 232 / 0.11), transparent 58%)',
        }}
      >
        {/* Edge indicator rails mirroring the laptop's spatial awareness */}
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-6 left-0 w-1 rounded-r-full bg-signal transition-opacity duration-300',
            edgePulse === 'left' || transfer?.edge === 'left'
              ? 'edge-beam opacity-100'
              : 'opacity-20',
          )}
        />
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-y-6 right-0 w-1 rounded-l-full bg-signal transition-opacity duration-300',
            edgePulse === 'right' || transfer?.edge === 'right'
              ? 'edge-beam opacity-100'
              : 'opacity-20',
          )}
        />

        {/* Animated flying packet strip on simulated drop */}
        {edgePulse === 'left' && (
          <div
            aria-hidden="true"
            className="packet-left pointer-events-none absolute top-9 left-2 h-1.5 w-20 rounded-full bg-signal"
          />
        )}
        {edgePulse === 'right' && (
          <div
            aria-hidden="true"
            className="packet-right pointer-events-none absolute top-9 right-2 h-1.5 w-20 rounded-full bg-signal"
          />
        )}

        {/* Top bezel context row */}
        <div className="mb-4 flex items-center justify-between text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Tablet className="size-3.5 text-signal" />
            <span className="hidden sm:inline">Left edge: Galaxy Tab A9</span>
            <span className="sm:hidden">Left tablet</span>
          </span>
          <span className="text-[11px] text-muted-foreground/80">
            Interactive replica (drag to move, double-click to center)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="hidden sm:inline">Right edge: Redmi Note 7S</span>
            <span className="sm:hidden">Right phone</span>
            <Smartphone className="size-3.5 text-signal" />
          </span>
        </div>

        {/* Authentic shadow-free Tab Island replica */}
        <div className="flex min-h-[252px] items-start justify-center">
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={() => setOffsetX(0)}
            style={{ transform: `translateX(${offsetX}px)` }}
            className={cn(
              'relative border border-border bg-background/95 backdrop-blur-xl transition-[width,border-radius] duration-200 select-none',
              expanded
                ? 'w-full max-w-[540px] rounded-[22px]'
                : 'w-[248px] rounded-full cursor-pointer',
            )}
          >
            {!expanded ? (
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="flex h-9 w-full items-center justify-between gap-2 px-3 text-xs text-foreground cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 truncate">
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      transfer?.status === 'active'
                        ? 'bg-signal'
                        : isPlaying
                          ? 'bg-verified'
                          : 'bg-muted-foreground',
                    )}
                  />
                  <span className="truncate font-medium">
                    {transfer?.status === 'active'
                      ? `${transfer.device} ${transfer.progress}%`
                      : isPlaying
                        ? 'Midnight Drive'
                        : 'IslandBridge'}
                  </span>
                </span>
                <span className="text-[11px] text-muted-foreground">Open</span>
              </button>
            ) : (
              <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2 cursor-grab active:cursor-grabbing">
                  <TabsList className="h-8 border-0 bg-transparent p-0">
                    <TabsTrigger value="drops" className="px-2.5 py-1 text-xs">
                      <FolderDown className="size-3.5" />
                      <span>Drops</span>
                    </TabsTrigger>
                    <TabsTrigger value="media" className="px-2.5 py-1 text-xs">
                      <Music className="size-3.5" />
                      <span>Media</span>
                    </TabsTrigger>
                    <TabsTrigger value="notes" className="px-2.5 py-1 text-xs">
                      <StickyNote className="size-3.5" />
                      <span>Notes</span>
                    </TabsTrigger>
                    <TabsTrigger value="devices" className="px-2.5 py-1 text-xs">
                      <Laptop className="size-3.5" />
                      <span>Devices</span>
                    </TabsTrigger>
                  </TabsList>

                  <button
                    type="button"
                    aria-label="Collapse island preview"
                    onClick={() => setExpanded(false)}
                    className="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground cursor-pointer"
                  >
                    <ChevronUp className="size-4" />
                  </button>
                </div>

                <div className="min-h-[188px] p-4">
                  <TabsContent value="drops" className="mt-0 space-y-3">
                    {transfer && (
                      <div className="rounded-xl border border-border/80 bg-card/80 p-3.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">
                              {transfer.file}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              From {transfer.device} ({transfer.edge} edge)
                            </p>
                          </div>
                          <Badge
                            variant={transfer.status === 'done' ? 'verified' : 'default'}
                          >
                            {transfer.status === 'done' ? 'SHA-256 ok' : `${transfer.progress}%`}
                          </Badge>
                        </div>

                        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                          <div
                            className={cn(
                              'h-full rounded-full transition-[width] duration-150',
                              transfer.status === 'done' ? 'bg-verified' : 'bg-signal',
                            )}
                            style={{ width: `${transfer.progress}%` }}
                          />
                        </div>

                        <div className="mt-2.5 flex items-center justify-between text-xs text-muted-foreground">
                          <span>{transfer.sizeLabel}</span>
                          <span>Destination asked per transfer</span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => simulateDrop('left')}
                      >
                        <Tablet className="size-3.5 text-signal" />
                        <span>Simulate tablet drop</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => simulateDrop('right')}
                      >
                        <Smartphone className="size-3.5 text-signal" />
                        <span>Simulate phone drop</span>
                      </Button>
                    </div>
                  </TabsContent>

                  <TabsContent value="media" className="mt-0">
                    <div className="rounded-xl border border-border/80 bg-card/80 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="flex size-12 shrink-0 items-center justify-center rounded-xl border border-border bg-secondary"
                            style={{
                              backgroundImage:
                                'linear-gradient(135deg, oklch(0.32 0.08 232), oklch(0.20 0.02 260))',
                            }}
                          >
                            <Music className="size-5 text-signal" />
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">
                              Midnight Drive (Live Session)
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              Opera Browser via WinRT GSMTC
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label="Previous track"
                            onClick={() => setPositionSec(0)}
                            className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer"
                          >
                            <SkipBack className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={isPlaying ? 'Pause playback' : 'Play playback'}
                            onClick={() => setIsPlaying((v) => !v)}
                            className="inline-flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
                          >
                            {isPlaying ? (
                              <Pause className="size-4" />
                            ) : (
                              <Play className="size-4 translate-x-0.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label="Next track"
                            onClick={() => setPositionSec(18)}
                            className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground cursor-pointer"
                          >
                            <SkipForward className="size-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-4 space-y-1.5">
                        <input
                          type="range"
                          min={0}
                          max={244}
                          value={positionSec}
                          aria-label="Playback position"
                          onChange={(e) => setPositionSec(Number(e.target.value))}
                          className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-secondary accent-signal"
                        />
                        <div className="flex justify-between font-mono text-[11px] text-muted-foreground">
                          <span>{formatTime(positionSec)}</span>
                          <span>4:04</span>
                        </div>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="notes" className="mt-0 space-y-2.5">
                    <div className="space-y-1.5">
                      {tasks.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          onClick={() => toggleTask(task.id)}
                          className="flex w-full items-center gap-2.5 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-left text-xs transition-colors hover:bg-card cursor-pointer"
                        >
                          <span
                            className={cn(
                              'flex size-4 shrink-0 items-center justify-center rounded border',
                              task.done
                                ? 'border-verified bg-verified/20 text-verified'
                                : 'border-border',
                            )}
                          >
                            {task.done && <Check className="size-3" />}
                          </span>
                          <span
                            className={cn(
                              task.done
                                ? 'text-muted-foreground line-through'
                                : 'text-foreground',
                            )}
                          >
                            {task.label}
                          </span>
                        </button>
                      ))}
                    </div>

                    <form onSubmit={addTask} className="flex gap-2">
                      <input
                        type="text"
                        value={newTask}
                        onChange={(e) => setNewTask(e.target.value)}
                        placeholder="Add Markdown checklist item..."
                        className="h-8 flex-1 rounded-lg border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      />
                      <Button type="submit" size="sm" variant="secondary">
                        Add
                      </Button>
                    </form>
                  </TabsContent>

                  <TabsContent value="devices" className="mt-0 space-y-2.5">
                    {[
                      { id: 'tab', name: 'Galaxy Tab A9', os: 'Android 15 (One UI)' },
                      { id: 'phone', name: 'Redmi Note 7S', os: 'Android 10 (MIUI)' },
                    ].map((dev) => (
                      <div
                        key={dev.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card/70 px-3.5 py-2.5"
                      >
                        <div>
                          <p className="text-sm font-medium text-foreground">{dev.name}</p>
                          <p className="text-xs text-muted-foreground">{dev.os}</p>
                        </div>
                        <div className="flex items-center gap-1 rounded-full border border-border bg-background p-0.5">
                          {(['left', 'right'] as const).map((side) => (
                            <button
                              key={side}
                              type="button"
                              onClick={() =>
                                setDeviceEdges((prev) => ({ ...prev, [dev.id]: side }))
                              }
                              className={cn(
                                'rounded-full px-2.5 py-1 text-[11px] font-medium capitalize transition-colors cursor-pointer',
                                deviceEdges[dev.id] === side
                                  ? 'bg-secondary text-foreground'
                                  : 'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {side}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </TabsContent>
                </div>
              </Tabs>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
