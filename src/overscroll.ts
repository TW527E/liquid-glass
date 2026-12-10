// The bounce past the top and bottom of the page, done here.
//
// The browser's own bounce is switched off (overscroll-behavior in liquid-glass.css): Chrome
// does not tell the page how far it moved, and Safari drags the fixed background along, so the
// glass and the cursor fall out of line. Done here, the offset is known, lg:shift goes out at
// once and the glass redraws in the same frame; a mouse wheel at either end bounces too.
//
// The page moves with position: relative and top, not transform: a transform would make any
// position: fixed glass inside the page relative to the page instead of the viewport.

import { EVT } from "./env";

/** Furthest the page moves (px). */
const MAX = 120;
/** Wheel resistance: lower is harder to pull. */
const WHEEL_PULL = 0.4;
/** Finger resistance. */
const TOUCH_PULL = 0.55;
/** Spring back after this long without wheel events (ms); trackpads send one about every 16ms. */
const HOLD = 80;
/** Spring speed: share left after every 16.7ms. */
const SPRING = 0.8;

/** How far the bounce has moved the page right now (px). */
let shift = 0;
export const currentShift = () => shift;

/** How far the page moves for a finger pull of pull px: heavier the further, never past MAX. */
const rubber = (pull: number) => MAX * (1 - 1 / ((pull * TOUCH_PULL) / MAX + 1));

export function initOverscroll(page: HTMLElement): { destroy(): void } {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const root = document.documentElement;
  root.classList.add("lg-overscroll");

  let offset = 0;
  let shown = 0;
  let lastInput = 0;
  let touching = false;
  let raf = 0;
  let last = 0;
  let destroyed = false;

  const edge = () => {
    const max = root.scrollHeight - window.innerHeight;
    return { top: window.scrollY <= 0, bottom: window.scrollY >= max - 1 };
  };

  const show = () => {
    const px = Math.round(offset * 2) / 2;
    if (px === shown) return;
    shown = px;
    page.style.top = px ? `${px}px` : "";
    shift = px;
    window.dispatchEvent(new Event(EVT.shift));
  };

  const frame = (time: number) => {
    raf = 0;
    const dt = last ? Math.min(time - last, 50) : 16.7;
    last = time;
    if (!touching && performance.now() - lastInput > HOLD) {
      offset *= Math.pow(SPRING, dt / 16.7);
      if (Math.abs(offset) < 0.5) offset = 0;
    }
    show();
    if (offset || touching) raf = requestAnimationFrame(frame);
    else last = 0;
  };
  const kick = () => {
    if (!destroyed && !raf) raf = requestAnimationFrame(frame);
  };

  const onWheel = (e: WheelEvent) => {
    // ctrl + wheel zooms
    if (reduce.matches || e.ctrlKey) return;
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1);
    if (!delta) return;
    const { top, bottom } = edge();
    const out = (top && delta < 0) || (bottom && delta > 0);
    if (out) {
      // Heavier the further
      const room = Math.max(1 - Math.abs(offset) / MAX, 0);
      offset -= delta * WHEEL_PULL * room * room;
    } else if (offset) {
      // Scrolling back: take up the pull first, without overshooting
      const next = offset - delta;
      offset = Math.sign(next) === Math.sign(offset) ? next : 0;
    } else return;
    lastInput = performance.now();
    kick();
  };
  window.addEventListener("wheel", onWheel, { passive: true });

  // Fingers: measure the pull from the moment an end is reached
  let anchor: number | null = null;
  const onTouchStart = (e: TouchEvent) => {
    if (reduce.matches || e.touches.length > 1) return;
    touching = true;
    anchor = null;
  };
  const onTouchMove = (e: TouchEvent) => {
    if (!touching || e.touches.length > 1) return;
    const y = e.touches[0].clientY;
    const { top, bottom } = edge();
    if (anchor === null) {
      if (top || bottom) anchor = y;
      return;
    }
    const pull = y - anchor;
    if (top && pull > 0) offset = rubber(pull);
    else if (bottom && pull < 0) offset = -rubber(-pull);
    else {
      offset = 0;
      anchor = top || bottom ? y : null;
    }
    kick();
  };
  const release = () => {
    if (!touching) return;
    touching = false;
    kick();
  };
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchmove", onTouchMove, { passive: true });
  window.addEventListener("touchend", release, { passive: true });
  window.addEventListener("touchcancel", release, { passive: true });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", release);
      window.removeEventListener("touchcancel", release);
      page.style.top = "";
      shift = 0;
      root.classList.remove("lg-overscroll");
    },
  };
}
