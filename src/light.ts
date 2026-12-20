// The cards' highlights: one light for the whole screen, following the mouse; without a mouse
// it drifts slowly by itself. With a mouse it stays where the pointer left the window.
//
// Each lit card gets two spots (the sheen under its content, the bright rim over its edge) that
// slide with the light by transform alone. Moving the pointer then repaints nothing: a gradient
// redrawn at the light's position every frame made the browser redraw the refracting layers
// under it too, which dropped about a third of the frames on a Retina Mac. Only the cards
// nearest the light get spots, as each spot is a layer of its own: on every card they used up
// the GPU's tile memory and cards blinked empty.

/** Reach of the light (px): the sheen's radius. */
const REACH = 338;
/** Cards lit at once, nearest first. */
const MAX_LIT = 2;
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
/** Spot radii (px), matching the sizes in liquid-glass.css. */
const SHEEN_R = 338;
const RIM_R = 182;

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

interface Spots {
  sheen: HTMLElement;
  rim: HTMLElement;
  shown: boolean;
  x: number;
  y: number;
}

function spot(kind: "sheen" | "rim") {
  const wrap = document.createElement("span");
  wrap.className = `lg-light lg-light--${kind}`;
  wrap.setAttribute("aria-hidden", "true");
  wrap.append(document.createElement("span"));
  return wrap;
}

export function initPointerLight(cards: Set<HTMLElement>): PointerLight {
  const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const spots = new Map<HTMLElement, Spots>();

  let x = window.innerWidth * 0.3;
  let y = window.innerHeight * 0.12;
  /** Drifting by itself: only without a mouse. */
  let idle = !fine.matches;
  let raf = 0;
  let last = 0;
  let destroyed = false;

  // The sheen goes in the card's refraction box when it has one: that box is already a layer
  // under the content. A new layer there instead splits the content into layers anew and
  // repaints it, and a card with a large image showed empty for a frame each time it lit up.
  const place = (card: HTMLElement, s: Spots) => {
    const shown = card.hasAttribute("data-refract-ready") && !card.hasAttribute("data-lg-lite") && !card.hasAttribute("data-lg-far");
    const box = shown ? card.querySelector<HTMLElement>(":scope > .lg-refract--composite") : null;
    if (box) {
      if (s.sheen.parentElement !== box) box.append(s.sheen);
    } else {
      // Over a configured surface's own layer (same z-index, so it goes after it)
      const surface = card.querySelector<HTMLElement>(":scope > .lg-surface");
      if (surface) {
        if (s.sheen.previousElementSibling !== surface) surface.after(s.sheen);
      } else if (s.sheen.parentElement !== card) card.prepend(s.sheen);
    }
    if (s.rim.parentElement !== card) card.prepend(s.rim);
  };
  // A lit card switching mode (lite, far, refraction ready, box rebuilt) moves its sheen at
  // once, not at the next pointer move: the old host may be hidden or gone.
  const modes = new MutationObserver((records) => {
    for (const { target } of records) {
      const s = spots.get(target as HTMLElement);
      if (s?.shown) place(target as HTMLElement, s);
    }
  });
  const show = (s: Spots, on: boolean) => {
    if (s.shown === on) return;
    s.shown = on;
    s.sheen.hidden = s.rim.hidden = !on;
  };

  const paint = () => {
    const vh = window.innerHeight;
    const reachSq = REACH * REACH;
    // All layout reads before any write
    const near: [d: number, card: HTMLElement, mx: number, my: number][] = [];
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > vh) continue;
      const dx = Math.max(rect.left - x, 0, x - rect.right);
      const dy = Math.max(rect.top - y, 0, y - rect.bottom);
      const d = dx * dx + dy * dy;
      if (d < reachSq) near.push([d, card, Math.round(x - rect.left), Math.round(y - rect.top)]);
    }
    near.sort((a, b) => a[0] - b[0]);
    const keep = new Set<HTMLElement>();
    for (const [, card, mx, my] of near.slice(0, MAX_LIT)) {
      keep.add(card);
      let s = spots.get(card);
      if (!s) {
        s = { sheen: spot("sheen"), rim: spot("rim"), shown: false, x: NaN, y: NaN };
        spots.set(card, s);
        modes.observe(card, { attributes: true, attributeFilter: ["data-refract-ready", "data-lg-lite", "data-lg-far"], childList: true });
      }
      place(card, s);
      show(s, true);
      if (s.x === mx && s.y === my) continue;
      s.x = mx;
      s.y = my;
      (s.sheen.firstChild as HTMLElement).style.transform = `translate3d(${mx - SHEEN_R}px,${my - SHEEN_R}px,0)`;
      (s.rim.firstChild as HTMLElement).style.transform = `translate3d(${mx - RIM_R}px,${my - RIM_R}px,0)`;
    }
    for (const [card, s] of spots) if (!keep.has(card)) show(s, false);
  };

  const drop = (card: HTMLElement) => {
    const s = spots.get(card);
    if (!s) return;
    s.sheen.remove();
    s.rim.remove();
    spots.delete(card);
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
      drop(card);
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
      modes.disconnect();
      for (const card of [...spots.keys()]) drop(card);
      cards.clear();
    },
  };
}
