// A host-painted, fixed CSS wallpaper. Project it once per layout, not once per card or scroll.
import { isFirefox } from "./env";
import { bakeWallpaper, fitBudget, releaseSource, type Source } from "./gl";

export interface BackgroundOptions {
  image: HTMLImageElement | string;
  /** Wallpaper positioning area in viewport coordinates. Defaults to the viewport excluding scrollbars. */
  box?: HTMLElement | (() => DOMRectReadOnly);
  fit?: "cover" | "contain" | "repeat";
  position?: string;
  /** 0–1, equivalent to filter: brightness(1 - dim). */
  dim?: number;
}

function wallpaperImage(image: BackgroundOptions["image"]) {
  if (image instanceof HTMLImageElement) return image;
  const img = new Image();
  if (image) {
    if (!/^(data|blob):/i.test(image)) img.crossOrigin = "anonymous";
    img.src = image;
  }
  return img;
}

// The browser normalizes side keywords and four-value positions to lengths, percentages or calc().
// The free space can be negative (cover), so extrapolate from two positive containing blocks.
function offset(position: string, dx: number, dy: number) {
  if (position === "center") return [dx / 2, dy / 2];
  if (position === "top") return [dx / 2, 0];
  if (position === "bottom") return [dx / 2, dy];
  const parent = document.createElement("div");
  const child = document.createElement("div");
  parent.style.cssText = "all:initial;position:fixed;visibility:hidden;pointer-events:none;width:0;height:0;contain:strict";
  parent.style.backgroundPosition = position;
  child.style.cssText = "all:initial;position:absolute;width:0;height:0";
  parent.append(child);
  document.body.append(parent);
  const style = getComputedStyle(parent);
  child.style.left = style.backgroundPositionX;
  child.style.top = style.backgroundPositionY;
  const origin = child.getBoundingClientRect();
  parent.style.width = parent.style.height = "1000px";
  const end = child.getBoundingClientRect();
  const box = parent.getBoundingClientRect();
  parent.remove();
  return [origin.x - box.x + (end.x - origin.x) * dx / 1000, origin.y - box.y + (end.y - origin.y) * dy / 1000];
}

function project(img: HTMLImageElement, options: BackgroundOptions, tint: string, vw: number, vh: number) {
  const { fit = "cover", position = "center", dim = 0 } = options;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const scale = fit === "repeat" ? 1 : fit === "contain" ? Math.min(vw / iw, vh / ih) : Math.max(vw / iw, vh / ih);
  const w = iw * scale;
  const h = ih * scale;
  // Blink positions an integer-sized tile. Gecko snaps its two edges independently.
  const edges = isFirefox();
  const [x, y] = offset(position, vw - (edges ? w : Math.round(w)), vh - (edges ? h : Math.round(h)));
  const sharp = document.createElement("canvas");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  [sharp.width, sharp.height] = fitBudget(vw * dpr, vh * dpr, 4096, 4_194_304);
  const ctx = sharp.getContext("2d")!;
  ctx.scale(sharp.width / vw, sharp.height / vh);
  if (fit === "repeat") {
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.fillStyle = ctx.createPattern(img, "repeat")!;
    ctx.fillRect(-Math.round(x), -Math.round(y), vw, vh);
    ctx.restore();
  } else {
    const width = edges ? Math.round(x + w) - Math.round(x) : Math.round(w);
    const height = edges ? Math.round(y + h) - Math.round(y) : Math.round(h);
    ctx.drawImage(img, Math.round(x), Math.round(y), width, height);
  }
  // Darken only the painted pixels. Transparent parts (including contain margins) reveal the page.
  ctx.globalCompositeOperation = "source-atop";
  ctx.fillStyle = `rgb(0 0 0 / ${Math.max(0, Math.min(1, dim))})`;
  ctx.fillRect(0, 0, vw, vh);
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, vw, vh);
  return sharp;
}

interface Projection extends Source {
  users: number;
  url?: Promise<string>;
}

// Do not let a non-CORS image reuse a readable texture for the same URL.
const byElement = new WeakMap<HTMLImageElement, Map<string, Projection>>();
const byUrl = new Map<string, Projection>();

export class Wallpaper {
  readonly img: HTMLImageElement;
  private pool: Map<string, Projection>;
  private used = new Set<Projection>();
  private next = new Set<Projection>();
  private resize?: ResizeObserver;
  private blocked = "";
  private keys = new Map<string, string>();
  private src = "";

  constructor(private options: BackgroundOptions, private change: () => void) {
    this.img = wallpaperImage(options.image);
    this.pool = typeof options.image === "string" ? byUrl : byElement.get(this.img) ?? new Map();
    if (typeof options.image !== "string") byElement.set(this.img, this.pool);
    if (options.box instanceof HTMLElement) {
      this.resize = new ResizeObserver(change);
      this.resize.observe(options.box);
    }
    this.img.addEventListener("load", this.change);
    this.img.addEventListener("error", this.change);
  }

  bounds() {
    const { box } = this.options;
    return typeof box === "function" ? box() : box?.getBoundingClientRect();
  }

  // A moving pane skips sampling but can reuse its projection when the motion stops.
  retain(source: Source) {
    const projection = this.pool.get(source.key);
    if (projection && projection === source && this.used.has(projection)) this.next.add(projection);
  }

  sample(blur: number | undefined, tint: string, vw: number, vh: number) {
    const { img, options } = this;
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return "image-unavailable";
    const src = img.currentSrc || img.src;
    if (src === this.blocked) return "image-security";
    // Avoid serializing a multi-megabyte data URL for each surface on every animation frame.
    if (this.src !== src) {
      this.keys.clear();
      this.src = src;
    }
    const layout = JSON.stringify([options.fit, options.position, options.dim, tint, vw, vh, devicePixelRatio]);
    let key = this.keys.get(layout);
    if (!key) {
      if (this.keys.size >= 16) this.keys.clear();
      key = layout + src;
      this.keys.set(layout, key);
    }
    try {
      let source = this.pool.get(key);
      if (!source) {
        source = { key, sharp: project(img, options, tint, vw, vh), frost: new Map(), users: 0 };
        this.pool.set(key, source);
      }
      if (!this.used.has(source) && !this.next.has(source)) source.users++;
      this.next.add(source);
      if (blur === undefined) {
        // A single viewport image serves both compositor layers and all blur radii.
        // toBlob also enforces the same origin-clean check as a WebGL texture upload.
        if (!source.url) {
          let resolve!: (url: string) => void;
          const url = new Promise<string>(done => { resolve = done; });
          source.sharp.toBlob(blob => resolve(blob ? URL.createObjectURL(blob) : ""));
          source.url = url;
        }
        return source;
      }
      if (!source.frost.has(blur)) {
        const result = bakeWallpaper(source.sharp, blur, vw);
        if (!result.ok) {
          if (result.reason !== "tainted") return "webgl-unavailable";
          this.blocked = src;
          return "image-security";
        }
        // A slider can visit every radius in one gesture. Bound both CPU and GPU copies.
        if (source.frost.size >= 8) {
          releaseSource(source);
          source.frost.clear();
        }
        source.frost.set(blur, { canvas: result.canvas, url: "" });
      }
      return source;
    } catch (error) {
      if (error instanceof DOMException && error.name === "SecurityError") {
        this.blocked = src;
        return "image-security";
      }
      return "image-unavailable";
    }
  }

  endFrame() {
    for (const source of this.used) {
      if (this.next.has(source) || --source.users > 0) continue;
      releaseSource(source);
      source.url?.then(url => { if (url) URL.revokeObjectURL(url); });
      this.pool.delete(source.key);
    }
    this.used = this.next;
    this.next = new Set();
  }

  destroy() {
    this.resize?.disconnect();
    this.img.removeEventListener("load", this.change);
    this.img.removeEventListener("error", this.change);
    this.endFrame();
  }
}
