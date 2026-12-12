// The fallback without WebGL: SVG displacement filters, on wide screens only.
//
// The displacement map is assembled from pre-made pieces in maps/ (four corners and four edges,
// made by scripts/make-glass-maps.mjs) at each card's real size, so the band stays a fixed number
// of pixels however long the card is. Filters only read same-origin image files (no data: or
// blob:), which is why the maps cannot be drawn in the browser.
//
// Two ways to apply it:
// - Chromium: backdrop-filter references the SVG filter directly.
// - Safari, Firefox: backdrop-filter ignores SVG filters, so the card holds a copy of the
//   background aligned to the viewport. The copy is drawn inside an <svg> and filtered there:
//   Safari mispositions SVG filters on HTML elements and never draws their feImage.
//   The copy is a margin larger than the card, so the blurred edge falls where it is clipped.

import type { Background } from "./gl";
import { applySvgImagePolicy } from "./background";
import { BAND, MAP_RADII, STRENGTH } from "./optics";
import { syncDrift } from "./env";

const SVG_NS = "http://www.w3.org/2000/svg";
/** How far the background copy reaches past the card (px); must exceed the blur radius. */
const MIRROR_MARGIN = 40;
/** Resource budgets; exceeding them falls back to CSS frosted glass. */
const MAX_SVG_DIM = 2048;
const MAX_SVG_AREA = 2_500_000;
const MAX_BLUR_PX = 64;
const MAX_CARDS = 64;

export type SvgMode = "backdrop" | "mirror";

interface Mirror {
  svg: SVGSVGElement;
  /** The filtered layer. */
  layer: SVGGElement;
  /** The layer aligned to the viewport. */
  view: SVGGElement;
  page: SVGRectElement;
  img: SVGImageElement;
  scrim: SVGRectElement;
}

interface Entry {
  filter?: SVGFilterElement;
  key: string;
  mirror?: Mirror;
}

const entries = new WeakMap<HTMLElement, Entry>();
let defs: SVGSVGElement | null = null;
let seq = 0;

function ensureDefs(): SVGSVGElement {
  if (defs?.isConnected) return defs;
  defs = document.createElementNS(SVG_NS, "svg");
  defs.setAttribute("width", "0");
  defs.setAttribute("height", "0");
  defs.setAttribute("aria-hidden", "true");
  defs.setAttribute("focusable", "false");
  defs.classList.add("lg-defs");
  document.body.append(defs);
  return defs;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/**
 * Assemble the pieces into one displacement filter. The filter region is the card plus inset px
 * on each side. Chromium's backdrop-filter only takes objectBoundingBox units; SVG elements take px.
 */
function buildFilter(maps: string, w: number, h: number, inset: number, radius: number, units: "box" | "px", blur: number) {
  const r = MAP_RADII.reduce((a, b) => (Math.abs(b - radius) < Math.abs(a - radius) ? b : a));
  const c = Math.max(r, BAND);
  const boxW = w + inset * 2;
  const boxH = h + inset * 2;
  const sx = units === "box" ? 1 / boxW : 1;
  const sy = units === "box" ? 1 / boxH : 1;
  const pieces: [string, number, number, number, number][] = [
    ["tl", 0, 0, c, c],
    ["tr", w - c, 0, c, c],
    ["bl", 0, h - c, c, c],
    ["br", w - c, h - c, c, c],
    ["t", c, 0, w - 2 * c, c],
    ["b", c, h - c, w - 2 * c, c],
    ["l", 0, c, c, h - 2 * c],
    ["r", w - c, c, c, h - 2 * c],
  ];

  const filter = el("filter", { id: `lg-refract-${++seq}`, "color-interpolation-filters": "sRGB" });
  const region =
    units === "box"
      ? { x: 0, y: 0, width: "100%", height: "100%", primitiveUnits: "objectBoundingBox" }
      : { filterUnits: "userSpaceOnUse", x: 0, y: 0, width: boxW, height: boxH };
  for (const [k, v] of Object.entries(region)) filter.setAttribute(k, String(v));
  filter.append(el("feFlood", { "flood-color": "rgb(128,128,128)", result: "base", x: 0, y: 0, width: boxW * sx, height: boxH * sy }));
  const merge = el("feMerge", { result: "map" });
  merge.append(el("feMergeNode", { in: "base" }));
  for (const [name, x, y, pw, ph] of pieces) {
    filter.append(
      el("feImage", {
        href: `${maps}r${r}-${name}.png`,
        x: (x + inset) * sx,
        y: (y + inset) * sy,
        width: pw * sx,
        height: ph * sy,
        preserveAspectRatio: "none",
        result: name,
      }),
    );
    merge.append(el("feMergeNode", { in: name }));
  }
  filter.append(merge);

  const scale = units === "box" ? (STRENGTH * 2) / boxW : STRENGTH * 2;
  let src = "SourceGraphic";
  if (units === "px" && blur > 0) {
    filter.append(el("feGaussianBlur", { in: src, stdDeviation: blur, edgeMode: "duplicate", result: "frosted" }));
    src = "frosted";
  }
  filter.append(el("feDisplacementMap", { in: src, in2: "map", scale, xChannelSelector: "R", yChannelSelector: "G" }));
  return filter;
}

function createMirror(card: HTMLElement): Mirror {
  const box = document.createElement("div");
  box.className = "lg-refract";
  box.setAttribute("aria-hidden", "true");
  const svg = el("svg", { focusable: "false" });
  svg.classList.add("lg-refract__box");
  const layer = el("g", {});
  const view = el("g", {});
  const page = el("rect", { x: 0, y: 0 });
  page.classList.add("lg-refract__page");
  const img = el("image", { preserveAspectRatio: "xMidYMid slice" });
  img.classList.add("lg-refract__img");
  const scrim = el("rect", { x: 0, y: 0 });
  scrim.classList.add("lg-refract__scrim");
  view.append(page, img, scrim);
  layer.append(view);
  svg.append(layer);
  box.append(svg);
  card.prepend(box);
  return { svg, layer, view, page, img, scrim };
}

/** The copy uses the background's image, with its drift lined up. */
function syncImage(bgImg: HTMLImageElement, mirror: Mirror) {
  const src = bgImg.currentSrc || bgImg.src;
  if (!src) return;
  mirror.img.classList.toggle("is-loaded", bgImg.classList.contains("is-loaded"));
  applySvgImagePolicy(mirror.img, bgImg, src);
  if (mirror.img.getAttribute("href") !== src) {
    // Safari restarts the animation when the image changes, so align again once it loads
    mirror.img.addEventListener("load", () => syncDrift(bgImg, mirror.img), { once: true });
    mirror.img.setAttribute("href", src);
  }
  syncDrift(bgImg, mirror.img);
}

function placeMirror(card: HTMLElement, mirror: Mirror) {
  const rect = card.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const node of [mirror.page, mirror.scrim]) {
    node.setAttribute("width", String(vw));
    node.setAttribute("height", String(vh));
  }
  // As .lg-bg__img: 8% larger than the viewport, centred and cropped
  mirror.img.setAttribute("x", String(vw * -0.04));
  mirror.img.setAttribute("y", String(vh * -0.04));
  mirror.img.setAttribute("width", String(vw * 1.08));
  mirror.img.setAttribute("height", String(vh * 1.08));
  mirror.view.setAttribute("transform", `translate(${MIRROR_MARGIN - rect.left} ${MIRROR_MARGIN - rect.top})`);
}

export interface GlassSvg {
  apply(): void;
  add(card: HTMLElement): void;
  remove(card: HTMLElement): void;
  invalidate(): void;
  destroy(): void;
}

export function initSvg(
  bg: Background,
  maps: string,
  mode: SvgMode,
  targets: Set<HTMLElement>,
  wanted: { readonly matches: boolean },
): GlassSvg {
  let destroyed = false;
  const active = new Set<HTMLElement>();

  const clear = (card: HTMLElement) => {
    delete card.dataset.refractReady;
  };

  const teardownCard = (card: HTMLElement) => {
    const entry = entries.get(card);
    entry?.filter?.remove();
    if (defs && !defs.childElementCount) defs.remove();
    entry?.mirror?.svg.parentElement?.remove();
    card.style.removeProperty("--lg-refract");
    entries.delete(card);
    active.delete(card);
    clear(card);
  };

  const update = (card: HTMLElement) => {
    if (destroyed || !targets.has(card)) return;
    const w = Math.round(card.offsetWidth);
    const h = Math.round(card.offsetHeight);
    if (w < 80 || h < 80 || w > MAX_SVG_DIM || h > MAX_SVG_DIM || w * h > MAX_SVG_AREA) {
      teardownCard(card);
      return;
    }
    if (!active.has(card) && active.size >= MAX_CARDS) return;
    active.add(card);
    const style = getComputedStyle(card);
    const radius = parseFloat(style.borderTopLeftRadius) || 0;
    // The copy blurs inside the filter (Chromium blurs in the CSS backdrop-filter)
    const rawBlur = parseFloat(style.getPropertyValue("--lg-blur")) || 0;
    const blur = Math.min(Math.max(rawBlur, 0), MAX_BLUR_PX);
    let entry = entries.get(card);
    const fresh = !entry;
    if (!entry) {
      entry = { key: "" };
      if (mode === "mirror") entry.mirror = createMirror(card);
      entries.set(card, entry);
    }
    const key = `${w}x${h}r${radius}b${blur}`;
    if (entry.key !== key) {
      entry.key = key;
      // A new filter every time: Safari does not repaint when a filter's content changes, only its reference
      const inset = mode === "mirror" ? MIRROR_MARGIN : 0;
      const filter = buildFilter(maps, w, h, inset, radius, mode === "mirror" ? "px" : "box", blur);
      ensureDefs().append(filter);
      if (entry.mirror) {
        entry.mirror.svg.setAttribute("width", String(w + inset * 2));
        entry.mirror.svg.setAttribute("height", String(h + inset * 2));
        entry.mirror.layer.setAttribute("filter", `url(#${filter.id})`);
      } else {
        card.style.setProperty("--lg-refract", `url(#${filter.id})`);
      }
      entry.filter?.remove();
      entry.filter = filter;
    }
    if (entry.mirror) placeMirror(card, entry.mirror);
    card.dataset.refractReady = "";
    // The copy has to be shown before its drift can be timed
    if (fresh && entry.mirror) syncImage(bg.img, entry.mirror);
  };

  let pending = new Set<HTMLElement>();
  let raf = 0;
  const flush = () => {
    raf = 0;
    if (destroyed) return;
    // Phase 1: pre-read viewport & card layout rects so mirror alignment does not interleave reads/writes
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const items: [HTMLElement, number, number, number, number, DOMRect][] = [];
    for (const card of pending) {
      if (!targets.has(card)) continue;
      const w = Math.round(card.offsetWidth);
      const h = Math.round(card.offsetHeight);
      const style = getComputedStyle(card);
      const radius = parseFloat(style.borderTopLeftRadius) || 0;
      const rawBlur = parseFloat(style.getPropertyValue("--lg-blur")) || 0;
      items.push([card, w, h, radius, Math.min(Math.max(rawBlur, 0), MAX_BLUR_PX), card.getBoundingClientRect()]);
    }
    pending = new Set();
    // Phase 2: apply SVG filter & mirror attribute writes
    for (const [card, w, h, radius, blur, rect] of items) {
      if (w < 80 || h < 80 || w > MAX_SVG_DIM || h > MAX_SVG_DIM || w * h > MAX_SVG_AREA) {
        teardownCard(card);
        continue;
      }
      if (!active.has(card) && active.size >= MAX_CARDS) continue;
      active.add(card);
      let entry = entries.get(card);
      const fresh = !entry;
      if (!entry) {
        entry = { key: "" };
        if (mode === "mirror") entry.mirror = createMirror(card);
        entries.set(card, entry);
      }
      const key = `${w}x${h}r${radius}b${blur}`;
      if (entry.key !== key) {
        entry.key = key;
        const inset = mode === "mirror" ? MIRROR_MARGIN : 0;
        const filter = buildFilter(maps, w, h, inset, radius, mode === "mirror" ? "px" : "box", blur);
        ensureDefs().append(filter);
        if (entry.mirror) {
          entry.mirror.svg.setAttribute("width", String(w + inset * 2));
          entry.mirror.svg.setAttribute("height", String(h + inset * 2));
          entry.mirror.layer.setAttribute("filter", `url(#${filter.id})`);
        } else {
          card.style.setProperty("--lg-refract", `url(#${filter.id})`);
        }
        entry.filter?.remove();
        entry.filter = filter;
      }
      if (entry.mirror) {
        for (const node of [entry.mirror.page, entry.mirror.scrim]) {
          node.setAttribute("width", String(vw));
          node.setAttribute("height", String(vh));
        }
        entry.mirror.img.setAttribute("x", String(vw * -0.04));
        entry.mirror.img.setAttribute("y", String(vh * -0.04));
        entry.mirror.img.setAttribute("width", String(vw * 1.08));
        entry.mirror.img.setAttribute("height", String(vh * 1.08));
        entry.mirror.view.setAttribute("transform", `translate(${MIRROR_MARGIN - rect.left} ${MIRROR_MARGIN - rect.top})`);
      }
      card.dataset.refractReady = "";
      if (fresh && entry.mirror) syncImage(bg.img, entry.mirror);
    }
  };
  const schedule = (cards: Iterable<HTMLElement>) => {
    if (destroyed || !wanted.matches) return;
    for (const card of cards) pending.add(card);
    if (!raf) raf = requestAnimationFrame(flush);
  };
  // ResizeObserver runs after layout and before paint already; no need to wait a frame
  const observer = new ResizeObserver((records) => {
    if (destroyed || !wanted.matches) return;
    for (const r of records) update(r.target as HTMLElement);
  });

  const onScheduleAll = () => schedule(targets);
  const onAnimEnd = (e: Event) => {
    const card = e.target instanceof HTMLElement ? e.target : null;
    if (card && targets.has(card)) schedule([card]);
  };
  const onBackground = () => {
    for (const card of targets) {
      const mirror = entries.get(card)?.mirror;
      if (mirror) syncImage(bg.img, mirror);
    }
  };

  if (mode === "mirror") {
    // Cards scroll and the background does not, so the copies realign on scroll.
    // Devices that cannot keep up go lite (perf.ts): no refraction, nothing to align.
    window.addEventListener("scroll", onScheduleAll, { passive: true });
    window.addEventListener("lg:shift", onScheduleAll);
    window.addEventListener("resize", onScheduleAll, { passive: true });
    // Entrance animations move cards; realign when they end
    document.addEventListener("animationend", onAnimEnd);
    document.addEventListener("lg:background", onBackground);
  }

  return {
    apply() {
      if (destroyed) return;
      if (wanted.matches) for (const card of targets) observer.observe(card);
      else {
        observer.disconnect();
        targets.forEach(clear);
      }
    },
    add(card) {
      if (destroyed) return;
      targets.add(card);
      if (wanted.matches) observer.observe(card);
    },
    remove(card) {
      targets.delete(card);
      pending.delete(card);
      observer.unobserve(card);
      teardownCard(card);
    },
    invalidate() {
      schedule(targets);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      pending.clear();
      observer.disconnect();
      if (mode === "mirror") {
        window.removeEventListener("scroll", onScheduleAll);
        window.removeEventListener("lg:shift", onScheduleAll);
        window.removeEventListener("resize", onScheduleAll);
        document.removeEventListener("animationend", onAnimEnd);
        document.removeEventListener("lg:background", onBackground);
      }
      for (const card of [...targets, ...active]) teardownCard(card);
      targets.clear();
    },
  };
}
