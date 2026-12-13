// @tw527e/liquid-glass — glass cards over a single background image.
//
// Picks the best path the browser supports:
// - Chromium and Firefox: compositor glass (composite.ts). Scroll-driven copies and SVG filters, so the
//   compositor keeps the glass on the background while scrolling.
// - WebGL (almost everywhere, phones included): gl.ts, with dispersion and the rim highlight.
// - No WebGL, wide screens: SVG displacement filters (svg.ts), via backdrop-filter in Chromium
//   or a filtered copy of the background in Safari and Firefox.
// - No real GPU (software rendering), lite mode, or prefers-reduced-transparency: plain CSS
//   frosted glass. Refraction drawn on the CPU costs more than it is worth.

import { checkAdapter, CLS, glSupported, hardwareGpu, isChromium, isFirefox, root } from "./env";
import { createCompositePool, compositeSupported, initComposite } from "./composite";
import { initCursor, type CursorHandle, type CursorOptions } from "./cursor";
import { initGlass, type Background } from "./gl";
import { initPointerLight } from "./light";
import { initOverscroll } from "./overscroll";
import { initPerf, manualLite, setLite, type PerfOptions, type Tier } from "./perf";
import { initSurfaces, type GlassState, type Reason, type StateCallback, type SurfaceOptions } from "./surfaces";
import type { BackgroundOptions } from "./wallpaper";
import { initSvg } from "./svg";

export { preload, showBackground } from "./background";
export {
  initCursor,
  type CursorEffect,
  type CursorHandle,
  type CursorOptions,
  type CursorResolveResult,
} from "./cursor";
export { isLite, perfChoice, setLite } from "./perf";
export { CLS, EVT } from "./env";
export * as optics from "./optics";
export { componentsCss, css, injectStyles, liquidGlassCss, type InjectStylesOptions } from "./styles";

export type { PerfOptions, Tier, BackgroundOptions, GlassState, Reason, StateCallback, SurfaceOptions };
export type ReducedTransparency = "respect" | "ignore";

export interface LiquidGlassOptions {
  /** The fixed background container: `.lg-bg` holding `img.lg-bg__img` and `.lg-bg__scrim`. Default: `.lg-bg`. */
  background?: HTMLElement | string | BackgroundOptions;
  reducedTransparency?: ReducedTransparency;
  tier?: Tier;
  onState?: StateCallback;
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
   * frames do this anyway (see perf). For auto-tier configured surfaces, this sets fade without
   * reporting a manual tier change.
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
  /** Options opt into glass even without matching the selectors. */
  add(el: HTMLElement, options?: SurfaceOptions): void;
  update(el: HTMLElement, options: SurfaceOptions): void;
  setBackground(background: BackgroundOptions): void;
  setReducedTransparency(value: ReducedTransparency): void;
  setTier(tier: Tier): void;
  resetPerformance(): void;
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

// Mirror active engines to the old root classes without letting one destroy() remove another's.
const owners = new Map<string, number>();
const handled = new WeakSet<Event>();

export function createLiquidGlass(options: LiquidGlassOptions = {}): LiquidGlass {
  // Validate all options before registering any global listeners or observers
  const glassSel = options.glass ?? ".lg-glass";
  const refractSel = options.refract ?? "[data-lg-refract]";
  const want = options.engine ?? "auto";
  if (!ENGINES.has(want)) throw new TypeError(`Invalid engine option: ${String(want)}`);
  const lit = new Set(queryAll(glassSel, "glass"));
  const targets = new Set(queryAll(refractSel, "refract"));
  const page = options.overscroll === null ? null : pickElement(options.overscroll, null, "overscroll");
  const input = options.background;
  let wallpaper = input && typeof input === "object" && "image" in input ? input : null;
  const bgRoot = wallpaper ? null : pickElement(input as HTMLElement | string | undefined, ".lg-bg", "background");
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

  let tier = options.tier ?? "auto";
  let reduced = options.reducedTransparency ?? "respect";
  let destroyed = false;
  let liteTimer = 0;
  let moveTimer = 0;
  let light = lit.size ? initPointerLight(lit) : null;
  const overscroll = page ? initOverscroll(page) : null;
  const reduce = window.matchMedia("(prefers-reduced-transparency: reduce)");
  const forced = window.matchMedia("(forced-colors: active)");
  const wide = window.matchMedia("(min-width: 960px)");
  // Polling matches inside a rendering loop can consume a media change before its event fires.
  let reducing = reduce.matches;
  let contrast = forced.matches;
  const backdrop = CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
  // Neither probing a driver nor preparing frost may open WebGL for a compositor-only page.
  const canComposite = (want === "composite" || (want === "auto" && (isChromium() || isFirefox()))) && compositeSupported();
  const pool = canComposite ? createCompositePool() : undefined;
  const software = (probe: boolean) => want === "auto" && hardwareGpu(probe) === false;
  const canGl = want !== "svg" && (canComposite || (!software(true) && glSupported()));
  const primary = canComposite ? "composite" : canGl ? "gl" : "css";
  let mode: LiquidGlass["mode"] = wallpaper ? primary : "css";
  type Engine = ReturnType<typeof initGlass>;
  const engines: Engine[] = [];
  const addedClasses = new Set<string>();
  const addClasses = (...names: string[]) => {
    for (const c of names) {
      if (addedClasses.has(c) || (!owners.has(c) && root.classList.contains(c))) continue;
      root.classList.add(c);
      owners.set(c, (owners.get(c) ?? 0) + 1);
      addedClasses.add(c);
    }
  };
  const clearEngines = () => {
    for (const engine of engines) engine.destroy();
    engines.length = 0;
    for (const c of addedClasses) {
      const count = owners.get(c)! - 1;
      if (count) owners.set(c, count);
      else {
        owners.delete(c);
        root.classList.remove(c);
      }
    }
    addedClasses.clear();
  };
  const configured = new Map<HTMLElement, SurfaceOptions>();
  const states = new Map<HTMLElement, GlassState>();
  const failures = new Map<HTMLElement, Reason>();
  const fallback = new WeakMap<HTMLElement, Reason>();
  const emit = (state: GlassState, el: HTMLElement) => {
    const last = states.get(el);
    if (last?.renderer === state.renderer && last.reason === state.reason && last.fade === state.fade) return;
    states.set(el, state);
    options.onState?.(state, el);
    configured.get(el)?.onState?.(state, el);
  };
  const perf = initPerf(options.perf ?? {}, () => tier === "auto",
    () => !!surfaces?.hasGl || [...targets].some(el => el.dataset.lgPath === "gl"), () => apply(true));
  const lite = () => tier === "lite" || (tier === "auto" && (manualLite() || perf.level === 2));
  const move = () => tier === "move" || (tier === "auto" && perf.level === 1);
  const fade = () => move() || (tier === "auto" && !!options.fadeOnScroll);
  const solid = (): Reason | undefined => contrast ? "forced-colors"
    : reducing && reduced === "respect" ? "reduced-transparency"
    : !backdrop ? "backdrop-unavailable" : undefined;
  const full = { get matches() { return !solid() && !lite() && !software(false); } };
  function current(path: LiquidGlass["mode"], failure?: Reason): GlassState {
    const reason = solid();
    if (reason) return { renderer: "solid", reason };
    if (lite()) return { renderer: "blur", reason: tier === "lite" || manualLite() ? "manual-lite" : "performance-lite" };
    if (software(path === "gl")) return { renderer: "blur", reason: "software-gpu" };
    if (failure && failure !== "composite-unfit" && failure !== "composite-budget") return { renderer: "blur", reason: failure };
    if (path === "css") return { renderer: "blur", reason: "webgl-unavailable" };
    // The compositor keeps the rim on the wallpaper while moving, without redrawing a canvas.
    const state: GlassState = { renderer: path, fade: path === "gl" ? fade() : path !== "composite" && move() };
    if (failure) state.reason = failure;
    else if (move() && path !== "composite") state.reason = tier === "move" ? "manual-move" : "performance-move";
    return state;
  }

  let surfaces: ReturnType<typeof initSurfaces> | undefined;
  const custom = () => surfaces ??= initSurfaces(wallpaper ?? (img && { image: img }),
    gl => current(gl && canGl ? "gl" : primary), pool, emit, perf.wake);
  function configure(el: HTMLElement, opts: SurfaceOptions) {
    if (targets.delete(el)) {
      for (const engine of engines) engine.remove(el);
      visibility?.unobserve(el);
      failures.delete(el);
      fallback.delete(el);
      delete el.dataset.lgPath;
    }
    configured.set(el, opts);
    el.dataset.lgReduced = reduced;
    custom().add(el, opts);
  }

  function report(el: HTMLElement, bounds?: DOMRectReadOnly) {
    if (!options.onState || !targets.has(el) || destroyed) return;
    const rect = bounds ?? el.getBoundingClientRect();
    if (!el.isConnected || !rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight ||
        rect.right <= 0 || rect.left >= innerWidth) return emit({ renderer: "off", reason: "not-visible" }, el);
    const path = el.dataset.lgPath as LiquidGlass["mode"];
    const svgNarrow = !wide.matches && (path === "mirror" || path === "backdrop");
    const failure = !img?.complete || !img.naturalWidth ? "image-unavailable" : failures.get(el) ?? fallback.get(el);
    emit(current(svgNarrow ? "css" : path, failure), el);
  }
  const visibility = options.onState ? new IntersectionObserver(entries => {
    for (const entry of entries) report(entry.target as HTMLElement, entry.boundingClientRect);
  }) : null;
  let retryComposite: (() => void) | undefined;
  let dpr = devicePixelRatio;
  const resized = () => {
    if (dpr === devicePixelRatio) return;
    dpr = devicePixelRatio;
    retryComposite?.();
  };
  const imageChanged = () => {
    failures.clear();
    if (img?.naturalWidth) retryComposite?.();
    for (const el of targets) report(el);
  };
  img?.addEventListener("load", imageChanged);
  img?.addEventListener("error", imageChanged);
  const failure = (el: HTMLElement, reason?: Reason) => {
    if (reason) failures.set(el, reason);
    else failures.delete(el);
    report(el);
  };
  let route: (el: HTMLElement) => Engine | undefined = () => undefined;
  if (bgRoot && img && scrim) {
    const bg: Background = { root: bgRoot, img, scrim };
    let glEngine: Engine | undefined;
    let compEngine: Engine | undefined;
    const glTargets = new Set<HTMLElement>();
    const compTargets = new Set<HTMLElement>();

    const startGl = (): Engine => {
      glEngine = initGlass(bg, glTargets, full, { fadeOnScroll: fade, failure });
      engines.push(glEngine);
      if (!canComposite) mode = "gl";
      addClasses(CLS.liquid, CLS.gl);
      return glEngine;
    };
    if (pool) {
      for (const el of targets) (el.dataset.lgEngine === "gl" ? glTargets : compTargets).add(el);
      compEngine = initComposite(bg, compTargets, full, (el, reason) => {
        if (reason === "composite-unfit" || reason === "composite-budget") {
          compEngine!.remove(el);
          el.dataset.lgPath = "gl";
          fallback.set(el, reason);
          if (!software(true)) (glEngine ?? startGl()).add(el);
          return report(el);
        }
        failure(el, reason);
      }, pool);
      retryComposite = () => {
        for (const el of targets) {
          if (fallback.get(el) !== "composite-unfit") continue;
          fallback.delete(el);
          failures.delete(el);
          glEngine?.remove(el);
          el.dataset.lgPath = "composite";
          compEngine!.add(el);
          report(el);
        }
      };
      window.addEventListener("resize", resized);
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
        if (compEngine && el.dataset.lgEngine !== "gl") {
          el.dataset.lgPath = "composite";
          return compEngine;
        }
        el.dataset.lgPath = "gl";
        return glEngine ?? startGl();
      };
    } else if (mapsUrl && !software(false) && want !== "gl") {
      mode = isChromium() ? "backdrop" : "mirror";
      const wanted = { get matches() { return wide.matches && full.matches; } };
      const svg = initSvg(bg, mapsUrl, mode, new Set(targets), wanted);
      engines.push(svg);
      route = () => svg;
      addClasses(CLS.liquid, mode === "backdrop" ? CLS.backdrop : CLS.mirror);
    }
    for (const el of targets) el.dataset.lgPath = glTargets.has(el) ? "gl" : mode;
  }

  // Lite toggle buttons: the library switches lite mode and keeps them in step with it, the
  // automatic step-down included.
  const liteSel = options.liteToggle === undefined ? "[data-lg-lite-toggle]" : options.liteToggle;
  const liteButtons = liteSel === null ? [] : queryAll(liteSel, "liteToggle");
  const syncLiteButtons = () => {
    if (tier !== "auto") return;
    const on = lite();
    for (const btn of liteButtons) {
      btn.setAttribute("aria-pressed", String(on));
      const title = on ? btn.dataset.lgTitleOn : btn.dataset.lgTitleOff;
      if (title) {
        btn.title = title;
        btn.setAttribute("aria-label", title);
      }
    }
  };
  const onLiteClick = (event: Event) => {
    if (tier !== "auto" || handled.has(event)) return;
    handled.add(event);
    setLite(!lite());
  };
  for (const btn of liteButtons) btn.addEventListener("click", onLiteClick);

  function apply(animate = false) {
    if (destroyed) return;
    clearTimeout(liteTimer);
    syncLiteButtons();
    for (const el of lit) {
      if (!el.hasAttribute("data-lg-path") && !el.hasAttribute("data-lg-surface")) el.dataset.lgReduced = reduced;
    }
    for (const el of targets) {
      el.dataset.lgReduced = reduced;
      el.toggleAttribute("data-lg-lite", lite());
      if (!move()) delete el.dataset.lgMoving;
    }
    for (const el of configured.keys()) el.dataset.lgReduced = reduced;
    surfaces?.apply();
    const draw = () => engines.forEach(engine => engine.apply());
    if (animate && lite() && !solid()) liteTimer = window.setTimeout(draw, LITE_FADE);
    else draw();
    // The compositor may have handed a card over to WebGL during its first layout.
    if (options.onState) for (const el of targets) report(el);
  }
  const preference = () => {
    reducing = reduce.matches;
    contrast = forced.matches;
    apply();
  };
  function onScroll() {
    if (!move() || !full.matches || !targets.size) return;
    for (const el of targets) if (el.dataset.lgPath !== "composite") el.dataset.lgMoving = "";
    clearTimeout(moveTimer);
    moveTimer = window.setTimeout(() => {
      for (const el of targets) delete el.dataset.lgMoving;
    }, 140);
  }
  window.addEventListener("scroll", onScroll, { passive: true, capture: true });
  reduce.addEventListener("change", preference);
  forced.addEventListener("change", preference);
  wide.addEventListener("change", preference);
  for (const el of [...targets]) {
    if (wallpaper) configure(el, {});
    else visibility?.observe(el);
  }
  if (wallpaper) custom();
  if (canComposite && want === "auto") checkAdapter()?.then(() => {
    if (software(false)) apply();
  });
  apply();

  function remove(el: HTMLElement) {
    if (destroyed) return;
    if (!lit.has(el) && !targets.has(el) && !configured.has(el)) return;
    light?.remove(el);
    if (targets.delete(el)) for (const engine of engines) engine.remove(el);
    visibility?.unobserve(el);
    surfaces?.remove(el);
    if (states.has(el)) emit({ renderer: "off" }, el);
    configured.delete(el);
    states.delete(el);
    failures.delete(el);
    fallback.delete(el);
    delete el.dataset.lgPath;
    delete el.dataset.lgReduced;
    delete el.dataset.lgLite;
    delete el.dataset.lgMoving;
  }

  return {
    get mode() { return mode; },
    cursor,
    add(el, opts) {
      if (destroyed) return;
      if (opts || wallpaper) {
        configure(el, opts ?? {});
        return;
      }
      light ??= initPointerLight(lit);
      light.add(el);
      el.dataset.lgReduced = reduced;
      if (el.matches(refractSel)) {
        targets.add(el);
        el.dataset.lgPath = mode;
        el.toggleAttribute("data-lg-lite", lite());
        visibility?.observe(el);
        route(el)?.add(el);
        report(el);
      }
    },
    update(el, opts) {
      if (!destroyed) configure(el, { ...configured.get(el), ...opts });
    },
    remove,
    setBackground(background) {
      if (destroyed) return;
      wallpaper = background;
      window.removeEventListener("resize", resized);
      img?.removeEventListener("load", imageChanged);
      img?.removeEventListener("error", imageChanged);
      clearEngines();
      mode = primary;
      surfaces?.setBackground(background);
      for (const el of [...targets]) configure(el, {});
      custom();
    },
    setTier(value) {
      if (destroyed) return;
      tier = value;
      perf.sync();
      apply();
    },
    setReducedTransparency(value) {
      if (destroyed) return;
      reduced = value;
      apply();
    },
    resetPerformance() {
      if (!destroyed) perf.reset();
    },
    refresh() {
      if (destroyed) return;
      engines.forEach(engine => engine.invalidate());
      surfaces?.apply();
      cursor?.refresh();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const btn of liteButtons) btn.removeEventListener("click", onLiteClick);
      clearTimeout(liteTimer);
      clearTimeout(moveTimer);
      window.removeEventListener("scroll", onScroll, true);
      reduce.removeEventListener("change", preference);
      forced.removeEventListener("change", preference);
      wide.removeEventListener("change", preference);
      window.removeEventListener("resize", resized);
      img?.removeEventListener("load", imageChanged);
      img?.removeEventListener("error", imageChanged);
      visibility?.disconnect();
      surfaces?.destroy();
      for (const el of new Set([...lit, ...targets, ...configured.keys()])) {
        if (!targets.has(el) && !configured.has(el) && (el.dataset.lgPath || el.hasAttribute("data-lg-surface"))) continue;
        delete el.dataset.lgPath;
        delete el.dataset.lgReduced;
        delete el.dataset.lgLite;
        delete el.dataset.lgMoving;
      }
      clearEngines();
      pool?.destroy();
      targets.clear();
      for (const el of states.keys()) emit({ renderer: "off" }, el);
      configured.clear();
      states.clear();
      failures.clear();
      cursor?.destroy();
      light?.destroy();
      overscroll?.destroy();
      perf.destroy();
    },
    setLite,
    isLite: lite,
  };
}
