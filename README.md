# `@tw527e/liquid-glass`

Liquid glass cards over a fixed background image: compositor-driven refraction where supported, shared-context WebGL edge refraction elsewhere, with SVG displacement and CSS frosted-glass fallbacks. Zero runtime dependencies.

## How it works

`createLiquidGlass()` picks the best rendering path the current browser and GPU support:

| Path | Mode | Where it runs |
| --- | --- | --- |
| **Compositor** | `"composite"` | Chromium and Firefox (`ScrollTimeline` + `plus-lighter`). Used for the DOM `.lg-bg` background, wallpaper backgrounds and configurable surfaces alike. Scroll-driven background copies with SVG displacement filters stay aligned on the compositor thread: tall elements (a 12000px timeline) composite a viewport-sized crop, sticky and fixed elements, nested scrollers, scrolling hosts and translated ancestors use scroll timelines, so none of them needs JS per scroll frame. Cards with `data-lg-engine="gl"`, and the few cases listed under [Compositor coverage](#compositor-coverage), route to WebGL. |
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
| `background` | `HTMLElement \| string \| BackgroundOptions` | `".lg-bg"` | Fixed background container holding `img.lg-bg__img` and `.lg-bg__scrim`, or a host-painted wallpaper description (see [Wallpaper](#wallpaper-without-lg-bg)). |
| `glass` | `string` | `".lg-glass"` | Selector for surfaces lit by the pointer highlight. |
| `refract` | `string` | `"[data-lg-refract]"` | Selector for surfaces that refract the background. |
| `maps` | `string` | `undefined` | Same-origin HTTP(S) base URL (without query/hash) for pre-generated displacement maps (`maps/`). Only needed for the SVG fallback. |
| `overscroll` | `HTMLElement \| string \| null` | `null` | Element shifted by custom overscroll bounce. Omit or pass `null` to keep the browser's native bounce. |
| `fadeOnScroll` | `boolean` | `false` | Fade the WebGL rim out while scrolling and redraw once idle. |
| `engine` | `"auto" \| "composite" \| "gl" \| "svg"` | `"auto"` | Force a specific engine (mainly for testing). Per-card override: `data-lg-engine="gl"`. |
| `perf` | `PerfOptions \| false` | `{}` | Automatic frame-drop step-down configuration, or `false` to disable monitoring. |
| `cursor` | `boolean \| CursorOptions` | `false` | Enable the iPadOS-inspired magnetic pointer (`true` for overlay mode, or pass `CursorOptions` such as `{ hideNative: true }`). |
| `tier` | `"auto" \| "full" \| "move" \| "lite"` | `"auto"` | This instance's performance tier (see [Tiers](#tiers-and-reduced-transparency)). |
| `reducedTransparency` | `"respect" \| "ignore"` | `"respect"` | `"ignore"` keeps refraction and blur under `prefers-reduced-transparency: reduce`. `forced-colors: active` is always solid. |
| `onState` | `(state, el) => void` | — | Renderer and reason for each surface, called only on change (see [State](#state-and-reasons)). |
| `liteToggle` | `string \| null` | `"[data-lg-lite-toggle]"` | Buttons that switch lite mode. The library handles the click and keeps `aria-pressed` (plus `title` / `aria-label` from `data-lg-title-on` / `data-lg-title-off`) in step, automatic step-downs included. `null` for none. |

Returns a `LiquidGlass` instance:

- `mode`: `"composite" | "gl" | "backdrop" | "mirror" | "css"`
- `cursor`: active `CursorHandle` when `options.cursor` is enabled, else `null`.
- `add(el: HTMLElement)`: attach pointer light and (if matching `refract`) refraction to a dynamically added card.
- `remove(el: HTMLElement)`: detach and release resources for a card.
- `refresh()`: invalidate cached geometry/styles and redraw.
- `destroy()`: tear down all listeners, observers, timers, canvases, SVG filters, magnetic pointer, and blob URLs. Call this before remounting on SPA/AJAX navigation.
- `add(el, options?: SurfaceOptions)` / `update(el, options)`: see [Configurable surfaces](#configurable-surfaces).
- `setBackground(background: BackgroundOptions)`, `setTier(tier)`, `setReducedTransparency(value)`, `resetPerformance()`: change this instance at runtime.
- `setLite(on: boolean)` / `isLite()`: manually switch between full refraction and plain CSS frosted glass. Turning lite on is remembered in `localStorage` and stops automatic monitoring; turning it off returns to full refraction with automatic monitoring on again.

### Configurable surfaces

Since v0.2.0 any element can be glass, with its own settings, without matching the `glass` / `refract` selectors. Elements may live in open or closed shadow roots (pass the element itself) or in a `showModal()` dialog in the top layer.

```ts
glass.add(timeline, { blur: 14, opacity: 0.78, tint: [21, 32, 43], radius: 28 });
glass.add(sidebar, { local: true, inset: 8, zIndex: -2 });
glass.update(sidebar, { opacity: 0.42 }); // merges; omitted options are kept
glass.remove(sidebar);
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `blur` | `number` | `14` | Frost blur in CSS px (`0–64`). |
| `opacity` | `number` | — | Tint opacity, `0–1`. |
| `tint` | `[r, g, b] \| string` | — | Underlying colour (the host theme's base colour). |
| `radius` | `number` | computed `border-top-left-radius` | Corner radius in px. |
| `inset` | `number` | `0` | Inset of the glass layer inside the element, in px. |
| `highlight` | `boolean` | `true` | Specular rim highlight, kept visible at any opacity. |
| `compactEdges` | `boolean` | `false` | Narrower refraction band for small popups. |
| `extendTop` | `number \| () => number` | `0` | Extend the glass upwards to join a sticky bar above. Local layers are clipped by the host's overflow. |
| `zIndex` | `number` | `-1` | z-index of the generated layer. |
| `local` | `boolean` | fixed for page surfaces; local in shadow roots, dialogs and `.lg-glass` cards | Put the layer inside the element so it moves with it or with an inner scroller. A `position: static` host gets inline `position: relative` (and `isolation: isolate` where needed) until `remove()` / `destroy()`, which restore the previous inline values. |
| `onState` | `(state, el) => void` | — | Per-surface state callback. |

Option changes redraw immediately; size changes are followed with a `ResizeObserver`. Tall elements (even 10000px+) draw only the visible range. Instances that share a background share one WebGL context (when WebGL is needed at all) and the sampled textures. `remove(el)` and `destroy()` release layers, canvases, contexts, observers and listeners, which matters on SPA pages. With the DOM `.lg-bg` background, `add(el)` without options keeps the legacy selector routing; options (or a wallpaper background) select this path.

### Wallpaper without `.lg-bg`

Describe a fixed wallpaper the host paints itself, and the refraction is sampled so it lines up pixel for pixel with `background-size` / `background-position` / `background-repeat` and `filter: brightness(1 - dim)`:

```ts
const glass = createLiquidGlass({
  background: {
    image: wallpaperImg,     // HTMLImageElement or URL (data: URLs too; http(s) loads with crossOrigin="anonymous")
    fit: "cover",            // "cover" | "contain" | "repeat"
    position: "center",      // any CSS background-position
    dim: 0.12,               // 0–1
    box: wallpaperElement,   // optional positioning area: element or () => DOMRect; default: viewport without scrollbars
  },
});
glass.setBackground({ image: next, fit: "contain", position: "top", dim: 0, box: wallpaperElement });
```

Pass the same `HTMLImageElement` the host shows (keeps its `referrerPolicy`), and pass `box` when the host's wallpaper element covers the scrollbar gutter (`position: fixed; inset: 0` with classic scrollbars). Call `refresh()` if the box moves without a scroll, resize or other render signal. The library samples the wallpaper; painting it stays with the host. A failed load, a tainted cross-origin image (`SecurityError`) or an image that is not loaded yet falls back to frosted glass and is reported through `onState`.

### Compositor coverage

In `auto` on Chromium and Firefox, every surface (legacy cards, wallpaper backgrounds and `add(el, options)`) is routed the same way: `composite` → `gl` (no compositor support, e.g. Safari) → `blur` (lite, a known software GPU, an unusable image, no WebGL) → `solid` (`reducedTransparency: "respect"` under `prefers-reduced-transparency: reduce`, `forced-colors: active`, no `backdrop-filter`). `engine: "gl"` or `data-lg-engine="gl"` forces WebGL.

These run on the compositor with no JS per scroll frame: ordinary cards, elements taller than the viewport (a 970px crop for an 800px viewport follows the real top and bottom edges), `position: sticky` and `position: fixed` elements, elements inside nested scrollers, `local` hosts that scroll themselves (`overflow-y: auto` rails), ancestors with a `translate` (zero included), `overflow: clip`, popovers and `showModal()` dialogs, and open or closed shadow roots. An `extendTop` function is sampled once per scroll frame and only remeasures its own surface when the value changes; a constant number costs nothing.

Still measured in JS: `local` surfaces whose ancestors scale them, and non-local overlays clipped by a separate ancestor's `overflow`. Call `refresh()` when a scroll range or position changes without a resize.

A surface goes to WebGL, with a reason in `onState`, when its cropped texture exceeds 4096px per side or 4,000,000 physical pixels or its maps cannot be prepared (`composite-unfit`; a failed map retries once after an image or DPR change), or when the instance runs past 64 composited surfaces or 32,000,000 physical pixels (`composite-budget`). A page drawn wholly by the compositor never creates a WebGL context. Software-GPU detection uses the WebGPU adapter's `isFallbackAdapter` flag and opens no WebGL probe; when the browser reports no adapter, the frame monitor steps a slow device down instead.

### Tiers and reduced transparency

Each instance has its own tier and its own automatic step-down, so several groups on one page do not affect each other:

- `auto`: step down when frames drop. Compositor surfaces go straight to `lite` (no WebGL is created on the way); WebGL surfaces go `move` first and then `lite`.
- `full`: never step down; refraction keeps drawing while scrolling.
- `move`: on WebGL, a surface hides its rim while its own position or wallpaper sample changes and shows it again 140 ms after it stops; stationary surfaces (fixed or sticky panes while another column scrolls) keep their rim. On the compositor nothing is redrawn while scrolling, so `move` behaves like `full`: the rim stays, and the state is `{ renderer: "composite", fade: false }` with no move reason.
- `lite`: frost only, no refraction.

`fadeOnScroll: true` on an `auto` instance fades rims in motion (reported as `fade: true` with no reason) without pretending to be a manual `move`. The global `setLite()` / `isLite()` / `perfChoice()` and `lg:lite` / `lg:full` events keep working and apply to `auto` instances.

`reducedTransparency: "ignore"` (or `setReducedTransparency("ignore")`) keeps glass under `prefers-reduced-transparency: reduce`; on Windows that query follows the system "Transparency effects" switch. CSS follows through `[data-lg-reduced="ignore"]` on the instance's layers. `forced-colors: active` always gives a solid surface.

### State and reasons

```ts
createLiquidGlass({
  onState({ renderer, reason, fade }, el) {
    // renderer: "composite" | "gl" | "backdrop" | "mirror" | "blur" | "solid" | "off"
  },
});
```

Called per surface and only on change; `remove(el)` and `destroy()` report `{ renderer: "off" }`. `blur` (frosted glass) and `solid` are separate. Reasons: `reduced-transparency`, `forced-colors`, `backdrop-unavailable`, `manual-lite`, `performance-lite`, `manual-move`, `performance-move` (WebGL only), `composite-unfit`, `composite-budget` (with `renderer: "gl"` after the hand-off), `image-unavailable`, `image-security`, `webgl-unavailable`, `context-lost`, `software-gpu`, `not-visible`. The legacy `mode` getter still reports `"css"` for fallback paths.

### Styles in shadow roots and userscripts

```ts
import { css, injectStyles } from "@tw527e/liquid-glass";
const remove = injectStyles(shadowRoot, { components: false }); // idempotent per root
```

`css` is the stylesheet as a string (`liquidGlassCss` and `componentsCss` separately). Configurable surfaces style their own layers inline and scope state to `[data-lg-*]` attributes on those layers, so they do not need classes on `<html>`.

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

Hosts with shadow roots and their own target rules (v0.2.0):

- `roots: (Document | ShadowRoot)[]`: extra roots to hit-test, closed shadow roots included; `addRoot(root)` / `removeRoot(root)` for roots created later. Hits are resolved in paint order.
- `resolve(hit) => Element | rect geometry | null`: map the hit to the element to snap to, a rectangle, or `null` to ignore it.
- `variant(target) => string | undefined`: sets `data-lg-variant` on the ring for host styling (e.g. `nav`, `slider`).
- `tone(el) => "light" | "dark" | undefined`: ring palette under the pointer (default: inferred from `color`).
- `handle.setEnabled(on)` / `handle.enabled`. The cursor never starts on coarse pointers, respects `prefers-reduced-motion`, turns off under `forced-colors: active`, and follows these media queries live.
- The ring stays above `showModal()` dialogs and popovers opened after it, and repicks when inner scrollers scroll.

With `hideNative: true`, the OS cursor hides only while the replacement pointer is visible. Idle fade, typing, touch input, window blur, page hiding, reduced motion, native controls and `destroy()` restore the OS cursor. After switching back to the window the next mouse move restores the magnetic pointer. Wrapped multi-line inline links are automatically skipped rather than boxed.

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
  key?: string;           // one { level, at } record per instance (level 0 full, 1 move, 2 lite)
  storage?: { get(key: string): unknown; set(key: string, value: { level: number; at: number }): void };
  rememberMs?: number;    // default 5 hours
}
```

Give independent groups their own `key`. In a userscript:

```ts
perf: {
  key: "my-script-liquid-performance",
  storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  rememberMs: 5 * 3600_000,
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
- **Budgets**: composited surfaces are capped at 64 per instance, distinct legacy blur radii at 8 (`0–64px`), and per-surface (4096px, 4,000,000 px) / total (32,000,000 px) physical pixel budgets are re-evaluated on resize. A surface past a compositor budget hands off to WebGL (`composite-unfit` / `composite-budget`); past the WebGL budget it falls back to CSS frosted glass.

## Userscripts (IIFE build)

`dist/liquid-glass.iife.js` (package export `@tw527e/liquid-glass/iife`) is an unminified build that defines a single global, `LiquidGlass`, with the full MIT license and version in its header. It has no dynamic `import()`, no runtime dependencies and no side effects besides defining the global, so it can be inlined into a userscript (Greasy Fork does not accept minified code):

```js
// ==UserScript==
// ...
// ==/UserScript==
/* paste dist/liquid-glass.iife.js of the pinned tag here */
LiquidGlass.injectStyles(document, { components: false });
const glass = LiquidGlass.createLiquidGlass({ background: { image: wallpaperImg }, tier: "auto" });
```

The IIFE exposes everything the ES entry exports, plus `css` and `injectStyles`. Each release attaches the file to its GitHub release.

## Development

```sh
pnpm install
pnpm build   # build dist/liquid-glass.js, dist/liquid-glass.iife.js, dist/*.css and dist/*.d.ts
pnpm check   # TypeScript type check
pnpm dev     # local demo server (vite --config vite.config.ts demo)
# demos: index, compare, surfaces (two groups, tiers, wallpaper fit/position/dim, 12000px timeline, onState log),
# roots (open/closed shadow roots, sticky, nested scroller, modal), surfaces-check (assertions),
# compositor (wallpaper + configurable surfaces on the compositor: 12000px timeline, sticky, fixed, rail, translated,
# nested, local, shadow roots, dialog, popover; ?engine=gl forces WebGL), cursor-shadow-modal,
# cursor-check (assertions with a fine pointer and motion enabled), iife-smoke.
# They import ../dist, so run `pnpm build` and serve the repo root.
pnpm maps    # regenerate pre-baked SVG displacement maps in maps/
```

## License

MIT
