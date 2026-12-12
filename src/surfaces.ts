// Configurable glass does not require any host classes or an open shadow root.
import { EVT } from "./env";
import { BAND } from "./optics";
import { acquireRenderer, fitBudget, parseColor, releaseRenderer, SCROLL_IDLE, type Renderer, type Source } from "./gl";
import { Wallpaper, type BackgroundOptions } from "./wallpaper";

export type Reason =
  | "reduced-transparency" | "forced-colors" | "backdrop-unavailable"
  | "manual-lite" | "performance-lite" | "manual-move" | "performance-move"
  | "image-unavailable" | "image-security" | "webgl-unavailable"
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

function measure(el: HTMLElement, opts: SurfaceOptions, vw: number, vh: number, local: boolean) {
  const own = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  if (!el.isConnected || !own.width || !own.height || style.visibility === "hidden") return;
  const sx = local && el.offsetWidth ? own.width / el.offsetWidth : 1;
  const sy = local && el.offsetHeight ? own.height / el.offsetHeight : 1;
  const inset = opts.inset ?? 0;
  const extra = Math.max(0, typeof opts.extendTop === "function" ? opts.extendTop() : opts.extendTop ?? 0);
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
  if (!el.matches(":modal") && style.position !== "fixed") {
    for (const parent of ancestors(el)) {
      const style = getComputedStyle(parent);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const box = parent.getBoundingClientRect();
        if (style.overflowX !== "visible") {
          left = Math.max(left, box.left + parent.clientLeft);
          right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth);
        }
        if (style.overflowY !== "visible") {
          top = Math.max(top, box.top + parent.clientTop);
          bottom = Math.min(bottom, box.top + parent.clientTop + parent.clientHeight);
        }
      }
      if (style.position === "fixed" || parent.matches(":modal")) break;
    }
  }
  if (left >= right || top >= bottom || rect.width <= 0 || rect.height <= 0) return;
  return { own, rect, left, top, width: right - left, height: bottom - top, sx, sy, style };
}

class Surface {
  private layer = document.createElement("div");
  private canvas?: HTMLCanvasElement;
  private geometry = "";
  private edges = "";
  private painted = "";
  private source?: Source;
  private timer = 0;
  private restore: (() => void)[] = [];

  constructor(readonly el: HTMLElement, public options: SurfaceOptions, private wake: () => void) {
    const local = options.local ?? (el.getRootNode() instanceof ShadowRoot || !!el.closest("dialog") || el.matches(".lg-glass"));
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

  draw(wall: Wallpaper | null, renderer: Renderer | null, state: GlassState, vw: number, vh: number, box: DOMRectReadOnly): GlassState {
    const { el, layer, options: opts } = this;
    const local = layer.parentElement === el;
    const m = measure(el, opts, vw, vh, local);
    if (!m) {
      this.clear();
      layer.style.display = "none";
      this.geometry = this.edges = "";
      return { renderer: "off", reason: "not-visible" };
    }
    const { own, rect, left, top, width, height, sx, sy, style } = m;
    const radius = Math.max(0, Math.min(rect.width / 2, rect.height / 2,
      (opts.radius ?? (parseFloat(style.borderTopLeftRadius) || 0)) * Math.min(sx, sy)));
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
    const blur = Math.max(0, Math.min(64, opts.blur ?? (parseFloat(style.getPropertyValue("--lg-blur")) || 14)));
    const tint = typeof opts.tint === "string" ? opts.tint : `rgb(${(opts.tint ?? [255, 255, 255]).join(" ")})`;
    const opacity = Math.max(0, Math.min(1, opts.opacity ?? 0.38));
    const solid = state.renderer === "solid";
    const filter = solid ? "none" : `blur(${blur}px) saturate(180%)`;
    layer.style.backdropFilter = filter;
    layer.style.setProperty("-webkit-backdrop-filter", filter);
    layer.style.backgroundColor = state.reason === "forced-colors" ? "Canvas"
      : solid ? tint : `color-mix(in srgb, ${tint} ${opacity * 100}%, transparent)`;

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
    this.layer.remove();
    delete this.el.dataset.lgSurface;
    delete this.el.dataset.lgHighlight;
    this.restore.forEach(restore => restore());
  }
}

export function initSurfaces(
  background: BackgroundOptions | null,
  current: () => GlassState,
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
  const contextChange = () => apply();
  function apply() {
    const state = current();
    const { clientWidth: vw, clientHeight: vh } = document.documentElement;
    const box = wall?.bounds() ?? new DOMRect(0, 0, vw, vh);
    if (wall && (!wall.img.complete || !wall.img.naturalWidth || !box.width || !box.height) && state.renderer === "gl") {
      state.renderer = "blur";
      state.reason = "image-unavailable";
      delete state.fade;
    }
    if (panes.size && wall && state.renderer === "gl") {
      renderer ??= acquireRenderer(contextChange);
      if (!renderer || renderer.lost) {
        state.renderer = "blur";
        state.reason = renderer ? "context-lost" : "webgl-unavailable";
        delete state.fade;
      }
    } else if (renderer) {
      releaseRenderer(contextChange);
      renderer = null;
    }
    const changes: [GlassState, HTMLElement][] = [];
    for (const [el, pane] of panes) changes.push([pane.draw(wall, renderer, state, vw, vh, box), el]);
    wall?.endFrame();
    for (const [next, el] of changes) emit(next, el);
    for (const el of moving) {
      if (!el.isConnected || !el.getAnimations().some(a => a.playState === "running")) moving.delete(el);
    }
    if (moving.size) wake();
  }
  function wake() {
    if (!raf && panes.size) raf = requestAnimationFrame(() => {
      raf = 0;
      apply();
    });
  }
  function scroll() {
    activity();
    wake();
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
  // A scroll event doesn't cross a shadow boundary, even in the capture phase.
  function syncRoots() {
    const needed = new Set<ShadowRoot | Window>();
    for (const el of panes.keys()) {
      needed.add(window);
      let tree = el.getRootNode();
      while (tree instanceof ShadowRoot) {
        needed.add(tree);
        tree = tree.host.getRootNode();
      }
    }
    for (const root of roots) if (!needed.has(root)) {
      listen(root, false);
      roots.delete(root);
    }
    for (const root of needed) if (!roots.has(root)) {
      listen(root, true);
      roots.add(root);
    }
  }
  window.addEventListener("resize", wake);
  window.addEventListener(EVT.shift, scroll);

  return {
    apply,
    add(el: HTMLElement, options: SurfaceOptions) {
      const existing = panes.get(el);
      if (existing && existing.options.local === options.local) existing.update(options);
      else {
        existing?.destroy();
        panes.set(el, new Surface(el, options, wake));
        resize.observe(el);
      }
      syncRoots();
      apply();
    },
    remove(el: HTMLElement) {
      if (!panes.has(el)) return;
      panes.get(el)!.destroy();
      panes.delete(el);
      moving.delete(el);
      if (!panes.size) moving.clear();
      resize.unobserve(el);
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
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", wake);
      window.removeEventListener(EVT.shift, scroll);
      wall?.destroy();
      releaseRenderer(contextChange);
    },
  };
}
