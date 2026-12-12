// Whether this device keeps up with the full glass.
//
// Everything starts on. If frames keep dropping while the page scrolls or the mouse moves,
// step down one tier, at most twice:
// 1. Fade the WebGL rim out while scrolling (<html class="lg-fade-rim">, as on phones).
//    Only where WebGL is the main path (no compositor glass); the compositor path, which runs
//    no script while scrolling, goes straight to the next.
// 2. Lite mode (<html class="lg-lite">): no refraction, plain frosted glass.
// Each tier is remembered for a few hours so the page does not flip between them.
// Turning lite on by hand wins and switches the automatic check off; turning it off again goes
// back to full refraction with the automatic check on.

import { CLS, EVT, root } from "./env";

export interface PerfOptions {
  /** localStorage key prefix. */
  storagePrefix?: string;
  /** Hours an automatic step-down is remembered before the device is measured again. */
  rememberHours?: number;
}

/** Frames per measurement window. */
const WINDOW = 40;
/** A frame slower than this is dropped: under about 50fps, or 1.7× the display's own interval. */
const SLOW_MS = 20;
const SLOW_RATIO = 1.7;
/** Share of dropped frames in a window that counts as not keeping up. */
const SLOW_SHARE = 0.3;
/** Consecutive bad windows before stepping down, so a busy moment after load is not a verdict. */
const STRIKES = 2;
/**
 * A single frame longer than this is a pause (a long task, a tab switch, a debugger), not a sign
 * of a slow device: the window is thrown away and measuring starts over.
 */
const STALL_MS = 250;
/**
 * Share of frames within ±20% of the window's median for the cadence to count as steady. A steady
 * slow cadence is the browser pacing frames on purpose (Safari in Low Power Mode, a 30Hz
 * display), which lite mode would not fix.
 */
const STEADY_SHARE = 0.8;
/** Keep measuring this long after the last scroll or mouse move (ms). */
const ACTIVE_MS = 200;

let keys = { lite: "lg-perf-lite", fade: "lg-perf-fade", choice: "lg-perf-mode" };
let rememberMs = 5 * 3_600_000;

export const isLite = () => root.classList.contains(CLS.lite);

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    // Private mode or blocked site data: measure again every visit.
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Same as above: the change still applies, it is just not remembered.
  }
}

function remembered(key: string): boolean {
  const at = Number(read(key));
  if (at && Date.now() - at < rememberMs) return true;
  write(key, null);
  return false;
}

/** The user's own choice: "lite", "full" or null for automatic. */
export function perfChoice(): "lite" | "full" | null {
  const value = read(keys.choice);
  return value === "lite" || value === "full" ? value : null;
}

function slowDown() {
  const rimTier = root.classList.contains(CLS.gl) && !root.classList.contains(CLS.composite);
  if (rimTier && !root.classList.contains(CLS.fadeRim)) {
    root.classList.add(CLS.fadeRim);
    write(keys.fade, String(Date.now()));
    return;
  }
  root.classList.add(CLS.lite);
  write(keys.lite, String(Date.now()));
  document.dispatchEvent(new CustomEvent(EVT.lite));
}

/**
 * Switch lite mode by hand. On is remembered and stops the automatic check; off returns to the
 * best tier with the automatic check measuring again, so a device that really cannot keep up
 * still steps down.
 */
export function setLite(on: boolean) {
  write(keys.choice, on ? "lite" : null);
  write(keys.lite, null);
  write(keys.fade, null);
  // Off means the best tier.
  root.classList.remove(CLS.fadeRim);
  if (on === isLite()) return;
  root.classList.toggle(CLS.lite, on);
  document.dispatchEvent(new CustomEvent(on ? EVT.lite : EVT.full));
}

/** Call before the glass starts, so a remembered lite mode never draws refraction at all. */
export function initPerf(options: PerfOptions = {}): { destroy(): void } {
  const prefix = options.storagePrefix ?? "lg-perf";
  keys = { lite: `${prefix}-lite`, fade: `${prefix}-fade`, choice: `${prefix}-mode` };
  if (options.rememberHours !== undefined) rememberMs = options.rememberHours * 3_600_000;

  // "full" was stored by earlier versions for lite turned off by hand: that now means automatic.
  if (read(keys.choice) === "full") write(keys.choice, null);
  const chosen = perfChoice();
  if (chosen === "lite" || (!chosen && remembered(keys.lite))) root.classList.add(CLS.lite);
  else if (!chosen && remembered(keys.fade)) root.classList.add(CLS.fadeRim);
  // Listeners stay on while lite: turning lite off by hand starts measuring again.

  // The fastest frame seen is roughly the display interval; capped at 60Hz so a device that is
  // slow from the start can still be caught.
  let best = 1000 / 60;
  let frames: number[] = [];
  let strikes = 0;
  let active = 0;
  let last = 0;
  let raf = 0;
  let destroyed = false;

  const frame = (time: number) => {
    raf = 0;
    if (last) {
      const d = time - last;
      if (d > STALL_MS) {
        frames = [];
      } else {
        best = Math.min(best, d);
        frames.push(d);
      }
      if (frames.length >= WINDOW) {
        const median = [...frames].sort((a, b) => a - b)[frames.length >> 1];
        const steady = frames.filter((x) => x > median * 0.8 && x < median * 1.25).length / frames.length >= STEADY_SHARE;
        const limit = Math.max(SLOW_MS, best * SLOW_RATIO, steady ? median * SLOW_RATIO : 0);
        const share = frames.filter((x) => x > limit).length / frames.length;
        frames = [];
        strikes = share > SLOW_SHARE ? strikes + 1 : 0;
        if (strikes >= STRIKES) {
          // Measure again after each step; still too slow and it steps again.
          strikes = 0;
          slowDown();
          if (isLite()) return;
        }
      }
    }
    if (performance.now() - active < ACTIVE_MS) {
      last = time;
      raf = requestAnimationFrame(frame);
    } else {
      // Idle time does not count; start over next time.
      last = 0;
    }
  };
  const wake = () => {
    if (destroyed || isLite() || perfChoice() === "lite") return;
    active = performance.now();
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "mouse") wake();
  };

  window.addEventListener("scroll", wake, { passive: true });
  window.addEventListener("pointermove", onPointerMove, { passive: true });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      window.removeEventListener("scroll", wake);
      window.removeEventListener("pointermove", onPointerMove);
    },
  };
}
