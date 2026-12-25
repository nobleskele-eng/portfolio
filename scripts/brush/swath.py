"""
Paints the dry-brush swath the bookshelf's loops show through: a few broad
strokes laid over each other, the bristles splitting as each runs dry. Writes
public/ink/swath.webp (white, with the paint as its alpha), used as a CSS mask.

Needs numpy, and ffmpeg on PATH:  python scripts/brush/swath.py
"""
import subprocess
from pathlib import Path

import numpy as np

W, H = 1080, 720
OUT = Path(__file__).resolve().parents[2] / "public" / "ink" / "swath.webp"
rng = np.random.default_rng(16)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def noise1(x, cells, seed):
    """Smooth 1-D value noise, 0..1."""
    v = np.random.default_rng(seed).random(cells + 3)
    f = np.clip(x, 0, 1) * cells
    i = np.floor(f).astype(int)
    t = f - i
    t = t * t * (3 - 2 * t)
    return v[i] * (1 - t) + v[i + 1] * t


def noise2(u, v, cu, cv, seed):
    g = np.random.default_rng(seed).random((cv + 3, cu + 3))
    fu, fv = np.clip(u, 0, 1) * cu, np.clip(v, 0, 1) * cv
    iu, iv = np.floor(fu).astype(int), np.floor(fv).astype(int)
    tu, tv = fu - iu, fv - iv
    tu, tv = tu * tu * (3 - 2 * tu), tv * tv * (3 - 2 * tv)
    a = g[iv, iu] * (1 - tu) + g[iv, iu + 1] * tu
    b = g[iv + 1, iu] * (1 - tu) + g[iv + 1, iu + 1] * tu
    return a * (1 - tv) + b * tv


yy, xx = np.mgrid[0:H, 0:W].astype(float)
paint = np.zeros((H, W))
# each stroke: where its middle runs, half its width, where it starts and lifts, which way it goes
strokes = [
    (0.225, 0.165, 0.045, 0.965, 1),
    (0.500, 0.180, 0.015, 0.985, -1),
    (0.775, 0.160, 0.070, 0.940, 1),
]
for k, (cy, half, x0, x1, way) in enumerate(strokes):
    u = (xx / W - x0) / (x1 - x0)
    if way < 0:
        u = 1 - u
    bow = 0.012 * np.sin(u * 3.0 + k) + 0.008 * (noise1(xx / W, 7, 40 + k) - 0.5)
    v = (yy / H - (cy + bow)) / half  # -1..1 across the stroke
    across = (v + 1) / 2
    # bristles: fine lines along the stroke that wander a little
    hair = noise2(u, across, 5, 74, 60 + k) * 0.62 + noise2(u, across, 26, 170, 70 + k) * 0.38
    # wet at first, running dry towards the lift, and always drier at the rim
    dry = 0.02 + 0.6 * smooth(0.6, 1.0, u) + 0.42 * smooth(0.72, 1.02, np.abs(v))
    body = smooth(dry - 0.13, dry + 0.1, hair)
    # ends: each bristle lands and lifts at its own moment
    land = smooth(0.0, 0.025, u - 0.02 * noise1(across, 83, 80 + k) - 0.04 * noise1(across, 13, 85 + k))
    lift = smooth(0.0, 0.05, (1 - u) - 0.13 * noise1(across, 95, 90 + k))
    rim = 1 - smooth(0.93, 1.0, np.abs(v) + 0.07 * noise1(u, 40, 100 + k + (v[0, 0] > 0)))
    paint = np.maximum(paint, body * land * lift * rim)

# a few flecks thrown off the ends
for _ in range(46):
    side = rng.choice([rng.uniform(0.0, 0.07), rng.uniform(0.92, 1.0)])
    fx, fy, r = side * W, rng.uniform(0.06, 0.94) * H, rng.uniform(1.2, 4.6)
    d = np.hypot((xx - fx) / 1.6, yy - fy)
    paint = np.maximum(paint, 1 - smooth(r - 1, r + 1, d))

rgba = np.full((H, W, 4), 255, np.uint8)
rgba[..., 3] = np.round(paint * 255).astype(np.uint8)
OUT.parent.mkdir(parents=True, exist_ok=True)
subprocess.run(
    ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{W}x{H}", "-i", "-", "-frames:v", "1", "-c:v", "libwebp", "-pix_fmt", "yuva420p", "-quality", "60", str(OUT)],
    input=rgba.tobytes(),
    check=True,
)
print(f"{OUT.name}: {OUT.stat().st_size // 1000} KB")
