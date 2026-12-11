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
}

export interface CursorHandle {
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

function validateSelector(sel: string, name: string): string {
  if (typeof sel !== "string" || !sel.trim()) throw new TypeError(`Invalid cursor ${name} selector`);
  try {
    document.querySelector(sel);
  } catch {
    throw new TypeError(`Invalid cursor ${name} selector: ${sel}`);
  }
  return sel;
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

let activeCursor: CursorHandle | null = null;

export function initCursor(options: CursorOptions = {}): CursorHandle {
  // Validate options upfront before creating DOM, touching any existing instance, or registering listeners
  const selector = validateSelector(options.selector ?? DEFAULT_SELECTOR, "selector");
  const ignore = options.ignore === "" ? "" : validateSelector(options.ignore ?? DEFAULT_IGNORE, "ignore");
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

  const ring = document.createElement("div");
  ring.className = "lg-cursor";
  ring.setAttribute("aria-hidden", "true");
  ring.classList.toggle("lg-cursor--native-hidden", hideNative);

  let destroyed = false;
  let visible = false;
  let idleHidden = false;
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

  const enabled = () => !destroyed && fine.matches && !reduce.matches;

  const syncNativeHide = () => {
    const hasLiveRing = ring.isConnected && (visible || idleHidden);
    const shouldHide = enabled() && hideNative && hasLiveRing && !overNative;
    root.classList.toggle(CLS.cursorHidden, shouldHide);
  };

  const showRing = () => {
    if (!enabled() || overNative) return;
    if (!ring.isConnected) {
      document.body.append(ring);
    }
    idleHidden = false;
    if (!visible) {
      visible = true;
      ring.classList.add("is-visible");
    }
    syncNativeHide();
  };

  const hideRing = (keepNativeHidden = false) => {
    visible = false;
    idleHidden = keepNativeHidden && ring.isConnected;
    ring.classList.remove("is-visible");
    syncNativeHide();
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
    activeEffect = null;
    canMagnetizeTarget = false;
    ring.classList.remove("is-snapped", "is-wide", "is-lift");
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
      const r = target.getBoundingClientRect();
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
      if (!overNative) showRing();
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

  const textLine = (x: number, y: number) => {
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const node = doc.caretPositionFromPoint?.(x, y)?.offsetNode ?? doc.caretRangeFromPoint?.(x, y)?.startContainer;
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

  const pick = (el: Element | null) => {
    const nativeHit = el?.closest(NATIVE_CONTROLS);
    if (nativeHit) {
      if (!overNative) {
        overNative = true;
        hovered = null;
        beam = null;
        releaseTarget();
        ring.classList.remove("is-text");
        hideRing(false);
      }
      return;
    }
    if (overNative) {
      overNative = false;
      showRing();
    }

    // Check explicit data-lg-cursor="beam" or ignored elements
    let hit = el?.closest<HTMLElement>(selector) ?? null;
    if (hit && ignore && hit.closest(ignore)) hit = null;
    if (hit) {
      const explicit = readExplicitEffect(hit);
      if (explicit === "off") hit = null;
      else if (explicit === "beam") {
        hovered = null;
        releaseTarget();
        beam = fieldLine(el) ?? textLine(px, py) ?? { y: py, h: (parseFloat(getComputedStyle(hit).fontSize) || 16) * 1.25 };
        ring.classList.toggle("is-text", true);
        return;
      } else if (!explicit && isMultilineInline(hit)) {
        // Wrapped inline links in articles stay free / text beam instead of boxing multiple lines
        hit = null;
      }
    }

    beam = hit || !textBeam ? null : (fieldLine(el) ?? textLine(px, py));
    ring.classList.toggle("is-text", !!beam);
    if (hit === hovered) return;
    hovered = hit;
    releaseTarget();
    if (!hit) {
      resetIdleTimer();
      return;
    }

    const rect = hit.getBoundingClientRect();
    const explicit = readExplicitEffect(hit);
    let effect: "highlight" | "lift" | "hover";
    if (explicit === "highlight" || explicit === "lift" || explicit === "hover") {
      effect = explicit;
    } else if (defaultEffect !== "auto") {
      effect = defaultEffect;
    } else {
      effect = rect.height > wideHeight ? "hover" : "highlight";
    }

    target = hit;
    targetRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    targetRectDirty = false;
    lastMagX = NaN;
    lastMagY = NaN;
    lastMagScale = "";
    activeEffect = effect;

    const customPad = hit.dataset.lgCursorPad !== undefined ? Number(hit.dataset.lgCursorPad) : NaN;
    targetPad = Number.isFinite(customPad)
      ? clamp(customPad, 0, 24)
      : effect === "highlight"
        ? PAD_HIGHLIGHT
        : effect === "lift"
          ? 0
          : PAD_WIDE;

    const customRad = hit.dataset.lgCursorRadius !== undefined ? Number(hit.dataset.lgCursorRadius) : NaN;
    if (Number.isFinite(customRad)) {
      targetRadius = clamp(customRad, 0, 999);
    } else {
      let r = radii.get(hit);
      if (r === undefined) {
        r = Math.max(parseFloat(getComputedStyle(hit).borderTopLeftRadius) || 0, 8);
        radii.set(hit, r);
      }
      targetRadius = r;
    }

    const allowMagAttr = hit.dataset.lgCursorMagnet !== "0" && hit.dataset.lgCursorMagnet !== "false";
    canMagnetizeTarget =
      magnetize &&
      allowMagAttr &&
      (effect === "highlight" || effect === "lift") &&
      !isFixedPosition(hit) &&
      rect.width < window.innerWidth * 0.85;

    if (canMagnetizeTarget) {
      // If re-entering mid-return, preserve the element's original style instead of our temp transition
      const prevReturn = returning.get(hit);
      if (prevReturn) {
        clearTimeout(prevReturn.timer);
        returning.delete(hit);
        savedStyle = prevReturn.saved;
      } else {
        savedStyle = {
          translate: hit.style.translate,
          scale: hit.style.scale,
          transition: hit.style.transition,
        };
      }
      hit.style.transition = savedStyle.transition ? `${savedStyle.transition}, ${TRACK_TRANSITION}` : TRACK_TRANSITION;
      if (effect === "lift") hit.setAttribute("data-lg-lifted", "");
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
      hideRing(false);
      return;
    }
    const firstShow = !visible || !ring.isConnected;
    px = e.clientX;
    py = e.clientY;
    if (firstShow) {
      cur.x = px;
      cur.y = py;
    }
    // Coalesce DOM hit-test / textLine to rAF on high-Hz mice, while moving free dot immediately
    pendingPickTarget = e.target instanceof Element ? e.target : null;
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
      pick(document.elementFromPoint(px, py));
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
    hideRing(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!hideNative || !visible) return;
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
    // Authentic iPadOS behavior: fade out pointer while typing
    hideRing(true);
    clearTimeout(idleTimer);
    idleTimer = 0;
  };

  const onMediaChange = () => {
    if (!enabled()) {
      onLeaveOrBlur();
      ring.remove();
    }
  };

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerdown", onPointerDown, { passive: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true });
  window.addEventListener("pointercancel", onPointerUp, { passive: true });
  window.addEventListener("scroll", repick, { passive: true });
  window.addEventListener("resize", repick, { passive: true });
  window.addEventListener(EVT.shift, repick);
  window.addEventListener("blur", onLeaveOrBlur);
  window.addEventListener("keydown", onKeyDown, { passive: true });
  document.addEventListener("transitionrun", onTargetMotion, { capture: true, passive: true });
  document.addEventListener("animationstart", onTargetMotion, { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", onLeaveOrBlur);
  reduce.addEventListener("change", onMediaChange);
  fine.addEventListener("change", onMediaChange);

  const handle: CursorHandle = {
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
      idleHidden = false;
      visible = false;
      root.classList.remove(CLS.cursorHidden);
      ring.remove();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("scroll", repick);
      window.removeEventListener("resize", repick);
      window.removeEventListener(EVT.shift, repick);
      window.removeEventListener("blur", onLeaveOrBlur);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("transitionrun", onTargetMotion, { capture: true });
      document.removeEventListener("animationstart", onTargetMotion, { capture: true });
      document.documentElement.removeEventListener("pointerleave", onLeaveOrBlur);
      reduce.removeEventListener("change", onMediaChange);
      fine.removeEventListener("change", onMediaChange);
    },
  };
  activeCursor = handle;
  return handle;
}
