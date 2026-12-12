# `@tw527e/liquid-glass`

Liquid glass cards over a fixed background image: compositor-driven refraction where supported, shared-context WebGL edge refraction elsewhere, with SVG displacement and CSS frosted-glass fallbacks. Zero runtime dependencies.

## How it works

`createLiquidGlass()` picks the best rendering path the current browser and GPU support:

| Path | Mode | Where it runs |
| --- | --- | --- |
| **Compositor** | `"composite"` | Chromium and Firefox (`ScrollTimeline` + `plus-lighter`). Scroll-driven background copies with SVG displacement filters stay aligned on the compositor thread with zero per-frame JS. Sticky cards, cards inside a nested scroller, very tall cards (> 2 viewports), or cards with `data-lg-engine="gl"` automatically route to WebGL. |
| **WebGL** | `"gl"` | Safari, mobile browsers, and cards that cannot use the compositor path. One shared WebGL context draws only the refracting rim band per card, over a pre-blurred fixed frost layer. |
| **SVG** | `"backdrop"` / `"mirror"` | Wide screens (≥ 960px) without WebGL, when same-origin displacement maps (`maps`) are provided. |
| **CSS** | `"css"` | Software GPUs, lite mode, `prefers-reduced-transparency: reduce`, or cards exceeding resource budgets. |

## Quick start

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>

<main class="page">
  <section class="card lg-glass" data-lg-refract>Default glass</section>
  <section class="card lg-glass lg-glass--clear" data-lg-refract>Clear glass</section>
  <section class="card lg-glass lg-glass--tint" data-lg-refract>Tinted glass</section>
</main>
```

```ts
import "@tw527e/liquid-glass/style.css";
import { createLiquidGlass, preload, showBackground } from "@tw527e/liquid-glass";

const glass = createLiquidGlass({
  maps: "/maps/",        // optional: same-origin URL of ./maps/* for SVG fallback
  overscroll: ".page",   // optional: custom bounce container
});

const bgImg = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
preload("/bg.webp").then((src) => showBackground(bgImg, src));
```

## API

### `createLiquidGlass(options?)`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `background` | `HTMLElement \| string` | `".lg-bg"` | Fixed background container holding `img.lg-bg__img` and `.lg-bg__scrim`. |
| `glass` | `string` | `".lg-glass"` | Selector for surfaces lit by the pointer highlight. |
| `refract` | `string` | `"[data-lg-refract]"` | Selector for surfaces that refract the background. |
| `maps` | `string` | `undefined` | Same-origin HTTP(S) base URL (without query/hash) for pre-generated displacement maps (`maps/`). Only needed for the SVG fallback. |
| `overscroll` | `HTMLElement \| string \| null` | `null` | Element shifted by custom overscroll bounce. Omit or pass `null` to keep the browser's native bounce. |
| `fadeOnScroll` | `boolean` | `false` | Fade the WebGL rim out while scrolling and redraw once idle. |
| `engine` | `"auto" \| "composite" \| "gl" \| "svg"` | `"auto"` | Force a specific engine (mainly for testing). Per-card override: `data-lg-engine="gl"`. |
| `perf` | `PerfOptions \| false` | `{}` | Automatic frame-drop step-down configuration, or `false` to disable monitoring. |
| `cursor` | `boolean \| CursorOptions` | `false` | Enable the iPadOS-inspired magnetic pointer (`true` for overlay mode, or pass `CursorOptions` such as `{ hideNative: true }`). |
| `liteToggle` | `string \| null` | `"[data-lg-lite-toggle]"` | Buttons that switch lite mode. The library handles the click and keeps `aria-pressed` (plus `title` / `aria-label` from `data-lg-title-on` / `data-lg-title-off`) in step, automatic step-downs included. `null` for none. |

Returns a `LiquidGlass` instance:

- `mode`: `"composite" | "gl" | "backdrop" | "mirror" | "css"`
- `cursor`: active `CursorHandle` when `options.cursor` is enabled, else `null`.
- `add(el: HTMLElement)`: attach pointer light and (if matching `refract`) refraction to a dynamically added card.
- `remove(el: HTMLElement)`: detach and release resources for a card.
- `refresh()`: invalidate cached geometry/styles and redraw.
- `destroy()`: tear down all listeners, observers, timers, canvases, SVG filters, magnetic pointer, and blob URLs. Call this before remounting on SPA/AJAX navigation.
- `setLite(on: boolean)` / `isLite()`: manually switch between full refraction and plain CSS frosted glass. Turning lite on is remembered in `localStorage` and stops automatic monitoring; turning it off returns to full refraction with automatic monitoring on again.

### iPadOS Magnetic Pointer (`initCursor` / `options.cursor`)

Can be enabled via `createLiquidGlass({ cursor: ... })` or initialized standalone via `initCursor(options)`:

```ts
interface CursorOptions {
  hideNative?: boolean;                                 // Hide OS cursor for true iPadOS pointer mode (default false)
  defaultEffect?: "auto" | "highlight" | "lift" | "hover"; // Default snap effect (default "auto")
  selector?: string;                                    // Snap targets (default "a, button, [role='button'], summary, label, [data-lg-cursor]")
  ignore?: string;                                      // Excluded targets (default "[data-lg-cursor='off']")
  textBeam?: boolean;                                   // Morph to vertical I-beam over text & inputs (default true)
  magnetize?: boolean;                                  // Magnetically translate/scale snapped controls (default true)
  liftScale?: number;                                   // Scale for `lift` targets (default 1.02)
  wideHeight?: number;                                  // Height threshold where "auto" picks `hover` (default 72)
  parallax?: number;                                    // Pointer parallax share while snapped (default 0.2)
  maxShift?: number;                                    // Max pointer shift in px (default 8)
  idleHideMs?: number;                                  // Auto-fade idle dot in ms (default 3000 when hideNative, else 0)
}
```

Per-element snap effects (`data-lg-cursor`):
- `highlight`: wraps control in a translucent glass platter and gently translates both pointer and control toward the mouse (default for buttons, links, pills).
- `lift`: dissolves dot into a subtle sheen while lifting and subtly scaling the tile (`data-lg-lifted`).
- `hover`: ultra-subtle spotlight for large cards without moving or scaling the card text.
- `beam`: forces vertical I-beam text cursor.
- `off`: skips snapping.
- `native`: temporarily hides the custom pointer and restores the OS cursor (automatically applied over `iframe`, `select`, `input[type="range"]`, `input[type="color"]`).

Per-element fine-tuning for non-standard designs:
- `data-lg-cursor-pad="<px>"`: override snap padding (`0–24`).
- `data-lg-cursor-radius="<px>"`: override snap corner radius.
- `data-lg-cursor-magnet="0"`: keep visual platter without translating the element (useful for `position: fixed` controls).

Safety when `hideNative: true`: the OS cursor is only hidden while a fine mouse pointer is active and `prefers-reduced-motion` is off; touch input, window blur, reduced-motion changes, native controls, or `destroy()` immediately restore the OS cursor. Wrapped multi-line inline links are automatically skipped rather than boxed.

## Standard Components & Non-Standard Design Contract

Core `@tw527e/liquid-glass/style.css` provides unopinionated material primitives (`.lg-bg`, `.lg-glass`, `.lg-glass--clear`, `.lg-glass--tint`, `.lg-cursor`).

For standard UI building blocks, optionally import `@tw527e/liquid-glass/components.css`:
- `.lg-card`: standard content card (`28px` uniform radius, safe for `data-lg-refract`).
- `.lg-tile`: interactive tile (`22px` radius, pairs with `data-lg-cursor="lift"`).
- `.lg-btn` / `.lg-pill`: glass buttons & pills (`14px` / `999px` radius; omit `data-lg-refract` so the 48px refraction band does not crowd small controls).
- `.lg-bar`: frosted floating toolbar / navbar.
- `.lg-field`: recessed translucent input field.

**Contract for non-standard / custom designs:**
- Apply `data-lg-refract` only to elements ≥ 80×80px with uniform corner radii and **no CSS transition on `border-radius`** (transitioning `border-radius` causes WebGL to sample the initial radius mid-transition).
- Add `data-lg-engine="gl"` on sticky, nested-scroller, or special-positioned elements.
- Use `data-lg-cursor*` attributes to explicitly configure pointer behavior on custom shapes.

### Background helpers

- `preload(src, timeoutMs = 8000, options?: { referrerPolicy?: ReferrerPolicy }): Promise<string>` — loads and decodes an image offscreen with `crossOrigin = "anonymous"` for cross-origin URLs (resolved against `document.baseURI`). Caps concurrent in-flight loads at 4.
- `showBackground(img, src, { fadeMs = 300, timeoutMs = 8000 }?): Promise<boolean>` — loads and decodes `src` first, then fades out the current image, swaps, fades in, and dispatches `lg:background`. Returns `false` and keeps/restores the previous image if loading fails or a newer call supersedes it.

### Performance monitoring (`perf`)

```ts
interface PerfOptions {
  storagePrefix?: string; // localStorage prefix (default "lg-perf")
  rememberHours?: number; // hours to remember an automatic step-down (default 5)
}
```

While the user scrolls or moves the mouse, frames are measured in 40-frame windows:

- Single long stalls (> 250 ms, e.g. tab switch or long task) discard the window instead of penalizing the device.
- Steady paced cadences (e.g. 30 Hz displays or Safari Low Power Mode, where ≥ 80% of frames sit within ±20% of the median) never trigger a step-down.
- Two consecutive irregular slow windows step down one tier:
  - Compositor glass: `full` → `lite` (CSS frosted glass). The compositor runs no script while scrolling, so it never falls back to WebGL.
  - WebGL as the main path (no compositor support, e.g. Safari): `full` → `fade-rim` → `lite`.
- `setLite(true)` turns monitoring off; `setLite(false)` turns it back on (`perfChoice()` returns `"lite"` or `null`).
- The WebGL engine is created only when a card needs it, so a page drawn wholly by the compositor has no WebGL context and no `lg-liquid--gl` class.

## CSS customization

Tokens are declared inside `:where(:root)` so any stylesheet rule overrides them. Light and dark themes follow `prefers-color-scheme`, or force either with `<html data-theme="light">` / `<html data-theme="dark">`.

- `--lg-blur`: blur radius (default `14px`; `4px` on `.lg-glass--clear`).
- `--lg-glass` / `--lg-glass-clear`: surface tint colour.
- `--lg-tint` / `--lg-tint-amount`: accent tint and mix percentage for `.lg-glass--tint`.
- `--lg-page` / `--lg-scrim`: fallback background colour and scrim overlay.

## Resource budgets & security

- **Cross-origin images**: cross-origin URLs load with `crossOrigin = "anonymous"` (preserving explicit `crossorigin` and `referrerpolicy` attributes on generated copies). If an image cannot be sampled (e.g. missing CORS headers or cross-origin redirect), the engine catches `SecurityError` and falls back to CSS frosted glass.
- **Budgets**: active refracting cards are capped at 64, distinct blur radii at 8 (`0–64px`), and per-card / total physical pixel budgets are re-evaluated on resize. Any card exceeding the budget falls back cleanly to CSS frosted glass.

## Development

```sh
pnpm install
pnpm build   # build dist/liquid-glass.js, dist/liquid-glass.css, and dist/*.d.ts
pnpm check   # TypeScript type check
pnpm dev     # local demo server (vite --config vite.config.ts demo)
pnpm maps    # regenerate pre-baked SVG displacement maps in maps/
```

## License

MIT
