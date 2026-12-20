// Compositor glass: refraction that the browser's compositor keeps in place while the page
// scrolls. A viewport crop bounds long cards. gl.ts covers the cards this path cannot take.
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
// The sharp copy is masked to the band (clearer towards the edge) inside its own filter: the
// band's alpha rides in the map's blue channel. A CSS mask on the filtered element would make
// Chromium keep one more full-size surface per card, enough to overrun the tile memory of a
// Retina Mac (cards blink empty). The specular highlight is a static image added on top
// (plus-lighter). Map and highlight are drawn once per card size. Same optics as the WebGL rim shader (see optics.ts), so both paths look alike.

import { bakeFrostChecked, type Background } from "./gl";
import { applyImagePolicy } from "./background";
import { EVT, syncDrift } from "./env";
import type { Reason } from "./surfaces";
import { currentShift } from "./overscroll";
import { BAND, CHROMA, CURVATURE, EDGE, IOR, LIGHT_ANGLE, SATURATE, SPECULAR, SPECULAR_WIDTH, STRENGTH } from "./optics";

const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_DPR = 2;
/** Limits on each displacement texture before handing the pane to WebGL. */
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

// Keep a full band beyond both viewport edges. The moving crop never exposes a false
// top or bottom rim, and a growing timeline reuses the same displacement textures.
export function compositeWindow(rect: DOMRectReadOnly, radius: number) {
  const margin = Math.ceil(Math.max(radius, BAND, STRENGTH * (1 + CHROMA))) + 1;
  const w = Math.min(rect.width, innerWidth + 2 * margin);
  const h = Math.min(rect.height, innerHeight + 2 * margin);
  const x = Math.max(0, Math.min(rect.width - w, -margin - rect.left));
  const y = Math.max(0, Math.min(rect.height - h, -margin - rect.top));
  return { w, h, x, y, margin };
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

let seq = 0;

/**
 * The filter for one copy of width w; the element it applies to is 2w wide, with the map in
 * the right half. The sharp copy is saturated first, as CSS saturate(180%).
 */
function buildFilter(w: number, saturate: boolean, strength: number): SVGFilterElement {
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
    const scale = strength * 2 * (1 + CHROMA * 0.5);
    filter.append(el("feDisplacementMap", { in: src, in2: "map", scale, xChannelSelector: "R", yChannelSelector: "G" }));
    return filter;
  }
  // The rim shader samples at (edge normal × bend × STRENGTH) × (1, 1.15, 1.3) for R, G, B
  const keep = [
    "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
  ];
  for (let i = 0; i < 3; i++) {
    const scale = strength * 2 * (1 + CHROMA * i * 0.5);
    filter.append(el("feDisplacementMap", { in: src, in2: "map", scale, xChannelSelector: "R", yChannelSelector: "G", result: `d${i}` }));
    filter.append(el("feColorMatrix", { in: `d${i}`, type: "matrix", values: keep[i], result: `c${i}` }));
  }
  filter.append(el("feComposite", { in: "c0", in2: "c1", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result: "rg" }));
  filter.append(el("feComposite", { in: "rg", in2: "c2", operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result: "rgb" }));
  // Keep only the band: its share of the sharp copy is the map's blue channel. The map's right
  // half is empty after the offset, so the copy of the map itself is cut away too.
  filter.append(el("feColorMatrix", { in: "map", type: "matrix", values: "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0", result: "band" }));
  filter.append(el("feComposite", { in: "rgb", in2: "band", operator: "in" }));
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
const NEUTRAL_MAP_U32 = packRGBA(128, 128, 0, 255);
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
  spec: string;
}

/**
 * Displacement map (R, G: 128 = still; B = the sharp copy's share, the band mask) and
 * specular highlight for a w × h card. Uses Uint32Array fills for straight edges when opposite
 * bands do not overlap (exact same math as per-pixel SDF, bit-identical output across all sizes)
 * and encodes the 2 PNGs in parallel with clean partial-failure recovery.
 */
async function paintStatics(w: number, h: number, radius: number, dpr: number, bandWidth: number): Promise<Statics | null> {
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  const map = new ImageData(W, H);
  const spec = new ImageData(W, H);
  const map32 = new Uint32Array(map.data.buffer);
  const spec32 = new Uint32Array(spec.data.buffer);
  map32.fill(NEUTRAL_MAP_U32);

  const halfW = w * 0.5;
  const halfH = h * 0.5;
  const innerW = halfW - radius;
  const innerH = halfH - radius;
  const invDpr = 1 / dpr;
  const band = Math.min(Math.ceil((bandWidth + 1) * dpr), Math.ceil(Math.max(W, H) * 0.5));
  const cornerMargin = Math.ceil((Math.max(radius, bandWidth) + 1) * dpr);
  const invBand = 1 / bandWidth;
  const invSpecW = 1 / SPECULAR_WIDTH;
  const invSpecGlow = 1 / (SPECULAR_WIDTH * 5);

  const computePixel = (depth: number, nx: number, ny: number): [number, number] => {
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
    return [packRGBA(r, g, ma, 255), packRGBA(255, 255, 255, sa)];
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
    if (depth >= bandWidth) return;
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
    const t = d * invBand;
    const ss = t >= 1 ? 1 : t * t * (3 - 2 * t);
    map32[idx] = packRGBA(Math.round(128 - nx * k * 127), Math.round(128 - ny * k * 127), Math.round(EDGE * (1 - ss) * 255), 255);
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
        if (depth < bandWidth) {
          const ny = y < 0 ? -1 : 1;
          const [mv, sv] = computePixel(depth, 0, ny);
          map32.fill(mv, rowOff + midXStart, rowOff + midXEnd);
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
          const lSpec = new Uint32Array(leftBand);
          for (let px = 0; px < leftBand; px++) {
            const depth = (px + 0.5) * invDpr;
            if (depth >= bandWidth) continue;
            const [mv, sv] = computePixel(depth, -1, 0);
            lMap[px] = mv;
            lSpec[px] = sv;
          }
          const rMap = new Uint32Array(rightLen).fill(NEUTRAL_MAP_U32);
          const rSpec = new Uint32Array(rightLen);
          for (let j = 0; j < rightLen; j++) {
            const px = rightStart + j;
            const depth = w - (px + 0.5) * invDpr;
            if (depth >= bandWidth) continue;
            const [mv, sv] = computePixel(depth, 1, 0);
            rMap[j] = mv;
            rSpec[j] = sv;
          }
          for (let py = straightStart; py < straightEnd; py++) {
            const rowOff = py * W;
            map32.set(lMap, rowOff);
            spec32.set(lSpec, rowOff);
            if (rightLen > 0) {
              map32.set(rMap, rowOff + rightStart);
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
    encodePngBlobUrl(spec),
  ]);
  const urls = settled.map((r) => (r.status === "fulfilled" ? r.value : ""));
  if (urls.some((u) => !u)) {
    for (const u of urls) if (u) URL.revokeObjectURL(u);
    return null;
  }
  return { map: urls[0], spec: urls[1] };
}

interface Layer {
  wrap: HTMLElement;
  track: HTMLElement;
  /** Carries the drift; cropped to the strip the card can see (see cropDrift). */
  crop: HTMLElement;
  /** The sharp copy's image; the frost's is a canvas (see makeLayer). */
  img: HTMLImageElement | HTMLCanvasElement;
  map: HTMLImageElement;
  view: HTMLElement;
}

interface Pane {
  defs: SVGSVGElement;
  card: HTMLElement;
  box: HTMLElement;
  frost: Layer;
  sharp: Layer;
  scrim: HTMLElement;
  spec: HTMLElement;
  key: string;
  staticsKey?: string;
  anims: Animation[];
  radius: number;
  alive: boolean;
}

function overflowing(node: Element, style: CSSStyleDeclaration, vertical: boolean) {
  const overflow = vertical ? style.overflowY : style.overflowX;
  if (overflow === "visible" || overflow === "clip") return false;
  return vertical ? node.scrollHeight > node.clientHeight : node.scrollWidth > node.clientWidth;
}

// A sticky box travels with its scroll source, pauses at its inset, then travels
// again at the bottom of its containing block. Measure the constraints at layout.
function stickyRange(sticky: HTMLElement, source: Element, scroll: number): [number, number] {
  const style = getComputedStyle(sticky);
  const inset = parseFloat(style.top);
  const parent = sticky.parentElement;
  if (!parent || !Number.isFinite(inset)) return [0, 0];
  const root = source === document.documentElement;
  const start = inset + (root ? 0 : source.getBoundingClientRect().top + source.clientTop);
  const bounds = sticky.getBoundingClientRect();
  let normal = bounds.top;
  if (scroll && normal <= start + 1) {
    // offsetTop includes the sticky correction, even on a restored mid-page load.
    const value = sticky.style.top;
    const priority = sticky.style.getPropertyPriority("top");
    sticky.style.setProperty("top", "auto", "important");
    normal = sticky.getBoundingClientRect().top;
    sticky.style.setProperty("top", value, priority);
  }
  const bottom = parent === source ? start - inset + source.scrollHeight - scroll
    : parent.getBoundingClientRect().top + parent.clientTop + parent.clientHeight;
  const first = normal + scroll - start;
  const last = bottom + scroll - start - bounds.height - parseFloat(style.marginBottom) -
    parseFloat(getComputedStyle(parent).paddingBottom);
  return [first, Math.max(first, last)];
}

// The pane and both copies use the same scroll timeline. Between the two real
// edges of a long column, the viewport crop stays still and only content moves.
export function placeComposite(pane: Pane, layer: HTMLElement, rect: DOMRectReadOnly, box: DOMRectReadOnly,
  crop: ReturnType<typeof compositeWindow>, left: number, top: number) {
  const { card, frost, sharp } = pane;
  const local = layer.parentElement === card;
  const legacy = layer === pane.box;
  const { w, h, x, y, margin } = crop;
  const tracks = [frost.track, sharp.track];
  const own = getComputedStyle(card);
  const selfX = local && overflowing(card, own, false);
  const selfY = local && overflowing(card, own, true);
  const sources: { node: Element; vertical: boolean; sticky?: HTMLElement }[] = [];
  let fixed = false;
  let sticky: HTMLElement | undefined;
  let inverse = legacy || !local || selfX || selfY || w !== rect.width || h !== rect.height;
  for (let node: Element | null = card; node && node !== document.documentElement;) {
    const style = getComputedStyle(node);
    if (style.transform !== "none" || style.translate !== "none" || style.scale !== "none" ||
        style.rotate !== "none" || style.willChange.includes("transform")) inverse = true;
    if (node !== card && node !== document.body) {
      if (overflowing(node, style, false)) sources.push({ node, vertical: false });
      if (overflowing(node, style, true)) sources.push({ node, vertical: true, sticky });
      if (style.overflowY !== "visible" && style.overflowY !== "clip") sticky = undefined;
    }
    if (style.position === "fixed") {
      fixed = true;
      break;
    }
    if (style.position === "sticky" && node instanceof HTMLElement) sticky = node;
    const tree = node.getRootNode();
    node = node.assignedSlot ?? node.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
  }
  if (!fixed) {
    const node = document.documentElement;
    if (node.scrollHeight > node.clientHeight) sources.push({ node, vertical: true, sticky });
    if (node.scrollWidth > node.clientWidth) sources.push({ node, vertical: false });
  }
  // Reserve the scrollbar gutter before reading the timeline range. Even a
  // temporary horizontal scrollbar changes the vertical scroll distance.
  const clipX = local && own.overflowX !== "visible" && own.overflowX !== "clip";
  const clipY = local && own.overflowY !== "visible" && own.overflowY !== "clip";
  const dx = clipX ? Math.max(0, left + x) : left + x;
  const dy = clipY ? Math.max(0, top + y) : top + y;
  const width = clipX ? Math.min(w, card.clientWidth - dx) : w;
  const height = clipY ? Math.min(h, card.clientHeight - dy) : h;
  layer.style.left = `${dx}px`;
  layer.style.top = `${dy}px`;
  layer.style.width = `${width}px`;
  layer.style.height = `${height}px`;
  if (!legacy) {
    pane.box.style.left = `${left + x - dx}px`;
    pane.box.style.top = `${top + y - dy}px`;
  }
  const shift = legacy && !fixed;
  const bgX = box.left - rect.left - x;
  const bgY = box.top - rect.top - y;
  for (const track of tracks) {
    track.style.width = inverse ? `${box.width}px` : "auto";
    track.style.height = inverse ? `${box.height}px` : "auto";
    track.style.translate = !inverse ? "none" : shift
      ? `${bgX}px calc(${bgY + currentShift()}px - var(--lg-shift, 0px))` : `${bgX}px ${bgY}px`;
  }
  // A vertical scroll only moves the copy up and down, so each card sees one column of it.
  const horizontal = selfX || sources.some((s) => !s.vertical);
  for (const { crop } of [frost, sharp]) cropDrift(crop, inverse && !horizontal ? box.width : 0, -bgX, width);
  for (const anim of pane.anims) anim.cancel();
  pane.anims = [];
  if (!inverse) return false;

  const animated = new Set<HTMLElement>();
  function drive(node: Element, vertical: boolean, self: boolean, sticky?: HTMLElement) {
    const max = vertical ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
    if (max <= 0) return;
    const now = vertical ? node.scrollTop : node.scrollLeft;
    const [first, last] = sticky ? stickyRange(sticky, node, now) : [0, 0];
    const progress = (s: number) => s - Math.max(0, Math.min(last, s) - first);
    const extent = vertical ? rect.height - h : rect.width - w;
    const start = (vertical ? rect.top : rect.left) + progress(now) + margin;
    const unstick = (s: number) => s <= first ? s : s + last - first;
    const stops = [0, max];
    if (first < last) stops.push(first, last);
    if (extent) stops.push(unstick(start), unstick(start + extent));
    const offsets = [...new Set(stops)].filter(s => s >= 0 && s <= max).sort((a, b) => a - b);
    const timeline = new ScrollTimelineCtor!({ source: node, axis: vertical ? "y" : "x" });
    const move = (target: HTMLElement, distance: (s: number) => number) => {
      const values = offsets.map(distance);
      if (values.every(v => v === 0)) return;
      const frames = offsets.map((s, i) => ({
        offset: s / max, transform: `translate${vertical ? "Y" : "X"}(${values[i]}px)`,
      }));
      // Use additive transforms only when the target follows multiple scroll sources.
      const composite = animated.has(target) ? "add" : "replace";
      pane.anims.push(target.animate(frames, { timeline, fill: "both", composite } as KeyframeAnimationOptions));
      animated.add(target);
    };
    if (self) return move(layer, s => s);
    const delta = (s: number) => progress(s) - progress(now);
    const windowShift = (s: number) => Math.max(0, Math.min(extent, progress(s) - start)) - (vertical ? y : x);
    move(layer, s => windowShift(s) - (local ? 0 : delta(s)));
    for (const track of tracks) move(track, s => delta(s) - windowShift(s));
  }
  if (selfX) drive(card, false, true);
  if (selfY) drive(card, true, true);
  for (const { node, vertical, sticky } of sources) drive(node, vertical, false, sticky);
  return true;
}

/**
 * The drifting image is a GPU layer as large as itself: the whole background, 8% larger, for
 * every copy in every card. On a 2x screen that is ~20 MB each, and a page of cards outgrew
 * Chrome's tile memory on macOS ("some content may not draw": cards blinked empty). Crop the
 * drifting layer to the column the card can see, from x0 to x0 + w in the track's coordinates,
 * plus the drift's reach. The keyframes match lg-drift in px about the image centre, so the
 * copy still lines up with the background. trackWidth 0 restores the full image.
 */
function cropDrift(crop: HTMLElement, trackWidth: number, x0: number, w: number) {
  const iw = trackWidth * 1.08;
  // lg-drift scales up to 1.09 about the centre and shifts 1.2% of the image: up to ~6.3% of it
  const reach = iw * 0.07;
  const left = Math.max(0, Math.floor(x0 + trackWidth * 0.04 - reach));
  const right = Math.min(iw, Math.ceil(x0 + w + trackWidth * 0.04 + reach));
  if (!trackWidth || right - left > iw * 0.85) {
    for (const p of ["left", "width", "--lg-ix", "--lg-iw", "--lg-ox"]) crop.style.removeProperty(p);
    return;
  }
  crop.style.left = `calc(-4% + ${left}px)`;
  crop.style.width = `${right - left}px`;
  crop.style.setProperty("--lg-ix", `${-left}px`);
  crop.style.setProperty("--lg-iw", `${iw}px`);
  crop.style.setProperty("--lg-ox", `${iw / 2 - left}px`);
}

/** Resolves once an image URL is decoded (or failed: never block the swap on an error). */
function decoded(url: string): Promise<void> {
  const img = new Image();
  img.src = url;
  return img.decode().catch(() => undefined);
}

function makeLayer(kind: "frost" | "sharp"): Layer {
  const wrap = document.createElement("div");
  wrap.className = `lg-cg__layer lg-cg__${kind}`;
  const view = document.createElement("div");
  view.className = "lg-cg__view";
  const track = document.createElement("div");
  track.className = "lg-cg__track";
  // The frost is drawn on a canvas at the baked frost's own small size. As an <img> the browser
  // painted it into tiles at full screen resolution, two copies per card with the sharp one,
  // which overran Chrome's tile memory on a Retina Mac: cards blinked empty, frames dropped.
  // A canvas is one small texture, and the frost is blurred, so its size does not show.
  let img: HTMLImageElement | HTMLCanvasElement;
  if (kind === "frost") img = document.createElement("canvas");
  else {
    img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
  }
  img.className = "lg-frost__img";
  const crop = document.createElement("div");
  crop.className = "lg-cg__crop";
  crop.append(img);
  const fade = document.createElement("div");
  fade.className = "lg-frost__fade";
  fade.append(crop);
  track.append(fade);
  view.append(track);
  const map = document.createElement("img");
  map.className = "lg-cg__map";
  map.alt = "";
  wrap.append(view, map);
  return { wrap, track, crop, img, map, view };
}

export interface GlassComposite {
  apply(): void;
  add(card: HTMLElement): void;
  remove(card: HTMLElement): void;
  invalidate(): void;
  destroy(): void;
}

export type CompositePool = ReturnType<typeof createCompositePool>;

export function createCompositePool() {
  const pixels = new Map<Pane, number>();
  interface CachedStatics {
    promise: Promise<Statics | null>;
    value?: Statics;
    refs: number;
    cancelled?: boolean;
    revokeTimer?: number;
  }
  // Share computed displacement/mask/specular blobs across same-sized cards (ref-counted)
  const staticsCache = new Map<string, CachedStatics>();
  let destroyed = false;
  let totalPixels = 0;
  // Serialize cold paintStatics calls so at most one card allocates transient ImageData buffers at a time
  let paintChain: Promise<void> = Promise.resolve();
  const dpr = () => Math.min(window.devicePixelRatio || 1, MAX_DPR);

  const revokeStatics = (statics: Statics) => {
    for (const url of Object.values(statics)) if (url) URL.revokeObjectURL(url);
  };

  const acquireStatics = (key: string, w: number, h: number, radius: number, ratio: number, band: number): Promise<Statics | null> => {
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
          const s = await paintStatics(w, h, radius, ratio, band);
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

  const clear = (pane: Pane) => {
    for (const anim of pane.anims) anim.cancel();
    pane.anims = [];
    pane.defs.replaceChildren();
    releaseStatics(pane.staticsKey);
    pane.staticsKey = undefined;
    pane.key = "";
    totalPixels -= pixels.get(pane) ?? 0;
    pixels.delete(pane);
  };

  const create = (card: HTMLElement, box: HTMLElement): Pane => {
    // Fragment URLs resolve in the referencing tree, including closed shadow roots.
    const defs = el("svg", { width: 0, height: 0, "aria-hidden": "true", focusable: "false" });
    defs.classList.add("lg-defs");
    defs.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
    const frost = makeLayer("frost");
    const sharp = makeLayer("sharp");
    const scrim = document.createElement("div");
    scrim.className = "lg-cg__scrim";
    const spec = document.createElement("div");
    spec.className = "lg-cg__spec";
    box.append(defs, frost.wrap, sharp.wrap, scrim, spec);
    return { card, box, defs, frost, sharp, scrim, spec, key: "", anims: [], radius: 0, alive: true };
  };

  const remove = (pane: Pane) => {
    pane.alive = false;
    clear(pane);
    pane.box.remove();
  };

  const shape = (pane: Pane, w: number, h: number, radius: number, compact: boolean,
    ready: (ok: boolean) => void): Reason | undefined => {
    const ratio = dpr();
    const W = Math.round(w * ratio);
    const H = Math.round(h * ratio);
    const area = W * H;
    const projectedTotal = totalPixels - (pixels.get(pane) ?? 0) + area;
    if (!W || !H || W > MAX_CARD_DIM || H > MAX_CARD_DIM || area > MAX_CARD_PIXELS) return "composite-unfit";
    if ((!pixels.has(pane) && pixels.size >= MAX_CARDS) || projectedTotal > MAX_TOTAL_PIXELS) return "composite-budget";
    const edge = Math.min(w, h);
    const band = compact ? Math.min(8, edge * 0.12) : BAND;
    const strength = compact ? Math.min(6, edge * 0.05) : STRENGTH;
    const key = `${w}x${h}r${radius}@${ratio}b${band}`;
    if (key === pane.key) return;
    pane.key = key;
    totalPixels = projectedTotal;
    pixels.set(pane, area);
    acquireStatics(key, w, h, radius, ratio, band).then(async (statics) => {
      if (!statics) {
        if (!destroyed && pane.alive && pane.key === key) ready(false);
        return;
      }
      // Decode the new map before swapping it in: an undecoded map leaves the card without its
      // glass for a frame (it blinks), most visibly when an existing card changes size.
      if (pane.staticsKey) await decoded(statics.map);
      if (destroyed || !pane.alive || pane.key !== key) {
        releaseStatics(key, true);
        return;
      }
      const oldKey = pane.staticsKey;
      pane.staticsKey = key;
      pane.defs.replaceChildren();
      for (const layer of [pane.frost, pane.sharp]) {
        const filter = buildFilter(w, layer === pane.sharp, strength);
        pane.defs.append(filter);
        layer.map.src = statics.map;
        layer.wrap.style.filter = `url(#${filter.id})`;
      }
      pane.spec.style.backgroundImage = `url(${statics.spec})`;
      pane.box.style.clipPath = `inset(0 round ${radius}px)`;
      ready(true);
      releaseStatics(oldKey);
    });
  };

  return {
    create, shape, remove,
    destroy() {
      destroyed = true;
      for (const entry of staticsCache.values()) {
        entry.cancelled = true;
        if (entry.revokeTimer !== undefined) clearTimeout(entry.revokeTimer);
        if (entry.value) {
          revokeStatics(entry.value);
          entry.value = undefined;
        }
      }
      staticsCache.clear();
    },
  };
}

export function initComposite(
  bg: Background,
  targets: Set<HTMLElement>,
  wanted: { readonly matches: boolean },
  failure: (card: HTMLElement, reason?: Reason) => void,
  pool: CompositePool,
): GlassComposite {
  const { img: bgImg, root: bgRoot, scrim: bgScrim } = bg;
  const panes = new Map<HTMLElement, Pane>();
  const frostBakes = new Map<number, HTMLCanvasElement>();
  let frostFor = "";
  let frostGen = 0;
  let taintedFor = "";
  let destroyed = false;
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
    for (const layer of [pane.frost, pane.sharp]) syncDrift(bgImg, layer.crop);
  };

  const shape = (pane: Pane) => {
    const { w, h } = sizeOf(pane.card);
    if (!w || !h) return;
    const radius = parseFloat(getComputedStyle(pane.card).borderTopLeftRadius) || 0;
    pane.radius = radius;
    const crop = compositeWindow(new DOMRect(0, 0, w, h), radius);
    const reason = pool.shape(pane, crop.w, crop.h, radius, false, ok => {
      if (!ok) return failure(pane.card, "composite-unfit");
      if (!taintedFor || taintedFor !== frostFor) pane.card.dataset.refractReady = "";
      requestAnimationFrame(() => {
        if (!destroyed && pane.alive) syncPane(pane);
      });
    });
    if (reason) failure(pane.card, reason);
  };

  const place = (pane: Pane, box = bgRoot.getBoundingClientRect()) => {
    const { card } = pane;
    const { w, h } = sizeOf(card);
    const { left, top } = card.getBoundingClientRect();
    const rect = new DOMRect(left + card.clientLeft, top + card.clientTop, w, h);
    placeComposite(pane, pane.box, rect, box, compositeWindow(rect, pane.radius), 0, 0);
  };

  const placeAll = () => {
    const box = bgRoot.getBoundingClientRect();
    for (const pane of panes.values()) place(pane, box);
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
      frostBakes.clear();
    }
    if (taintedFor === key) {
      for (const pane of panes.values()) delete pane.card.dataset.refractReady;
      return;
    }
    const gen = frostGen;
    const loaded = bgImg.classList.contains("is-loaded");
    for (const pane of panes.values()) {
      const rawBlur = Math.round(parseFloat(getComputedStyle(pane.card).getPropertyValue("--lg-blur")) || 0);
      const blur = Math.min(Math.max(rawBlur, 0), MAX_BLUR_PX);
      let frost = frostBakes.get(blur);
      if (!frost) {
        if (frostBakes.size >= MAX_BLUR_VARIANTS) {
          delete pane.card.dataset.refractReady;
          failure(pane.card, "composite-budget");
          continue;
        }
        const res = bakeFrostChecked(bgImg, blur, true);
        if (!res.ok) {
          if (res.reason === "tainted") {
            taintedFor = key;
            for (const p of panes.values()) {
              delete p.card.dataset.refractReady;
              failure(p.card, "image-security");
            }
          } else failure(pane.card, "composite-unfit");
          return;
        }
        frost = res.canvas;
        frostBakes.set(blur, frost);
      }
      pane.frost.crop.parentElement!.classList.toggle("is-loaded", loaded);
      pane.sharp.crop.parentElement!.classList.toggle("is-loaded", loaded);
      const canvas = pane.frost.img as HTMLCanvasElement;
      const drawn = `${gen}:${blur}`;
      if (canvas.dataset.frost !== drawn) {
        canvas.width = frost.width;
        canvas.height = frost.height;
        canvas.getContext("2d")?.drawImage(frost, 0, 0);
        canvas.dataset.frost = drawn;
        syncDrift(bgImg, pane.frost.crop);
      }
      const img = pane.sharp.img as HTMLImageElement;
      applyImagePolicy(img, bgImg, src);
      if (img.getAttribute("src") === src) continue;
      img.onload = () => syncDrift(bgImg, pane.sharp.crop);
      img.src = src;
    }
  };

  /** The scrim follows the background's (its colour is a token; its opacity may change). */
  const scrims = () => {
    const opacity = getComputedStyle(bgScrim).opacity;
    for (const pane of panes.values()) pane.scrim.style.opacity = opacity;
  };

  const refresh = (pane: Pane) => {
    shape(pane);
    if (pane.alive) place(pane);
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
  // Each card keeps two copies of the background on GPU layers. On a long page with many cards
  // that outgrows the browser's GPU memory, and Chromium then drops and repaints the cards' text
  // (it flickers away). Cards more than a quarter screen away are marked far: liquid-glass.css hides
  // their layers and lets the browser's backdrop blur stand in until they come close.
  // A quarter screen: half a screen still overran a Retina Mac with a dozen cards on screen. A
  // flick faster than that shows the blur stand-in for a frame, which looks nearly the same.
  const far = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const card = entry.target as HTMLElement;
      const pane = panes.get(card);
      if (!pane) continue;
      const wasFar = card.hasAttribute("data-lg-far");
      card.toggleAttribute("data-lg-far", !entry.isIntersecting);
      // Shown again: its drift restarted while hidden. Line it up before this frame paints.
      if (wasFar && entry.isIntersecting) syncPane(pane);
    }
  }, { rootMargin: "25% 0px" });
  window.addEventListener("resize", schedule, { passive: true });
  document.fonts?.ready.then(schedule);
  // Entrance animations and transitions move cards with transforms; re-place once they end
  // Only motion that can move a card matters: a transition on the card itself or on one of its
  // ancestors, of a property that changes geometry. Colour, opacity, the cursor and links inside
  // cards ended transitions constantly, and every re-place restarts all scroll animations.
  const GEOMETRY = /^(transform|translate|scale|rotate|top|left|right|bottom|inset|width|height|margin|padding|grid|flex|gap|row-gap|column-gap)/;
  const movesCard = (t: Element) => {
    for (const card of panes.keys()) if (t === card || t.contains(card)) return true;
    return false;
  };
  const onAnimTransitionEnd = (e: Event) => {
    const t = e.target;
    if (t === bgScrim) return scrims();
    if (!(t instanceof Element) || t.closest(".lg-refract")) return;
    if (e instanceof TransitionEvent && !GEOMETRY.test(e.propertyName)) return;
    if (movesCard(t)) schedule();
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
    if (panes.has(card)) return;
    const box = document.createElement("div");
    box.className = "lg-refract lg-refract--composite";
    box.setAttribute("aria-hidden", "true");
    if (shown) box.style.setProperty("--lg-shift", `${shown}px`);
    card.prepend(box);
    const pane = pool.create(card, box);
    panes.set(card, pane);
    resize.observe(card);
    far.observe(card);
  };
  const detach = (card: HTMLElement) => {
    const pane = panes.get(card);
    if (!pane) return;
    delete card.dataset.refractReady;
    (pane.sharp.img as HTMLImageElement).onload = null;
    pool.remove(pane);
    resize.unobserve(card);
    far.unobserve(card);
    card.removeAttribute("data-lg-far");
    panes.delete(card);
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
    // Re-measure and re-place every card. A card whose size, radius and pixel ratio are
    // unchanged keeps its filter: rebuilding it anyway made every pane on the page blink after
    // each layout change, page swap or theme switch.
    invalidate() {
      if (destroyed) return;
      schedule();
      images();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(pending);
      pending = 0;
      resize.disconnect();
      far.disconnect();
      imgObserver.disconnect();
      rootObserver.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener(EVT.shift, onShift);
      for (const type of animTypes) document.removeEventListener(type, onAnimTransitionEnd, { capture: true });
      document.removeEventListener(EVT.background, onBackground);
      bgImg.removeEventListener("load", onImgLoad);
      bgScrim.removeEventListener("transitionrun", scrims);
      for (const card of [...panes.keys()]) detach(card);
      frostBakes.clear();
      targets.clear();
    },
  };
}
