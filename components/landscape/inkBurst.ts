/**
 * The blot a video bursts out of: a ring of wet ink drawn over the whole
 * screen by one shader. Its outer edge runs out over the page in tongues, with
 * drops thrown ahead of it; its inner edge opens onto the video, stained with
 * the video's own colours.
 *
 * The video isn't in here. It sits under this canvas, cut to a plain circle
 * whose edge the ring always hides (see clipFor), so nothing ever has to read
 * a video's pixels, and it still blooms with a ragged edge. Without WebGL
 * there's no ink, and the video opens as that circle.
 */

// How far each edge strays from its circle: a share of the radius, and a
// distance on top (CSS px).
const OUT_WANDER = 0.34;
const OUT_RAG = 36;
const IN_WANDER = 0.26;
const IN_RAG = 34;
// Pigment thins out over this much at the inner edge (CSS px).
const IN_SOFT = 26;

const VERT = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform vec2 uSize;   // CSS px
uniform float uScale; // canvas px per CSS px
uniform vec2 uAt;
uniform float uOuter;
uniform float uInner;
uniform float uSeed;
uniform vec3 uA;
uniform vec3 uB;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * noise(p);
    p = p * 2.03 + 17.1;
    a *= 0.5;
  }
  return s / 0.9375;
}
// -1..1, spread wide enough that both ends are reached
float wander(vec2 p) { return clamp((fbm(p) - 0.5) * 3.2, -1.0, 1.0); }

// drops thrown ahead of the edge
float drops(vec2 p, float cell, float s) {
  float a = 0.0;
  vec2 g = floor(p / cell);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 c = g + vec2(float(x), float(y));
      float pick = hash(c + s);
      if (pick > 0.46) continue;
      vec2 at = (c + 0.2 + 0.6 * vec2(hash(c + s + 3.7), hash(c + s + 8.1))) * cell;
      vec2 way = at - uAt;
      float far = length(way) / max(uOuter, 1.0);
      float r = cell * 0.15 * (0.25 + pick * 1.7) * (1.0 - smoothstep(0.95, 1.55, far));
      // stretched the way it flew
      vec2 q = p - at;
      way /= max(length(way), 0.001);
      q -= way * dot(q, way) * (0.2 + 0.5 * hash(c + s + 1.3));
      a = max(a, 1.0 - smoothstep(r - 1.4, r + 1.0, length(q)));
    }
  }
  return a;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uScale - gl_FragCoord.y) / uScale;
  vec2 d = p - uAt;
  float dist = length(d);
  vec2 dir = d / max(dist, 0.001);

  float tongues = wander(dir * 1.9 + uSeed) * 0.7 + wander(dir * 6.0 + uSeed * 1.7) * 0.3;
  float rag = wander(p * 0.017 + uSeed);
  float fine = noise(p * 0.13 + uSeed);
  float out_ = dist - uOuter * (1.0 + ${OUT_WANDER.toFixed(2)} * tongues) - ${OUT_RAG.toFixed(1)} * (rag * 0.8 + (fine - 0.5) * 0.4) * smoothstep(0.0, 120.0, uOuter);
  float ink = 1.0 - smoothstep(-3.0, 3.5, out_);
  // the paper drinks some of it, ahead of the edge
  float bleed = (1.0 - smoothstep(0.0, 26.0 + 0.05 * uOuter, out_)) * (0.16 + 0.34 * fbm(p * 0.03 + uSeed));
  float a = max(max(ink, bleed), max(drops(p, 118.0, uSeed), drops(p, 47.0, uSeed + 5.0)) * 0.94);
  a *= step(0.5, uOuter);

  float inwards = wander(dir * 2.4 + uSeed + 9.0) * 0.75 + wander(dir * 8.0 + uSeed + 4.0) * 0.25;
  float in_ = dist - uInner * (1.0 + ${IN_WANDER.toFixed(2)} * inwards) - ${IN_RAG.toFixed(1)} * wander(p * 0.014 + uSeed + 3.0) * smoothstep(0.0, 160.0, uInner);
  float keep = uInner > 0.5 ? smoothstep(-10.0, ${IN_SOFT.toFixed(1)}, in_ + (fine - 0.5) * 14.0) : 1.0;

  // black ink, stained by what's inside it: strongest at the inner edge, running out in veins
  float veins = fbm(p * 0.011 + uSeed + dir * 1.5);
  float reach = 60.0 + 0.34 * uInner;
  float t = clamp(in_ / reach + (veins - 0.5) * 0.9, 0.0, 1.0);
  float lit = smoothstep(0.0, 90.0, uInner);
  vec3 black = vec3(0.085, 0.078, 0.066) * (0.8 + 0.4 * fbm(p * 0.02));
  vec3 stain = mix(uB, uA, smoothstep(0.0, 0.3, t));
  vec3 col = mix(black, stain, (1.0 - smoothstep(0.12, 0.85, t)) * lit);

  a *= keep;
  gl_FragColor = vec4(col * a, a);
}`;

/** The inner radius whose hole clears everything within `far` of the middle. */
export const innerToClear = (far: number) => (far + IN_RAG + IN_SOFT) / (1 - IN_WANDER);
/** The outer radius whose ink covers everything within `far` of the middle. */
export const outerToCover = (far: number) => (far + OUT_RAG + 8) / (1 - OUT_WANDER);
/** Where to cut the video so the ring hides the cut: just outside the hole at its widest. */
export const clipFor = (inner: number) => (inner > 0.5 ? inner * (1 + IN_WANDER) + IN_RAG + IN_SOFT : 0);
/** The smallest outer radius that still hides that cut. */
export const outerFor = (inner: number) => (inner > 0.5 ? outerToCover(clipFor(inner)) : 0);

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

let shared: InkBurst | null = null;

export class InkBurst {
  /** One canvas for the whole visit: browsers only hand out so many WebGL contexts. */
  static get(): InkBurst {
    if (!shared || shared.lost) {
      const c = document.createElement("canvas");
      c.style.cssText = "display:block;width:100%;height:100%";
      shared = new InkBurst(c);
    }
    return shared;
  }

  private gl: WebGLRenderingContext | null;
  private at: Record<string, WebGLUniformLocation | null> = {};
  private w = 0;
  private h = 0;
  private scale = 1;

  private constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
    const gl = this.gl;
    if (!gl) return;
    const program = gl.createProgram();
    const add = (type: number, src: string) => {
      const s = gl.createShader(type);
      if (!s || !program) return;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(program, s);
    };
    add(gl.VERTEX_SHADER, VERT);
    add(gl.FRAGMENT_SHADER, FRAG);
    if (program) gl.linkProgram(program);
    if (!program || !gl.getProgramParameter(program, gl.LINK_STATUS)) {
      this.gl = null;
      return;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    for (const u of ["uSize", "uScale", "uAt", "uOuter", "uInner", "uSeed", "uA", "uB"]) this.at[u] = gl.getUniformLocation(program, u);
  }

  private get lost() {
    return !!this.gl?.isContextLost();
  }

  resize(w: number, h: number, dpr: number) {
    // it's soft and never still: no need for every pixel of a dense screen
    this.scale = Math.min(dpr || 1, 1.25);
    this.w = w;
    this.h = h;
    this.canvas.width = Math.max(1, Math.round(w * this.scale));
    this.canvas.height = Math.max(1, Math.round(h * this.scale));
  }

  draw(o: { x: number; y: number; outer: number; inner: number; seed: number; colors: [string, string] }) {
    const gl = this.gl;
    if (!gl) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.at.uSize, this.canvas.width / this.scale, this.canvas.height / this.scale);
    gl.uniform1f(this.at.uScale, this.scale);
    gl.uniform2f(this.at.uAt, o.x, o.y);
    gl.uniform1f(this.at.uOuter, o.outer);
    gl.uniform1f(this.at.uInner, o.inner);
    gl.uniform1f(this.at.uSeed, o.seed);
    gl.uniform3fv(this.at.uA, rgb(o.colors[0]));
    gl.uniform3fv(this.at.uB, rgb(o.colors[1]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  clear() {
    const gl = this.gl;
    if (!gl) return;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
}
