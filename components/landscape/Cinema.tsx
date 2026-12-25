"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SHELVES, WORKS, type ShelfId } from "@/content/projects";
import { readyVideo } from "@/content/videos";
import { clock } from "@/lib/clock";
import { InkBurst, clipFor, innerToClear, outerFor, outerToCover } from "./inkBurst";
import InkVideo, { type VideoHandle } from "./InkVideo";
import { INK_PALE } from "./LinkIcons";

/**
 * A work, playing over the whole screen. It bursts out of a blot of ink from
 * wherever it was picked, stained with its own colours; going to another work
 * closes the ink over this one and opens it on the next; leaving drains it all
 * back into the page.
 */

export interface Showing {
  shelf: ShelfId;
  /** which of the volume's works */
  index: number;
  /** where on the screen it was picked (CSS px) */
  from: { x: number; y: number };
}

/** Marks the control on the page a closing video drains into. */
export const CINEMA_ORIGIN = "data-cinema-origin";

// The ink runs out over the page, then opens on the video (ms).
const SPREAD_MS = 760;
const OPEN_AFTER_MS = 170;
const OPEN_MS = 700;
// It holds shut this long at most for a video that's slow to start; after that
// it opens on the poster.
const HOLD_MS = 650;
// Closing over the video, and draining away.
const SHUT_MS = 330;
const DRAIN_MS = 460;
// With reduced motion, a plain fade.
const FADE_MS = 160;
// Controls get out of the way after this long without a move.
const QUIET_MS = 2200;
// The glow round the video: its own frames, this small, this often, each
// melting into the last so a hard-cut edit doesn't strobe the whole screen.
const GLOW = [32, 18];
const GLOW_MS = 70;
const GLOW_MELT = 0.2;
const SWIPE_PX = 60;

const outCubic = (t: number) => 1 - Math.pow(1 - t, 3);
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const inQuad = (t: number) => t * t;
const share = (ms: number, of: number) => Math.max(0, Math.min(1, ms / of));

function Stroke({ d, size = 24 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path d={d} filter="url(#ink-edge)" fill="none" stroke={INK_PALE} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const CONTROL = "ink-focus grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#14120f]/45 transition-colors hover:bg-[#14120f]/75";

export default function Cinema({
  showing,
  onIndex,
  onClosed,
}: {
  showing: Showing | null;
  onIndex: (index: number) => void;
  /** the last of the ink has gone */
  onClosed: () => void;
}) {
  return showing ? <Screen showing={showing} onIndex={onIndex} onClosed={onClosed} /> : null;
}

function Screen({ showing, onIndex, onClosed }: { showing: Showing; onIndex: (index: number) => void; onClosed: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inkRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<VideoHandle>(null);
  const burst = useRef<InkBurst | null>(null);
  const raf = useRef(0);
  const ready = useRef(false);
  /** the ink's moving: hold off anything else that would move it */
  const busy = useRef(false);
  const leaving = useRef(false);
  const seed = useRef(1);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [quiet, setQuiet] = useState(false);
  const [playing, setPlaying] = useState(false);
  const quietTimer = useRef<ReturnType<typeof setTimeout>>();

  const works = WORKS.filter((w) => w.shelf === showing.shelf && readyVideo(w.video));
  const at = Math.max(0, Math.min(showing.index, works.length - 1));
  const work = works[at];
  const video = readyVideo(work?.video);
  const colors = useRef<[string, string]>(["#8a8478", "#d8d2c4"]);
  if (video) colors.current = video.colors;

  const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Cuts the stage and draws the ink for one moment. */
  const pose = useCallback((x: number, y: number, outer: number, inner: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    // the ring has to stay ahead of the hole until it's off the screen
    const o = Math.max(outer, Math.min(outerFor(inner), outerToCover(far)));
    const cut = clipFor(inner);
    stage.style.clipPath = cut > far ? "none" : `circle(${cut.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`;
    if (inner >= innerToClear(far) || (o <= 0 && inner <= 0)) burst.current?.clear();
    else burst.current?.draw({ x, y, outer: o, inner, seed: seed.current, colors: colors.current });
  }, []);

  const reach = (x: number, y: number) => {
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    return { cover: outerToCover(far), clear: innerToClear(far) };
  };

  /** Runs `frame` every frame with the time since it began, until it returns true. */
  const run = useCallback((frame: (ms: number) => boolean) => {
    cancelAnimationFrame(raf.current);
    return new Promise<void>((done) => {
      const t0 = performance.now();
      const step = () => {
        if (frame(performance.now() - t0)) done();
        else raf.current = requestAnimationFrame(step);
      };
      step();
    });
  }, []);

  /** The ink opens on the video as soon as there's a frame to show. */
  const openFrom = useCallback(
    async (x: number, y: number, covered: boolean) => {
      const { cover, clear } = reach(x, y);
      let from = -1;
      await run((ms) => {
        const outer = covered ? cover : cover * outCubic(share(ms, SPREAD_MS));
        if (from < 0 && ms >= (covered ? 0 : OPEN_AFTER_MS) && (ready.current || ms > HOLD_MS)) from = ms;
        let inner = from < 0 ? 0 : clear * inOut(share(ms - from, OPEN_MS));
        // no wider than the ink that's out can hide
        if (outer < cover) while (inner > 1 && outerFor(inner) > outer) inner *= 0.94;
        pose(x, y, outer, inner);
        return from >= 0 && ms - from >= OPEN_MS;
      });
    },
    [pose, run],
  );

  const shutOn = useCallback(
    async (x: number, y: number) => {
      const { cover, clear } = reach(x, y);
      await run((ms) => {
        pose(x, y, cover, clear * (1 - inOut(share(ms, SHUT_MS))));
        return ms >= SHUT_MS;
      });
    },
    [pose, run],
  );

  // burst open; the video starts right away, while the click that asked for it still counts
  useLayoutEffect(() => {
    const host = inkRef.current;
    const stage = stageRef.current;
    if (!host || !stage) return;
    playerRef.current?.play();
    rootRef.current?.focus({ preventScroll: true });
    if (still()) {
      stage.style.clipPath = "none";
      const a = stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
      return () => a.cancel();
    }
    const ink = InkBurst.get();
    host.append(ink.canvas);
    burst.current = ink;
    const size = () => ink.resize(innerWidth, innerHeight, devicePixelRatio);
    size();
    window.addEventListener("resize", size);
    seed.current = 1 + Math.random() * 40;
    busy.current = true;
    openFrom(showing.from.x, showing.from.y, false).then(() => {
      busy.current = false;
    });
    return () => {
      window.removeEventListener("resize", size);
      cancelAnimationFrame(raf.current);
      ink.clear();
      ink.canvas.remove();
      burst.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function go(i: number, from?: { x: number; y: number }) {
    if (i < 0 || i >= works.length || i === at || busy.current || leaving.current) return;
    const x = from?.x ?? innerWidth / 2;
    const y = from?.y ?? innerHeight / 2;
    if (still()) {
      ready.current = false;
      onIndex(i);
      return;
    }
    busy.current = true;
    seed.current = 1 + Math.random() * 40;
    await shutOn(x, y);
    ready.current = false;
    onIndex(i);
    await openFrom(x, y, true);
    busy.current = false;
  }

  async function leave() {
    if (leaving.current) return;
    leaving.current = true;
    busy.current = true;
    const v = playerRef.current?.el;
    const loud = v?.volume ?? 1;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    if (still()) {
      await stageRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: "forwards" }).finished.catch(() => {});
      onClosed();
      return;
    }
    // back into the page where this work is, if it's on it
    const home = document.querySelector(`[${CINEMA_ORIGIN}]`)?.getBoundingClientRect();
    const x = home?.width ? home.left + home.width / 2 : showing.from.x;
    const y = home?.width ? home.top + home.height / 2 : showing.from.y;
    const { cover, clear } = reach(x, y);
    await run((ms) => {
      const inner = clear * (1 - inOut(share(ms, SHUT_MS)));
      const outer = cover * (1 - inQuad(share(ms - SHUT_MS * 0.55, DRAIN_MS)));
      if (v) v.volume = loud * (1 - share(ms, SHUT_MS));
      pose(x, y, inner > 1 ? Math.max(outer, outerFor(inner)) : outer, inner);
      return ms >= SHUT_MS * 0.55 + DRAIN_MS;
    });
    onClosed();
  }

  // the controls stay while anything's moving, focused from the keyboard, or paused
  const wake = useCallback(() => {
    setQuiet(false);
    clearTimeout(quietTimer.current);
    quietTimer.current = setTimeout(() => {
      const f = document.activeElement;
      if (f && f !== rootRef.current && rootRef.current?.contains(f) && f.matches(":focus-visible")) return;
      setQuiet(true);
    }, QUIET_MS);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(quietTimer.current);
  }, [wake, at]);

  // the video's light on the ink around it
  useEffect(() => {
    const g = glowRef.current?.getContext("2d");
    if (!g) return;
    const draw = (melt: number) => {
      const v = playerRef.current?.el;
      if (!v || v.readyState < 2 || !v.videoWidth) return;
      g.globalAlpha = melt;
      g.drawImage(v, 0, 0, GLOW[0], GLOW[1]);
    };
    if (!playing) return;
    const id = setInterval(() => draw(GLOW_MELT), GLOW_MS);
    return () => clearInterval(id);
  }, [playing, at]);

  function onKeyDown(e: React.KeyboardEvent) {
    wake();
    const onButton = (e.target as HTMLElement).tagName === "BUTTON";
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case "Escape":
        leave();
        break;
      case "ArrowLeft":
        go(at - 1);
        break;
      case "ArrowRight":
        go(at + 1);
        break;
      case " ":
        if (onButton) return; // the button clicks itself
        playerRef.current?.toggle();
        break;
      case "k":
        playerRef.current?.toggle();
        break;
      case "m":
        playerRef.current?.toggleMute();
        break;
      case "f":
        playerRef.current?.toggleFull();
        break;
      case "Tab": {
        const all = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]), input') ?? []);
        if (!all.length) return;
        const [first, last] = [all[0], all[all.length - 1]];
        const now = document.activeElement;
        if (e.shiftKey ? now === first || now === rootRef.current : now === last) (e.shiftKey ? last : first).focus();
        else return;
        break;
      }
      default:
        return;
    }
    e.preventDefault();
  }

  if (!work || !video) return null;
  const centre = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const volume = SHELVES.find((s) => s.id === showing.shelf)?.title;
  const chrome = `transition-opacity duration-300 ${playing && quiet ? "opacity-0" : "opacity-100"}`;
  const glow = video.colors;

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${work.title}, ${volume}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerMove={wake}
      onFocus={wake}
      className="fixed inset-0 z-[60] outline-none"
    >
      <div
        ref={stageRef}
        className={`cinema-stage font-ink absolute inset-0 overflow-hidden text-[#f3e9d3] ${playing && quiet ? "cursor-none" : ""}`}
        style={{ clipPath: "circle(0px)" }}
        onPointerDown={(e) => {
          swipe.current = e.pointerType === "mouse" || (e.target as HTMLElement).closest("[data-no-swipe]") ? null : { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const s = swipe.current;
          swipe.current = null;
          if (!s) return;
          const dx = e.clientX - s.x;
          if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) go(at + (dx < 0 ? 1 : -1), { x: e.clientX, y: e.clientY });
        }}
      >
        <div aria-hidden className="absolute inset-0" style={{ background: `radial-gradient(90% 90% at 30% 30%, ${glow[0]}55, transparent 70%), radial-gradient(80% 80% at 75% 75%, ${glow[1]}40, transparent 70%)` }} />
        <canvas ref={glowRef} aria-hidden width={GLOW[0]} height={GLOW[1]} className="cinema-glow" />
        <div aria-hidden className="cinema-shade absolute inset-0" />

        <div className="cinema-grid relative h-full">
          <header className={`flex items-center justify-between gap-4 px-4 sm:px-6 ${chrome}`}>
            <div className="min-w-0">
              <h2 className="truncate text-2xl font-medium leading-tight">{work.title}</h2>
              <p className="truncate text-base italic leading-tight text-[#f3e9d3]/80">
                {[work.group ?? volume, clock(video.duration)].join(", ")}
              </p>
            </div>
            <button type="button" onClick={leave} aria-label="Close video" className={CONTROL}>
              <Stroke d="M6 6 L18 18 M18 6 L6 18" />
            </button>
          </header>

          <div className="relative flex min-h-0 items-center justify-center">
            <InkVideo
              ref={playerRef}
              video={video}
              title={work.title}
              maxHeight="var(--cinema-room)"
              quiet={quiet}
              onReady={() => {
                ready.current = true;
              }}
              onPlaying={setPlaying}
            />
            {works.length > 1 && (
              <div className={`pointer-events-none absolute inset-x-0 top-1/2 hidden -translate-y-1/2 justify-between px-4 sm:flex ${chrome}`}>
                <button type="button" onClick={(e) => go(at - 1, centre(e))} disabled={at === 0} aria-label="Previous video" className={`${CONTROL} pointer-events-auto disabled:invisible`}>
                  <Stroke d="M15 5 L8 12 L15 19" />
                </button>
                <button type="button" onClick={(e) => go(at + 1, centre(e))} disabled={at === works.length - 1} aria-label="Next video" className={`${CONTROL} pointer-events-auto disabled:invisible`}>
                  <Stroke d="M9 5 L16 12 L9 19" />
                </button>
              </div>
            )}
          </div>

          <footer data-no-swipe className={`flex items-center justify-center px-3 ${chrome}`}>
            {works.length > 1 && (
              <div className="flex items-center gap-1.5 sm:gap-2">
                {works.map((w, i) => (
                  <button
                    key={w.slug}
                    type="button"
                    onClick={(e) => go(i, centre(e))}
                    aria-label={`Play ${w.title}`}
                    aria-current={i === at ? "true" : undefined}
                    className={`ink-focus relative h-9 w-12 overflow-hidden rounded-[2px] transition-[opacity,transform] duration-200 sm:h-11 sm:w-[4.5rem] ${i === at ? "scale-110 opacity-100" : "opacity-60 hover:opacity-100"}`}
                    style={{ boxShadow: i === at ? "0 0 0 2px var(--seal)" : "0 0 0 1px rgba(243, 233, 211, 0.3)" }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={readyVideo(w.video)?.poster} alt="" className="h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            )}
          </footer>
        </div>
      </div>
      <div ref={inkRef} aria-hidden className="pointer-events-none absolute inset-0" />
    </div>
  );
}
