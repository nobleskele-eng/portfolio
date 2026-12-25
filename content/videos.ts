// Videos the works on the bookshelf play, by key. content/videos.json is
// written by scripts/videos/ingest.mjs: add an entry with the Drive file's
// `drive` id and `bytes`, run the script, and it fills in the rest. A video
// ingested from a file on disk (`node ingest.mjs key=path`) has no `drive`.
import data from "./videos.json";

export interface VideoSource {
  src: string;
  type: string;
}

export interface Video {
  /** Google Drive file id the original came from */
  drive?: string;
  bytes?: number;
  /** seconds in for the poster frame */
  posterAt?: number;
  /** seconds in for the few silent seconds the bookshelf loops */
  previewAt?: number;
  sources?: VideoSource[];
  poster?: string;
  preview?: string;
  /** what stands out most in it: stains the ink it bursts out of */
  colors?: string[];
  width?: number;
  height?: number;
  duration?: number;
}

/** A video that's been ingested and can play. */
export type ReadyVideo = Required<Pick<Video, "sources" | "poster" | "width" | "height" | "duration">> &
  Pick<Video, "preview"> & { colors: [string, string] };

// for a video ingested before colours were picked: just ink
const NO_COLORS: [string, string] = ["#8a8478", "#d8d2c4"];

const VIDEOS = data as Record<string, Video>;

const ready = new Map<string, ReadyVideo>();

/** The same object every time for the same key. */
export function readyVideo(key: string | undefined): ReadyVideo | null {
  if (!key) return null;
  const known = ready.get(key);
  if (known) return known;
  const v = VIDEOS[key];
  if (!v?.sources?.length || !v.poster || !v.width || !v.height || !v.duration) return null;
  const { sources, poster, preview, width, height, duration } = v;
  const colors: [string, string] = v.colors?.length === 2 ? [v.colors[0], v.colors[1]] : NO_COLORS;
  const r: ReadyVideo = { sources, poster, preview, colors, width, height, duration };
  ready.set(key, r);
  return r;
}
