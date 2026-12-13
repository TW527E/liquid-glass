// Configurable glass does not require any host classes or an open shadow root.
import { EVT, syncScrollRoots } from "./env";
import { compositeWindow, placeComposite, type CompositePool } from "./composite";
import { BAND } from "./optics";
import { acquireRenderer, fitBudget, parseColor, releaseRenderer, SCROLL_IDLE, type Renderer, type Source } from "./gl";
import { Wallpaper, type BackgroundOptions } from "./wallpaper";

export type Reason =
  | "reduced-transparency" | "forced-colors" | "backdrop-unavailable"
  | "manual-lite" | "performance-lite" | "manual-move" | "performance-move"
  | "image-unavailable" | "image-security" | "webgl-unavailable"
  | "composite-unfit" | "composite-budget"
  | "context-lost" | "software-gpu" | "not-visible";

export interface GlassState {
  renderer: "composite" | "gl" | "backdrop" | "mirror" | "blur" | "solid" | "off";
  reason?: Reason;
  /** Whether this surface hides its rim during movement. */
  fade?: boolean;
}

export type StateCallback = (state: GlassState, el: HTMLElement) => void;

export interface SurfaceOptions {
  blur?: number;
  opacity?: number;
  tint?: readonly number[] | string;
  radius?: number;
  inset?: number;
  highlight?: boolean;
  compactEdges?: boolean;
  /** Local extensions are clipped by the host's overflow. */
  extendTop?: number | (() => number);
  zIndex?: number;
  /** Local layers isolate the host and make static hosts relative until remove() or destroy(). */
  local?: boolean;
  onState?: StateCallback;
}

function ancestors(el: HTMLElement) {
  const parents: Element[] = [];
  let node: Element = el;
  for (;;) {
    const tree = node.getRootNode();
    const parent: Element | null = node.assignedSlot ?? node.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
    if (!parent || parent === document.body) break;
    parents.push(parent);
    node = parent;
  }
  return parents;
}

function measure(el: HTMLElement, opts: SurfaceOptions, vw: number, vh: number, local: boolean, extra: number) {
  const own = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  if (!el.isConnected || !own.width || !own.height || style.visibility === "hidden") return;
  const sx = local && el.offsetWidth ? own.width / el.offsetWidth : 1;
  const sy = local && el.offsetHeight ? own.height / el.offsetHeight : 1;
  const inset = opts.inset ?? 0;
  const rect = new DOMRect(own.left + inset, own.top + inset - extra, own.width - 2 * inset, own.height - 2 * inset + extra);
  let left = Math.max(0, rect.left);
  let top = Math.max(0, rect.top);
  let right = Math.min(vw, rect.right);
  let bottom = Math.min(vh, rect.bottom);
  // A local layer extending under a border or scrollbar would enlarge its own scroll range.
  if (local && style.overflowX !== "visible") {
    left = Math.max(left, own.left + el.clientLeft * sx);
    right = Math.min(right, own.left + (el.clientLeft + el.clientWidth) * sx);
  }
  if (local && style.overflowY !== "visible") {
    top = Math.max(top, own.top + el.clientTop * sy);
    bottom = Math.min(bottom, own.top + (el.clientTop + el.clientHeight) * sy);
  }
  // Overflow clips in a shadow host or a nested scroller are smaller than the viewport.
  let clipped = false;
  if (!el.matches(":modal, [popover]") && style.position !== "fixed") {
    for (const parent of ancestors(el)) {
      const style = getComputedStyle(parent);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const box = parent.getBoundingClientRect();
        if (style.overflowX !== "visible") {
          clipped ||= rect.left < box.left + parent.clientLeft || rect.right > box.left + parent.clientLeft + parent.clientWidth;
          left = Math.max(left, box.left + parent.clientLeft);
          right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth);
        }
        if (style.overflowY !== "visible") {
          clipped ||= rect.top < box.top + parent.clientTop || rect.bottom > box.top + parent.clientTop + parent.clientHeight;
          top = Math.max(top, box.top + parent.clientTop);
          bottom = Math.min(bottom, box.top + parent.clientTop + parent.clientHeight);
        }
      }
      if (style.position === "fixed" || parent.matches(":modal, [popover]")) break;
    }
  }
  if (left >= right || top >= bottom || rect.width <= 0 || rect.height <= 0) return;
  return { own, rect, left, top, width: right - left, height: bottom - top, sx, sy, style, clipped };
}

type Pane = ReturnType<CompositePool["create"]>;

// Configured surfaces can be inside a closed shadow root without the library stylesheet.
function wallpaperPane(pool: CompositePool, el: HTMLElement, layer: HTMLElement) {
  const box = document.createElement("div");
  box.style.cssText = "position:absolute;overflow:hidden;visibility:hidden;transform-origin:0 0";
  layer.append(box);
  const pane = pool.create(el, box);
  for (const { wrap, view, track, map } of [pane.frost, pane.sharp]) {
    wrap.style.cssText = "position:absolute;inset:0 auto 0 0;width:200%;mask-size:50% 100%;mask-repeat:no-repeat";
    view.style.cssText = "position:absolute;inset:0 50% 0 0;overflow:hidden";
    track.replaceChildren();
    track.style.cssText = "position:absolute;will-change:auto;background:transparent no-repeat fixed";
    map.style.cssText = "position:absolute;top:0;left:50%;width:50%;height:100%;max-width:none";
  }
  pane.scrim.style.cssText = "position:absolute;inset:0;transition:none";
  pane.spec.style.cssText = "position:absolute;inset:0;background-size:100% 100%;mix-blend-mode:plus-lighter";
  return pane;
}

class Surface {
  private layer = document.createElement("div");
  private canvas?: HTMLCanvasElement;
  private pane?: Pane;
  private image?: Promise<string>;
  private failed?: { wall: Wallpaper; src: string; dpr: number };
  private extra = 0;
  private nextExtra?: number;
  private followsScroll = true;
  private projection?: Source;
  usesGl = false;
  private geometry = "";
  private edges = "";
  private painted = "";
  private source?: Source;
  private timer = 0;
  private restore: (() => void)[] = [];

  constructor(readonly el: HTMLElement, public options: SurfaceOptions, private wake: () => void, private pool?: CompositePool) {
    // A document-level layer cannot paint over a top-layer element.
    const local = !!el.closest("dialog, [popover]") ||
      (options.local ?? (el.getRootNode() instanceof ShadowRoot || el.matches(".lg-glass")));
    const style = getComputedStyle(el);
    const set = (name: string, value: string) => {
      const old = el.style.getPropertyValue(name);
      const priority = el.style.getPropertyPriority(name);
      el.style.setProperty(name, value);
      this.restore.push(() => {
        if (el.style.getPropertyValue(name) === value) el.style.setProperty(name, old, priority);
      });
    };
    if (local) {
      if (style.position === "static") set("position", "relative");
      if (style.isolation !== "isolate") set("isolation", "isolate");
    }
    this.layer.className = "lg-surface";
    this.layer.setAttribute("aria-hidden", "true");
    this.layer.style.cssText = `position:${local ? "absolute" : "fixed"};pointer-events:none;overflow:hidden;isolation:isolate;box-sizing:border-box;`;
    (local ? el : document.body).prepend(this.layer);
    el.dataset.lgSurface = "";
    this.update(options);
  }

  update(options: SurfaceOptions) {
    this.options = options;
    this.failed = undefined;
    if (options.highlight === false) this.el.dataset.lgHighlight = "off";
    else delete this.el.dataset.lgHighlight;
    this.layer.style.zIndex = String(options.zIndex ?? -1);
    this.painted = "";
  }

  private clear() {
    this.canvas?.remove();
    this.canvas = this.source = undefined;
    this.painted = "";
  }

  private dropPane() {
    if (!this.pane) return;
    this.pool!.remove(this.pane);
    this.pane = this.image = this.projection = undefined;
  }

  private composite(wall: Wallpaper, box: DOMRectReadOnly, m: NonNullable<ReturnType<typeof measure>>,
    radius: number, blur: number, tint: string): Reason | undefined {
    const { el, layer, options, pool } = this;
    const { own, rect } = m;
    const local = layer.parentElement === el;
    const src = wall.img.currentSrc || wall.img.src;
    if (!pool || (this.failed?.wall === wall && this.failed.src === src && this.failed.dpr === devicePixelRatio)) return "composite-unfit";
    this.failed = undefined;
    const crop = compositeWindow(rect, radius);
    const { w, h, x, y } = crop;
    const pane = this.pane ??= wallpaperPane(pool, el, layer);
    const show = () => {
      pane.box.style.visibility = "visible";
      layer.style.backdropFilter = "none";
      layer.style.setProperty("-webkit-backdrop-filter", "none");
    };
    const fail = () => {
      this.failed = { wall, src, dpr: devicePixelRatio };
      this.wake();
    };
    const reason = pool.shape(pane, w, h, radius, !!options.compactEdges, ok => {
      if (!ok) fail();
      else if (pane.frost.track.style.backgroundImage.startsWith("url(")) show();
    });
    if (reason) return reason;
    const source = wall.sample(undefined, tint, box.width, box.height);
    if (typeof source === "string") return source;
    this.projection = source;
    if (this.image !== source.url) {
      this.image = source.url;
      pane.box.style.visibility = "hidden";
      pane.frost.track.style.backgroundImage = pane.sharp.track.style.backgroundImage = "none";
      source.url!.then(url => {
        if (!pane.alive || this.image !== source.url) return;
        if (!url) return fail();
        pane.frost.track.style.backgroundImage = pane.sharp.track.style.backgroundImage = `url(${url})`;
        if (pane.staticsKey) show();
      });
    }
    const scaled = local && (Math.abs(own.width - el.offsetWidth) > 0.51 || Math.abs(own.height - el.offsetHeight) > 0.51);
    this.followsScroll = scaled || (!local && m.clipped);
    const px = rect.left + x, py = rect.top + y;
    let inverse = true;
    if (!this.followsScroll) {
      // An absolute layer in the scrollport must never enlarge the scrolling area.
      const left = local ? rect.left - own.left - el.clientLeft : rect.left;
      const top = local ? rect.top - own.top - el.clientTop : rect.top;
      inverse = placeComposite(pane, layer, rect, box, crop, left, top);
      pane.box.style.transform = "none";
      layer.style.clipPath = `inset(0 round ${radius}px)`;
      layer.style.display = "block";
      this.geometry = "";
    } else {
      for (const anim of pane.anims) anim.cancel();
      pane.anims = [];
      pane.box.style.left = `${(px - m.left) / m.sx}px`;
      pane.box.style.top = `${(py - m.top) / m.sy}px`;
      pane.box.style.transform = `scale(${1 / m.sx},${1 / m.sy})`;
    }
    pane.box.style.width = `${w}px`;
    pane.box.style.height = `${h}px`;
    for (const copy of [pane.frost, pane.sharp]) {
      const pad = copy === pane.frost ? Math.ceil(blur * 3) : 0;
      const track = copy.track.style;
      if (this.followsScroll) {
        track.width = `${box.width}px`;
        track.height = `${box.height}px`;
        track.translate = `${box.left - px}px ${box.top - py}px`;
      }
      track.inset = inverse ? "0 auto auto 0" : `${-pad}px`;
      track.backgroundAttachment = inverse ? "scroll" : "fixed";
      track.backgroundSize = `${box.width}px ${box.height}px`;
      track.backgroundPosition = inverse ? "0 0" : `${box.left}px ${box.top}px`;
    }
    pane.frost.track.style.filter = `blur(${blur}px) saturate(180%)`;
    pane.scrim.style.backgroundColor = layer.style.backgroundColor;
    pane.spec.style.display = options.highlight === false ? "none" : "block";
  }

  affectedBy(target: EventTarget | null) {
    if (typeof this.options.extendTop === "function") return true;
    return this.followsScroll && (!(target instanceof Element) || target === this.el || ancestors(this.el).includes(target));
  }

  needsScroll() {
    const { extendTop } = this.options;
    if (this.followsScroll) return true;
    if (typeof extendTop !== "function") return false;
    const next = Math.max(0, extendTop());
    if (next === this.extra) return false;
    this.nextExtra = next;
    return true;
  }

  retain(wall: Wallpaper | null) {
    const source = this.projection ?? this.source;
    if (source) wall?.retain(source);
  }

  draw(wall: Wallpaper | null, getRenderer: () => Renderer | null, current: (gl: boolean) => GlassState,
    vw: number, vh: number, box: DOMRectReadOnly): GlassState {
    const { el, layer, options: opts } = this;
    const local = layer.parentElement === el;
    this.followsScroll = true;
    this.usesGl = false;
    this.extra = this.nextExtra ?? Math.max(0, typeof opts.extendTop === "function" ? opts.extendTop() : opts.extendTop ?? 0);
    this.nextExtra = undefined;
    const m = measure(el, opts, vw, vh, local, this.extra);
    if (!m) {
      this.followsScroll = !this.pool;
      this.dropPane();
      this.clear();
      layer.style.display = "none";
      this.geometry = this.edges = "";
      return { renderer: "off", reason: "not-visible" };
    }
    let state = current(el.dataset.lgEngine === "gl");
    const { own, rect, left, top, width, height, sx, sy, style } = m;
    const radius = Math.max(0, Math.min(rect.width / 2, rect.height / 2,
      (opts.radius ?? (parseFloat(style.borderTopLeftRadius) || 0)) * Math.min(sx, sy)));
    const blur = Math.max(0, Math.min(64, opts.blur ?? (parseFloat(style.getPropertyValue("--lg-blur")) || 14)));
    const tint = typeof opts.tint === "string" ? opts.tint : `rgb(${(opts.tint ?? [255, 255, 255]).join(" ")})`;
    const opacity = Math.max(0, Math.min(1, opts.opacity ?? 0.38));
    const solid = state.renderer === "solid";
    layer.style.backgroundColor = state.reason === "forced-colors" ? "Canvas"
      : solid ? tint : `color-mix(in srgb, ${tint} ${opacity * 100}%, transparent)`;

    if (state.renderer === "composite" && wall) {
      const reason = this.composite(wall, box, m, radius, blur, tint);
      if (reason === "composite-unfit" || reason === "composite-budget") {
        state = current(true);
        if (state.renderer === "gl") state.reason = reason;
      } else if (reason) state = { renderer: "blur", reason };
    }
    const ready = state.renderer === "composite" && this.pane?.box.style.visibility === "visible";
    const filter = solid || ready ? "none" : `blur(${blur}px) saturate(180%)`;
    layer.style.backdropFilter = filter;
    layer.style.setProperty("-webkit-backdrop-filter", filter);
    if (state.renderer === "composite" && !this.followsScroll) {
      this.clear();
      return state;
    }
    const x = local ? (left - own.left) / sx - el.clientLeft + el.scrollLeft : left;
    const y = local ? (top - own.top) / sy - el.clientTop + el.scrollTop : top;
    // Compensate local scroll offsets even when the pane itself stays fixed on screen.
    const key = [rect.x, rect.y, rect.width, rect.height, left, top, width, height, radius, sx, sy, x, y].join();
    if (key !== this.geometry) {
      this.geometry = key;
      layer.style.display = "block";
      layer.style.left = `${x}px`;
      layer.style.top = `${y}px`;
      layer.style.width = `${width / sx}px`;
      layer.style.height = `${height / sy}px`;
      // Keep real rounded corners even where the visible window cuts through one.
      layer.style.clipPath = `inset(${(rect.top - top) / sy}px ${(left + width - rect.right) / sx}px ${(top + height - rect.bottom) / sy}px ${(rect.left - left) / sx}px round ${radius / sx}px / ${radius / sy}px)`;
    }
    if (state.renderer === "composite") {
      this.clear();
      return state;
    }
    this.followsScroll = true;
    this.dropPane();
    this.usesGl = state.renderer === "gl";
    const renderer = state.renderer === "gl" ? getRenderer() : null;
    if (state.renderer === "gl" && (!renderer || renderer.lost)) {
      state = { renderer: "blur", reason: renderer ? "context-lost" : "webgl-unavailable" };
    }

    // Only visible edges and their positions relative to the wallpaper affect the sample.
    const margin = BAND + radius;
    const edges = [left - box.left, top - box.top, width, height, radius, box.width, box.height,
      Math.max(rect.left - left, -margin), Math.max(rect.top - top, -margin),
      Math.min(rect.right - left, width + margin), Math.min(rect.bottom - top, height + margin)].join();
    const moved = this.edges !== edges;
    this.edges = edges;
    if (state.fade && moved && this.canvas) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.wake();
      }, SCROLL_IDLE);
    } else if (!state.fade && this.timer) {
      clearTimeout(this.timer);
      this.timer = 0;
    }

    if (state.renderer === "gl" && renderer && wall) {
      if (this.timer && this.canvas) {
        this.canvas.style.opacity = "0";
        if (this.source) wall.retain(this.source);
        return state;
      }
      const source = wall.sample(blur, tint, box.width, box.height);
      if (typeof source === "string") state = { renderer: "blur", reason: source };
      else {
        const paint = `${edges}|${blur}`;
        if (this.source !== source || this.painted !== paint) {
          const [r, g, b, a] = parseColor(tint);
          renderer.beginFrame({
            u: [1 / box.width, 0, -box.left / box.width],
            v: [0, 1 / box.height, -box.top / box.height],
            page: [0, 0, 0, 1],
            scrim: [r, g, b, a * opacity],
          });
          const bound = renderer.bind(source, blur);
          if (bound === "ok") {
            if (!this.canvas) {
              this.canvas = document.createElement("canvas");
              this.canvas.className = "lg-refract__canvas";
              this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;max-width:none;pointer-events:none";
              layer.append(this.canvas);
            }
            const ratio = Math.min(devicePixelRatio || 1, 2);
            const [w, h] = fitBudget(width * ratio, height * ratio, renderer.maxTex, 4_194_304);
            if (this.canvas.width !== w) this.canvas.width = w;
            if (this.canvas.height !== h) this.canvas.height = h;
            const scale = w / width;
            const ctx = this.canvas.getContext("2d")!;
            renderer.copy(ctx, rect, rect.width, rect.height, radius, scale,
              (left - rect.left) * scale, (top - rect.top) * scale, 1, true, opts.compactEdges, opts.highlight);
            this.source = source;
            this.painted = paint;
          } else state = { renderer: "blur", reason: bound };
        }
      }
    }
    if (state.renderer !== "gl") this.clear();
    if (this.canvas) {
      this.canvas.style.opacity = this.timer ? "0" : "1";
    }
    return state;
  }

  destroy() {
    clearTimeout(this.timer);
    this.dropPane();
    this.layer.remove();
    delete this.el.dataset.lgSurface;
    delete this.el.dataset.lgHighlight;
    this.restore.forEach(restore => restore());
  }
}

export function initSurfaces(
  background: BackgroundOptions | null,
  current: (gl: boolean) => GlassState,
  pool: CompositePool | undefined,
  emit: StateCallback,
  activity: () => void,
) {
  const panes = new Map<HTMLElement, Surface>();
  const roots = new Set<ShadowRoot | Window>();
  let renderer: Renderer | null = null;
  let wall = background && new Wallpaper(background, wake);
  let raf = 0;
  const moving = new Set<Element>();
  const resize = new ResizeObserver(wake);
  const visible = pool ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      const pane = panes.get(entry.target as HTMLElement);
      if (pane) dirty.add(pane);
    }
    schedule();
  }) : null;
  if (pool) resize.observe(document.documentElement);
  const contextChange = () => apply();
  function apply(only?: Set<Surface>) {
    const { clientWidth: vw, clientHeight: vh } = document.documentElement;
    const box = wall?.bounds() ?? new DOMRect(0, 0, vw, vh);
    const unavailable = !wall?.img.complete || !wall.img.naturalWidth || !box.width || !box.height;
    const state = (gl: boolean): GlassState => {
      const next = current(gl);
      if (unavailable && (next.renderer === "gl" || next.renderer === "composite")) {
        return { renderer: "blur", reason: "image-unavailable" };
      }
      return next;
    };
    let needsGl = false;
    const getRenderer = () => {
      needsGl = true;
      return renderer ??= acquireRenderer(contextChange);
    };
    const changes: [GlassState, HTMLElement][] = [];
    for (const [el, pane] of panes) {
      if (!only || only.has(pane)) changes.push([pane.draw(wall, getRenderer, state, vw, vh, box), el]);
      else {
        pane.retain(wall);
        needsGl ||= pane.usesGl;
      }
    }
    if (!needsGl && renderer) {
      releaseRenderer(contextChange);
      renderer = null;
    }
    wall?.endFrame();
    for (const [next, el] of changes) emit(next, el);
    for (const el of moving) {
      if (!el.isConnected || !el.getAnimations().some(a => a.playState === "running")) moving.delete(el);
    }
    if (moving.size) wake();
  }
  // A host callback may measure layout. Evaluate it once per frame and redraw
  // just the panes whose extension changed or whose renderer needs scroll updates.
  const dirty = new Set<Surface>();
  const scrolling = new Set<Surface>();
  let all = false;
  function schedule() {
    if (!panes.size || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const full = all;
      all = false;
      if (!full) for (const pane of scrolling) if (pane.needsScroll()) dirty.add(pane);
      scrolling.clear();
      if (full || dirty.size) apply(full ? undefined : dirty);
      dirty.clear();
    });
  }
  function wake() {
    all = true;
    schedule();
  }
  function scroll(event: Event) {
    activity();
    for (const pane of panes.values()) if (pane.affectedBy(event.target)) scrolling.add(pane);
    if (scrolling.size) schedule();
  }
  function motion(event: Event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    for (const el of panes.keys()) {
      if (target === el || ancestors(el).includes(target)) {
        moving.add(target);
        wake();
        return;
      }
    }
  }
  function listen(root: ShadowRoot | Window, active: boolean) {
    const events = ["transitionrun", "animationstart"] as const;
    if (active) {
      root.addEventListener("scroll", scroll, { capture: true, passive: true });
      for (const event of events) root.addEventListener(event, motion, true);
    } else {
      root.removeEventListener("scroll", scroll, true);
      for (const event of events) root.removeEventListener(event, motion, true);
    }
  }
  const syncRoots = () => syncScrollRoots(roots, panes.keys(), listen);
  window.addEventListener("resize", wake);
  window.addEventListener(EVT.shift, scroll);

  return {
    apply,
    get hasGl() { return !!renderer; },
    add(el: HTMLElement, options: SurfaceOptions) {
      const existing = panes.get(el);
      if (existing && existing.options.local === options.local) existing.update(options);
      else {
        if (existing) scrolling.delete(existing);
        existing?.destroy();
        panes.set(el, new Surface(el, options, wake, pool));
        resize.observe(el);
        visible?.observe(el);
      }
      syncRoots();
      apply();
    },
    remove(el: HTMLElement) {
      const pane = panes.get(el);
      if (!pane) return;
      scrolling.delete(pane);
      dirty.delete(pane);
      pane.destroy();
      panes.delete(el);
      moving.delete(el);
      if (!panes.size) moving.clear();
      resize.unobserve(el);
      visible?.unobserve(el);
      syncRoots();
      apply();
    },
    setBackground(options: BackgroundOptions) {
      wall?.destroy();
      wall = new Wallpaper(options, wake);
      apply();
    },
    destroy() {
      for (const pane of panes.values()) pane.destroy();
      panes.clear();
      moving.clear();
      syncRoots();
      resize.disconnect();
      visible?.disconnect();
      cancelAnimationFrame(raf);
      dirty.clear();
      scrolling.clear();
      window.removeEventListener("resize", wake);
      window.removeEventListener(EVT.shift, scroll);
      wall?.destroy();
      releaseRenderer(contextChange);
    },
  };
}
