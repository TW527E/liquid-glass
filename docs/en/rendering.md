# Rendering paths

**English** · [繁體中文](../zh-TW/rendering.md) · [简体中文](../zh-CN/rendering.md)

`createLiquidGlass()` picks a path per surface. You rarely need to choose one yourself, but knowing them explains what visitors see and what it costs.

| Path | `mode` / `renderer` | Where it runs |
| --- | --- | --- |
| **Compositor** | `composite` | Chromium and Firefox (`ScrollTimeline` and `plus-lighter`). A scroll-driven copy of the background, bent by SVG displacement filters, kept in place by the compositor thread. No JavaScript per scroll frame and no WebGL context. |
| **WebGL** | `gl` | Safari, most phones, and surfaces the compositor cannot take. One shared WebGL context draws only the refracting rim of each surface over a pre-blurred frost layer. |
| **SVG** | `backdrop` / `mirror` | Wide screens (960px and up) without WebGL, when `maps` points at the displacement maps. |
| **CSS** | `blur` / `solid` (`mode: "css"`) | Software GPUs, lite mode, `prefers-reduced-transparency: reduce`, `forced-colors: active`, or surfaces past their budget. |

The same hero on the compositor, on WebGL and in lite mode:

![Compositor](../images/path-composite.webp)
![WebGL](../images/path-gl.webp)
![Lite: CSS frosted glass](../images/path-lite.webp)

## How a surface is routed

In `auto` on Chromium and Firefox every surface goes the same way: `composite` → `gl` (no compositor support, Safari for one) → `blur` (lite, a software GPU, an image that cannot be sampled, no WebGL) → `solid` (`reducedTransparency: "respect"` under `prefers-reduced-transparency: reduce`, `forced-colors: active`, or no `backdrop-filter`). `engine: "gl"` or `data-lg-engine="gl"` forces WebGL.

### What the compositor handles

With no JavaScript per scroll frame:

- ordinary cards;
- elements taller than the viewport (an element 12000px tall composites a crop slightly larger than the viewport that follows its real edges);
- `position: sticky` and `position: fixed` elements;
- elements inside nested scrollers, and `local` hosts that scroll themselves (`overflow-y: auto` rails);
- ancestors with a `translate` (zero included) and `overflow: clip`;
- popovers, `showModal()` dialogs, and open or closed shadow roots.

An `extendTop` function is sampled once per scroll frame and re-measures only its own surface when the value changes; a constant number costs nothing.

Still measured in JavaScript: `local` surfaces whose ancestors scale them, and non-local overlays clipped by a separate ancestor's `overflow`. Call `refresh()` when a scroll range or position changes without a resize.

### When a surface leaves the compositor

A surface goes to WebGL, with a reason in `onState`:

- `composite-unfit`: its cropped texture exceeds 4096px per side or 4,000,000 physical pixels, or its maps could not be prepared (a failed map retries once after an image or DPR change);
- `composite-budget`: the instance already runs 64 composited surfaces or 32,000,000 physical pixels.

A page drawn wholly by the compositor never creates a WebGL context. Software-GPU detection reads the WebGPU adapter's `isFallbackAdapter` flag and opens no WebGL probe; when the browser reports no adapter, the frame monitor steps a slow device down instead.

## Tiers

Each instance has its own tier and its own step-down, so several groups on one page do not affect each other.

| Tier | Behaviour |
| --- | --- |
| `auto` | Step down when frames drop. Compositor surfaces go straight to `lite` (no WebGL is created on the way); WebGL surfaces go to `move` first, then `lite`. |
| `full` | Never step down; refraction keeps drawing while scrolling. |
| `move` | On WebGL, a surface hides its rim while its position or wallpaper sample changes and shows it again 140ms after it stops. Stationary surfaces (a fixed pane while another column scrolls) keep their rim. On the compositor nothing redraws while scrolling, so `move` behaves like `full`. |
| `lite` | Frost only, no refraction. |

`fadeOnScroll: true` on an `auto` instance fades rims in motion (reported as `fade: true` with no reason) without pretending to be a manual `move`.

## Automatic step-down

```ts
interface PerfOptions {
  storagePrefix?: string; // localStorage prefix (default "lg-perf")
  rememberHours?: number; // how long to remember a step-down (default 5)
  rememberMs?: number;    // the same in ms
  key?: string;           // one { level, at } record per instance (0 full, 1 move, 2 lite)
  storage?: { get(key: string): unknown; set(key: string, value: { level: number; at: number }): void };
}
```

While the visitor scrolls or moves the pointer, frames are measured in windows of 40:

- A single long stall (over 250ms, a tab switch or a long task) discards the window instead of blaming the device.
- A steady cadence (a 30Hz display, Safari's Low Power Mode: at least 80% of frames within ±20% of the median) never steps down.
- Two irregular slow windows in a row step down one level. Compositor glass goes `full` → `lite`; WebGL as the main path goes `full` → `fade-rim` → `lite`.
- `setLite(true)` stops measuring; `setLite(false)` starts again. `resetPerformance()` forgets a remembered step-down.

Give independent groups their own `key`. In a userscript, store the record with the userscript manager:

```ts
perf: {
  key: "my-script-liquid-performance",
  storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  rememberMs: 5 * 3600_000,
}
```

## Reduced transparency and forced colours

`reducedTransparency: "ignore"` (or `setReducedTransparency("ignore")`) keeps the glass under `prefers-reduced-transparency: reduce`. On Windows that query follows the system "Transparency effects" switch, so sites with strong art direction sometimes prefer to ignore it. CSS follows through `[data-lg-reduced="ignore"]` on the instance's layers. `forced-colors: active` always gives a solid surface.

## State and reasons

```ts
createLiquidGlass({
  onState({ renderer, reason, fade }, el) {
    console.log(el, renderer, reason, fade);
  },
});
```

Called per surface, only on change. `renderer` is `"composite"`, `"gl"`, `"backdrop"`, `"mirror"`, `"blur"`, `"solid"` or `"off"` (after `remove()` or `destroy()`).

| Reason | Meaning |
| --- | --- |
| `reduced-transparency` | `prefers-reduced-transparency: reduce` is respected. |
| `forced-colors` | High-contrast mode. |
| `backdrop-unavailable` | No `backdrop-filter` support. |
| `manual-lite` / `performance-lite` | Lite by choice / by the step-down. |
| `manual-move` / `performance-move` | Rims fade in motion by choice / by the step-down (WebGL only). |
| `composite-unfit` / `composite-budget` | Handed from the compositor to WebGL (see above). |
| `image-unavailable` / `image-security` | The wallpaper failed to load / is cross-origin without CORS. |
| `webgl-unavailable` / `context-lost` | No WebGL / the context was lost. |
| `software-gpu` | A software renderer was detected. |
| `not-visible` | The surface is hidden. |

## Budgets and security

- **Cross-origin images** load with `crossOrigin = "anonymous"`, keeping explicit `crossorigin` and `referrerpolicy` attributes on generated copies. An image that cannot be sampled (no CORS headers, a cross-origin redirect) falls back to frosted glass instead of throwing.
- **Budgets**: 64 composited surfaces per instance, 8 distinct legacy blur radii (`0`–`64px`), 4096px and 4,000,000 physical pixels per surface, 32,000,000 in total, re-evaluated on resize. Past a compositor budget a surface goes to WebGL; past the WebGL budget, to frosted glass.
- **Maps** must be same-origin HTTP(S) URLs without query or hash; anything else is ignored.
