// @tw527e/liquid-glass — glass cards over a single background image.
//
// Picks the best path the browser supports:
// - Chromium and Firefox: compositor glass (composite.ts). Scroll-driven copies and SVG filters, so the
//   compositor keeps the glass on the background while scrolling and no script runs. Sticky
//   cards, cards in their own scroller and very tall cards use WebGL instead.
// - WebGL (almost everywhere, phones included): gl.ts, with dispersion and the rim highlight.
// - No WebGL, wide screens: SVG displacement filters (svg.ts), via backdrop-filter in Chromium
//   or a filtered copy of the background in Safari and Firefox.
// - No real GPU (software rendering), lite mode, or prefers-reduced-transparency: plain CSS
//   frosted glass. Refraction drawn on the CPU costs more than it is worth.

import { CLS, EVT, glSupported, hardwareGpu, isChromium, isFirefox, root } from "./env";
import { compositeFits, compositeSupported, initComposite } from "./composite";
import { initCursor, type CursorHandle, type CursorOptions } from "./cursor";
import { initGlass, type Background } from "./gl";
import { initPointerLight } from "./light";
import { initOverscroll } from "./overscroll";
import { initPerf, isLite, setLite, type PerfOptions } from "./perf";
import { initSvg } from "./svg";

export { preload, showBackground } from "./background";
export { initCursor, type CursorEffect, type CursorHandle, type CursorOptions } from "./cursor";
export { isLite, perfChoice, setLite } from "./perf";
export { CLS, EVT } from "./env";
export * as optics from "./optics";

export interface LiquidGlassOptions {
  /** The fixed background container: `.lg-bg` holding `img.lg-bg__img` and `.lg-bg__scrim`. Default: `.lg-bg`. */
  background?: HTMLElement | string;
  /** Glass surfaces lit by the pointer light. Default: `.lg-glass`. */
  glass?: string;
  /** Surfaces that also refract. Default: `[data-lg-refract]`. */
  refract?: string;
  /**
   * Base URL of the displacement maps (with trailing slash), served from the page's own origin.
   * Needed only for the SVG fallback; without it, browsers lacking WebGL get frosted glass.
   */
  maps?: string;
  /** The element the overscroll bounce moves. Leave out to keep the browser's own bounce. */
  overscroll?: HTMLElement | string | null;
  /**
   * Fade the WebGL rim out while the page scrolls and draw it again once scrolling stops, leaving
   * only the frost. Off by default: the glass keeps refracting while scrolling. Devices that drop
   * frames do this anyway (see perf).
   */
  fadeOnScroll?: boolean;
  /**
   * Which path to use: "auto" (default) picks the best one per card; the others force one, for
   * testing. A card with `data-lg-engine="gl"` always uses WebGL.
   */
  engine?: "auto" | "composite" | "gl" | "svg";
  /** Automatic step-down settings, or false to never measure. */
  perf?: PerfOptions | false;
  /** iPadOS-inspired magnetic pointer: true for overlay mode, CursorOptions for full config (e.g. hideNative). */
  cursor?: boolean | CursorOptions;
  /**
   * Buttons that switch lite mode, kept in step with it (aria-pressed, and the title and
   * aria-label from `data-lg-title-on` / `data-lg-title-off` when given), including when the
   * automatic check switches. Default: `[data-lg-lite-toggle]`; null for none.
   */
  liteToggle?: string | null;
}

export interface LiquidGlass {
  /** Which path is drawing: "composite", "gl", "backdrop", "mirror" or "css". */
  readonly mode: "composite" | "gl" | "backdrop" | "mirror" | "css";
  /** Active magnetic pointer handle when `options.cursor` is enabled, else null. */
  readonly cursor: CursorHandle | null;
  /** Start glass on a surface added after init (it needs the `.lg-glass` class). */
  add(el: HTMLElement): void;
  remove(el: HTMLElement): void;
  /** Something changed that no event reports (a custom property, say): redraw. */
  refresh(): void;
  /** Tear down all listeners, observers, canvases, filters, and blob URLs. */
  destroy(): void;
  setLite(on: boolean): void;
  isLite(): boolean;
}

/** Fade-out time when switching to lite (ms); matches .lg-lite in liquid-glass.css. */
const LITE_FADE = 600;
const ENGINES = new Set(["auto", "composite", "gl", "svg"]);

function pickElement(
  value: HTMLElement | string | null | undefined,
  fallback: string | null,
  name: string,
): HTMLElement | null {
  if (value === null) return null;
  if (value === undefined) return fallback ? document.querySelector<HTMLElement>(fallback) : null;
  if (value instanceof HTMLElement) return value;
  if (typeof value === "string") {
    try {
      const el = document.querySelector(value);
      return el instanceof HTMLElement ? el : null;
    } catch {
      throw new TypeError(`Invalid ${name} selector: ${value}`);
    }
  }
  throw new TypeError(`Invalid ${name} option`);
}

function queryAll(selector: string, name: string): HTMLElement[] {
  if (typeof selector !== "string" || !selector.trim()) {
    throw new TypeError(`Invalid ${name} selector`);
  }
  try {
    return [...document.querySelectorAll(selector)].filter((el): el is HTMLElement => el instanceof HTMLElement);
  } catch {
    throw new TypeError(`Invalid ${name} selector: ${selector}`);
  }
}

/** Ensures maps resolves to a same-origin HTTP(S) directory URL without query or hash. */
function resolveSameOriginMaps(maps: string | undefined): string | null {
  if (typeof maps !== "string" || !maps.trim()) return null;
  if (maps.includes("?") || maps.includes("#")) return null;
  try {
    const url = new URL(maps, document.baseURI);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== location.origin) return null;
    if (url.search || url.hash) return null;
    const path = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
    return `${url.origin}${path}`;
  } catch {
    return null;
  }
}

export function createLiquidGlass(options: LiquidGlassOptions = {}): LiquidGlass {
  // Validate all options before registering any global listeners or observers
  const glassSel = options.glass ?? ".lg-glass";
  const refractSel = options.refract ?? "[data-lg-refract]";
  const want = options.engine ?? "auto";
  if (!ENGINES.has(want)) throw new TypeError(`Invalid engine option: ${String(want)}`);
  const lit = new Set(queryAll(glassSel, "glass"));
  const targets = new Set(queryAll(refractSel, "refract"));
  const page = options.overscroll === null ? null : pickElement(options.overscroll, null, "overscroll");
  const bgRoot = pickElement(options.background, ".lg-bg", "background");
  const imgNode = bgRoot?.querySelector(".lg-bg__img");
  const img = imgNode instanceof HTMLImageElement ? imgNode : null;
  const scrimNode = bgRoot?.querySelector(".lg-bg__scrim");
  const scrim = scrimNode instanceof HTMLElement ? scrimNode : null;
  const mapsUrl = resolveSameOriginMaps(options.maps);
  if (
    options.cursor !== undefined &&
    typeof options.cursor !== "boolean" &&
    (typeof options.cursor !== "object" || options.cursor === null)
  ) {
    throw new TypeError("Invalid cursor option");
  }
  const cursor = options.cursor ? initCursor(options.cursor === true ? {} : options.cursor) : null;

  const perf = options.perf !== false ? initPerf(options.perf ?? {}) : null;
  const light = initPointerLight(lit);
  const overscroll = page ? initOverscroll(page) : null;
  const reduce = window.matchMedia("(prefers-reduced-transparency: reduce)");

  type Engine = {
    apply(): void;
    add(el: HTMLElement): void;
    remove(el: HTMLElement): void;
    invalidate(): void;
    destroy(): void;
  };
  let mode: LiquidGlass["mode"] = "css";
  const engines: Engine[] = [];
  const addedClasses: string[] = [];
  const addClasses = (...names: string[]) => {
    for (const c of names) {
      if (!root.classList.contains(c)) {
        root.classList.add(c);
        addedClasses.push(c);
      }
    }
  };
  /** Which engine takes a card added later. */
  let route: (el: HTMLElement) => Engine | undefined = () => undefined;
  let wide: MediaQueryList | null = null;
  let onWideChange: (() => void) | null = null;

  if (bgRoot && img && scrim) {
    const bg: Background = { root: bgRoot, img, scrim };
    const full = { get matches() { return !reduce.matches && !isLite(); } };
    // Software rendering: straight to frosted glass (a forced engine still runs, for testing)
    const software = want === "auto" && hardwareGpu() === false;
    // Safari is left out until its SVG filters on HTML elements are tested
    const canComposite =
      !software && compositeSupported() && (want === "composite" || (want === "auto" && (isChromium() || isFirefox())));
    const canGl = !software && glSupported() && (want === "auto" || want === "gl" || want === "composite");
    let glEngine: Engine | undefined;
    let compEngine: Engine | undefined;
    const glTargets = new Set<HTMLElement>();
    const compTargets = new Set<HTMLElement>();
    const fitsComposite = (el: HTMLElement) => el.dataset.lgEngine !== "gl" && compositeFits(el);
    // WebGL starts only when some card needs it: on its own where the compositor path is missing,
    // or for the cards that path cannot take (sticky, nested scroller, very tall). A page drawn
    // wholly by the compositor never creates a WebGL context, and is never marked as WebGL, so
    // the automatic step-down goes straight from refraction to frosted glass.
    const startGl = (): Engine => {
      glEngine = initGlass(bg, glTargets, full, { fadeOnScroll: options.fadeOnScroll });
      engines.push(glEngine);
      if (!canComposite) mode = "gl";
      addClasses(CLS.liquid, CLS.gl);
      return glEngine;
    };
    if (canComposite) {
      for (const el of targets) (fitsComposite(el) || !canGl ? compTargets : glTargets).add(el);
      compEngine = initComposite(bg, compTargets, full);
      engines.push(compEngine);
      mode = "composite";
      addClasses(CLS.liquid, CLS.composite);
    }
    if (canGl && (!canComposite || glTargets.size)) {
      if (!canComposite) for (const el of targets) glTargets.add(el);
      startGl();
    }
    if (compEngine || glEngine) {
      route = (el) => {
        if (compEngine && (fitsComposite(el) || !canGl)) return compEngine;
        if (glEngine) return glEngine;
        const gl = startGl();
        gl.apply();
        return gl;
      };
    } else if (mapsUrl && !software && want !== "gl") {
      mode = isChromium() ? "backdrop" : "mirror";
      // Narrow screens (phones) skip it: battery, and easier reading.
      // (hover: hover) is not checked: some Linux desktops report no mouse through a virtual pointer.
      wide = window.matchMedia("(min-width: 960px)");
      const wanted = { get matches() { return wide!.matches && !reduce.matches && !isLite(); } };
      const svg = initSvg(bg, mapsUrl, mode, targets, wanted);
      engines.push(svg);
      route = () => svg;
      onWideChange = () => svg.apply();
      wide.addEventListener("change", onWideChange);
      addClasses(CLS.liquid, mode === "backdrop" ? CLS.backdrop : CLS.mirror);
    }
  }

  // Lite toggle buttons: the library switches lite mode and keeps them in step with it, the
  // automatic step-down included.
  const liteSel = options.liteToggle === undefined ? "[data-lg-lite-toggle]" : options.liteToggle;
  const liteButtons = liteSel === null ? [] : queryAll(liteSel, "liteToggle");
  const syncLiteButtons = () => {
    const on = isLite();
    for (const btn of liteButtons) {
      btn.setAttribute("aria-pressed", String(on));
      const title = on ? btn.dataset.lgTitleOn : btn.dataset.lgTitleOff;
      if (title) {
        btn.title = title;
        btn.setAttribute("aria-label", title);
      }
    }
  };
  const onLiteClick = () => setLite(!isLite());
  for (const btn of liteButtons) btn.addEventListener("click", onLiteClick);
  document.addEventListener(EVT.lite, syncLiteButtons);
  document.addEventListener(EVT.full, syncLiteButtons);
  syncLiteButtons();

  let destroyed = false;
  let liteTimer = 0;
  const apply = () => {
    if (!destroyed) engines.forEach((e) => e.apply());
  };
  const onLite = () => {
    clearTimeout(liteTimer);
    liteTimer = window.setTimeout(apply, LITE_FADE);
  };

  if (engines.length) {
    reduce.addEventListener("change", apply);
    // Going lite: take the refraction down once it has faded out
    document.addEventListener(EVT.lite, onLite);
    // Leaving lite by hand: back at once
    document.addEventListener(EVT.full, apply);
    apply();
  }

  return {
    mode,
    cursor,
    add(el) {
      if (destroyed) return;
      light.add(el);
      if (el.matches(refractSel)) route(el)?.add(el);
    },
    remove(el) {
      if (destroyed) return;
      light.remove(el);
      engines.forEach((e) => e.remove(el));
    },
    refresh() {
      if (destroyed) return;
      engines.forEach((e) => e.invalidate());
      cursor?.refresh();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const btn of liteButtons) btn.removeEventListener("click", onLiteClick);
      document.removeEventListener(EVT.lite, syncLiteButtons);
      document.removeEventListener(EVT.full, syncLiteButtons);
      clearTimeout(liteTimer);
      liteTimer = 0;
      if (engines.length) {
        reduce.removeEventListener("change", apply);
        document.removeEventListener(EVT.lite, onLite);
        document.removeEventListener(EVT.full, apply);
      }
      if (wide && onWideChange) wide.removeEventListener("change", onWideChange);
      for (const e of engines) e.destroy();
      engines.length = 0;
      cursor?.destroy();
      light.destroy();
      overscroll?.destroy();
      perf?.destroy();
      for (const c of addedClasses) root.classList.remove(c);
      addedClasses.length = 0;
    },
    setLite,
    isLite,
  };
}

