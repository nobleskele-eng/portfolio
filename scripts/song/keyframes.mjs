/**
 * Turns the site's song into keyframes, the way After Effects' "Convert Audio
 * to Keyframes" does, so the landscape can move to it: how loud each of eight
 * bands is 30 times a second, and when the kicks land. The page only ever
 * looks up where the song is in this file, so playback itself is left alone.
 *
 * Run it again whenever content/song.ts points at another file. Needs ffmpeg
 * on PATH.
 *
 *   node scripts/song/keyframes.mjs [public/audio/me-n-you.mp3]
 */
import { spawnSync } from "node:child_process";
import { statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = process.argv[2] ?? join(ROOT, "public", "audio", "me-n-you.mp3");
const OUT = join(ROOT, "content", "song-keyframes.json");

const RATE = 22050;
const FPS = 30;
const N = 2048;
// Band edges in Hz, low to high.
const EDGES = [35, 90, 160, 320, 640, 1300, 2600, 5200, 10500];
// Each band is measured against its own loud moments, this far up its range.
const LOUD = 0.97;
const QUIET = 0.2;
// A kick: the low end jumping this far above its recent average, no closer
// together than this (seconds).
const KICK_RISE = 0.22;
const KICK_GAP = 0.2;
const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";

const r = spawnSync("ffmpeg", ["-v", "error", "-i", SRC, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
if (r.status !== 0) throw new Error(`ffmpeg couldn't read ${SRC}: ${r.stderr}`);
const pcm = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3)));
const duration = pcm.length / RATE;

/** In-place radix-2 FFT. */
function fft(re, im) {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j], re[i], im[j], im[i]];
  }
  for (let len = 2; len <= N; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < N; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const [c, s] = [Math.cos(a * k), Math.sin(a * k)];
        const p = i + k;
        const q = p + len / 2;
        const x = re[q] * c - im[q] * s;
        const y = re[q] * s + im[q] * c;
        re[q] = re[p] - x;
        im[q] = im[p] - y;
        re[p] += x;
        im[p] += y;
      }
    }
  }
}

const frames = Math.ceil(duration * FPS);
const bands = EDGES.slice(1).map(() => new Float32Array(frames));
const re = new Float64Array(N);
const im = new Float64Array(N);
for (let f = 0; f < frames; f++) {
  const mid = Math.round((f / FPS) * RATE);
  for (let i = 0; i < N; i++) {
    re[i] = (pcm[mid - N / 2 + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    im[i] = 0;
  }
  fft(re, im);
  for (let b = 0; b < bands.length; b++) {
    const lo = Math.max(1, Math.round((EDGES[b] * N) / RATE));
    const hi = Math.max(lo + 1, Math.round((EDGES[b + 1] * N) / RATE));
    let e = 0;
    for (let k = lo; k < hi; k++) e += re[k] ** 2 + im[k] ** 2;
    bands[b][f] = Math.sqrt(e / (hi - lo));
  }
}

const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const levels = bands.map((v) => {
  const sorted = [...v].sort((a, b) => a - b);
  const [lo, hi] = [at(sorted, QUIET), at(sorted, LOUD)];
  return Array.from(v, (x) => Math.max(0, Math.min(1, (x - lo) / (hi - lo || 1))));
});

// kicks: jumps in the lowest two bands
const low = levels[0].map((v, f) => Math.max(v, levels[1][f] * 0.8));
const kicks = [];
for (let f = 1; f < frames - 1; f++) {
  const from = Math.max(0, f - 5);
  const before = low.slice(from, f).reduce((a, b) => a + b, 0) / (f - from);
  const peak = Math.max(low[f], low[f + 1]);
  if (peak - before < KICK_RISE || low[f] <= low[f - 1]) continue;
  const t = f / FPS;
  if (kicks.length && t - kicks.at(-1)[0] < KICK_GAP) continue;
  kicks.push([Math.round(t * 1000) / 1000, Math.round(Math.min(1, peak) * 100) / 100]);
}

writeFileSync(
  OUT,
  `${JSON.stringify({
    song: basename(SRC),
    fps: FPS,
    duration: Math.round(duration * 1000) / 1000,
    // one string per band, low to high: a base-36 digit a frame
    bands: levels.map((v) => v.map((x) => DIGITS[Math.round(x * 35)]).join("")),
    // [seconds, strength]
    kicks,
  })}\n`,
);
const gaps = kicks.slice(1).map((k, i) => k[0] - kicks[i][0]).sort((a, b) => a - b);
console.log(`${basename(SRC)}: ${duration.toFixed(1)}s, ${frames} frames, ${kicks.length} kicks (typically ${at(gaps, 0.5)?.toFixed(2)}s apart), ${Math.round(statSync(OUT).size / 1000)} KB`);
