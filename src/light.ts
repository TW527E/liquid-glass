// The rim highlight's light: one light for the whole screen, following the mouse; without a
// mouse it drifts slowly by itself. With a mouse it stays where the pointer left the window: a
// drift there repaints every lit card twenty times a second for as long as the page is open,
// which made heavy pages (large images, many cards) flicker in some GPU setups.
//
// The light's position is written on each card (in card coordinates), and only on cards it
// reaches. Writing it on <html> or using background-attachment: fixed would restyle the whole
// page on every mouse move and repaint every card while scrolling.

/** Reach of the light (px): the sheen is a 520px circle, transparent past 65%. */
const REACH = 340;
/** Updates per second while drifting: it moves slowly, every frame is not needed. */
const IDLE_FPS = 20;
/** Seconds per drift (one way; it goes back and forth). */
const IDLE_SECONDS = 18;
/** The drift's path (share of the viewport) and when it reaches each point. */
const PATH: [at: number, x: number, y: number][] = [
  [0, 0.18, 0.06],
  [0.35, 0.72, 0.22],
  [0.7, 0.48, 0.64],
  [1, 0.12, 0.8],
];

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Where the drifting light is at time ms. */
function idlePoint(time: number): [number, number] {
  const cycle = (time / 1000 / IDLE_SECONDS) % 2;
  const t = cycle > 1 ? 2 - cycle : cycle;
  let i = 1;
  while (i < PATH.length - 1 && PATH[i][0] < t) i++;
  const [a0, ax, ay] = PATH[i - 1];
  const [a1, bx, by] = PATH[i];
  const k = smooth((t - a0) / (a1 - a0));
  return [(ax + (bx - ax) * k) * window.innerWidth, (ay + (by - ay) * k) * window.innerHeight];
}

export interface PointerLight {
  add(card: HTMLElement): void;
  remove(card: HTMLElement): void;
  destroy(): void;
}

export function initPointerLight(cards: Set<HTMLElement>): PointerLight {
  const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  /** Cards lit last time: once the light leaves, write one last time so the highlight clears. */
  const lit = new WeakSet<HTMLElement>();
  /** Last written (mx, my) per card to avoid redundant style mutations. */
  const lastPos = new WeakMap<HTMLElement, [number, number]>();

  let x = window.innerWidth * 0.3;
  let y = window.innerHeight * 0.12;
  /** Drifting by itself: only without a mouse. */
  let idle = !fine.matches;
  let raf = 0;
  let last = 0;
  let destroyed = false;

  const paint = () => {
    const vh = window.innerHeight;
    const reachSq = REACH * REACH;
    // Phase 1: batch all layout reads before any style writes (0 forced reflows)
    const updates: [HTMLElement, number, number, boolean][] = [];
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > vh) continue;
      const dx = Math.max(rect.left - x, 0, x - rect.right);
      const dy = Math.max(rect.top - y, 0, y - rect.bottom);
      const near = dx * dx + dy * dy < reachSq;
      if (!near && !lit.has(card)) continue;
      const mx = Math.round(x - rect.left);
      const my = Math.round(y - rect.top);
      const prev = lastPos.get(card);
      if (!prev || prev[0] !== mx || prev[1] !== my || near !== lit.has(card)) {
        updates.push([card, mx, my, near]);
      }
    }
    // Phase 2: apply only changed style writes
    for (const [card, mx, my, near] of updates) {
      card.style.setProperty("--mx", `${mx}px`);
      card.style.setProperty("--my", `${my}px`);
      lastPos.set(card, [mx, my]);
      if (near) lit.add(card);
      else lit.delete(card);
    }
  };

  const frame = (time: number) => {
    raf = 0;
    if (!cards.size) return;
    if (idle) {
      if (reduce.matches) return paint();
      if (time - last >= 1000 / IDLE_FPS) {
        last = time;
        [x, y] = idlePoint(time);
        paint();
      }
      raf = requestAnimationFrame(frame);
      return;
    }
    paint();
  };
  const schedule = () => {
    if (!destroyed && !raf) raf = requestAnimationFrame(frame);
  };

  // Cards scroll and the light does not, so their local positions change on scroll
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("lg:shift", schedule);
  window.addEventListener("resize", schedule, { passive: true });
  reduce.addEventListener("change", schedule);
  schedule();

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    idle = false;
    x = e.clientX;
    y = e.clientY;
    schedule();
  };
  const onFineChange = () => {
    idle = !fine.matches;
    schedule();
  };

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  fine.addEventListener("change", onFineChange);

  return {
    add(card) {
      if (destroyed) return;
      cards.add(card);
      schedule();
    },
    remove(card) {
      cards.delete(card);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      raf = 0;
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("lg:shift", schedule);
      window.removeEventListener("resize", schedule);
      reduce.removeEventListener("change", schedule);
      window.removeEventListener("pointermove", onPointerMove);
      fine.removeEventListener("change", onFineChange);
      cards.clear();
    },
  };
}
