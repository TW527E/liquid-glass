// Compositor glass: refraction that the browser's compositor keeps in place while the page
// scrolls, with no script running. The preferred path where it works (Chromium); gl.ts covers
// the rest and the cards this path cannot take.
//
// Each card holds two copies of the background, pre-blurred (frost) and sharp, laid out at the
// background's size and position. A scroll-driven animation (ScrollTimeline) moves them against
// the scroll; the compositor runs it in the same frame as the scroll itself, so the copies stay
// locked to the real background even while the main thread is busy.
//
// Refraction is an SVG displacement filter on each copy. The displacement map is fixed to the
// card, so the filter never changes while scrolling; three passes (R, G, B) give the dispersion.
// The map is NOT an feImage: Chromium re-processes feImage on every frame (hundreds of dropped
// frames per second of scrolling). Instead it is an ordinary <img> placed right of the card
// inside the filtered element, and feOffset brings it under the card: one decoded texture, cheap.
//
// The sharp copy is masked to the band (clearer towards the edge), and the specular highlight is
// a static image added on top (plus-lighter). Map, mask and highlight are drawn once per card
// size. Same optics as the WebGL rim shader (see optics.ts), so both paths look alike.

import { bakeFrostChecked, releaseIdleBaker, type Background } from "./gl";
import { applyImagePolicy } from "./background";
import { EVT, syncDrift } from "./env";
import { currentShift } from "./overscroll";
import { BAND, CHROMA, CURVATURE, EDGE, IOR, LIGHT_ANGLE, SATURATE, SPECULAR, SPECULAR_WIDTH, STRENGTH } from "./optics";

const SVG_NS = "http://www.w3.org/2000/svg";
/** Cards taller than this many viewports go to WebGL: a filter covers the whole card. */
const MAX_VIEWPORTS = 2;
const MAX_DPR = 2;
/** Resource budgets; exceeding them falls back to CSS frosted glass. */
const MAX_CARD_DIM = 4096;
const MAX_CARD_PIXELS = 4_000_000;
/** Total physical pixel budget across all active compositor panes. */
const MAX_TOTAL_PIXELS = 32_000_000;
const MAX_BLUR_PX = 64;
const MAX_BLUR_VARIANTS = 8;
const MAX_CARDS = 64;

type Timeline = AnimationTimeline;
const ScrollTimelineCtor = (window as unknown as { ScrollTimeline?: new (o: { source: Element; axis: string }) => Timeline }).ScrollTimeline;

/** Whether this browser can run the compositor path at all. */
export function compositeSupported(): boolean {
  return typeof ScrollTimelineCtor === "function" && CSS.supports("mix-blend-mode", "plus-lighter");
}

/**
 * Whether a card can use this path: it must scroll with the document (or stay fixed), and not be
 * too tall. Sticky cards and cards in their own scroller move in ways one timeline cannot follow.
 */
export function compositeFits(card: HTMLElement): boolean {
  if (card.offsetHeight > window.innerHeight * MAX_VIEWPORTS || card.offsetWidth > 2048) return false;
  for (let el: Element | null = card; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.position === "sticky") return false;
    if (style.position === "fixed") return true;
    if (el !== card && /(auto|scroll|hidden)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) return false;
  }
  return true;
}

function isFixed(card: HTMLElement) {
  for (let el: Element | null = card; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).position === "fixed") return true;
  }
  return false;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

let defs: SVGSVGElement | null = null;
let seq = 0;
function ensureDefs(): SVGSVGElement {
  if (defs?.isConnected) return defs;
  defs = el("svg", { width: 0, height: 0, "aria-hidden": "true", focusable: "false" });
  defs.classList.add("lg-defs");
  document.body.append(defs);
  return defs;
}

/**
 * The filter for one copy of width w; the element it applies to is 2w wide, with the map in
 * the right half. The sharp copy is saturated first, as CSS saturate(180%).
 */
function buildFilter(w: number, saturate: boolean): SVGFilterElement {
  // The region is the element's own box. WebKit misplaces a userSpaceOnUse region on HTML
  // elements (it drew a fraction of it); offsets and scales stay in px, which it gets right.
  const filter = el("filter", {
    id: `lg-cg-${++seq}`,
    "color-interpolation-filters": "sRGB",
    filterUnits: "objectBoundingBox",
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  filter.append(el("feOffset", { in: "SourceGraphic", dx: -w, dy: 0, result: "map" }));
  let src = "SourceGraphic";
  if (saturate) {
    filter.append(el("feColorMatrix", { in: src, type: "saturate", values: SATURATE, result: "sat" }));
    src = "sat";
  }
  // The frost is blurred: its dispersion cannot be seen, so one pass at the middle (green) shift
  if (!saturate) {
    const scale = STRENGTH * 2 * (1 + CHROMA * 0.5);
    filter.append(el("feDisplacementMap", { in: src, in2: "map", scale, xChannelSelector: "R", yChannelSelector: "G" }));
    ensureDefs().append(filter);
    return filter;
  }
  // The rim shader samples at (edge normal × bend × STRENGTH) × (1, 1.15, 1.3) for R, G, B
  const keep = [
    "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
  ];
  for (let i = 0; i < 3; i++) {
    const scale = STRENGTH * 2 * (1 + CHROMA * i * 0.5);
    filter.append(el("feDisplacementMap", { in: src, in2: "map", scale, xChannelSelector: "R", yChannelSelector: "G", result: `d${i}` }));
    filter.append(el("feColorMatrix", { in: `d${i}`, type: "matrix", values: keep[i], result: `c${i}` }));
  }
  filter.append(el("feComposite", { in: "c0", in2: "c1", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result: "rg" }));
  filter.append(el("feComposite", { in: "rg", in2: "c2", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0 }));
  ensureDefs().append(filter);
  return filter;
}

/** As the rim shader's bend(): how far light bends t into the band (0 = edge), 1 at the edge. */
function bend(t: number) {
  t = Math.min(Math.max(t, 0), 0.9999);
  const a = (1 - t) ** CURVATURE;
  const slope = (1 - t) ** (CURVATURE - 1) * Math.max(1 - a, 1e-6) ** (1 / CURVATURE - 1);
  const theta = Math.atan(slope);
  const b = Math.tan(theta - Math.asin(Math.sin(theta) / IOR));
  const top = Math.tan(Math.PI / 2 - Math.asin(1 / IOR));
  return Math.min(Math.max(b / top, 0), 1);
}
const BEND = Float32Array.from({ length: 513 }, (_, i) => bend(i / 512));

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const packRGBA = LITTLE_ENDIAN
  ? (r: number, g: number, b: number, a: number) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
  : (r: number, g: number, b: number, a: number) => ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
const NEUTRAL_MAP_U32 = packRGBA(128, 128, 128, 255);
const LIGHT_X = Math.cos((LIGHT_ANGLE * Math.PI) / 180);
const LIGHT_Y = Math.sin((LIGHT_ANGLE * Math.PI) / 180);

function encodePngBlobUrl(data: ImageData): Promise<string> {
  if (typeof OffscreenCanvas === "function") {
    const oc = new OffscreenCanvas(data.width, data.height);
    oc.getContext("2d")!.putImageData(data, 0, 0);
    return oc.convertToBlob({ type: "image/png" }).then((b) => (b ? URL.createObjectURL(b) : ""));
  }
  const canvas = document.createElement("canvas");
  canvas.width = data.width;
  canvas.height = data.height;
  canvas.getContext("2d")!.putImageData(data, 0, 0);
  return new Promise<string>((resolve) => canvas.toBlob((b) => resolve(b ? URL.createObjectURL(b) : ""), "image/png"));
}

interface Statics {
  map: string;
  mask: string;
  spec: string;
}

/**
 * Displacement map (R, G: 128 = still), band mask (alpha = share of the sharp copy) and
 * specular highlight for a w × h card. Uses Uint32Array fills for straight edges when opposite
 * bands do not overlap (exact same math as per-pixel SDF, bit-identical output across all sizes)
 * and encodes the 3 PNGs in parallel with clean partial-failure recovery.
 */
async function paintStatics(w: number, h: number, radius: number, dpr: number): Promise<Statics | null> {
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  const map = new ImageData(W, H);
  const mask = new ImageData(W, H);
  const spec = new ImageData(W, H);
  const map32 = new Uint32Array(map.data.buffer);
  const mask32 = new Uint32Array(mask.data.buffer);
  const spec32 = new Uint32Array(spec.data.buffer);
  map32.fill(NEUTRAL_MAP_U32);

  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const innerW = halfW - radius;
  const innerH = halfH - radius;
  const invDpr = 1 / dpr;
  const band = Math.min(Math.ceil((BAND + 1) * dpr), Math.ceil(Math.max(W, H) * 0.5));
  const cornerMargin = Math.ceil((Math.max(radius, BAND) + 1) * dpr);
  const invBand = 1 / BAND;
  const invSpecW = 1 / SPECULAR_WIDTH;
  const invSpecGlow = 1 / (SPECULAR_WIDTH * 5);

  const computePixel = (depth: number, nx: number, ny: number): [number, number, number] => {
    const d = depth > 0 ? depth : 0;
    const k = BEND[Math.round(d * invBand * 512)];
    const r = Math.round(128 - nx * k * 127);
    const g = Math.round(128 - ny * k * 127);
    const t = d * invBand;
    const ss = t >= 1 ? 1 : t * t * (3 - 2 * t);
    const ma = Math.round(EDGE * (1 - ss) * 255);
    const crisp = d < SPECULAR_WIDTH ? 1 - d * invSpecW : 0;
    const glow = d < SPECULAR_WIDTH * 5 ? 1 - d * invSpecGlow : 0;
    const rim = SPECULAR * (crisp * crisp + 0.3 * glow * glow);
    const facing = nx * LIGHT_X + ny * LIGHT_Y;
    const shade = 0.12 + 0.88 * (facing > 0 ? facing : -0.4 * facing);
    const sa = Math.round((rim * shade < 1 ? rim * shade : 1) * 255);
    return [packRGBA(r, g, 128, 255), packRGBA(0, 0, 0, ma), packRGBA(255, 255, 255, sa)];
  };

  const paintPoint = (py: number, px: number) => {
    const x = (px + 0.5) * invDpr - halfW;
    const y = (py + 0.5) * invDpr - halfH;
    const qx = (x < 0 ? -x : x) - innerW;
    const qy = (y < 0 ? -y : y) - innerH;
    const ox = qx > 0 ? qx : 0;
    const oy = qy > 0 ? qy : 0;
    const outside = ox > 0 || oy > 0 ? Math.sqrt(ox * ox + oy * oy) : 0;
    const m = qx > qy ? qx : qy;
    const depth = -(outside + (m < 0 ? m : 0) - radius);
    if (depth >= BAND) return;
    let nx = 0;
    let ny = 0;
    if (outside > 0) {
      nx = ox / outside;
      ny = oy / outside;
    } else if (qx > qy) nx = 1;
    else ny = 1;
    if (x < 0) nx = -nx;
    if (y < 0) ny = -ny;
    const idx = py * W + px;
    const d = depth > 0 ? depth : 0;
    const k = BEND[Math.round(d * invBand * 512)];
    map32[idx] = packRGBA(Math.round(128 - nx * k * 127), Math.round(128 - ny * k * 127), 128, 255);
    const t = d * invBand;
    const ss = t >= 1 ? 1 : t * t * (3 - 2 * t);
    mask32[idx] = packRGBA(0, 0, 0, Math.round(EDGE * (1 - ss) * 255));
    const crisp = d < SPECULAR_WIDTH ? 1 - d * invSpecW : 0;
    const glow = d < SPECULAR_WIDTH * 5 ? 1 - d * invSpecGlow : 0;
    const rim = SPECULAR * (crisp * crisp + 0.3 * glow * glow);
    const facing = nx * LIGHT_X + ny * LIGHT_Y;
    const shade = 0.12 + 0.88 * (facing > 0 ? facing : -0.4 * facing);
    spec32[idx] = packRGBA(255, 255, 255, Math.round((rim * shade < 1 ? rim * shade : 1) * 255));
  };

  // Only take the straight-edge fast path when opposite edges & corners do not overlap
  const canFastX = W > cornerMargin * 2 && W > band * 2;
  const canFastY = H > cornerMargin * 2 && H > band * 2;

  if (!canFastX && !canFastY) {
    // Small/narrow card where bands overlap: exact per-pixel SDF loop
    for (let py = 0; py < H; py++) {
      const edgeRow = py < band || py >= H - band;
      for (let px = 0; px < W; px++) {
        if (!edgeRow && px === band && W - band > band) px = W - band;
        paintPoint(py, px);
      }
    }
  } else {
    const topEnd = Math.min(band, H);
    const botStart = Math.max(topEnd, H - band);
    const midXStart = cornerMargin;
    const midXEnd = W - cornerMargin;

    // Top & bottom band rows
    for (let py = 0; py < H; py++) {
      if (py === topEnd && botStart > topEnd) py = botStart;
      if (py >= H) break;
      const rowOff = py * W;
      if (canFastX && canFastY) {
        const y = (py + 0.5) * invDpr - halfH;
        const ay = y < 0 ? -y : y;
        const depth = halfH - ay;
        if (depth < BAND) {
          const ny = y < 0 ? -1 : 1;
          const [mv, mkv, sv] = computePixel(depth, 0, ny);
          map32.fill(mv, rowOff + midXStart, rowOff + midXEnd);
          mask32.fill(mkv, rowOff + midXStart, rowOff + midXEnd);
          spec32.fill(sv, rowOff + midXStart, rowOff + midXEnd);
        }
        for (let px = 0; px < midXStart; px++) paintPoint(py, px);
        for (let px = midXEnd; px < W; px++) paintPoint(py, px);
      } else {
        for (let px = 0; px < W; px++) paintPoint(py, px);
      }
    }

    // Middle rows between topEnd and botStart
    if (botStart > topEnd) {
      const leftBand = Math.min(band, W);
      const rightStart = Math.max(leftBand, W - band);
      const rightLen = W - rightStart;

      if (canFastX && canFastY && rightStart >= leftBand) {
        const straightStart = Math.max(topEnd, cornerMargin);
        const straightEnd = Math.min(botStart, H - cornerMargin);
        if (straightEnd > straightStart && leftBand > 0) {
          const lMap = new Uint32Array(leftBand).fill(NEUTRAL_MAP_U32);
          const lMask = new Uint32Array(leftBand);
          const lSpec = new Uint32Array(leftBand);
          for (let px = 0; px < leftBand; px++) {
            const depth = (px + 0.5) * invDpr;
            if (depth >= BAND) continue;
            const [mv, mkv, sv] = computePixel(depth, -1, 0);
            lMap[px] = mv;
            lMask[px] = mkv;
            lSpec[px] = sv;
          }
          const rMap = new Uint32Array(rightLen).fill(NEUTRAL_MAP_U32);
          const rMask = new Uint32Array(rightLen);
          const rSpec = new Uint32Array(rightLen);
          for (let j = 0; j < rightLen; j++) {
            const px = rightStart + j;
            const depth = w - (px + 0.5) * invDpr;
            if (depth >= BAND) continue;
            const [mv, mkv, sv] = computePixel(depth, 1, 0);
            rMap[j] = mv;
            rMask[j] = mkv;
            rSpec[j] = sv;
          }
          for (let py = straightStart; py < straightEnd; py++) {
            const rowOff = py * W;
            map32.set(lMap, rowOff);
            mask32.set(lMask, rowOff);
            spec32.set(lSpec, rowOff);
            if (rightLen > 0) {
              map32.set(rMap, rowOff + rightStart);
              mask32.set(rMask, rowOff + rightStart);
              spec32.set(rSpec, rowOff + rightStart);
            }
          }
        }
        for (let py = topEnd; py < straightStart; py++) {
          for (let px = 0; px < leftBand; px++) paintPoint(py, px);
          for (let px = rightStart; px < W; px++) paintPoint(py, px);
        }
        for (let py = Math.max(topEnd, straightEnd); py < botStart; py++) {
          for (let px = 0; px < leftBand; px++) paintPoint(py, px);
          for (let px = rightStart; px < W; px++) paintPoint(py, px);
        }
      } else {
        for (let py = topEnd; py < botStart; py++) {
          for (let px = 0; px < leftBand; px++) paintPoint(py, px);
          for (let px = rightStart; px < W; px++) paintPoint(py, px);
        }
      }
    }
  }

  const settled = await Promise.allSettled([
    encodePngBlobUrl(map),
    encodePngBlobUrl(mask),
    encodePngBlobUrl(spec),
  ]);
  const urls = settled.map((r) => (r.status === "fulfilled" ? r.value : ""));
  if (urls.some((u) => !u)) {
    for (const u of urls) if (u) URL.revokeObjectURL(u);
    return null;
  }
  return { map: urls[0], mask: urls[1], spec: urls[2] };
}

interface Layer {
  wrap: HTMLElement;
  track: HTMLElement;
  img: HTMLImageElement;
  map: HTMLImageElement;
  filter?: SVGFilterElement;
}

interface Pane {
  card: HTMLElement;
  box: HTMLElement;
  frost: Layer;
  sharp: Layer;
  scrim: HTMLElement;
  spec: HTMLElement;
  key: string;
  staticsKey?: string;
  anims: Animation[];
  animScroll: number;
  fixed: boolean;
  alive: boolean;
  overBudget: boolean;
  pixels: number;
}

function makeLayer(kind: "frost" | "sharp"): Layer {
  const wrap = document.createElement("div");
  wrap.className = `lg-cg__layer lg-cg__${kind}`;
  const view = document.createElement("div");
  view.className = "lg-cg__view";
  const track = document.createElement("div");
  track.className = "lg-cg__track";
  const img = document.createElement("img");
  img.className = "lg-frost__img";
  img.alt = "";
  img.decoding = "async";
  const fade = document.createElement("div");
  fade.className = "lg-frost__fade";
  fade.append(img);
  track.append(fade);
  view.append(track);
  const map = document.createElement("img");
  map.className = "lg-cg__map";
  map.alt = "";
  wrap.append(view, map);
  return { wrap, track, img, map };
}

export interface GlassComposite {
  apply(): void;
  add(card: HTMLElement): void;
  remove(card: HTMLElement): void;
  invalidate(): void;
  destroy(): void;
}

export function initComposite(
  bg: Background,
  targets: Set<HTMLElement>,
  wanted: { readonly matches: boolean },
  failure: (card: HTMLElement, reason: "image-security" | "webgl-unavailable") => void,
): GlassComposite {
  const { img: bgImg, root: bgRoot, scrim: bgScrim } = bg;
  const panes = new Map<HTMLElement, Pane>();
  const frostUrls = new Map<number, string>();
  interface CachedStatics {
    promise: Promise<Statics | null>;
    value?: Statics;
    refs: number;
    cancelled?: boolean;
    revokeTimer?: number;
  }
  // Share computed displacement/mask/specular blobs across same-sized cards (ref-counted)
  const staticsCache = new Map<string, CachedStatics>();
  let frostFor = "";
  let frostGen = 0;
  let taintedFor = "";
  let destroyed = false;
  let totalPixels = 0;
  // Serialize cold paintStatics calls so at most one card allocates transient ImageData buffers at a time
  let paintChain: Promise<void> = Promise.resolve();
  const dpr = () => Math.min(window.devicePixelRatio || 1, MAX_DPR);

  const revokeStatics = (statics: Statics) => {
    for (const url of Object.values(statics)) if (url) URL.revokeObjectURL(url);
  };

  const acquireStatics = (key: string, w: number, h: number, radius: number, ratio: number): Promise<Statics | null> => {
    let entry = staticsCache.get(key);
    if (entry && !entry.cancelled) {
      if (entry.revokeTimer !== undefined) {
        clearTimeout(entry.revokeTimer);
        entry.revokeTimer = undefined;
      }
      entry.refs++;
      return entry.promise;
    }
    const local: CachedStatics = {
      promise: Promise.resolve(null),
      refs: 1,
    };
    local.promise = new Promise<Statics | null>((resolve) => {
      paintChain = paintChain
        .then(async () => {
          // Skip work entirely if destroyed or already unreferenced before its turn
          if (destroyed || local.cancelled || local.refs <= 0) {
            resolve(null);
            return;
          }
          const s = await paintStatics(w, h, radius, ratio);
          if (!s || destroyed || local.cancelled || local.refs <= 0) {
            if (s) revokeStatics(s);
            if (staticsCache.get(key) === local) staticsCache.delete(key);
            resolve(null);
            return;
          }
          local.value = s;
          resolve(s);
        })
        .catch(() => {
          if (staticsCache.get(key) === local) staticsCache.delete(key);
          resolve(null);
        });
    });
    staticsCache.set(key, local);
    return local.promise;
  };

  const releaseStatics = (key: string | undefined, immediate = false) => {
    if (!key) return;
    const entry = staticsCache.get(key);
    if (!entry) return;
    entry.refs--;
    if (entry.refs > 0) return;
    const cleanup = () => {
      entry.cancelled = true;
      if (staticsCache.get(key) === entry) staticsCache.delete(key);
      if (entry.value) {
        revokeStatics(entry.value);
        entry.value = undefined;
      }
    };
    if (immediate || destroyed) {
      if (entry.revokeTimer !== undefined) clearTimeout(entry.revokeTimer);
      cleanup();
    } else {
      entry.revokeTimer = window.setTimeout(cleanup, 1000);
    }
  };

  const clearPaneVisuals = (pane: Pane) => {
    for (const anim of pane.anims) anim.cancel();
    pane.anims = [];
    pane.animScroll = -1;
    for (const layer of [pane.frost, pane.sharp]) {
      layer.filter?.remove();
      layer.filter = undefined;
      layer.wrap.style.filter = "";
    }
    if (pane.staticsKey) {
      releaseStatics(pane.staticsKey);
      pane.staticsKey = undefined;
    }
    delete pane.card.dataset.refractReady;
    totalPixels = Math.max(0, totalPixels - pane.pixels);
    pane.pixels = 0;
  };

  const create = (card: HTMLElement): Pane => {
    const box = document.createElement("div");
    box.className = "lg-refract lg-refract--composite";
    box.setAttribute("aria-hidden", "true");
    const frost = makeLayer("frost");
    const sharp = makeLayer("sharp");
    const scrim = document.createElement("div");
    scrim.className = "lg-cg__scrim";
    const spec = document.createElement("div");
    spec.className = "lg-cg__spec";
    box.append(frost.wrap, sharp.wrap, scrim, spec);
    if (shown) box.style.setProperty("--lg-shift", `${shown}px`);
    card.prepend(box);
    return { card, box, frost, sharp, scrim, spec, key: "", anims: [], animScroll: -1, fixed: false, alive: true, overBudget: false, pixels: 0 };
  };

  /**
   * Each card's padding box, unrounded and untransformed (from ResizeObserver). offsetWidth is
   * rounded: a filter region a fraction of a pixel short leaves a line along the edge.
   */
  const sizes = new WeakMap<HTMLElement, { w: number; h: number }>();
  const sizeOf = (card: HTMLElement) => {
    const known = sizes.get(card);
    if (known) return known;
    return { w: card.clientWidth, h: card.clientHeight };
  };

  /** Line the copies' drift up with the background's (only possible once they are displayed). */
  const syncPane = (pane: Pane) => {
    for (const layer of [pane.frost, pane.sharp]) syncDrift(bgImg, layer.img);
  };

  /** Size-dependent work: filters, map, mask, highlight. */
  const shape = (pane: Pane) => {
    if (destroyed || !pane.alive) return;
    const { w, h } = sizeOf(pane.card);
    const radius = parseFloat(getComputedStyle(pane.card).borderTopLeftRadius) || 0;
    const ratio = dpr();
    const W = Math.round(w * ratio);
    const H = Math.round(h * ratio);
    const area = W * H;
    const projectedTotal = totalPixels - pane.pixels + area;
    if (!w || !h || W > MAX_CARD_DIM || H > MAX_CARD_DIM || area > MAX_CARD_PIXELS || projectedTotal > MAX_TOTAL_PIXELS) {
      pane.overBudget = true;
      pane.key = "";
      clearPaneVisuals(pane);
      return;
    }
    pane.overBudget = false;
    const key = `${w}x${h}r${radius}@${ratio}`;
    if (key === pane.key) return;
    pane.key = key;
    totalPixels = projectedTotal;
    pane.pixels = area;
    acquireStatics(key, w, h, radius, ratio).then((statics) => {
      if (!statics) {
        if (!destroyed && pane.alive && pane.key === key) {
          pane.key = "";
          clearPaneVisuals(pane);
        }
        return;
      }
      if (destroyed || !pane.alive || pane.overBudget || pane.key !== key) {
        releaseStatics(key, true);
        return;
      }
      const oldKey = pane.staticsKey;
      pane.staticsKey = key;
      for (const layer of [pane.frost, pane.sharp]) {
        layer.filter?.remove();
        layer.filter = buildFilter(w, layer === pane.sharp);
        layer.map.src = statics.map;
        layer.wrap.style.filter = `url(#${layer.filter.id})`;
      }
      pane.sharp.wrap.style.setProperty("-webkit-mask-image", `url(${statics.mask})`);
      pane.sharp.wrap.style.maskImage = `url(${statics.mask})`;
      pane.spec.style.backgroundImage = `url(${statics.spec})`;
      // overflow: hidden with a radius does not clip filtered children in WebKit
      pane.box.style.clipPath = `inset(0 round ${radius}px)`;
      if (!taintedFor || taintedFor !== frostFor) pane.card.dataset.refractReady = "";
      // The layer was display: none until now, so its drift only starts now: line it up
      requestAnimationFrame(() => {
        if (!destroyed && pane.alive) syncPane(pane);
      });
      if (oldKey) releaseStatics(oldKey);
    });
  };

  /** Where the copies sit: the background's box relative to the card, minus the scroll. */
  let timeline: Timeline | null = null;
  let maxScroll = -1;
  const applyPlace = (pane: Pane, box: DOMRect, rect: DOMRect, fixed: boolean, scrollY: number, shift: number) => {
    const fixedChanged = pane.fixed !== fixed;
    pane.fixed = fixed;
    const x = box.left - rect.left - pane.card.clientLeft;
    // Fixed cards do not scroll; the rest are placed as at scroll 0, and the timeline adds the scroll
    const y = fixed
      ? box.top - rect.top - pane.card.clientTop
      : box.top - (rect.top + scrollY - shift) - pane.card.clientTop;
    const needAnim = fixedChanged || pane.animScroll !== maxScroll || (!fixed && !pane.anims.length && !!timeline);
    if (needAnim) {
      for (const anim of pane.anims) anim.cancel();
      pane.anims = [];
      pane.animScroll = maxScroll;
    }
    for (const { track } of [pane.frost, pane.sharp]) {
      track.style.width = `${box.width}px`;
      track.style.height = `${box.height}px`;
      track.style.translate = fixed ? `${x}px ${y}px` : `${x}px calc(${y}px - var(--lg-shift, 0px))`;
      if (needAnim && !fixed && timeline) {
        pane.anims.push(
          track.animate([{ transform: "translateY(0px)" }, { transform: `translateY(${maxScroll}px)` }], {
            timeline,
            fill: "both",
            easing: "linear",
          } as KeyframeAnimationOptions),
        );
      }
    }
  };

  const place = (pane: Pane) => {
    const box = bgRoot.getBoundingClientRect();
    const rect = pane.card.getBoundingClientRect();
    const fixed = isFixed(pane.card);
    applyPlace(pane, box, rect, fixed, window.scrollY, currentShift());
  };

  const placeAll = () => {
    // Phase 1: batch all layout reads before any DOM writes (prevents N forced reflows)
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (max !== maxScroll || !timeline) {
      maxScroll = max;
      timeline = ScrollTimelineCtor ? new ScrollTimelineCtor({ source: document.documentElement, axis: "block" }) : null;
    }
    const box = bgRoot.getBoundingClientRect();
    const scrollY = window.scrollY;
    const shift = currentShift();
    const snaps: [Pane, DOMRect, boolean][] = [];
    for (const pane of panes.values()) {
      snaps.push([pane, pane.card.getBoundingClientRect(), isFixed(pane.card)]);
    }
    // Phase 2: apply all style & animation writes
    for (const [pane, rect, fixed] of snaps) {
      applyPlace(pane, box, rect, fixed, scrollY, shift);
    }
  };

  /** The copies' images: the background itself and its frost per blur radius. */
  const images = () => {
    if (destroyed) return;
    const src = bgImg.currentSrc || bgImg.src;
    if (!src || !bgImg.complete || !bgImg.naturalWidth) return;
    const key = `${src}@${bgImg.offsetWidth}x${bgImg.offsetHeight}`;
    if (key !== frostFor) {
      frostFor = key;
      frostGen++;
      taintedFor = "";
      for (const url of frostUrls.values()) if (url) URL.revokeObjectURL(url);
      frostUrls.clear();
    }
    if (taintedFor === key) {
      for (const pane of panes.values()) delete pane.card.dataset.refractReady;
      return;
    }
    const gen = frostGen;
    const loaded = bgImg.classList.contains("is-loaded");
    for (const pane of panes.values()) {
      if (pane.overBudget) continue;
      const rawBlur = Math.round(parseFloat(getComputedStyle(pane.card).getPropertyValue("--lg-blur")) || 0);
      const blur = Math.min(Math.max(rawBlur, 0), MAX_BLUR_PX);
      let url = frostUrls.get(blur);
      if (url === undefined) {
        if (frostUrls.size >= MAX_BLUR_VARIANTS) {
          delete pane.card.dataset.refractReady;
          continue;
        }
        const res = bakeFrostChecked(bgImg, blur);
        if (!res.ok) {
          if (res.reason === "tainted") {
            taintedFor = key;
            for (const p of panes.values()) {
              delete p.card.dataset.refractReady;
              failure(p.card, "image-security");
            }
          } else failure(pane.card, "webgl-unavailable");
          return;
        }
        frostUrls.set(blur, "");
        res.canvas.toBlob(
          (blob) => {
            if (!blob || destroyed || frostGen !== gen) return;
            frostUrls.set(blur, URL.createObjectURL(blob));
            images();
          },
          "image/jpeg",
          0.92,
        );
        continue;
      }
      if (!url) continue;
      const pairs: [Layer, string, boolean][] = [
        [pane.frost, url, false],
        [pane.sharp, src, true],
      ];
      for (const [layer, href, isSharp] of pairs) {
        layer.img.parentElement!.classList.toggle("is-loaded", loaded);
        if (isSharp) applyImagePolicy(layer.img, bgImg, href);
        else layer.img.removeAttribute("crossorigin");
        if (layer.img.getAttribute("src") === href) continue;
        layer.img.onload = () => syncDrift(bgImg, layer.img);
        layer.img.src = href;
      }
    }
  };

  /** The scrim follows the background's (its colour is a token; its opacity may change). */
  const scrims = () => {
    const opacity = getComputedStyle(bgScrim).opacity;
    for (const pane of panes.values()) pane.scrim.style.opacity = opacity;
  };

  const refresh = (pane: Pane) => {
    shape(pane);
    place(pane);
  };

  // Layout changes move cards: re-place everything (cheap: no drawing). A card's own size also
  // changes its shape.
  let pending = 0;
  const schedule = () => {
    if (destroyed || pending || !wanted.matches) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      if (destroyed) return;
      for (const pane of panes.values()) shape(pane);
      placeAll();
    });
  };
  const resize = new ResizeObserver((records) => {
    for (const r of records) {
      const card = r.target as HTMLElement;
      const box = r.borderBoxSize?.[0];
      if (!box || !panes.has(card)) continue;
      const style = getComputedStyle(card);
      const bx = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
      const by = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
      sizes.set(card, { w: box.inlineSize - bx, h: box.blockSize - by });
    }
    schedule();
  });
  resize.observe(document.documentElement);
  window.addEventListener("resize", schedule, { passive: true });
  document.fonts?.ready.then(schedule);
  // Entrance animations and transitions move cards with transforms; re-place once they end
  const onAnimTransitionEnd = (e: Event) => {
    const t = e.target;
    if (t === bgScrim) scrims();
    else if (t instanceof Element && !t.closest(".lg-refract")) schedule();
  };
  const animTypes = ["animationend", "transitionend"] as const;
  for (const type of animTypes) {
    document.addEventListener(type, onAnimTransitionEnd, { capture: true, passive: true });
  }
  // The overscroll bounce moves the page with top: offset the copies the other way. Written on
  // each card's own layer, never on <html>: an inherited property there restyles the whole page.
  let shown = 0;
  const onShift = () => {
    const px = currentShift();
    if (px === shown) return;
    shown = px;
    for (const pane of panes.values()) {
      if (px) pane.box.style.setProperty("--lg-shift", `${px}px`);
      else pane.box.style.removeProperty("--lg-shift");
    }
  };
  const onBackground = () => {
    taintedFor = "";
    requestAnimationFrame(() => {
      if (destroyed) return;
      images();
      panes.forEach(syncPane);
    });
  };
  const onImgLoad = () => {
    taintedFor = "";
    requestAnimationFrame(images);
  };

  window.addEventListener(EVT.shift, onShift);
  document.addEventListener(EVT.background, onBackground);
  bgImg.addEventListener("load", onImgLoad);
  const imgObserver = new MutationObserver(() => {
    scrims();
    images();
  });
  imgObserver.observe(bgImg, { attributes: true, attributeFilter: ["class", "src"] });
  const rootObserver = new MutationObserver(scrims);
  rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
  bgScrim.addEventListener("transitionrun", scrims);

  const attach = (card: HTMLElement) => {
    if (panes.has(card) || panes.size >= MAX_CARDS) return;
    const pane = create(card);
    panes.set(card, pane);
    resize.observe(card);
  };
  const detach = (card: HTMLElement) => {
    const pane = panes.get(card);
    if (!pane) return;
    pane.alive = false;
    pane.key = "";
    clearPaneVisuals(pane);
    pane.frost.img.onload = pane.sharp.img.onload = null;
    pane.box.remove();
    if (defs && !defs.childElementCount) defs.remove();
    resize.unobserve(card);
    panes.delete(card);
    if (!panes.size) releaseIdleBaker();
  };

  return {
    apply() {
      if (destroyed) return;
      if (wanted.matches) {
        for (const card of targets) attach(card);
        for (const pane of panes.values()) shape(pane);
        placeAll();
        images();
        scrims();
      } else {
        for (const card of [...panes.keys()]) detach(card);
      }
    },
    add(card) {
      if (destroyed) return;
      targets.add(card);
      if (!wanted.matches) return;
      attach(card);
      const pane = panes.get(card);
      if (!pane) return;
      refresh(pane);
      images();
      scrims();
    },
    remove(card) {
      targets.delete(card);
      detach(card);
    },
    invalidate() {
      if (destroyed) return;
      for (const pane of panes.values()) pane.key = "";
      schedule();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(pending);
      pending = 0;
      resize.disconnect();
      imgObserver.disconnect();
      rootObserver.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener(EVT.shift, onShift);
      for (const type of animTypes) document.removeEventListener(type, onAnimTransitionEnd, { capture: true });
      document.removeEventListener(EVT.background, onBackground);
      bgImg.removeEventListener("load", onImgLoad);
      bgScrim.removeEventListener("transitionrun", scrims);
      for (const card of [...panes.keys()]) detach(card);
      for (const entry of staticsCache.values()) {
        entry.cancelled = true;
        if (entry.revokeTimer !== undefined) clearTimeout(entry.revokeTimer);
        if (entry.value) {
          revokeStatics(entry.value);
          entry.value = undefined;
        }
      }
      staticsCache.clear();
      for (const url of frostUrls.values()) if (url) URL.revokeObjectURL(url);
      frostUrls.clear();
      targets.clear();
    },
  };
}
