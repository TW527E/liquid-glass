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

import { bakeFrostChecked, type Background } from "./gl";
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

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

const blobUrl = (canvas: HTMLCanvasElement) =>
  new Promise<string>((resolve) => canvas.toBlob((b) => resolve(b ? URL.createObjectURL(b) : ""), "image/png"));

interface Statics {
  map: string;
  mask: string;
  spec: string;
}

/**
 * Displacement map (R, G: 128 = still), band mask (alpha = share of the sharp copy) and
 * specular highlight for a w × h card. Only the band is computed; the middle stays flat.
 */
async function paintStatics(w: number, h: number, radius: number, dpr: number): Promise<Statics> {
  const W = Math.max(1, Math.round(w * dpr));
  const H = Math.max(1, Math.round(h * dpr));
  const map = new ImageData(W, H);
  const mask = new ImageData(W, H);
  const spec = new ImageData(W, H);
  for (let i = 0; i < map.data.length; i += 4) {
    map.data[i] = map.data[i + 1] = map.data[i + 2] = 128;
    map.data[i + 3] = 255;
  }
  const lx = Math.cos((LIGHT_ANGLE * Math.PI) / 180);
  const ly = Math.sin((LIGHT_ANGLE * Math.PI) / 180);
  const band = Math.ceil((BAND + 1) * dpr);
  for (let py = 0; py < H; py++) {
    const edgeRow = py < band || py >= H - band;
    for (let px = 0; px < W; px++) {
      // Inside rows, only the left and right bands
      if (!edgeRow && px === band && W - band > band) px = W - band;
      const x = (px + 0.5) / dpr - w / 2;
      const y = (py + 0.5) / dpr - h / 2;
      const qx = Math.abs(x) - (w / 2 - radius);
      const qy = Math.abs(y) - (h / 2 - radius);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const outside = Math.hypot(ox, oy);
      const depth = -(outside + Math.min(Math.max(qx, qy), 0) - radius);
      if (depth >= BAND) continue;
      let nx = 0;
      let ny = 0;
      if (outside > 0) {
        nx = ox / outside;
        ny = oy / outside;
      } else if (qx > qy) nx = 1;
      else ny = 1;
      nx *= x < 0 ? -1 : 1;
      ny *= y < 0 ? -1 : 1;
      const i = (py * W + px) * 4;
      const k = BEND[Math.round((Math.max(depth, 0) / BAND) * 512)];
      // feDisplacementMap samples at P + scale × (C − 0.5); the shader at P − n × k × STRENGTH
      map.data[i] = Math.round(128 - nx * k * 127);
      map.data[i + 1] = Math.round(128 - ny * k * 127);
      // Frost share as the shader: mix(1 − EDGE, 1, smoothstep(0, BAND, depth)); sharp is the rest
      mask.data[i + 3] = Math.round(EDGE * (1 - smoothstep(0, BAND, depth)) * 255);
      const d = Math.max(depth, 0);
      const crisp = Math.max(0, 1 - d / SPECULAR_WIDTH);
      const glow = Math.max(0, 1 - d / (SPECULAR_WIDTH * 5));
      const rim = SPECULAR * (crisp * crisp + 0.3 * glow * glow);
      const facing = nx * lx + ny * ly;
      const shade = 0.12 + 0.88 * (facing > 0 ? facing : -0.4 * facing);
      spec.data[i] = spec.data[i + 1] = spec.data[i + 2] = 255;
      spec.data[i + 3] = Math.round(Math.min(1, rim * shade) * 255);
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const out: string[] = [];
  for (const data of [map, mask, spec]) {
    ctx.putImageData(data, 0, 0);
    out.push(await blobUrl(canvas));
  }
  return { map: out[0], mask: out[1], spec: out[2] };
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
  statics?: Statics;
  anims: Animation[];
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
): GlassComposite {
  const { img: bgImg, root: bgRoot, scrim: bgScrim } = bg;
  const panes = new Map<HTMLElement, Pane>();
  const frostUrls = new Map<number, string>();
  const pendingRevokes = new Map<number, Statics>();
  let frostFor = "";
  let frostGen = 0;
  let taintedFor = "";
  let destroyed = false;
  let totalPixels = 0;
  // Serialize paintStatics so at most one card allocates transient ImageData buffers at a time
  let paintChain: Promise<void> = Promise.resolve();
  const dpr = () => Math.min(window.devicePixelRatio || 1, MAX_DPR);

  const revokeStatics = (statics: Statics) => {
    for (const url of Object.values(statics)) if (url) URL.revokeObjectURL(url);
  };

  const clearPaneVisuals = (pane: Pane) => {
    for (const anim of pane.anims) anim.cancel();
    pane.anims = [];
    for (const layer of [pane.frost, pane.sharp]) {
      layer.filter?.remove();
      layer.filter = undefined;
      layer.wrap.style.filter = "";
    }
    if (pane.statics) {
      revokeStatics(pane.statics);
      pane.statics = undefined;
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
    return { card, box, frost, sharp, scrim, spec, key: "", anims: [], fixed: false, alive: true, overBudget: false, pixels: 0 };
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
    paintChain = paintChain.then(async () => {
      if (destroyed || !pane.alive || pane.overBudget || pane.key !== key) return;
      const statics = await paintStatics(w, h, radius, ratio);
      if (destroyed || !pane.alive || pane.overBudget || pane.key !== key) {
        revokeStatics(statics);
        return;
      }
      const old = pane.statics;
      pane.statics = statics;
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
      if (old) {
        const timer = window.setTimeout(() => {
          pendingRevokes.delete(timer);
          revokeStatics(old);
        }, 1000);
        pendingRevokes.set(timer, old);
      }
    });
  };

  /** Where the copies sit: the background's box relative to the card, minus the scroll. */
  let timeline: Timeline | null = null;
  let maxScroll = -1;
  const place = (pane: Pane) => {
    const box = bgRoot.getBoundingClientRect();
    const rect = pane.card.getBoundingClientRect();
    const shift = currentShift();
    pane.fixed = isFixed(pane.card);
    const x = box.left - rect.left - pane.card.clientLeft;
    // Fixed cards do not scroll; the rest are placed as at scroll 0, and the timeline adds the scroll
    const y = pane.fixed
      ? box.top - rect.top - pane.card.clientTop
      : box.top - (rect.top + window.scrollY - shift) - pane.card.clientTop;
    for (const anim of pane.anims) anim.cancel();
    pane.anims = [];
    for (const { track } of [pane.frost, pane.sharp]) {
      track.style.width = `${box.width}px`;
      track.style.height = `${box.height}px`;
      track.style.translate = pane.fixed ? `${x}px ${y}px` : `${x}px calc(${y}px - var(--lg-shift, 0px))`;
      if (!pane.fixed && timeline) {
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

  const placeAll = () => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (max !== maxScroll || !timeline) {
      maxScroll = max;
      timeline = ScrollTimelineCtor ? new ScrollTimelineCtor({ source: document.documentElement, axis: "block" }) : null;
    }
    for (const pane of panes.values()) place(pane);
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
            for (const p of panes.values()) delete p.card.dataset.refractReady;
          }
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
        layer.img.addEventListener("load", () => syncDrift(bgImg, layer.img), { once: true });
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
    pane.box.remove();
    resize.unobserve(card);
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
      for (const [timer, statics] of pendingRevokes) {
        clearTimeout(timer);
        revokeStatics(statics);
      }
      pendingRevokes.clear();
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
      for (const url of frostUrls.values()) if (url) URL.revokeObjectURL(url);
      frostUrls.clear();
      targets.clear();
    },
  };
}
