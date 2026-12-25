/**
 * Brings the bookshelf's videos in from Google Drive, or from a file on this
 * computer, and puts them on R2.
 *
 * For each entry in content/videos.json with a `drive` id and no `sources`
 * yet (or each key named on the command line), this:
 *   1. downloads the original from Drive, which only works while the file is
 *      shared as "Anyone with the link", and checks it against `bytes`; a
 *      key given as key=path uses that file instead and needs no entry yet
 *   2. makes an MP4 the browser can stream: the original video stream is
 *      copied untouched when browsers can play it (H.264, HEVC), and anything
 *      else (ProRes, DNx, 10-bit H.264) is encoded to H.264 at CRF 16 with the
 *      same size and frame rate. HEVC gets an H.264 copy too, for browsers
 *      without HEVC.
 *   3. saves a poster frame to public/videos/posters/<key>.webp, and a silent
 *      few seconds from `previewAt` (seconds in) to public/videos/previews/
 *      for the bookshelf to loop, with the two colours that stand out most in
 *      it, which tint the ink the video bursts out of
 *   4. uploads the MP4s to the R2 bucket under content-hashed names
 *   5. writes sources, poster, preview, colours, size and duration back into
 *      content/videos.json
 *
 * Needs ffmpeg, ffprobe and curl on PATH, and scripts/videos/.env (copy
 * .env.example). Downloads are kept in .cache/ so a re-run skips them.
 *
 *   node ingest.mjs                 every entry not ingested yet
 *   node ingest.mjs wspbae          just these keys, even if already ingested
 *   node ingest.mjs wspbae=D:/a.mp4 the same, from a file on this computer
 *   node ingest.mjs --dry-run       everything but the upload and write-back
 *   node ingest.mjs --previews      only redo the previews and colours (of the
 *                                   keys named, or all); touches nothing on R2
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const MANIFEST = join(ROOT, "content", "videos.json");
const POSTERS = join(ROOT, "public", "videos", "posters");
const PREVIEWS = join(ROOT, "public", "videos", "previews");
const CACHE = join(HERE, ".cache");

// Streams browsers play as they are; anything else is encoded.
const COPY_VIDEO = { h264: ["yuv420p", "yuvj420p"], hevc: ["yuv420p", "yuv420p10le"] };
const COPY_AUDIO = ["aac", "mp3"];
const H264 = ["-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"];
// 160k a channel, up to 320k: as much as AAC usefully takes
const aac = (channels) => ["-c:a", "aac", "-b:a", `${Math.min(320, 160 * (channels || 2))}k`];
const POSTER_AT = 0.15;
const POSTER_MAX_W = 1280;
// The bookshelf's loops: this long, inside this box, and no heavier than this.
const PREVIEW_S = 3;
const PREVIEW_BOX = [640, 480];
const PREVIEW_KBPS = 1100;
const PREVIEW_AT = 0.2;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const previewsOnly = args.includes("--previews");
// each `key` or `key=path` named, with the path of its file if it has one
const local = new Map();
const only = args
  .filter((a) => !a.startsWith("--"))
  .map((a) => {
    const eq = a.indexOf("=");
    if (eq < 0) return a;
    local.set(a.slice(0, eq), a.slice(eq + 1));
    return a.slice(0, eq);
  });

function run(cmd, argv, { quiet = true } = {}) {
  const r = spawnSync(cmd, argv, { encoding: "utf8", maxBuffer: 1 << 26, stdio: quiet ? "pipe" : ["ignore", "inherit", "inherit"] });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} exited ${r.status}${r.stderr ? `:\n${r.stderr.trim()}` : ""}`);
  return r.stdout;
}

const ffmpeg = (argv) => run("ffmpeg", ["-hide_banner", "-v", "warning", "-stats", "-y", ...argv], { quiet: false });

function probe(file) {
  const j = JSON.parse(run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]));
  const v = j.streams.find((s) => s.codec_type === "video");
  const a = j.streams.find((s) => s.codec_type === "audio");
  if (!v) throw new Error("no video stream in the download (is it shared as 'Anyone with the link'?)");
  const rotation = Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  const [n, d] = (v.avg_frame_rate || v.r_frame_rate || "0/1").split("/").map(Number);
  return {
    codec: v.codec_name,
    pix: v.pix_fmt,
    width: turned ? v.height : v.width,
    height: turned ? v.width : v.height,
    fps: d ? n / d : 0,
    duration: Number(j.format.duration),
    bitrate: Number(j.format.bit_rate),
    audio: a?.codec_name ?? null,
    channels: a?.channels ?? 0,
  };
}

function download(id, bytes, dest) {
  if (existsSync(dest) && (!bytes || statSync(dest).size === bytes)) {
    console.log("  already downloaded");
    return;
  }
  const url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
  run("curl", ["-L", "--fail", "--retry", "3", "--progress-bar", "-o", dest, url], { quiet: false });
  const got = statSync(dest).size;
  if (bytes && got !== bytes) {
    throw new Error(`downloaded ${got} bytes, expected ${bytes} (is it shared as 'Anyone with the link'?)`);
  }
}

/** The MP4s to publish, best first, and whether the picture had to be re-encoded. */
function makePlayable(src, info, base) {
  const copyVideo = COPY_VIDEO[info.codec]?.includes(info.pix);
  const audio = !info.audio ? ["-an"] : COPY_AUDIO.includes(info.audio) ? ["-c:a", "copy"] : aac(info.channels);
  const map = ["-map", "0:v:0", "-map", "0:a:0?"];
  const out = [];
  if (copyVideo) {
    const hevc = info.codec === "hevc";
    const file = `${base}.${info.codec}.mp4`;
    ffmpeg(["-i", src, ...map, "-c:v", "copy", ...(hevc ? ["-tag:v", "hvc1"] : []), ...audio, "-movflags", "+faststart", file]);
    out.push({ file, type: hevc ? 'video/mp4; codecs="hvc1"' : "video/mp4" });
  }
  if (!copyVideo || info.codec === "hevc") {
    const file = `${base}.h264.mp4`;
    ffmpeg(["-i", src, ...map, ...H264, ...audio, "-movflags", "+faststart", file]);
    out.push({ file, type: "video/mp4" });
  }
  return { out, reencoded: !copyVideo };
}

function poster(video, at, key) {
  mkdirSync(POSTERS, { recursive: true });
  const file = join(POSTERS, `${key}.webp`);
  ffmpeg(["-ss", at.toFixed(2), "-i", video, "-frames:v", "1", "-vf", `scale='min(${POSTER_MAX_W},iw)':-2`, "-c:v", "libwebp", "-quality", "82", file]);
  return `/videos/posters/${key}.webp`;
}

/** A few silent seconds for the bookshelf to loop. */
function preview(video, at, key) {
  mkdirSync(PREVIEWS, { recursive: true });
  const file = join(PREVIEWS, `${key}.mp4`);
  const [w, h] = PREVIEW_BOX;
  const fit = `scale=w='min(${w},iw)':h='min(${h},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  ffmpeg([
    "-ss", at.toFixed(2), "-t", String(PREVIEW_S), "-i", video, "-an", "-vf", `${fit},fps=30`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "27", "-maxrate", `${PREVIEW_KBPS}k`, "-bufsize", `${PREVIEW_KBPS}k`,
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", file,
  ]);
  return { path: `/videos/previews/${key}.mp4`, colors: colours(file) };
}

/**
 * The two colours that stand out most in a clip: its pixels sorted into hues,
 * each weighed by how vivid it is, then the strongest hue and the strongest
 * one well away from it (or a paler cut of the first, in a one-colour clip).
 */
function colours(video) {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", video, "-vf", "fps=8,scale=48:36", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`ffmpeg couldn't read ${video} for its colours`);
  const px = r.stdout;
  const BINS = 24;
  const bins = Array.from({ length: BINS }, () => ({ n: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i < px.length; i += 3) {
    const [R, G, B] = [px[i], px[i + 1], px[i + 2]];
    const max = Math.max(R, G, B);
    const c = max - Math.min(R, G, B);
    if (c < 24) continue;
    const hue = max === R ? ((G - B) / c + 6) % 6 : max === G ? (B - R) / c + 2 : (R - G) / c + 4;
    const bin = bins[Math.floor((hue / 6) * BINS) % BINS];
    const w = (c / 255) ** 2;
    bin.n += w;
    bin.r += R * w;
    bin.g += G * w;
    bin.b += B * w;
  }
  // full strength: the brightest channel taken up to 235
  const vivid = (b) => {
    const k = 235 / Math.max(b.r, b.g, b.b);
    return [b.r * k, b.g * k, b.b * k].map(Math.round);
  };
  const hex = (c) => `#${c.map((v) => Math.min(255, v).toString(16).padStart(2, "0")).join("")}`;
  const order = bins.map((b, i) => ({ ...b, i })).sort((a, b) => b.n - a.n);
  const first = order[0];
  if (!first.n) return ["#8a8478", "#d8d2c4"]; // black and white: stay ink
  const apart = (i) => Math.min((i - first.i + BINS) % BINS, (first.i - i + BINS) % BINS);
  const second = order.find((b) => b.n > first.n * 0.06 && apart(b.i) >= 3);
  const a = vivid(first);
  return [hex(a), hex(second ? vivid(second) : a.map((v) => Math.round(v + (255 - v) * 0.45)))];
}

function sha8(file) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file)
      .on("data", (c) => h.update(c))
      .on("end", () => resolve(h.digest("hex").slice(0, 8)))
      .on("error", reject);
  });
}

function env() {
  const path = join(HERE, ".env");
  if (existsSync(path)) process.loadEnvFile(path);
  const need = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "MEDIA_BASE_URL"];
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length) throw new Error(`missing ${missing.join(", ")} in scripts/videos/.env (see .env.example)`);
  return process.env;
}

async function uploader() {
  const e = env();
  const { S3Client } = await import("@aws-sdk/client-s3");
  const { Upload } = await import("@aws-sdk/lib-storage");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${e.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY },
  });
  const base = e.MEDIA_BASE_URL.replace(/\/+$/, "");
  return async (file, key) => {
    const name = `${key}-${await sha8(file)}.mp4`;
    const up = new Upload({
      client,
      params: {
        Bucket: e.R2_BUCKET,
        Key: name,
        Body: createReadStream(file),
        ContentType: "video/mp4",
        CacheControl: "public, max-age=31536000, immutable",
      },
      partSize: 16 * 1024 * 1024,
      queueSize: 4,
    });
    const total = statSync(file).size;
    up.on("httpUploadProgress", (p) => process.stdout.write(`\r  uploading ${name}: ${Math.round(((p.loaded ?? 0) / total) * 100)}%`));
    await up.done();
    process.stdout.write("\n");
    const url = `${base}/${name}`;
    // the custom domain may not be connected yet; that's worth a warning, not a failure
    const head = await fetch(url, { method: "HEAD" }).catch(() => null);
    if (!head?.ok) console.warn(`  warning: ${url} answered ${head?.status ?? "nothing"}; check the bucket's custom domain`);
    return url;
  };
}

/** Remakes the previews and colours of videos already ingested. */
function remakePreviews(manifest) {
  const keys = only.length ? only : Object.keys(manifest).filter((k) => manifest[k].sources?.length);
  const unknown = keys.filter((k) => !manifest[k]?.sources?.length);
  if (unknown.length) throw new Error(`not ingested yet: ${unknown.join(", ")}`);
  mkdirSync(CACHE, { recursive: true });
  for (const key of keys) {
    console.log(`\n${key}`);
    const entry = manifest[key];
    const file = join(CACHE, `${key}.h264.mp4`);
    if (!existsSync(file)) run("curl", ["-L", "--fail", "--retry", "3", "--progress-bar", "-o", file, entry.sources.at(-1).src], { quiet: false });
    const p = preview(file, entry.previewAt ?? entry.duration * PREVIEW_AT, key);
    entry.preview = p.path;
    entry.colors = p.colors;
    console.log(`  ${p.path} (${Math.round(statSync(join(PREVIEWS, `${key}.mp4`)).size / 1000)} KB), ${p.colors.join(" ")}`);
  }
  if (!dryRun) writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function main() {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
  if (previewsOnly) return remakePreviews(manifest);
  const keys = only.length ? only : Object.keys(manifest).filter((k) => manifest[k].drive && !manifest[k].sources?.length);
  const badKey = [...local.keys()].filter((k) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(k));
  if (badKey.length) throw new Error(`keys are lowercase words joined by hyphens, not: ${badKey.join(", ")}`);
  const noFile = [...local.values()].filter((p) => !existsSync(p));
  if (noFile.length) throw new Error(`no such file: ${noFile.join(", ")}`);
  const unknown = keys.filter((k) => !local.has(k) && !manifest[k]?.drive);
  if (unknown.length) throw new Error(`no \`drive\` id in content/videos.json for: ${unknown.join(", ")}`);
  if (!keys.length) {
    console.log("Nothing to ingest: every entry with a `drive` id already has sources.");
    return;
  }

  mkdirSync(CACHE, { recursive: true });
  const upload = dryRun ? null : await uploader();
  const reencoded = [];

  for (const key of keys) {
    const entry = manifest[key] ?? {};
    console.log(`\n${key}`);
    const src = local.get(key) ?? join(CACHE, `${key}.source`);
    if (!local.has(key)) download(entry.drive, entry.bytes, src);

    const info = probe(src);
    console.log(
      `  ${info.codec} ${info.pix}, ${info.width}×${info.height}, ${info.fps.toFixed(2)} fps, ` +
        `${info.duration.toFixed(1)}s, ${(info.bitrate / 1e6).toFixed(1)} Mb/s, audio ${info.audio ?? "none"}`,
    );

    const { out, reencoded: re } = makePlayable(src, info, join(CACHE, key));
    if (re) reencoded.push(key);
    const posterPath = poster(out[0].file, entry.posterAt ?? info.duration * POSTER_AT, key);
    const loop = preview(out[0].file, entry.previewAt ?? info.duration * PREVIEW_AT, key);

    if (dryRun) {
      for (const o of out) console.log(`  would upload ${o.file} (${(statSync(o.file).size / 1e6).toFixed(1)} MB, ${o.type})`);
      continue;
    }
    const sources = [];
    for (const o of out) sources.push({ src: await upload(o.file, key), type: o.type });

    // re-read so edits made while this ran aren't lost
    const fresh = JSON.parse(readFileSync(MANIFEST, "utf8"));
    fresh[key] = {
      ...fresh[key],
      sources,
      poster: posterPath,
      preview: loop.path,
      colors: loop.colors,
      width: info.width,
      height: info.height,
      duration: Math.round(info.duration * 100) / 100,
    };
    writeFileSync(MANIFEST, `${JSON.stringify(fresh, null, 2)}\n`);
    console.log(`  done: ${sources.map((s) => s.src).join(", ")}`);
  }

  if (reencoded.length) console.log(`\nRe-encoded to H.264 (the original couldn't stream as-is): ${reencoded.join(", ")}`);
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exit(1);
});
