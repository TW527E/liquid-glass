// iPadOS-inspired magnetic pointer (UIPointerInteraction-style).
//
// Two modes:
// - Overlay mode (hideNative: false, default): keeps the OS cursor visible and adds a subtle
//   glass ring that snaps to interactive controls and morphs to a text beam.
// - True iPadOS mode (hideNative: true): hides the OS cursor while a mouse is active, renders an
//   adaptive-contrast translucent dot, auto-fades on inactivity or typing, magnetically shifts
//   snapped controls via independent CSS `translate`, and restores the OS cursor automatically
//   over native controls (iframe, select, range/color inputs), touch input, reduced-motion, or
//   on destroy().

import { CLS, EVT, root } from "./env";

export type CursorEffect = "highlight" | "lift" | "hover" | "beam" | "off" | "native";

/** Element to snap to, `null` to ignore, or a rect-only target (e.g. slider rail). */
export type CursorResolveResult = Element | null | { getBoundingClientRect(): DOMRectReadOnly };

export interface CursorOptions {
  /** Hide the OS cursor and render a full iPadOS-style pointer (default false). */
  hideNative?: boolean;
  /** Default snap effect when an element has no explicit `data-lg-cursor` (default "auto"). */
  defaultEffect?: "auto" | "highlight" | "lift" | "hover";
  /** Elements that snap magnetically. */
  selector?: string;
  /** Elements excluded from snapping (default "[data-lg-cursor='off']"). */
  ignore?: string;
  /** Morph into a vertical I-beam over text nodes and text inputs (default true). */
  textBeam?: boolean;
  /** Apply subtle magnetic translation/scale to snapped small controls and lift tiles (default true). */
  magnetize?: boolean;
  /** Scale multiplier for `lift` targets (default 1.02). */
  liftScale?: number;
  /** Height threshold (px) above which "auto" picks `hover` instead of `highlight` (default 72). */
  wideHeight?: number;
  /** Pointer parallax share while snapped (default 0.2). */
  parallax?: number;
  /** Maximum pointer shift while snapped, in px (default 8). */
  maxShift?: number;
  /** Auto-fade idle dot after N ms without movement; 0 disables (default 3000 when hideNative, else 0). */
  idleHideMs?: number;
  /**
   * Extra documents or closed shadow roots to hit-test (pointer events on closed shadows only
   * expose the host). Defaults to the main document only.
   */
  roots?: (Document | ShadowRoot)[];
  /** Map the hit element to a snap target, rect-only geometry, or `null` to skip. */
  resolve?: (hit: Element) => CursorResolveResult;
  /** Sets `data-lg-variant` on the ring (e.g. `nav`, `slider`). */
  variant?: (target: Element) => string | undefined;
  /** Ring palette under the pointer; default infers light/dark from `color` on `el`. */
  tone?: (el: Element) => "light" | "dark" | undefined;
}

export interface CursorHandle {
  /** Whether the host has left the cursor enabled (media queries may still disable it). */
  readonly enabled: boolean;
  setEnabled(on: boolean): void;
  addRoot(root: Document | ShadowRoot): void;
  removeRoot(root: Document | ShadowRoot): void;
  /** Toggle hiding the native OS cursor at runtime. */
  setHideNative(hide: boolean): void;
  /** Re-sample cached target radii and pointer hit-test. */
  refresh(): void;
  /** Tear down DOM node, listeners, timers, rAFs, and restore OS cursor & target styles. */
  destroy(): void;
}

const DEFAULT_SELECTOR = "a, button, [role='button'], summary, label, [data-lg-cursor]";
const DEFAULT_IGNORE = "[data-lg-cursor='off']";
const NATIVE_CONTROLS = "iframe, object, embed, select, input[type='range'], input[type='color'], [data-lg-cursor='native']";
const TEXT_FIELD =
  "input:is([type='text'], [type='search'], [type='email'], [type='url'], [type='password'], [type='tel'], [type='number'], :not([type])):not(:disabled), textarea:not(:disabled), [contenteditable=''], [contenteditable='true']";

const DEFAULT_EFFECTS = new Set(["auto", "highlight", "lift", "hover"]);
const VALID_ATTR_EFFECTS = new Set<CursorEffect>(["highlight", "lift", "hover", "beam", "off", "native"]);

const DOT_OVERLAY = 22;
const DOT_NATIVE = 18;
const BEAM_W = 3;
const PAD_HIGHLIGHT = 5;
const PAD_WIDE = 3;
const EASE = 0.28;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
  s: number;
}

interface SavedTargetStyle {
  translate: string;
  scale: string;
  transition: string;
}

const TRACK_TRANSITION = "translate 0.14s cubic-bezier(0.2, 0.8, 0.2, 1), scale 0.24s cubic-bezier(0.2, 0.8, 0.2, 1)";
const RETURN_TRANSITION = "translate 0.42s cubic-bezier(0.22, 1.24, 0.36, 1), scale 0.42s cubic-bezier(0.22, 1.24, 0.36, 1)";
const RETURN_CLEANUP_MS = 460;

function validateSelector(sel: string, name: string, scope: ParentNode = document): string {
  if (typeof sel !== "string" || !sel.trim()) throw new TypeError(`Invalid cursor ${name} selector`);
  try {
    scope.querySelector(sel);
  } catch {
    throw new TypeError(`Invalid cursor ${name} selector: ${sel}`);
  }
  return sel;
}

/** A Document from any same-origin realm (an iframe's contentDocument) or a ShadowRoot. */
function isRoot(root: unknown): root is Document | ShadowRoot {
  return root instanceof ShadowRoot || (typeof root === "object" && root !== null && (root as Node).nodeType === 9);
}

function validateRoots(roots: (Document | ShadowRoot)[] | undefined): (Document | ShadowRoot)[] {
  if (roots === undefined) return [];
  if (!Array.isArray(roots)) throw new TypeError("Invalid cursor roots option");
  for (const root of roots) {
    if (!isRoot(root)) {
      throw new TypeError("Invalid cursor roots entry");
    }
  }
  return roots;
}

function clamp(v: number, min: number, max: number): number {
  return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;
}

/** True when an inline link wraps across multiple lines (snapping its bounding box would cover whole lines). */
function isMultilineInline(el: HTMLElement): boolean {
  const display = getComputedStyle(el).display;
  if (display !== "inline") return false;
  return el.getClientRects().length > 1;
}

function isFixedPosition(el: HTMLElement): boolean {
  for (let cur: Element | null = el; cur && cur !== document.body; cur = cur.parentElement) {
    if (getComputedStyle(cur).position === "fixed") return true;
  }
  return false;
}

function inferTone(el: Element): "light" | "dark" | undefined {
  const rgb = getComputedStyle(el).color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!rgb || rgb.length < 3) return undefined;
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722 > 140 ? "dark" : "light";
}

function isCursorGeometry(value: CursorResolveResult): value is { getBoundingClientRect(): DOMRectReadOnly } {
  return value !== null && !(value instanceof Element) && typeof value.getBoundingClientRect === "function";
}

let activeCursor: CursorHandle | null = null;

export function initCursor(options: CursorOptions = {}): CursorHandle {
  // Validate options upfront before creating DOM, touching any existing instance, or registering listeners
  const selector = validateSelector(options.selector ?? DEFAULT_SELECTOR, "selector");
  const ignore = options.ignore === "" ? "" : validateSelector(options.ignore ?? DEFAULT_IGNORE, "ignore");
  const resolveFn = options.resolve;
  const variantFn = options.variant;
  const toneFn = options.tone;
  const extraRoots = [...validateRoots(options.roots)];
  const extraRootSet = new Set<Document | ShadowRoot>(extraRoots);
  for (const root of extraRoots) {
    const scope = root instanceof ShadowRoot ? root : root;
    validateSelector(options.selector ?? DEFAULT_SELECTOR, "selector", scope);
    if (ignore) validateSelector(ignore, "ignore", scope);
  }
  const defaultEffect = options.defaultEffect ?? "auto";
  if (!DEFAULT_EFFECTS.has(defaultEffect)) {
    throw new TypeError(`Invalid cursor defaultEffect: ${String(defaultEffect)}`);
  }

  // Only one pointer instance owns the document cursor and target magnetization at a time
  activeCursor?.destroy();

  let hideNative = Boolean(options.hideNative);
  const textBeam = options.textBeam !== false;
  const magnetize = options.magnetize !== false;
  const liftScale = clamp(options.liftScale ?? 1.02, 1, 1.12);
  const wideHeight = clamp(options.wideHeight ?? 72, 16, 400);
  const parallax = clamp(options.parallax ?? 0.2, 0, 0.5);
  const maxShift = clamp(options.maxShift ?? 8, 0, 24);
  const idleHideMs =
    options.idleHideMs !== undefined ? Math.max(0, options.idleHideMs) : hideNative ? 3000 : 0;

  const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const forcedColors = window.matchMedia("(forced-colors: active)");
  let userEnabled = true;

  const ring = document.createElement("div");
  ring.className = "lg-cursor";
  ring.setAttribute("aria-hidden", "true");
  ring.classList.toggle("lg-cursor--native-hidden", hideNative);
  const topLayer = typeof ring.showPopover === "function";
  if (topLayer) ring.setAttribute("popover", "manual");

  let snapRectOverride: DOMRectReadOnly | null = null;
  let snapGeometry: { getBoundingClientRect(): DOMRectReadOnly } | null = null;

  let destroyed = false;
  let visible = false;
  let overNative = false;
  let px = -100;
  let py = -100;
  let down = false;

  let hovered: HTMLElement | null = null;
  let target: HTMLElement | null = null;
  let targetRect: { left: number; top: number; width: number; height: number } | null = null;
  let targetRectDirty = false;
  let activeEffect: "highlight" | "lift" | "hover" | null = null;
  let targetRadius = 8;
  let targetPad = PAD_HIGHLIGHT;
  let canMagnetizeTarget = false;
  let savedStyle: SavedTargetStyle | null = null;
  /** Elements currently playing their spring-back animation after pointer leave. */
  const returning = new Map<HTMLElement, { timer: number; saved: SavedTargetStyle }>();
  let pendingPickTarget: Element | null = null;
  let hasPendingPick = false;

  let beam: { y: number; h: number } | null = null;
  const dotSize = () => (hideNative ? DOT_NATIVE : DOT_OVERLAY);
  const cur: Box = { x: px, y: py, w: dotSize(), h: dotSize(), r: dotSize() / 2, s: 1 };
  let raf = 0;
  let scrollPick = 0;
  let idleTimer = 0;
  let drawn = false;
  const radii = new WeakMap<HTMLElement, number>();

  const enabled = () => !destroyed && userEnabled && !document.hidden && fine.matches && !reduce.matches && !forcedColors.matches;

  const syncNativeHide = () => {
    const shouldHide = enabled() && hideNative && visible && !overNative && ring.isConnected &&
      (!topLayer || ring.matches(":popover-open")) &&
      (ring.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? ring.getClientRects().length > 0);
    root.classList.toggle(CLS.cursorHidden, shouldHide);
  };

  const onRingToggle = (e: ToggleEvent) => {
    if (e.newState === "closed") root.classList.remove(CLS.cursorHidden);
  };

  const hideRing = (fade = false) => {
    visible = false;
    ring.classList.remove("is-visible");
    syncNativeHide();
    if (!fade && topLayer && ring.matches(":popover-open")) ring.hidePopover();
  };

  const clearPendingWork = () => {
    hasPendingPick = false;
    pendingPickTarget = null;
    cancelAnimationFrame(raf);
    raf = 0;
    cancelAnimationFrame(scrollPick);
    scrollPick = 0;
    clearTimeout(idleTimer);
    idleTimer = 0;
  };

  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = 0;
    if (!idleHideMs || !enabled() || !visible || target || down) return;
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      if (!target && !down) hideRing(true);
    }, idleHideMs);
  };

  const showRing = (hit: Element | null, raise = false) => {
    const open = topLayer && ring.matches(":popover-open");
    if (visible && ring.isConnected && (!topLayer || open) && !raise) return;
    // A closed [popover] stays display:none even inside an open dialog. Keep it in
    // the body's top layer so closing a dialog cannot hide or remove the cursor.
    const host = topLayer
      ? document.body
      : hit?.closest("dialog[open]") ?? document.querySelector("dialog[open]") ?? document.body;
    if (ring.parentElement !== host) {
      host.append(ring);
      if (topLayer) topLayerObserver.observe(host, { childList: true });
    }
    if (topLayer) {
      if (open) ring.hidePopover();
      ring.showPopover();
    }
    visible = true;
    ring.classList.add("is-visible");
    syncNativeHide();
    resetIdleTimer();
  };

  const finishReturn = (el: HTMLElement) => {
    const rec = returning.get(el);
    if (!rec) return;
    clearTimeout(rec.timer);
    returning.delete(el);
    el.style.transition = rec.saved.transition;
    el.style.translate = rec.saved.translate;
    el.style.scale = rec.saved.scale;
  };

  const releaseTarget = (immediate = false) => {
    if (target && savedStyle) {
      const el = target;
      const saved = savedStyle;
      el.removeAttribute("data-lg-lifted");
      if (immediate) {
        el.style.translate = saved.translate;
        el.style.scale = saved.scale;
        el.style.transition = saved.transition;
      } else {
        // Animate to explicit numeric 0px/1 first (keyword `none` can snap instead of interpolating),
        // then restore original inline styles once the spring-back completes.
        el.style.transition = saved.transition ? `${saved.transition}, ${RETURN_TRANSITION}` : RETURN_TRANSITION;
        el.style.translate = saved.translate || "0px 0px";
        el.style.scale = saved.scale || "1";
        const timer = window.setTimeout(() => finishReturn(el), RETURN_CLEANUP_MS);
        returning.set(el, { timer, saved });
      }
    }
    savedStyle = null;
    target = null;
    targetRect = null;
    targetRectDirty = false;
    snapRectOverride = null;
    snapGeometry = null;
    activeEffect = null;
    canMagnetizeTarget = false;
    ring.classList.remove("is-snapped", "is-wide", "is-lift");
    delete ring.dataset.lgVariant;
  };

  let lastMagX = NaN;
  let lastMagY = NaN;
  let lastMagScale = "";
  const applyTargetMagnet = (dx: number, dy: number) => {
    if (!target || !canMagnetizeTarget) return;
    const tx = Math.round(dx * 45) / 100;
    const ty = Math.round(dy * 45) / 100;
    const nextScale = activeEffect === "lift" ? String(down ? 0.985 : liftScale) : activeEffect === "highlight" ? (down ? "0.97" : "") : "";
    if (tx !== lastMagX || ty !== lastMagY) {
      lastMagX = tx;
      lastMagY = ty;
      target.style.translate = `${tx}px ${ty}px`;
    }
    if (nextScale !== lastMagScale) {
      lastMagScale = nextScale;
      target.style.scale = nextScale;
    }
  };

  const goal = (): Box => {
    const dot = dotSize();
    if (target && !target.isConnected) releaseTarget();
    const s = down ? (target ? 0.96 : hideNative ? 0.84 : 0.94) : 1;
    if (!target && beam) return { x: px, y: beam.y, w: BEAM_W, h: beam.h, r: BEAM_W / 2, s };
    if (!target) return { x: px, y: py, w: dot, h: dot, r: dot / 2, s };
    if (!targetRect || targetRectDirty) {
      // Subtract our own magnetic shift so cached base rect never drifts with target.style.translate
      const r = snapGeometry?.getBoundingClientRect() ?? target.getBoundingClientRect();
      const ox = Number.isFinite(lastMagX) ? lastMagX : 0;
      const oy = Number.isFinite(lastMagY) ? lastMagY : 0;
      targetRect = { left: r.left - ox, top: r.top - oy, width: r.width, height: r.height };
      targetRectDirty = false;
    }
    const cx = targetRect.left + targetRect.width / 2;
    const cy = targetRect.top + targetRect.height / 2;
    const w = targetRect.width + targetPad * 2;
    const h = targetRect.height + targetPad * 2;
    const shift = (d: number) => Math.max(-maxShift, Math.min(maxShift, d * parallax));
    const sx = activeEffect === "hover" ? shift(px - cx) * 0.35 : shift(px - cx);
    const sy = activeEffect === "hover" ? shift(py - cy) * 0.35 : shift(py - cy);
    applyTargetMagnet(sx, sy);
    return {
      x: cx + sx,
      y: cy + sy,
      w,
      h,
      r: Math.min(targetRadius + targetPad, h / 2, w / 2),
      s,
    };
  };

  const following = () => {
    const dot = dotSize();
    return (
      !target &&
      Math.abs(cur.w - (beam ? BEAM_W : dot)) < 0.5 &&
      Math.abs(cur.h - (beam ? beam.h : dot)) < 0.5
    );
  };

  const place = () => {
    ring.style.transform = `translate3d(${cur.x - cur.w / 2}px, ${cur.y - cur.h / 2}px, 0) scale(${cur.s})`;
  };

  const tick = () => {
    raf = 0;
    if (!enabled()) return;
    if (hasPendingPick) {
      hasPendingPick = false;
      const el = pendingPickTarget;
      pendingPickTarget = null;
      pick(el);
    }
    const g = goal();
    let moving = false;
    if (following()) {
      cur.x = g.x;
      if (!beam) cur.y = g.y;
    }
    for (const k of ["x", "y", "w", "h", "r", "s"] as const) {
      const d = g[k] - cur[k];
      if (Math.abs(d) > (k === "s" ? 0.001 : 0.1)) {
        cur[k] += d * EASE;
        moving = true;
      } else {
        cur[k] = g[k];
      }
    }
    if (moving || !drawn) {
      drawn = !moving;
      // On its way back from a card the ring is still card-sized for a few frames. Wearing the
      // dot's material then (its solid colour and blur) laid a grey frosted pane over the card
      // for a moment; keep the light snapped look until it is nearly dot-sized again.
      const dot = dotSize();
      const settling = !target && !beam && (cur.w > dot * 1.6 || cur.h > dot * 1.6);
      if (settling !== ring.classList.contains("is-settling")) ring.classList.toggle("is-settling", settling);
      ring.style.width = `${cur.w}px`;
      ring.style.height = `${cur.h}px`;
      ring.style.borderRadius = `${cur.r}px`;
      place();
    }
    // Sleep completely once settled (0 idle rAFs while hovering still); wakes on pointer/scroll/resize
    if (moving) raf = requestAnimationFrame(tick);
  };

  const kick = () => {
    if (!destroyed && enabled() && !raf) raf = requestAnimationFrame(tick);
  };

  const pierceOpenShadow = (el: Element | null, x: number, y: number): Element | null => {
    let cur = el;
    while (cur) {
      const open = cur.shadowRoot;
      if (open) {
        const inner = open.elementFromPoint(x, y);
        if (inner && inner !== cur) {
          cur = inner;
          continue;
        }
      }
      break;
    }
    return cur;
  };

  const hitAtPoint = (x: number, y: number): Element | null => {
    for (const raw of document.elementsFromPoint(x, y)) {
      if (!(raw instanceof Element)) continue;
      let el = raw;
      for (const root of extraRoots) {
        if (root instanceof ShadowRoot && root.host === el) {
          const inner = root.elementFromPoint(x, y);
          if (inner) el = inner;
        }
      }
      const pierced = pierceOpenShadow(el, x, y);
      if (pierced) return pierced;
    }
    for (const root of extraRoots) {
      if (!(root instanceof ShadowRoot)) continue;
      const host = root.host;
      const rect = host.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
      const inner = root.elementFromPoint(x, y);
      if (inner) {
        const pierced = pierceOpenShadow(inner, x, y);
        if (pierced) return pierced;
      }
    }
    for (const root of extraRoots) {
      if (root === document || root.nodeType !== 9) continue;
      // An iframe's elements belong to its own realm, so test the node type, not instanceof.
      const el = (root as Document).elementFromPoint(x, y);
      if (el) {
        const pierced = pierceOpenShadow(el, x, y);
        if (pierced) return pierced;
      }
    }
    return document.elementFromPoint(x, y);
  };

  const textLine = (x: number, y: number, hint: Element | null) => {
    const hintRoot = hint?.getRootNode();
    const shadowRoots =
      hintRoot instanceof ShadowRoot
        ? [hintRoot, ...extraRoots.filter((r): r is ShadowRoot => r instanceof ShadowRoot && r !== hintRoot)]
        : extraRoots.filter((r): r is ShadowRoot => r instanceof ShadowRoot);
    const doc = document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number,
        opts?: { shadowRoots?: ShadowRoot[] },
      ) => { offsetNode: Node } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const node =
      doc.caretPositionFromPoint?.(x, y, shadowRoots.length ? { shadowRoots } : undefined)?.offsetNode ??
      doc.caretRangeFromPoint?.(x, y)?.startContainer;
    if (!(node instanceof Text) || !node.data.trim()) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lineHeight = parseFloat(getComputedStyle(node.parentElement ?? document.body).lineHeight);
    for (const rect of range.getClientRects()) {
      const gap = Number.isNaN(lineHeight) ? 2 : Math.max((lineHeight - rect.height) / 2, 0) + 1;
      if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - gap && y <= rect.bottom + gap) {
        return { y: rect.top + rect.height / 2, h: rect.height };
      }
    }
    return null;
  };

  const fieldLine = (el: Element | null) => {
    const field = el?.closest<HTMLElement>(TEXT_FIELD);
    if (!field) return null;
    const rect = field.getBoundingClientRect();
    const h = (parseFloat(getComputedStyle(field).fontSize) || 16) * 1.25;
    return { y: field instanceof HTMLTextAreaElement || field.isContentEditable ? py : rect.top + rect.height / 2, h };
  };

  const readExplicitEffect = (el: HTMLElement): CursorEffect | null => {
    const raw = el.dataset.lgCursor as CursorEffect | undefined;
    return raw && VALID_ATTR_EFFECTS.has(raw) ? raw : null;
  };

  const applyRingTone = (el: Element | null) => {
    if (!el) {
      delete ring.dataset.theme;
      return;
    }
    const tone = toneFn?.(el) ?? inferTone(el);
    if (tone) ring.dataset.theme = tone;
    else delete ring.dataset.theme;
  };

  const pick = (el: Element | null) => {
    applyRingTone(el);
    const nativeHit = el?.closest(NATIVE_CONTROLS);
    if (nativeHit) {
      if (!overNative) {
        overNative = true;
        hovered = null;
        beam = null;
        releaseTarget();
        ring.classList.remove("is-text");
        hideRing();
      }
      return;
    }
    overNative = false;
    showRing(el);

    // Check explicit data-lg-cursor="beam" or ignored elements
    let hit = el?.closest<HTMLElement>(selector) ?? null;
    if (hit && ignore && hit.closest(ignore)) hit = null;
    if (hit) {
      const explicit = readExplicitEffect(hit);
      if (explicit === "off") hit = null;
      else if (explicit === "beam") {
        hovered = null;
        releaseTarget();
        beam = fieldLine(el) ?? textLine(px, py, el) ?? { y: py, h: (parseFloat(getComputedStyle(hit).fontSize) || 16) * 1.25 };
        ring.classList.toggle("is-text", true);
        return;
      } else if (!explicit && isMultilineInline(hit)) {
        // Wrapped inline links in articles stay free / text beam instead of boxing multiple lines
        hit = null;
      }
    }

    beam = hit || !textBeam ? null : (fieldLine(el) ?? textLine(px, py, el));
    ring.classList.toggle("is-text", !!beam);
    if (hit === hovered) return;
    hovered = hit;
    releaseTarget();
    if (!hit) {
      resetIdleTimer();
      return;
    }

    let snapEl: HTMLElement = hit;
    snapRectOverride = null;
    snapGeometry = null;
    if (resolveFn && el) {
      const resolved = resolveFn(el);
      if (resolved === null) {
        hovered = null;
        releaseTarget();
        resetIdleTimer();
        return;
      }
      if (isCursorGeometry(resolved)) {
        snapGeometry = resolved;
        snapRectOverride = resolved.getBoundingClientRect();
      } else {
        const snap = resolved as Element;
        snapEl = snap instanceof HTMLElement ? snap : (snap as HTMLElement);
      }
    }

    const rect = snapRectOverride ?? snapEl.getBoundingClientRect();
    const explicit = readExplicitEffect(hit);
    let effect: "highlight" | "lift" | "hover";
    if (explicit === "highlight" || explicit === "lift" || explicit === "hover") {
      effect = explicit;
    } else if (defaultEffect !== "auto") {
      effect = defaultEffect;
    } else {
      effect = rect.height > wideHeight ? "hover" : "highlight";
    }

    target = snapEl;
    targetRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    targetRectDirty = false;
    lastMagX = NaN;
    lastMagY = NaN;
    lastMagScale = "";
    activeEffect = effect;

    const variant = variantFn?.(snapEl) ?? snapEl.dataset.lgCursorVariant;
    if (variant) ring.dataset.lgVariant = variant;
    else delete ring.dataset.lgVariant;

    const customPad = snapEl.dataset.lgCursorPad !== undefined ? Number(snapEl.dataset.lgCursorPad) : NaN;
    targetPad = Number.isFinite(customPad)
      ? clamp(customPad, 0, 24)
      : effect === "highlight"
        ? PAD_HIGHLIGHT
        : effect === "lift"
          ? 0
          : PAD_WIDE;

    const customRad = snapEl.dataset.lgCursorRadius !== undefined ? Number(snapEl.dataset.lgCursorRadius) : NaN;
    if (Number.isFinite(customRad)) {
      targetRadius = clamp(customRad, 0, 999);
    } else {
      let r = radii.get(snapEl);
      if (r === undefined) {
        r = Math.max(parseFloat(getComputedStyle(snapEl).borderTopLeftRadius) || 0, 8);
        radii.set(snapEl, r);
      }
      targetRadius = r;
    }

    const allowMagAttr = snapEl.dataset.lgCursorMagnet !== "0" && snapEl.dataset.lgCursorMagnet !== "false";
    canMagnetizeTarget =
      magnetize &&
      allowMagAttr &&
      (effect === "highlight" || effect === "lift") &&
      !isFixedPosition(snapEl) &&
      rect.width < window.innerWidth * 0.85 &&
      !snapRectOverride;

    if (canMagnetizeTarget) {
      // If re-entering mid-return, preserve the element's original style instead of our temp transition
      const prevReturn = returning.get(snapEl);
      if (prevReturn) {
        clearTimeout(prevReturn.timer);
        returning.delete(snapEl);
        savedStyle = prevReturn.saved;
      } else {
        savedStyle = {
          translate: snapEl.style.translate,
          scale: snapEl.style.scale,
          transition: snapEl.style.transition,
        };
      }
      snapEl.style.transition = savedStyle.transition ? `${savedStyle.transition}, ${TRACK_TRANSITION}` : TRACK_TRANSITION;
      if (effect === "lift") snapEl.setAttribute("data-lg-lifted", "");
    }

    ring.classList.add("is-snapped");
    ring.classList.toggle("is-wide", effect === "hover");
    ring.classList.toggle("is-lift", effect === "lift");
    clearTimeout(idleTimer);
    idleTimer = 0;
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!enabled()) return;
    if (e.pointerType !== "mouse") {
      // Touch or pen input: cancel any queued mouse frame and restore native behavior immediately
      clearPendingWork();
      releaseTarget();
      hideRing();
      return;
    }
    const firstShow = !visible || !ring.isConnected;
    px = e.clientX;
    py = e.clientY;
    if (firstShow) {
      cur.x = px;
      cur.y = py;
      drawn = false;
    }
    let pickTarget = hitAtPoint(px, py);
    if (!pickTarget) {
      pickTarget = e.composedPath().find((n): n is Element => n instanceof Element) ?? null;
    }
    // Coalesce DOM hit-test / textLine to rAF on high-Hz mice, while moving free dot immediately
    pendingPickTarget = pickTarget;
    hasPendingPick = true;
    if (!overNative && !firstShow && following()) {
      cur.x = px;
      if (!beam) cur.y = py;
      place();
    }
    kick();
    resetIdleTimer();
  };

  const repick = () => {
    if (!enabled() || !visible || scrollPick) return;
    targetRectDirty = true;
    scrollPick = requestAnimationFrame(() => {
      scrollPick = 0;
      if (!enabled() || !visible) return;
      targetRectDirty = true;
      pick(hitAtPoint(px, py));
      kick();
    });
  };
  const onTargetMotion = () => {
    if (target) {
      targetRectDirty = true;
      kick();
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!enabled() || e.pointerType !== "mouse") return;
    down = true;
    ring.classList.add("is-pressed");
    clearTimeout(idleTimer);
    idleTimer = 0;
    kick();
  };

  const onPointerUp = () => {
    if (!down) return;
    down = false;
    ring.classList.remove("is-pressed");
    kick();
    resetIdleTimer();
  };

  const onLeaveOrBlur = () => {
    clearPendingWork();
    down = false;
    hovered = null;
    beam = null;
    overNative = false;
    ring.classList.remove("is-pressed", "is-text");
    releaseTarget();
    hideRing();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!hideNative || (!visible && !hasPendingPick)) return;
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
    clearPendingWork();
    hideRing(true);
  };

  const onMediaChange = () => {
    if (!enabled()) {
      onLeaveOrBlur();
      if (topLayer && ring.matches(":popover-open")) ring.hidePopover();
      ring.remove();
    }
  };

  const onTopLayerChange = (event?: Event) => {
    // Raising our own manual popover also fires toggle.
    if (event?.target === ring || !visible || !enabled()) return;
    showRing(hitAtPoint(px, py), true);
    repick();
  };

  const scrollOpts = { passive: true, capture: true } as const;
  const scrollBound = new Set<EventTarget>();
  const observerOpts: MutationObserverInit = { attributes: true, attributeFilter: ["open"], subtree: true };
  const topLayerObserver = new MutationObserver(changes => {
    // Removing an open popover from the DOM skips beforetoggle.
    if (visible && !ring.isConnected) return onLeaveOrBlur();
    if (changes.some(change => change.type === "attributes")) onTopLayerChange();
  });

  const bindScroll = (target: EventTarget) => {
    if (scrollBound.has(target)) return;
    scrollBound.add(target);
    target.addEventListener("scroll", repick, scrollOpts);
  };
  const unbindScroll = (target: EventTarget) => {
    if (!scrollBound.has(target)) return;
    target.removeEventListener("scroll", repick, scrollOpts);
    scrollBound.delete(target);
  };
  const bindRoot = (root: Document | ShadowRoot) => {
    if (root instanceof ShadowRoot) {
      bindScroll(root);
      root.addEventListener("toggle", onTopLayerChange, true);
      topLayerObserver.observe(root, observerOpts);
    } else {
      bindScroll(root);
      bindScroll(root.documentElement);
      topLayerObserver.observe(root.documentElement, observerOpts);
    }
  };
  const unbindRoot = (root: Document | ShadowRoot) => {
    if (root instanceof ShadowRoot) {
      unbindScroll(root);
      root.removeEventListener("toggle", onTopLayerChange, true);
    } else {
      unbindScroll(root);
      unbindScroll(root.documentElement);
    }
  };
  bindScroll(window);
  bindScroll(document);
  topLayerObserver.observe(document.documentElement, observerOpts);
  for (const r of extraRoots) bindRoot(r);
  document.addEventListener("toggle", onTopLayerChange, { capture: true });
  ring.addEventListener("beforetoggle", onRingToggle);
  document.addEventListener("visibilitychange", onLeaveOrBlur);

  window.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });
  window.addEventListener("pointerdown", onPointerDown, { passive: true, capture: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true, capture: true });
  window.addEventListener("pointercancel", onPointerUp, { passive: true, capture: true });
  window.addEventListener("scroll", repick, scrollOpts);
  window.addEventListener("resize", repick, { passive: true });
  window.addEventListener(EVT.shift, repick);
  window.addEventListener("blur", onLeaveOrBlur);
  window.addEventListener("keydown", onKeyDown, { passive: true });
  document.addEventListener("transitionrun", onTargetMotion, { capture: true, passive: true });
  document.addEventListener("animationstart", onTargetMotion, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", onLeaveOrBlur);
  reduce.addEventListener("change", onMediaChange);
  fine.addEventListener("change", onMediaChange);
  forcedColors.addEventListener("change", onMediaChange);

  const handle: CursorHandle = {
    get enabled() {
      return enabled();
    },
    setEnabled(on: boolean) {
      if (destroyed) return;
      userEnabled = Boolean(on);
      if (!enabled()) onLeaveOrBlur();
      else if (userEnabled) kick();
    },
    addRoot(root: Document | ShadowRoot) {
      if (destroyed) return;
      if (!isRoot(root)) {
        throw new TypeError("Invalid cursor root");
      }
      if (extraRootSet.has(root)) return;
      validateSelector(selector, "selector", root instanceof ShadowRoot ? root : root);
      if (ignore) validateSelector(ignore, "ignore", root instanceof ShadowRoot ? root : root);
      extraRoots.push(root);
      extraRootSet.add(root);
      bindRoot(root);
    },
    removeRoot(root: Document | ShadowRoot) {
      if (!extraRootSet.has(root)) return;
      const i = extraRoots.indexOf(root);
      if (i >= 0) extraRoots.splice(i, 1);
      extraRootSet.delete(root);
      unbindRoot(root);
      // MutationObserver has no per-target unobserve: rebuild it without the removed root.
      topLayerObserver.disconnect();
      topLayerObserver.observe(document.documentElement, observerOpts);
      for (const r of extraRoots) topLayerObserver.observe(r instanceof ShadowRoot ? r : r.documentElement, observerOpts);
      if (topLayer && ring.parentElement) topLayerObserver.observe(ring.parentElement, { childList: true });
    },
    setHideNative(hide: boolean) {
      if (destroyed) return;
      hideNative = Boolean(hide);
      ring.classList.toggle("lg-cursor--native-hidden", hideNative);
      syncNativeHide();
      kick();
    },
    refresh() {
      if (destroyed || !enabled()) return;
      hovered = null;
      if (visible) repick();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (activeCursor === handle) activeCursor = null;
      clearPendingWork();
      releaseTarget(true);
      for (const el of [...returning.keys()]) {
        const rec = returning.get(el)!;
        clearTimeout(rec.timer);
        el.style.translate = rec.saved.translate;
        el.style.scale = rec.saved.scale;
        el.style.transition = rec.saved.transition;
        returning.delete(el);
      }
      visible = false;
      root.classList.remove(CLS.cursorHidden);
      if (topLayer && ring.matches(":popover-open")) ring.hidePopover();
      ring.remove();
      window.removeEventListener("pointermove", onPointerMove, { capture: true });
      window.removeEventListener("pointerdown", onPointerDown, { capture: true });
      window.removeEventListener("pointerup", onPointerUp, { capture: true });
      window.removeEventListener("pointercancel", onPointerUp, { capture: true });
      window.removeEventListener("scroll", repick, scrollOpts);
      for (const target of [...scrollBound]) {
        target.removeEventListener("scroll", repick, scrollOpts);
      }
      scrollBound.clear();
      topLayerObserver.disconnect();
      for (const r of extraRoots) unbindRoot(r);
      document.removeEventListener("toggle", onTopLayerChange, { capture: true });
      ring.removeEventListener("beforetoggle", onRingToggle);
      document.removeEventListener("visibilitychange", onLeaveOrBlur);
      window.removeEventListener("resize", repick);
      window.removeEventListener(EVT.shift, repick);
      window.removeEventListener("blur", onLeaveOrBlur);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("transitionrun", onTargetMotion, { capture: true });
      document.removeEventListener("animationstart", onTargetMotion, { capture: true });
      document.documentElement.removeEventListener("pointerleave", onLeaveOrBlur);
      reduce.removeEventListener("change", onMediaChange);
      fine.removeEventListener("change", onMediaChange);
      forcedColors.removeEventListener("change", onMediaChange);
    },
  };
  activeCursor = handle;
  return handle;
}
