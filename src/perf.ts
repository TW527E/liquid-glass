// Measure each instance independently. Only the user's manual lite choice is global.
import { CLS, EVT, root } from "./env";

export type Tier = "auto" | "full" | "move" | "lite";
export interface PerfOptions {
  /** localStorage key prefix used by older versions. */
  storagePrefix?: string;
  rememberHours?: number;
  /** A single {level, at} record, also usable with GM_getValue / GM_setValue. */
  key?: string;
  storage?: { get(key: string): unknown; set(key: string, value: { level: number; at: number }): void };
  rememberMs?: number;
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

let prefix = "lg-perf";
let manual = false;
const sessions = new Set<{ level: number; auto(): boolean; reset(): void; change(): void }>();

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

export function perfChoice(): "lite" | "full" | null {
  const value = read(`${prefix}-mode`);
  return value === "lite" || value === "full" ? value : null;
}

export const isLite = () => root.classList.contains(CLS.lite);
export const manualLite = () => manual;

// Preserve the old root classes and events for single-instance sites. No renderer reads them.
function sync() {
  const single = sessions.size === 1 ? sessions.values().next().value : null;
  const level = single?.auto() ? single.level : 0;
  root.classList.toggle(CLS.fadeRim, !manual && level === 1);
  const lite = manual || level === 2;
  if (lite === isLite()) return;
  root.classList.toggle(CLS.lite, lite);
  document.dispatchEvent(new CustomEvent(lite ? EVT.lite : EVT.full));
}

export function setLite(on: boolean) {
  manual = on;
  write(`${prefix}-mode`, on ? "lite" : null);
  write(`${prefix}-lite`, null);
  write(`${prefix}-fade`, null);
  for (const session of sessions) if (session.auto()) session.reset();
  sync();
  for (const session of sessions) session.change();
}

export function initPerf(
  options: PerfOptions | false,
  auto: () => boolean,
  canMove: () => boolean,
  change: () => void,
) {
  const config = options || {};
  const base = config.storagePrefix ?? "lg-perf";
  const key = config.key ?? base;
  const modern = config.key !== undefined || !!config.storage;
  const remember = config.rememberMs ?? (config.rememberHours ?? 5) * 3_600_000;
  if (!sessions.size) {
    prefix = base;
    if (perfChoice() === "full") write(`${prefix}-mode`, null);
    manual = manual || isLite() || perfChoice() === "lite";
  }
  const recent = (at: number) => at > 0 && Date.now() - at < remember;
  function saved() {
    if (!options) return 0;
    if (!modern) return recent(Number(read(`${base}-lite`))) ? 2 : recent(Number(read(`${base}-fade`))) ? 1 : 0;
    try {
      const record = config.storage ? config.storage.get(key) : JSON.parse(read(key) ?? "null");
      return record && recent(record.at) && (record.level === 1 || record.level === 2) ? record.level : 0;
    } catch {
      return 0;
    }
  }
  function save(level: number) {
    if (!options) return;
    const value = { level, at: level ? Date.now() : 0 };
    if (!modern) {
      write(`${base}-fade`, level === 1 ? String(value.at) : null);
      write(`${base}-lite`, level === 2 ? String(value.at) : null);
    } else if (config.storage) {
      try { config.storage.set(key, value); } catch { /* Site data may be blocked. */ }
    } else write(key, level ? JSON.stringify(value) : null);
  }

  // The fastest frame seen is roughly the display interval; capped at 60Hz so a device that is
  // slow from the start can still be caught.
  let best = 1000 / 60;
  let frames: number[] = [];
  let strikes = 0;
  let active = 0;
  let last = 0;
  let raf = 0;
  let destroyed = false;

  function reset() {
    cancelAnimationFrame(raf);
    raf = last = strikes = session.level = 0;
    frames = [];
    best = 1000 / 60;
    save(0);
  }
  const session = { level: saved(), auto, reset, change };
  sessions.add(session);
  sync();
  const measuring = () => options && auto() && !manual && session.level < 2;
  const frame = (time: number) => {
    raf = 0;
    if (!measuring()) return;
    // A hidden page (another tab, a locked screen) gets throttled frames that say nothing about
    // the device: start over once it shows again.
    if (document.visibilityState !== "visible") {
      frames = [];
      last = 0;
      return;
    }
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
          session.level = session.level === 0 && canMove() ? 1 : 2;
          save(session.level);
          sync();
          change();
          if (!measuring()) return;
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
    if (destroyed || !measuring()) return;
    active = performance.now();
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "mouse") wake();
  };
  const onVisibility = () => {
    frames = [];
    last = 0;
  };

  if (options) {
    window.addEventListener("scroll", wake, { passive: true, capture: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
  }

  return {
    get level() { return session.level; },
    sync,
    wake,
    reset() {
      reset();
      sync();
      change();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      sessions.delete(session);
      sync();
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", wake, true);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
