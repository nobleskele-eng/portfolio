"use client";

import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { Work } from "@/content/projects";
import { readyVideo } from "@/content/videos";

/**
 * A few silent seconds of each work, cut one after another for as long as
 * it's on the page. `pool` narrows the cut to some of the works; the first of
 * them comes up at once. With reduced motion, their posters, held still.
 */
export function Loops({
  works,
  pool = works,
  playing,
  onShow,
}: {
  works: Work[];
  pool?: Work[];
  playing: boolean;
  onShow?: (work: Work) => void;
}) {
  const reduced = useReducedMotion();
  const videos = useRef<Record<string, HTMLVideoElement | null>>({});
  const [slug, setSlug] = useState(pool[0]?.slug);
  // the one on screen left the pool: cut to the first that's in it
  const now = pool.find((w) => w.slug === slug) ?? pool[0];
  const next = pool[(pool.indexOf(now) + 1) % pool.length];

  const show = useRef(onShow);
  show.current = onShow;
  useEffect(() => {
    if (now) show.current?.(now);
  }, [now]);

  useEffect(() => {
    const v = now && videos.current[now.slug];
    if (!v || !playing || reduced) return;
    v.currentTime = 0;
    v.play().catch(() => {}); // refused (a phone saving power): the poster stays
    return () => v.pause();
  }, [now, playing, reduced]);

  return (
    <>
      {works.map((w) => {
        const video = readyVideo(w.video);
        if (!video) return null;
        const near = w === now || w === next;
        return (
          <video
            key={w.slug}
            ref={(el) => {
              videos.current[w.slug] = el;
              if (el) el.muted = true; // React leaves the attribute off, and phones only autoplay muted ones
            }}
            src={near && !reduced ? video.preview : undefined}
            poster={near ? video.poster : undefined}
            preload={near ? "auto" : "none"}
            muted
            playsInline
            loop={pool.length === 1}
            tabIndex={-1}
            aria-hidden
            disablePictureInPicture
            onEnded={() => {
              if (w === now && next) setSlug(next.slug);
            }}
            className="absolute inset-0 h-full w-full object-cover"
            style={{ visibility: w === now ? "visible" : "hidden" }}
          />
        );
      })}
    </>
  );
}
