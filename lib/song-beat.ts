// Where the site's song is, for the landscape to move to. SongPlayer hands
// over its <audio>; the levels come from content/song-keyframes.json (made by
// scripts/song/keyframes.mjs), looked up by playback time, so the sound itself
// is never routed anywhere.
import { SONG } from "@/content/song";

interface Keyframes {
  song: string;
  fps: number;
  duration: number;
  /** a base-36 digit a frame, one string per band, low to high */
  bands: string[];
  /** [seconds, strength 0..1] */
  kicks: number[][];
}

/** A kick still ringing. */
export interface Ring {
  /** which kick of the song it was */
  n: number;
  /** seconds since it landed */
  age: number;
  strength: number;
}

export interface SongFrame {
  /** how loud each band is, low to high, 0..1 */
  bands: number[];
  /** the last kick, 1 as it lands and gone in under half a second */
  kick: number;
  /** kicks so far: which way to sway */
  beat: number;
  rings: Ring[];
}

// Levels jump up with the sound and fall away this slowly (seconds).
const FALL_S = 0.14;
const LOOKBACK = 12;
const KICK_S = 0.16;
export const RING_S = 1.9;
// How long the scene takes to pick the song up, and to come to rest after it.
const RISE_MS = 700;
const REST_MS = 900;
// What's heard trails what's reported by about this much.
const OUTPUT_LAG_S = 0.04;

let audio: HTMLAudioElement | null = null;
let keys: Keyframes | null = null;
let loading = false;
const listeners = new Set<() => void>();
// 0..1: how much of the song the scene is showing
let gain = 0;
let gainAt = 0;
// playback time only ticks a few times a second in some browsers: the clock runs on from the last tick
let tick = { song: 0, at: 0 };

const sounding = () => !!audio && !audio.paused && !audio.ended && !audio.muted && audio.volume > 0;

function load() {
  if (keys || loading) return;
  loading = true;
  import("@/content/song-keyframes.json").then(
    (m) => {
      const k = m.default as Keyframes;
      // keyframes for another song would only move the scene out of time
      if (SONG.src.endsWith(`/${k.song}`)) keys = k;
      tell();
    },
    () => {
      loading = false;
    },
  );
}

function tell() {
  listeners.forEach((l) => l());
}

/** SongPlayer's <audio>. Returns a function that lets go of it. */
export function followSong(el: HTMLAudioElement): () => void {
  audio = el;
  const on = () => {
    if (sounding()) load();
    tell();
  };
  const events = ["play", "playing", "pause", "seeked", "volumechange"] as const;
  events.forEach((e) => el.addEventListener(e, on));
  return () => {
    events.forEach((e) => el.removeEventListener(e, on));
    if (audio === el) audio = null;
    tell();
  };
}

/** Calls back whenever the song starts, stops or becomes readable. */
export function onSong(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Whether the scene has anything to move to: the song's playing, or still settling after it. */
export const songMoving = () => !!keys && (sounding() || gain > 0);

function songTime(now: number): number {
  const a = audio as HTMLAudioElement;
  if (a.currentTime !== tick.song || a.paused) tick = { song: a.currentTime, at: now };
  const t = tick.song + Math.min(0.5, (now - tick.at) / 1000) - OUTPUT_LAG_S;
  const d = (keys as Keyframes).duration;
  return ((t % d) + d) % d;
}

/** The song at this moment, or null when nothing's playing. `now` is performance.now(). */
export function songAt(now: number): SongFrame | null {
  const k = keys;
  if (!k || !audio) {
    gain = 0;
    return null;
  }
  const on = sounding();
  const dt = Math.min(100, Math.max(0, now - gainAt));
  gainAt = now;
  gain = on ? Math.min(1, gain + dt / RISE_MS) : Math.max(0, gain - dt / REST_MS);
  if (gain <= 0) return null;
  const g = gain * gain * (3 - 2 * gain);

  const t = songTime(now);
  const f = t * k.fps;
  const f0 = Math.floor(f);
  const bands = k.bands.map((s) => {
    let v = 0;
    for (let i = 0; i <= LOOKBACK && f0 - i >= 0; i++) {
      const x = parseInt(s[f0 - i] ?? "0", 36) / 35;
      v = Math.max(v, x * Math.exp(-((f - f0 + i) / k.fps) / FALL_S));
    }
    return v * g;
  });

  let kick = 0;
  let beat = 0;
  const rings: Ring[] = [];
  for (let n = 0; n < k.kicks.length; n++) {
    const [at, strength] = k.kicks[n];
    const age = t - at;
    if (age < 0) break;
    beat = n + 1;
    if (age > RING_S) continue;
    kick = Math.max(kick, strength * Math.exp(-age / KICK_S) * g);
    rings.push({ n, age, strength: strength * g });
  }
  return { bands, kick, beat, rings };
}
