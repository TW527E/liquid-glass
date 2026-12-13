// WebGL glass: refraction, dispersion and the rim highlight (without WebGL, svg.ts takes over).
//
// Behind the glass there is only the background image, so the page never has to be captured:
// the image itself goes to the GPU. Each card has two layers:
// - Frost: a pre-blurred copy of the background inside the card, clipped with clip-path. Where
//   it can, it is position: fixed over the card's column, so the compositor keeps it on the
//   (fixed) background by itself, even while the main thread is busy and the page scrolls
//   (Safari scrolls on its own thread). It drifts as the background does. Under a transformed
//   ancestor it falls back to being moved with the card every frame.
// - Rim: a canvas in the card that only holds the refracting band along the edge; the middle
//   is transparent. It holds the band's sharp share and highlight only: the frost share comes
//   from the frost layer underneath, so the canvas fades to nothing on its inner side, and a
//   canvas that is a frame (or a stalled main thread) behind never leaves a seam against the
//   frost. At worst the sharp refraction in the band shows a moment late.
// Cards carry no backdrop-filter, so text, highlights and the cursor never re-run the glass.
// The drift, fade-in and light/dark scrim are read from the background element so they match.
//
// Unlike tw527e.zip's original, every card is drawn by ONE
// shared WebGL context and copied into the card's own 2D canvas. Browsers cap live WebGL contexts at about 16, which a blog page full
// of cards would exceed; the shared context also uploads the background once instead of once per
// card. Each card's canvas only covers the part of the card near the viewport, so a very tall
// article card never asks for a canvas larger than the GPU allows. The loop stops when nothing
// moves and wakes on scroll, resize, animations, theme changes and the drift's next step.

import { BAND, CHROMA, CURVATURE, EDGE, IOR, LIGHT_ANGLE, SATURATE, SPECULAR, SPECULAR_WIDTH, STRENGTH } from "./optics";
import { cssAnimation, EVT, root } from "./env";

/** Highest canvas resolution multiplier. */
const MAX_DPR = 2;
/** On phones, the rim fades back in this long after scrolling stops (ms). */
export const SCROLL_IDLE = 140;
/** Frames in a row with nothing to draw before the loop goes to sleep. */
const QUIET_FRAMES = 3;
/** While asleep, look once in a while anyway, for changes no event announces (ms). */
const IDLE_POLL = 500;
/** How far beyond the viewport a card's rim canvas reaches, as a share of the viewport height. */
const OVERDRAW = 0.25;
/** Resource budgets; exceeding them falls back to CSS frosted glass. */
const MAX_FROST_DIM = 2048;
const MAX_FROST_PIXELS = 2_097_152;
const MAX_SHARP_DIM = 2560;
const MAX_SHARP_PIXELS = 4_194_304;
const MAX_CANVAS_DIM = 4096;
const MAX_CANVAS_PIXELS = 4_194_304;
const MAX_FROST_LAYER_PIXELS = 16_000_000;
const MAX_BLUR_PX = 64;
const MAX_BLUR_VARIANTS = 8;
const MAX_CARDS = 64;
const LIGHT_X = Math.cos((LIGHT_ANGLE * Math.PI) / 180);
const LIGHT_Y = Math.sin((LIGHT_ANGLE * Math.PI) / 180);

export function fitBudget(w: number, h: number, maxDim: number, maxPixels: number): [number, number, number] {
  let scale = 1;
  if (w > maxDim || h > maxDim) scale = Math.max(scale, w / maxDim, h / maxDim);
  if ((w / scale) * (h / scale) > maxPixels) scale = Math.max(scale, Math.sqrt((w * h) / maxPixels));
  return [Math.max(1, Math.round(w / scale)), Math.max(1, Math.round(h / scale)), scale];
}

type RGBA = [number, number, number, number];

const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

/** The rim. Colours arrive saturated already (baked into the blur, page and scrim done in JS); the middle is transparent. */
const RIM = `
precision highp float;
uniform sampler2D uSharp;
uniform sampler2D uBlur;
uniform vec2 uCanvas;   // canvas pixels
uniform float uDpr;
uniform vec2 uOffset;   // the canvas's top-left inside the card (canvas pixels)
uniform vec2 uSize;     // card size (CSS px)
uniform float uRadius;
uniform vec2 uOrigin;   // card's top-left on screen
uniform vec3 uU;        // screen → background image coordinates
uniform vec3 uV;
uniform vec3 uPage;     // colour under the image before it loads
uniform vec4 uScrim;    // scrim over the background (a already × opacity)
uniform float uImgAlpha;
uniform float uOpaque;  // 1 = draw the middle too (frost layer not aligned yet)
uniform float uBand;
uniform float uStrength;
uniform float uChroma;
uniform float uEdge;
uniform float uSpec;
uniform vec2 uLight;

const float K = ${CURVATURE.toFixed(1)};
const float IOR = ${IOR.toFixed(3)};
const float SAT = ${SATURATE.toFixed(2)};

vec2 toUv(vec2 p) { vec3 h = vec3(p, 1.0); return vec2(dot(uU, h), dot(uV, h)); }

vec3 saturate(vec3 c) {
  float lum = dot(c, vec3(0.213, 0.715, 0.072));
  return lum + (c - lum) * SAT;
}

// How far light bends at t into the band (0 = outermost, 1 = inner side); 1 at the edge
float bend(float t) {
  t = clamp(t, 0.0, 0.9999);
  float a = pow(1.0 - t, K);
  float slope = pow(1.0 - t, K - 1.0) * pow(max(1.0 - a, 1e-6), 1.0 / K - 1.0);
  float theta = atan(slope);
  float b = tan(theta - asin(sin(theta) / IOR));
  float top = tan(1.5707963 - asin(1.0 / IOR));
  return clamp(b / top, 0.0, 1.0);
}

void main() {
  vec2 p = (vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y) + uOffset) / uDpr;
  vec2 c = p - uSize * 0.5;
  vec2 q = abs(c) - (uSize * 0.5 - uRadius);
  vec2 o = max(q, 0.0);
  float outside = length(o);
  float depth = -(outside + min(max(q.x, q.y), 0.0) - uRadius);
  // Inside the band the frost layer draws; nothing to do here
  float alpha = max(uOpaque, 1.0 - smoothstep(uBand - 6.0, uBand, depth));
  bool whole = uOpaque > 0.5;
  if (alpha <= 0.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec2 n = outside > 0.0 ? o / outside : (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
  n *= vec2(c.x < 0.0 ? -1.0 : 1.0, c.y < 0.0 ? -1.0 : 1.0);

  float k = depth < uBand ? bend(depth / uBand) : 0.0;
  vec2 at = uOrigin + p;
  vec2 shift = n * k * uStrength;
  // Clearer towards the edge
  float frost = mix(1.0 - uEdge, 1.0, smoothstep(0.0, uBand, depth));
  vec3 col = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec2 uv = toUv(at - shift * (1.0 + uChroma * float(i) * 0.5));
    vec3 sharp = saturate(texture2D(uSharp, uv).rgb);
    vec3 s = whole ? mix(sharp, texture2D(uBlur, uv).rgb, frost) : sharp;
    if (i == 0) col.r = s.r; else if (i == 1) col.g = s.g; else col.b = s.b;
  }
  col = mix(uPage, col, uImgAlpha);
  col = mix(col, uScrim.rgb, uScrim.a);

  float d = max(depth, 0.0);
  float crisp = max(0.0, 1.0 - d / ${SPECULAR_WIDTH.toFixed(2)});
  float glow = max(0.0, 1.0 - d / ${(SPECULAR_WIDTH * 5).toFixed(2)});
  float rim = uSpec * (crisp * crisp + 0.3 * glow * glow);
  float facing = dot(n, uLight);
  float shade = 0.12 + 0.88 * (facing > 0.0 ? facing : -0.4 * facing);
  float light = min(1.0, rim * shade);

  if (whole) {
    col += light;
    gl_FragColor = vec4(clamp(col, 0.0, 1.0) * alpha, alpha);
    return;
  }
  // Over the frost layer, which supplies the frost share itself (unshifted): the canvas holds the
  // sharp share only, so it fades out to nothing on the inner side. The frost layer stays on the
  // background through the compositor while the canvas waits for a frame; with no frost of its own
  // the canvas cannot leave a seam there. The highlight goes over both, towards white.
  float own = (1.0 - frost) * alpha;
  float a = 1.0 - (1.0 - light) * (1.0 - own);
  gl_FragColor = vec4((1.0 - light) * own * clamp(col, 0.0, 1.0) + light, a);
}
`;

/** Gaussian blur in two passes (horizontal, vertical); the second also saturates. */
const GAUSS = `
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uSize;
uniform vec2 uDir;
uniform float uSigma;
uniform float uSat;
uniform float uFlip;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  if (uFlip > 0.5) uv.y = 1.0 - uv.y;
  vec4 sum = vec4(0.0);
  float total = 0.0;
  // uSigma is always <= 3.0 (downscaled so sigmaImg / f <= 3), so 3 * uSigma <= 9.0
  for (int i = -9; i <= 9; i++) {
    float x = float(i);
    if (abs(x) > uSigma * 3.0) continue;
    float w = exp(-x * x / (2.0 * uSigma * uSigma));
    sum += texture2D(uSrc, uv + uDir * x / uSize) * w;
    total += w;
  }
  vec3 c = sum.rgb / total;
  float lum = dot(c, vec3(0.213, 0.715, 0.072));
  gl_FragColor = vec4(lum + (c - lum) * uSat, 1.0);
}
`;

/** The background prepared once per image and shared by every card. */
export interface Source {
  key: string;
  sharp: HTMLCanvasElement;
  /** Per blur radius: blurred, saturated image. The frost layer uses the URL, the rim the canvas. */
  frost: Map<number, { canvas: HTMLCanvasElement; url: string }>;
}

/** What maps screen coordinates to the background image, read once per frame. */
interface Scene {
  key: string;
  u: [number, number, number];
  v: [number, number, number];
  /** Saturated already. */
  page: RGBA;
  scrim: RGBA;
  imgAlpha: number;
  imgLoaded: boolean;
  /** The background container's box on screen: the frost copies it. */
  bg: { left: number; top: number; width: number; height: number };
  /** The background image's own box on screen, before the drift. */
  img: { left: number; top: number; width: number; height: number };
  /**
   * The browser's own overscroll bounce (Safari): the whole page, fixed elements included, is
   * drawn this far off, but fixed elements still report their unbounced place. Add it to a fixed
   * element's box to get where it shows; position: fixed itself needs none.
   */
  over: { x: number; y: number };
  source: Source | null;
}

let probe: CanvasRenderingContext2D | null;
const colors = new Map<string, RGBA>();
/** Any CSS colour → RGBA in 0–1. */
export function parseColor(css: string): RGBA {
  let hit = colors.get(css);
  if (hit) return hit;
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  hit = [0, 0, 0, 0];
  if (probe) {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = css;
    probe.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
    hit = [r / 255, g / 255, b / 255, a / 255];
  }
  colors.set(css, hit);
  return hit;
}

function saturate([r, g, b, a]: RGBA): RGBA {
  const lum = 0.213 * r + 0.715 * g + 0.072 * b;
  const s = (x: number) => Math.min(1, Math.max(0, lum + (x - lum) * SATURATE));
  return [s(r), s(g), s(b), a];
}

const css = ([r, g, b, a]: RGBA) => `rgb(${r * 255} ${g * 255} ${b * 255} / ${a})`;

function compile(gl: WebGLRenderingContext, frag: string) {
  const program = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, VERT],
    [gl.FRAGMENT_SHADER, frag],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(program, 0, "aPos");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
  return program;
}

/** One triangle covering the viewport. */
function fullscreen(gl: WebGLRenderingContext) {
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
}

function texture(gl: WebGLRenderingContext, src: TexImageSource | null, w = 0, h = 0) {
  const tex = gl.createTexture();
  if (!tex) throw new Error("Texture allocation failed");
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  try {
    if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Texture upload failed");
    return tex;
  } catch (error) {
    gl.deleteTexture(tex);
    throw error;
  }
}

export type BakeResult = { ok: true; canvas: HTMLCanvasElement; transparent?: boolean } | { ok: false; reason: "tainted" | "unavailable" };

/** Reusable offscreen WebGL context for GAUSS blurs; auto-releases after 2s idle so it holds 0 contexts at rest. */
interface BakerState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  fbo: WebGLFramebuffer;
  input: WebGLTexture;
  tmp: WebGLTexture;
  tmpW: number;
  tmpH: number;
  uSrc: WebGLUniformLocation | null;
  uSize: WebGLUniformLocation | null;
  uDir: WebGLUniformLocation | null;
  uSigma: WebGLUniformLocation | null;
  uSat: WebGLUniformLocation | null;
  uFlip: WebGLUniformLocation | null;
}

let baker: BakerState | null = null;
let bakerIdleTimer = 0;

function releaseBaker() {
  clearTimeout(bakerIdleTimer);
  bakerIdleTimer = 0;
  if (!baker) return;
  if (baker.gl !== shared?.gl) baker.gl.getExtension("WEBGL_lose_context")?.loseContext();
  baker = null;
}

function getBaker(): BakerState | null {
  clearTimeout(bakerIdleTimer);
  if (!shared) bakerIdleTimer = window.setTimeout(releaseBaker, 2000);
  if (baker && !baker.gl.isContextLost()) return baker;
  baker = null;
  const canvas = shared?.canvas ?? document.createElement("canvas");
  const gl = shared?.gl ?? canvas.getContext("webgl", { alpha: false, antialias: false });
  if (!gl) return null;
  try {
    const program = compile(gl, GAUSS);
    fullscreen(gl);
    gl.useProgram(program);
    const u = (name: string) => gl.getUniformLocation(program, name);
    const fbo = gl.createFramebuffer()!;
    const input = texture(gl, null, 1, 1);
    const tmp = texture(gl, null, 1, 1);
    const uSrc = u("uSrc");
    gl.uniform1i(uSrc, 0);
    baker = {
      canvas,
      gl,
      program,
      fbo,
      input,
      tmp,
      tmpW: 1,
      tmpH: 1,
      uSrc,
      uSize: u("uSize"),
      uDir: u("uDir"),
      uSigma: u("uSigma"),
      uSat: u("uSat"),
      uFlip: u("uFlip"),
    };
    return baker;
  } catch {
    if (gl !== shared?.gl) gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
}

/** Blur and saturate a downscaled background into a 2D canvas, reusing one short-lived WebGL context. */
function bake(small: HTMLCanvasElement, sigma: number): BakeResult {
  const w = small.width;
  const h = small.height;
  const b = getBaker();
  if (!b) return { ok: false, reason: "unavailable" };
  const { gl } = b;
  try {
    if (b.canvas.width !== w || b.canvas.height !== h) {
      b.canvas.width = w;
      b.canvas.height = h;
    }
    gl.useProgram(b.program);
    gl.uniform2f(b.uSize, w, h);
    gl.uniform1f(b.uSigma, sigma);
    gl.viewport(0, 0, w, h);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, b.input);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, small);

    if (b.tmpW !== w || b.tmpH !== h) {
      gl.bindTexture(gl.TEXTURE_2D, b.tmp);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      b.tmpW = w;
      b.tmpH = h;
    }

    // Horizontal: into the temporary texture
    gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, b.tmp, 0);
    gl.bindTexture(gl.TEXTURE_2D, b.input);
    gl.uniform2f(b.uDir, 1, 0);
    gl.uniform1f(b.uSat, 1);
    gl.uniform1f(b.uFlip, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Vertical: onto the canvas, saturating. WebGL runs bottom-up, so flip while drawing
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, b.tmp);
    gl.uniform2f(b.uDir, 0, 1);
    gl.uniform1f(b.uSat, SATURATE);
    gl.uniform1f(b.uFlip, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    // Copy in the same task, while the WebGL drawing buffer still holds the image
    out.getContext("2d")!.drawImage(b.canvas, 0, 0);
    return { ok: true, canvas: out };
  } catch (e) {
    const isSecurity = e instanceof DOMException && e.name === "SecurityError";
    if (!isSecurity && gl !== shared?.gl) releaseBaker();
    return { ok: false, reason: isSecurity ? "tainted" : "unavailable" };
  }
}

/** The host wallpaper is already projected into viewport coordinates. */
export function bakeWallpaper(sharp: HTMLCanvasElement, blur: number, width: number): BakeResult {
  const sigma = blur * sharp.width / width;
  const factor = Math.max(1, sigma / 3);
  const [w, h, extra] = fitBudget(sharp.width / factor, sharp.height / factor, MAX_FROST_DIM, MAX_FROST_PIXELS);
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  small.getContext("2d")!.drawImage(sharp, 0, 0, w, h);
  return bake(small, Math.max(0.1, sigma / (factor * extra)));
}

// Match the two clamped passes of GAUSS on the small image without opening a GL
// context for compositor cards. Only runs once per background and blur radius.
function compositeFrost(canvas: HTMLCanvasElement, sigma: number): BakeResult {
  const { width: w, height: h } = canvas;
  const ctx = canvas.getContext("2d")!;
  const pixels = ctx.getImageData(0, 0, w, h);
  let transparent = false;
  const data = pixels.data;
  const tmp = new Uint8ClampedArray(data.length);
  const radius = Math.floor(sigma * 3);
  const weights = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  for (let i = 0; i < data.length; i += 4) {
    const x = (i / 4) % w;
    let r = 0, g = 0, b = 0, a = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + 4 * Math.max(-x, Math.min(w - 1 - x, k));
      // Blur premultiplied colours so transparent pixels do not bleed black.
      const weight = weights[k + radius] * (data[j + 3] / 255);
      a += weight;
      r += data[j] * weight;
      g += data[j + 1] * weight;
      b += data[j + 2] * weight;
    }
    tmp[i] = r / total;
    tmp[i + 1] = g / total;
    tmp[i + 2] = b / total;
    tmp[i + 3] = a * 255 / total;
  }
  for (let y = 0; y < h; y++) for (let i = y * w * 4; i < (y + 1) * w * 4; i += 4) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = i + 4 * w * Math.max(-y, Math.min(h - 1 - y, k));
      const weight = weights[k + radius];
      r += tmp[j] * weight;
      g += tmp[j + 1] * weight;
      b += tmp[j + 2] * weight;
      a += tmp[j + 3] * weight;
    }
    const lum = 0.213 * r + 0.715 * g + 0.072 * b;
    const divisor = a / 255 || 1;
    data[i] = (lum + (r - lum) * SATURATE) / divisor;
    data[i + 1] = (lum + (g - lum) * SATURATE) / divisor;
    data[i + 2] = (lum + (b - lum) * SATURATE) / divisor;
    data[i + 3] = a / total;
    if (data[i + 3] !== 255) transparent = true;
  }
  ctx.putImageData(pixels, 0, 0);
  return { ok: true, canvas, transparent };
}

/** Internal frost baker that distinguishes SecurityError (taint) from transient WebGL unavailability. */
export function bakeFrostChecked(img: HTMLImageElement, blur: number, composite = false): BakeResult {
  if (!img.naturalWidth || !img.naturalHeight || !img.offsetWidth || !img.offsetHeight) {
    return { ok: false, reason: "unavailable" };
  }
  const clamped = Math.min(Math.max(blur, 0), MAX_BLUR_PX);
  /** CSS px per image pixel (after object-fit: cover). */
  const cover = Math.max(img.offsetWidth / img.naturalWidth, img.offsetHeight / img.naturalHeight);
  const sigmaImg = Math.max(clamped, 1) / cover;
  const f = Math.max(1, sigmaImg / 3);
  const [sw, sh, extra] = fitBudget(img.naturalWidth / f, img.naturalHeight / f, MAX_FROST_DIM, MAX_FROST_PIXELS);
  try {
    // Always use a fresh canvas so neither transparent pixels nor cross-origin taint leak across images/instances
    const small = document.createElement("canvas");
    small.width = sw;
    small.height = sh;
    small.getContext("2d")!.drawImage(img, 0, 0, sw, sh);
    const sigma = Math.max(sigmaImg / (f * extra), 0.5);
    return composite ? compositeFrost(small, sigma) : bake(small, sigma);
  } catch (e) {
    const isSecurity = e instanceof DOMException && e.name === "SecurityError";
    return { ok: false, reason: isSecurity ? "tainted" : "unavailable" };
  }
}

/**
 * The frost: the background image blurred by blur CSS px (as laid out, after object-fit: cover)
 * and saturated. Shrinks until the blur radius is about 3 pixels, then blurs that small image.
 */
export function bakeFrost(img: HTMLImageElement, blur: number): HTMLCanvasElement | null {
  const res = bakeFrostChecked(img, blur);
  return res.ok ? res.canvas : null;
}

/** matrix(a, b, c, d, e, f) of a CSS transform. */
function matrixOf(value: string): [number, number, number, number, number, number] {
  const m = value.match(/matrix\(([^)]+)\)/);
  if (!m) return [1, 0, 0, 1, 0, 0];
  const v = m[1].split(",").map(Number);
  return [v[0], v[1], v[2], v[3], v[4], v[5]];
}

/** The shared context: draws one card at a time and hands back the canvas to copy from. */
type BindFailure = "image-unavailable" | "image-security" | "context-lost" | "webgl-unavailable";

type Client = (lost: boolean) => void;
let shared: Renderer | null = null;

export function acquireRenderer(client: Client): Renderer | null {
  if (!shared) {
    releaseBaker();
    const renderer = new Renderer();
    if (!renderer.gl) return null;
    shared = renderer;
  }
  shared.clients.add(client);
  return shared;
}

export function releaseRenderer(client: Client) {
  if (!shared?.clients.delete(client) || shared.clients.size) return;
  releaseBaker();
  shared.destroy();
  shared = null;
}

export function releaseSource(source: Source) {
  shared?.forget(source);
}

export class Renderer {
  readonly clients = new Set<Client>();
  readonly canvas = document.createElement("canvas");
  gl: WebGLRenderingContext | null;
  private program: WebGLProgram | null = null;
  private loc = new Map<string, WebGLUniformLocation | null>();
  private textures = new Map<Source, { sharp: WebGLTexture; blurs: Map<number, WebGLTexture> }>();
  maxTex = MAX_CANVAS_DIM;
  lost = false;

  private onLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
    releaseBaker();
    for (const client of this.clients) client(true);
  };
  private onRestored = () => {
    this.reset();
    this.lost = false;
    for (const client of this.clients) client(false);
  };

  constructor() {
    this.gl = this.canvas.getContext("webgl", { antialias: false });
    if (!this.gl) return;
    try {
      this.reset();
    } catch {
      this.destroy();
      return;
    }
    this.canvas.addEventListener("webglcontextlost", this.onLost);
    this.canvas.addEventListener("webglcontextrestored", this.onRestored);
  }

  private reset() {
    const gl = this.gl;
    if (!gl) return;
    this.maxTex = Math.min(MAX_CANVAS_DIM, (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) || MAX_CANVAS_DIM);
    this.program = compile(gl, RIM);
    fullscreen(gl);
    this.loc.clear();
    this.textures.clear();
    // Upload constant uniforms once per context instead of per card per frame
    gl.useProgram(this.program);
    gl.uniform1i(this.u("uSharp"), 0);
    gl.uniform1i(this.u("uBlur"), 1);
    gl.uniform1f(this.u("uChroma"), CHROMA);
    gl.uniform1f(this.u("uEdge"), EDGE);
    gl.uniform2f(this.u("uLight"), LIGHT_X, LIGHT_Y);
    gl.clearColor(0, 0, 0, 0);
  }

  /** Upload per-frame scene uniforms once before drawing all cards in the frame. */
  beginFrame(scene: Pick<Scene, "u" | "v" | "page" | "scrim">) {
    const gl = this.gl;
    if (!gl || !this.program) return;
    gl.useProgram(this.program);
    gl.uniform3f(this.u("uU"), scene.u[0], scene.u[1], scene.u[2]);
    gl.uniform3f(this.u("uV"), scene.v[0], scene.v[1], scene.v[2]);
    gl.uniform3f(this.u("uPage"), scene.page[0], scene.page[1], scene.page[2]);
    gl.uniform4f(this.u("uScrim"), scene.scrim[0], scene.scrim[1], scene.scrim[2], scene.scrim[3]);
  }

  u(name: string) {
    if (!this.loc.has(name)) this.loc.set(name, this.gl!.getUniformLocation(this.program!, name));
    return this.loc.get(name) ?? null;
  }

  /** Bind the textures for this background and blur radius, uploading them the first time. */
  bind(source: Source | null, blurPx: number): "ok" | BindFailure {
    const gl = this.gl;
    if (!gl) return "webgl-unavailable";
    if (this.lost || gl.isContextLost()) return "context-lost";
    const frost = source?.frost.get(blurPx);
    if (!source || !frost) return "image-unavailable";
    try {
      let set = this.textures.get(source);
      if (!set) {
        set = { sharp: texture(gl, source.sharp), blurs: new Map() };
        this.textures.set(source, set);
      }
      let blur = set.blurs.get(blurPx);
      if (!blur) {
        blur = texture(gl, frost.canvas);
        set.blurs.set(blurPx, blur);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, set.sharp);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, blur);
      return "ok";
    } catch (error) {
      this.forget(source);
      if (error instanceof DOMException && error.name === "SecurityError") return "image-security";
      return gl.isContextLost() ? "context-lost" : "webgl-unavailable";
    }
  }

  forget(source: Source) {
    const set = this.textures.get(source);
    if (!set) return;
    this.gl?.deleteTexture(set.sharp);
    for (const tex of set.blurs.values()) this.gl?.deleteTexture(tex);
    this.textures.delete(source);
  }

  /** Make room for w × h; grows only, so cards of different sizes do not reallocate every frame. */
  fit(w: number, h: number) {
    const c = this.canvas;
    const nw = Math.min(this.maxTex, Math.ceil(w / 256) * 256);
    const nh = Math.min(this.maxTex, Math.ceil(h / 256) * 256);
    if (c.width < w || c.height < h) {
      c.width = Math.max(c.width, nw);
      c.height = Math.max(c.height, nh);
    }
  }

  copy(ctx: CanvasRenderingContext2D, rect: DOMRect, cw: number, ch: number, radius: number,
       scale: number, x: number, y: number, alpha: number, opaque: boolean, compact = false, highlight = true) {
    const gl = this.gl!;
    const { width: w, height: h } = ctx.canvas;
    this.fit(w, h);
    gl.viewport(0, 0, w, h);
    gl.uniform2f(this.u("uCanvas"), w, h);
    gl.uniform1f(this.u("uDpr"), scale);
    gl.uniform2f(this.u("uOffset"), x, y);
    gl.uniform2f(this.u("uSize"), cw, ch);
    gl.uniform1f(this.u("uRadius"), radius);
    gl.uniform2f(this.u("uOrigin"), rect.left, rect.top);
    gl.uniform1f(this.u("uImgAlpha"), alpha);
    gl.uniform1f(this.u("uOpaque"), opaque ? 1 : 0);
    const edge = Math.min(cw, ch);
    gl.uniform1f(this.u("uBand"), compact ? Math.min(8, edge * 0.12) : BAND);
    gl.uniform1f(this.u("uStrength"), compact ? Math.min(6, edge * 0.05) : STRENGTH);
    gl.uniform1f(this.u("uSpec"), highlight ? SPECULAR : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // The viewport sits at the bottom-left of the shared canvas, which is its lowest rows as an image.
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this.canvas, 0, this.canvas.height - h, w, h, 0, 0, w, h);
  }

  destroy() {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
  }
}

/** One card's two layers. */
/** Room around the frost copy for the drift to move it in, as a share of the image box. */
const DRIFT_MARGIN = 0.06;

/**
 * The background's drift keyframes for a copy on an element of another size: translate
 * percentages (of the image box, w × h) become px. Null if there is nothing to copy.
 */
function driftFrames(anim: Animation, w: number, h: number): Keyframe[] | null {
  const effect = anim.effect;
  if (!(effect instanceof KeyframeEffect)) return null;
  const px = (v: string, size: number) => (v.trim().endsWith("%") ? `${(parseFloat(v) / 100) * size}px` : v.trim());
  const frames = effect.getKeyframes().map((k) => {
    const frame: Keyframe = { offset: k.offset, easing: k.easing };
    if (typeof k.transform === "string") {
      frame.transform = k.transform.replace(/translate(3d|X|Y)?\(([^)]*)\)/g, (_m, kind: string | undefined, args: string) => {
        const parts = args.split(",");
        if (kind === "X") return `translateX(${px(parts[0], w)})`;
        if (kind === "Y") return `translateY(${px(parts[0], h)})`;
        return `translate${kind ?? ""}(${parts.map((a, i) => (i === 0 ? px(a, w) : i === 1 ? px(a, h) : a.trim())).join(", ")})`;
      });
    }
    return frame;
  });
  return frames.some((f) => f.transform) ? frames : null;
}

/**
 * How far the browser's own overscroll bounce has moved the page (Safari reports a scroll
 * position past either end while it bounces).
 */
function overscroll(): { x: number; y: number } {
  const el = document.documentElement;
  const past = (pos: number, max: number) => (pos < 0 ? -pos : pos > max ? max - pos : 0);
  return {
    x: past(window.scrollX, Math.max(0, el.scrollWidth - el.clientWidth)),
    y: past(window.scrollY, Math.max(0, el.scrollHeight - el.clientHeight)),
  };
}

/** Run a copy of an animation in step with it (as syncDrift, for any animation). */
function syncAnimation(source: Animation, copy: Animation) {
  if (source.startTime !== null && source.timeline === copy.timeline) copy.startTime = source.startTime;
  else copy.currentTime = source.currentTime;
}

class Pane {
  readonly box: HTMLDivElement;
  /**
   * The frost's window. Where it can, it is position: fixed over the card's column, so the
   * compositor keeps it on the (fixed) background on its own, even while the page's main thread
   * is busy; the box's clip-path cuts it to the card. Under a transformed ancestor fixed means
   * nothing, and the window covers the whole background and is moved with the card each frame.
   */
  private frost: HTMLDivElement;
  /**
   * The one composited layer: page colour, image and scrim, drifting as the background does
   * (about the image's centre). Only the window plus a margin in size: every composited layer
   * costs its full area in memory, however much of it is clipped away.
   */
  private frostDrift: HTMLDivElement;
  private frostImg: HTMLImageElement;
  private frostFade: HTMLElement;
  private frostScrim: HTMLDivElement;
  /** A 0×0 fixed element at 0, 0: it lands there only if position: fixed means the viewport. */
  private fixedProbe: HTMLDivElement;
  private drift: Animation | null = null;
  private driftSource: Animation | null = null;
  private driftKey = "";
  private placed = "";
  private near = true;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private drawn = "";
  private colorKey = "";
  /** The frost layer is not aligned yet: WebGL draws the whole card. */
  opaque = true;

  constructor(
    readonly card: HTMLElement,
    private bgImg: HTMLImageElement,
    private onChange: () => void,
  ) {
    this.box = document.createElement("div");
    this.box.className = "lg-refract lg-refract--gl";
    this.box.setAttribute("aria-hidden", "true");
    this.frost = document.createElement("div");
    this.frost.className = "lg-frost";
    this.frostDrift = document.createElement("div");
    this.frostDrift.className = "lg-frost__drift";
    this.frostImg = document.createElement("img");
    this.frostImg.className = "lg-frost__still";
    this.frostImg.alt = "";
    this.frostFade = document.createElement("div");
    this.frostFade.className = "lg-frost__fade";
    this.frostFade.append(this.frostImg);
    this.frostScrim = document.createElement("div");
    this.frostScrim.className = "lg-frost__scrim";
    this.frostDrift.append(this.frostFade, this.frostScrim);
    this.frost.append(this.frostDrift);
    this.fixedProbe = document.createElement("div");
    this.fixedProbe.className = "lg-frost__probe";
    this.canvas = document.createElement("canvas");
    this.canvas.className = "lg-refract__canvas";
    this.ctx = this.canvas.getContext("2d")!;
    this.box.append(this.frost, this.canvas, this.fixedProbe);
    card.prepend(this.box);
  }

  /** Whether the frost image (available once its blob URL exists) has loaded. */
  private frostReady(source: Source, blurPx: number) {
    const url = source.frost.get(blurPx)?.url;
    if (!url) return false;
    if (this.frostImg.getAttribute("src") !== url) {
      this.frostImg.onload = () => {
        this.resync();
        this.invalidate();
        this.onChange();
      };
      this.frostImg.src = url;
    }
    return this.frostImg.complete && this.frostImg.naturalWidth > 0;
  }

  /** Redraw on the next frame no matter what. */
  invalidate() {
    this.drawn = "";
  }

  /** Pre-read layout snapshot to avoid interleaving DOM reads and writes across cards. */
  readMetrics(): { rect: DOMRect; probe: DOMRect; cw: number; ch: number; cl: number; ct: number; clientW: number } {
    return {
      rect: this.card.getBoundingClientRect(),
      probe: this.fixedProbe.getBoundingClientRect(),
      cw: this.card.offsetWidth,
      ch: this.card.offsetHeight,
      cl: this.card.clientLeft,
      ct: this.card.clientTop,
      clientW: this.card.clientWidth,
    };
  }

  /** Keeps the frost on the background while the rim is faded out (scrolling, nothing redrawn). */
  follow(scene: Scene, m: ReturnType<Pane["readMetrics"]>) {
    if (this.opaque) return;
    if (this.gate(m.rect)) this.place(scene, m);
  }

  /**
   * Only cards within a screen of the viewport keep their glass: a fixed frost copy is a layer
   * the size of the window even when the card is far away and nothing of it shows. Cards further
   * away are marked far and get the browser's own backdrop blur (liquid-glass.css), which needs
   * no script: one scrolled in while the main thread is busy still shows frosted glass.
   */
  private gate(rect: DOMRect): boolean {
    const vh = window.innerHeight;
    const near = rect.bottom > -vh && rect.top < vh * 2;
    if (near !== this.near) {
      this.near = near;
      this.card.toggleAttribute("data-lg-far", !near);
      if (near) this.invalidate();
    }
    return near;
  }

  /** Lines the frost up with the background: fixed where possible, else moved with the card. */
  private place(scene: Scene, m: ReturnType<Pane["readMetrics"]>) {
    const { rect, probe, cl, ct, clientW } = m;
    const fixed = Math.abs(probe.left) < 0.5 && Math.abs(probe.top) < 0.5;
    const { bg, img } = scene;
    // The window on screen: the card's column, the background's full height. Fixed coordinates
    // leave out the overscroll bounce, which the card's own box includes.
    const x = fixed ? rect.left + cl - scene.over.x : bg.left;
    const w = fixed ? clientW : bg.width;
    const y = bg.top;
    const h = bg.height;
    const mx = img.width * DRIFT_MARGIN;
    const my = img.height * DRIFT_MARGIN;
    const fs = this.frost.style;
    const key = `${fixed}|${x},${y},${w},${h}|${img.left},${img.top},${img.width},${img.height}`;
    if (key !== this.placed) {
      this.placed = key;
      fs.position = fixed ? "fixed" : "";
      fs.left = fixed ? `${x}px` : "0px";
      fs.top = fixed ? `${y}px` : "0px";
      fs.width = `${w}px`;
      fs.height = `${h}px`;
      const ds = this.frostDrift.style;
      ds.left = `${-mx}px`;
      ds.top = `${-my}px`;
      ds.width = `${w + 2 * mx}px`;
      ds.height = `${h + 2 * my}px`;
      // The image at its own place on screen, in the drift layer's coordinates
      const ox = x - mx;
      const oy = y - my;
      const is = this.frostImg.style;
      is.left = `${img.left - ox}px`;
      is.top = `${img.top - oy}px`;
      is.width = `${img.width}px`;
      is.height = `${img.height}px`;
      ds.transformOrigin = `${img.left + img.width / 2 - ox}px ${img.top + img.height / 2 - oy}px`;
    }
    fs.transform = fixed
      ? ""
      : `translate(${bg.left + scene.over.x - rect.left - cl}px, ${bg.top + scene.over.y - rect.top - ct}px)`;
    this.animateDrift(img.width, img.height);
  }

  /** The background's drift on the drift layer, in px of the image box. */
  private animateDrift(w: number, h: number) {
    const source = cssAnimation(this.bgImg) ?? null;
    const key = `${w}x${h}`;
    if (source === this.driftSource && key === this.driftKey) return;
    this.driftSource = source;
    this.driftKey = key;
    this.drift?.cancel();
    this.drift = null;
    const frames = source && driftFrames(source, w, h);
    if (!source || !frames) return;
    const t = source.effect!.getTiming();
    this.drift = this.frostDrift.animate(frames, {
      duration: t.duration,
      iterations: t.iterations,
      direction: t.direction,
      delay: t.delay,
      fill: t.fill,
      easing: t.easing,
    });
    syncAnimation(source, this.drift);
  }

  /** Returns whether anything was drawn. */
  draw(
    r: Renderer,
    scene: Scene,
    m: ReturnType<Pane["readMetrics"]>,
    vh: number,
    dpr: number,
    blurPx: number,
    radius: number,
    onBind: (card: HTMLElement, reason?: BindFailure) => void,
  ): boolean {
    if (r.lost || !r.gl) return false;
    const { rect, cw, ch } = m;
    // Cards just outside the viewport are kept up to date too, so one scrolled in by the
    // compositor before this loop runs never shows a stale frame
    this.gate(rect);
    if (rect.bottom < -vh * OVERDRAW || rect.top > vh * (1 + OVERDRAW)) return false;

    // The card's full pixel grid, exactly as a canvas covering the whole card would have it
    const fullW = Math.round(cw * dpr);
    const fullH = Math.round(ch * dpr);
    const scale = cw ? fullW / cw : dpr;
    // Only the rows near the viewport (in the card's own, unscaled layout coordinates)
    const ky = rect.height ? ch / rect.height : 1;
    const margin = ch > 2 * vh ? 0 : vh * OVERDRAW;
    const from = Math.max(0, (-rect.top - margin) * ky);
    const to = Math.min(ch, (vh + margin - rect.top) * ky);
    const y0 = Math.max(0, Math.floor(from * scale));
    const y1 = Math.min(fullH, Math.ceil(to * scale));
    const w = fullW;
    const h = Math.max(0, y1 - y0);

    // Oversized cards fall back to CSS frosted glass
    if (cw <= 0 || ch <= 0 || w > r.maxTex || h > r.maxTex || w * h > MAX_CANVAS_PIXELS) {
      this.lose();
      return false;
    }

    const key = `${scene.key}|${rect.left},${rect.top},${rect.width},${rect.height}|${radius}|${blurPx}|${y0},${y1}`;
    if (key === this.drawn) return false;
    this.drawn = key;

    // Frost layer: page colour, scrim and fade-in exactly as the real background
    const colorKey = `${scene.page.join()}|${scene.scrim.join()}|${scene.imgLoaded}|${radius}`;
    if (colorKey !== this.colorKey) {
      this.colorKey = colorKey;
      this.frostDrift.style.backgroundColor = css(scene.page);
      this.frostScrim.style.backgroundColor = css(scene.scrim);
      this.frostFade.classList.toggle("is-loaded", scene.imgLoaded);
      this.box.style.clipPath = `inset(0 round ${radius}px)`;
    }
    const bindState = r.bind(scene.source, blurPx);
    if (bindState !== "ok") {
      this.lose();
      onBind(this.card, bindState);
      return false;
    }
    if (!this.card.hasAttribute("data-refract-ready")) onBind(this.card);
    this.card.dataset.refractReady = "";
    // Line the frost up with the background, in this same frame as the rim. While the card is
    // scaled (an entrance animation), or if the composited frost layer would exceed the memory
    // budget, WebGL draws the whole card without a separate frost layer.
    const scaled = Math.abs(rect.width - cw) > 0.5 || Math.abs(rect.height - ch) > 0.5;
    const frostLayerW = cw + 2 * scene.img.width * DRIFT_MARGIN;
    const frostLayerH = scene.bg.height + 2 * scene.img.height * DRIFT_MARGIN;
    const frostOverBudget = frostLayerW * frostLayerH * dpr * dpr > MAX_FROST_LAYER_PIXELS;
    const opaque = !scene.source || !this.frostReady(scene.source, blurPx) || scaled || frostOverBudget;
    this.frost.style.visibility = opaque ? "hidden" : "";
    if (!opaque) this.place(scene, m);
    this.opaque = opaque;
    this.box.toggleAttribute("data-opaque", opaque);

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    // Placed the way a whole-card canvas stretched to 100% height would put these rows. In
    // percent, not px: offsetHeight is rounded and the card's real height is not
    this.canvas.style.top = fullH ? `${(y0 / fullH) * 100}%` : "0";
    this.canvas.style.height = fullH ? `${(h / fullH) * 100}%` : "0";
    if (!w || !h) return true;

    r.copy(this.ctx, rect, cw, ch, radius, scale, 0, y0, scene.imgAlpha, opaque);
    return true;
  }

  /** After the background image changes, line the frost drift up again. */
  resync() {
    const source = cssAnimation(this.bgImg);
    if (source && this.drift) syncAnimation(source, this.drift);
  }

  lose() {
    delete this.card.dataset.refractReady;
    this.card.removeAttribute("data-lg-far");
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.invalidate();
  }

  destroy() {
    this.drift?.cancel();
    this.frostImg.onload = null;
    this.box.remove();
    this.card.removeAttribute("data-lg-far");
    delete this.card.dataset.refractReady;
  }
}

export interface Background {
  /** The fixed background container (.lg-bg). */
  root: HTMLElement;
  img: HTMLImageElement;
  scrim: HTMLElement;
}

export interface GlassGl {
  /** Re-evaluate whether the glass should be on, adding or removing it. */
  apply(): void;
  add(card: HTMLElement): void;
  remove(card: HTMLElement): void;
  /** Something changed that no event reports: redraw on the next frame. */
  invalidate(): void;
  /** Tear down listeners, observers, canvases, and blob URLs. */
  destroy(): void;
}

export interface GlOptions {
  /** Fade the rim out while scrolling instead of redrawing every frame (default false). */
  fadeOnScroll(): boolean;
  failure(card: HTMLElement, reason?: BindFailure): void;
}

export function initGlass(
  bg: Background,
  targets: Set<HTMLElement>,
  wanted: { readonly matches: boolean },
  options: GlOptions,
): GlassGl {
  const { img, root: bgRoot, scrim: scrimEl } = bg;
  const imgStyle = getComputedStyle(img);
  const bgBefore = getComputedStyle(bgRoot, "::before");
  const scrimStyle = getComputedStyle(scrimEl);

  const panes = new Map<HTMLElement, Pane>();
  let renderer: Renderer | null = null;
  let source: Source | null = null;
  let taintedKey = "";
  let destroyed = false;

  const revokeSource = () => {
    if (source) releaseSource(source);
    for (const f of source?.frost.values() ?? []) if (f.url) URL.revokeObjectURL(f.url);
    source = null;
  };

  /** A new image (or blur radius) prepares again; the sharp copy is about one image pixel per CSS px. */
  const prepare = (blurs: number[]): Source | null => {
    const src = img.currentSrc || img.src;
    if (!src || !img.complete || !img.naturalWidth || !img.offsetWidth) return null;
    const baseScale = Math.min(1, (img.offsetWidth * 1.1) / img.naturalWidth);
    const [sw, sh] = fitBudget(img.naturalWidth * baseScale, img.naturalHeight * baseScale, MAX_SHARP_DIM, MAX_SHARP_PIXELS);
    const key = `${src}@${sw}x${sh}`;
    if (taintedKey === key) return null;
    const clampedBlurs = [...new Set(blurs.map((b) => Math.min(Math.max(Math.round(b), 0), MAX_BLUR_PX)))];
    if (source?.key === key && clampedBlurs.every((b) => source!.frost.has(b) || source!.frost.size >= MAX_BLUR_VARIANTS)) {
      return source;
    }
    if (source?.key !== key) {
      revokeSource();
      try {
        const sharp = document.createElement("canvas");
        sharp.width = sw;
        sharp.height = sh;
        sharp.getContext("2d")!.drawImage(img, 0, 0, sw, sh);
        source = { key, sharp, frost: new Map() };
      } catch {
        taintedKey = key;
        return null;
      }
    }
    for (const blur of clampedBlurs) {
      if (source.frost.has(blur)) continue;
      if (source.frost.size >= MAX_BLUR_VARIANTS) break;
      const res = bakeFrostChecked(img, blur);
      if (!res.ok) {
        if (res.reason === "tainted") {
          taintedKey = key;
          revokeSource();
        }
        return null;
      }
      const entry = { canvas: res.canvas, url: "" };
      source.frost.set(blur, entry);
      // The frost layer is a plain <img>: every card shares one decoded image
      const owner = source;
      res.canvas.toBlob(
        (blob) => {
          if (!blob || destroyed || source !== owner) return;
          entry.url = URL.createObjectURL(blob);
          for (const pane of panes.values()) pane.invalidate();
          wake();
        },
        "image/jpeg",
        0.92,
      );
    }
    return source.frost.size ? source : null;
  };

  const blurOf = new Map<HTMLElement, number>();
  const radiusOf = new Map<HTMLElement, number>();
  let blursDirty = true;
  let cachedBlurs: number[] = [];
  const measure = (card: HTMLElement) => {
    const style = getComputedStyle(card);
    const rawBlur = Math.round(parseFloat(style.getPropertyValue("--lg-blur")) || 0);
    const nextBlur = Math.min(Math.max(rawBlur, 0), MAX_BLUR_PX);
    if (blurOf.get(card) !== nextBlur) {
      blurOf.set(card, nextBlur);
      blursDirty = true;
    }
    radiusOf.set(card, parseFloat(style.borderTopLeftRadius) || 0);
  };

  let lastScrimBg = "";
  let lastScrimOp = "";
  let cachedScrim: RGBA = [0, 0, 0, 0];
  let lastPageBg = "";
  let cachedPage: RGBA = [0, 0, 0, 0];

  const readScene = (): Scene | null => {
    // The image's layout box and the drift's current transform (about the image centre)
    const box = bgRoot.getBoundingClientRect();
    const over = overscroll();
    const left = img.offsetLeft + box.left;
    const top = img.offsetTop + box.top;
    // Where the image shows, for the rim (which works in screen coordinates as the cards report them)
    const showLeft = left + over.x;
    const showTop = top + over.y;
    const bw = img.offsetWidth;
    const bh = img.offsetHeight;
    const [a, b, c, d, e, f] = matrixOf(imgStyle.transform);
    const cx = showLeft + bw / 2;
    const cy = showTop + bh / 2;
    // Screen point P = C + M (Q - C) + t → Q = C + M⁻¹ (P - C - t)
    const det = a * d - b * c || 1;
    const ia = d / det;
    const ib = -b / det;
    const ic = -c / det;
    const id = a / det;
    // object-fit: cover
    const nw = img.naturalWidth || 1;
    const nh = img.naturalHeight || 1;
    const s = Math.max(bw / nw, bh / nh);
    const ox = showLeft + (bw - nw * s) / 2;
    const oy = showTop + (bh - nh * s) / 2;
    const kx = 1 / (nw * s);
    const ky = 1 / (nh * s);
    const u: [number, number, number] = [ia * kx, ic * kx, (cx - ia * (cx + e) - ic * (cy + f) - ox) * kx];
    const v: [number, number, number] = [ib * ky, id * ky, (cy - ib * (cx + e) - id * (cy + f) - oy) * ky];
    const scrimBg = scrimStyle.backgroundColor;
    const scrimOp = scrimStyle.opacity;
    if (scrimBg !== lastScrimBg || scrimOp !== lastScrimOp) {
      lastScrimBg = scrimBg;
      lastScrimOp = scrimOp;
      const scrimRaw = parseColor(scrimBg);
      cachedScrim = saturate([scrimRaw[0], scrimRaw[1], scrimRaw[2], scrimRaw[3] * Number(scrimOp)]);
    }
    const pageBg = bgBefore.backgroundColor;
    if (pageBg !== lastPageBg) {
      lastPageBg = pageBg;
      cachedPage = saturate(parseColor(pageBg));
    }
    const imgAlpha = Number(imgStyle.opacity);
    const imgLoaded = img.classList.contains("is-loaded");
    if (blursDirty) {
      blursDirty = false;
      const seen = new Set<number>();
      for (const t of targets) seen.add(blurOf.get(t) ?? 0);
      cachedBlurs = [...seen];
    }
    const src = prepare(cachedBlurs);
    return {
      key: `${u[0]},${u[1]},${u[2]}|${v[0]},${v[1]},${v[2]}|${scrimBg},${scrimOp}|${pageBg}|${imgAlpha}|${imgLoaded}|${src?.key}|${box.left},${box.top},${box.width},${box.height}`,
      u,
      v,
      page: cachedPage,
      scrim: cachedScrim,
      imgAlpha,
      imgLoaded,
      bg: { left: box.left, top: box.top, width: box.width, height: box.height },
      img: { left, top, width: bw, height: bh },
      over,
      source: src,
    };
  };

  // While scrolling the glass redraws every frame, edge and middle together. Devices that cannot
  // keep up (perf.ts adds .lg-fade-rim), or options.fadeOnScroll, fade the rim out instead and
  // draw it once scrolling stops; the frost alone stays.
  let scrolling = 0;
  const hideRim = (ms: number) => {
    clearTimeout(scrolling);
    for (const pane of panes.values()) pane.box.dataset.lgMoving = "";
    scrolling = window.setTimeout(() => {
      scrolling = 0;
      for (const pane of panes.values()) delete pane.box.dataset.lgMoving;
      wake();
    }, ms);
  };

  /** Returns whether anything changed on screen. */
  const drawAll = (): boolean => {
    if (destroyed || !renderer || renderer.lost) return false;
    const scene = readScene();
    if (!scene) return false;
    if (!scene.source) {
      for (const pane of panes.values()) {
        pane.lose();
        if (taintedKey) options.failure(pane.card, "image-security");
      }
      return false;
    }
    // Phase 1: batch all layout reads across every card before writing any styles
    const vh = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const batch: [HTMLElement, Pane, ReturnType<Pane["readMetrics"]>][] = [];
    for (const [card, pane] of panes) {
      batch.push([card, pane, pane.readMetrics()]);
    }
    // Phase 2: upload shared per-frame uniforms once, then draw all cards
    renderer.beginFrame(scene);
    let drew = false;
    const onBind = (card: HTMLElement, reason?: BindFailure) => {
      if (reason !== "image-security") return options.failure(card, reason);
      if (scene.source) taintedKey = scene.source.key;
      revokeSource();
      for (const pane of panes.values()) {
        pane.lose();
        options.failure(pane.card, "image-security");
      }
    };
    for (const [card, pane, m] of batch) {
      // While faded out there is nothing to draw (except cards WebGL still draws whole)
      if (!scrolling || pane.opaque) {
        drew = pane.draw(renderer, scene, m, vh, dpr, blurOf.get(card) ?? 0, radiusOf.get(card) ?? 0, onBind) || drew;
        if (!source && taintedKey) break;
      } else {
        pane.follow(scene, m);
      }
    }
    return drew;
  };

  // The loop runs while something moves and sleeps otherwise.
  let raf = 0;
  let quiet = 0;
  let poll = 0;
  let step = 0;
  const sleep = () => {
    clearTimeout(poll);
    clearTimeout(step);
    if (!wanted.matches || !panes.size) return;
    poll = window.setTimeout(() => {
      if (drawAll()) wake();
      else sleep();
    }, IDLE_POLL);
    // The drift moves in steps (steps(150) over 50s: three a second); wake for the next one.
    // A smooth drift never lets the loop sleep at all (see frame).
    const anim = cssAnimation(img);
    const timing = anim?.effect?.getTiming();
    const steps = typeof timing?.easing === "string" ? /^steps\((\d+)/.exec(timing.easing) : null;
    if (anim && anim.playState === "running" && steps && typeof timing?.duration === "number") {
      const interval = timing.duration / Number(steps[1]);
      const now = Number(anim.currentTime ?? 0);
      const next = interval - (now % interval);
      step = window.setTimeout(wake, Math.max(0, next - 4));
    }
  };
  const smoothDrift = () => {
    const anim = cssAnimation(img);
    const easing = anim?.effect?.getTiming().easing;
    return !!anim && anim.playState === "running" && typeof easing === "string" && !easing.startsWith("steps(");
  };
  const frame = () => {
    raf = 0;
    if (!wanted.matches) return;
    quiet = drawAll() ? 0 : quiet + 1;
    if (quiet < QUIET_FRAMES || scrolling || smoothDrift()) raf = requestAnimationFrame(frame);
    else sleep();
  };
  function wake() {
    if (destroyed || !wanted.matches || !panes.size) return;
    quiet = 0;
    clearTimeout(poll);
    clearTimeout(step);
    if (!raf) raf = requestAnimationFrame(frame);
  }

  const onScroll = () => {
    if (!wanted.matches || !panes.size) return;
    if (options.fadeOnScroll()) hideRim(SCROLL_IDLE);
    wake();
  };
  const onShift = () => {
    if (destroyed || !wanted.matches || !panes.size) return;
    if (options.fadeOnScroll()) hideRim(SCROLL_IDLE);
    else drawAll();
  };
  const onBackground = () => {
    taintedKey = "";
    for (const pane of panes.values()) pane.resync();
    wake();
  };
  const onImgLoad = () => {
    taintedKey = "";
    wake();
  };
  const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");

  window.addEventListener("scroll", onScroll, { passive: true, capture: true });
  window.addEventListener("resize", wake, { passive: true });
  // The overscroll bounce moved the page: redraw now rather than a frame late; phones and
  // struggling desktops fade out as for a scroll
  window.addEventListener(EVT.shift, onShift);
  // Entrance animations, the background's fade-in and theme transitions all move or recolour glass
  const animEvents = ["animationstart", "animationend", "transitionrun", "transitionend"] as const;
  for (const type of animEvents) {
    document.addEventListener(type, wake, { capture: true, passive: true });
  }
  // A theme switch without a transition changes custom properties and nothing else
  const themeObserver = new MutationObserver(wake);
  themeObserver.observe(root, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  darkMedia.addEventListener("change", wake);
  img.addEventListener("load", onImgLoad);

  const observer = new ResizeObserver((records) => {
    for (const r of records) measure(r.target as HTMLElement);
    wake();
  });
  document.addEventListener(EVT.background, onBackground);

  const contextChange = (lost: boolean) => {
    for (const pane of panes.values()) {
      if (lost) pane.lose();
      else pane.invalidate();
      options.failure(pane.card, lost ? "context-lost" : undefined);
    }
    if (!lost) wake();
  };

  const attach = (card: HTMLElement) => {
    if (panes.has(card) || panes.size >= MAX_CARDS) return;
    measure(card);
    observer.observe(card);
    panes.set(card, new Pane(card, img, wake));
  };
  const detach = (card: HTMLElement) => {
    panes.get(card)?.destroy();
    panes.delete(card);
    if (blurOf.delete(card)) blursDirty = true;
    radiusOf.delete(card);
    observer.unobserve(card);
  };

  const apply = () => {
    if (destroyed) return;
    if (!wanted.matches || !options.fadeOnScroll()) {
      clearTimeout(scrolling);
      scrolling = 0;
      for (const pane of panes.values()) delete pane.box.dataset.lgMoving;
    }
    if (wanted.matches) {
      if (!targets.size) return;
      renderer ??= acquireRenderer(contextChange);
      if (!renderer) {
        for (const card of targets) options.failure(card, "webgl-unavailable");
        return;
      }
      for (const card of targets) attach(card);
      wake();
    } else {
      observer.disconnect();
      for (const pane of panes.values()) pane.destroy();
      panes.clear();
      blurOf.clear();
      radiusOf.clear();
      blursDirty = true;
      revokeSource();
      releaseRenderer(contextChange);
      renderer = null;
      cancelAnimationFrame(raf);
      raf = 0;
      clearTimeout(poll);
      clearTimeout(step);
    }
  };

  return {
    apply,
    add(card) {
      if (destroyed) return;
      targets.add(card);
      blursDirty = true;
      if (wanted.matches) apply();
    },
    remove(card) {
      targets.delete(card);
      detach(card);
      if (!targets.size) {
        revokeSource();
        releaseRenderer(contextChange);
        renderer = null;
      }
    },
    invalidate() {
      if (destroyed) return;
      blursDirty = true;
      for (const card of panes.keys()) measure(card);
      for (const pane of panes.values()) pane.invalidate();
      wake();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", wake);
      window.removeEventListener(EVT.shift, onShift);
      for (const type of animEvents) document.removeEventListener(type, wake, { capture: true });
      themeObserver.disconnect();
      darkMedia.removeEventListener("change", wake);
      img.removeEventListener("load", onImgLoad);
      document.removeEventListener(EVT.background, onBackground);
      observer.disconnect();
      clearTimeout(scrolling);
      scrolling = 0;
      cancelAnimationFrame(raf);
      raf = 0;
      clearTimeout(poll);
      clearTimeout(step);
      for (const pane of panes.values()) pane.destroy();
      panes.clear();
      targets.clear();
      blurOf.clear();
      radiusOf.clear();
      revokeSource();
      releaseRenderer(contextChange);
      renderer = null;
    },
  };
}
