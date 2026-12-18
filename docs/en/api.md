# API reference

**English** · [繁體中文](../zh-TW/api.md) · [简体中文](../zh-CN/api.md)

- [`createLiquidGlass(options?)`](#createliquidglassoptions)
- [The instance](#the-instance)
- [Configurable surfaces](#configurable-surfaces)
- [Wallpaper without `.lg-bg`](#wallpaper-without-lg-bg)
- [Background helpers](#background-helpers)
- [Global lite mode](#global-lite-mode)
- [Other exports](#other-exports)

## `createLiquidGlass(options?)`

```ts
import { createLiquidGlass } from "@tw527e/liquid-glass";
const glass = createLiquidGlass({ cursor: true });
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `background` | `HTMLElement \| string \| BackgroundOptions` | `".lg-bg"` | The fixed background container (holding `img.lg-bg__img` and `.lg-bg__scrim`), or a description of a wallpaper the host paints itself (see [below](#wallpaper-without-lg-bg)). |
| `glass` | `string` | `".lg-glass"` | Selector for surfaces lit by the pointer highlight. |
| `refract` | `string` | `"[data-lg-refract]"` | Selector for surfaces that refract the background. |
| `maps` | `string` | — | Same-origin HTTP(S) base URL of the pre-generated displacement maps (the package's `maps/` folder), without query or hash. Only the SVG fallback needs it; without it, browsers lacking WebGL get frosted glass. |
| `overscroll` | `HTMLElement \| string \| null` | `null` | Element moved by a custom rubber-band bounce. Leave it out to keep the browser's own bounce. |
| `fadeOnScroll` | `boolean` | `false` | Fade the WebGL rim while scrolling and draw it again once scrolling stops. |
| `engine` | `"auto" \| "composite" \| "gl" \| "svg"` | `"auto"` | Force one path, mainly for testing. A card with `data-lg-engine="gl"` always uses WebGL. |
| `tier` | `"auto" \| "full" \| "move" \| "lite"` | `"auto"` | This instance's performance tier. See [Tiers](rendering.md#tiers). |
| `perf` | `PerfOptions \| false` | `{}` | Automatic step-down settings, or `false` to never measure. See [Performance](rendering.md#automatic-step-down). |
| `reducedTransparency` | `"respect" \| "ignore"` | `"respect"` | `"ignore"` keeps refraction and blur under `prefers-reduced-transparency: reduce`. `forced-colors: active` is always solid. |
| `onState` | `(state, el) => void` | — | Called per surface when its renderer or reason changes. See [State and reasons](rendering.md#state-and-reasons). |
| `cursor` | `boolean \| CursorOptions` | `false` | The magnetic pointer: `true` for the overlay pointer, or [`CursorOptions`](cursor.md#options). |
| `liteToggle` | `string \| null` | `"[data-lg-lite-toggle]"` | Buttons that switch lite mode. The library handles their clicks and keeps `aria-pressed` (and `title` / `aria-label` from `data-lg-title-on` / `data-lg-title-off`) in step, automatic step-downs included. `null` for none. |

Invalid selectors and option types throw a `TypeError` up front rather than failing later.

## The instance

| Member | Description |
| --- | --- |
| `mode` | The main path: `"composite"`, `"gl"`, `"backdrop"`, `"mirror"` or `"css"`. Fallback paths report `"css"`; use `onState` for per-surface detail. |
| `cursor` | The `CursorHandle` when `cursor` is enabled, otherwise `null`. |
| `add(el, options?)` | Attach the pointer light, and refraction when `el` matches `refract`, to an element added after start-up. With `options`, the element becomes a [configurable surface](#configurable-surfaces) whatever its classes. |
| `update(el, options)` | Change a configurable surface. Options merge: what you leave out is kept. |
| `remove(el)` | Detach an element and release its layers, canvases, observers and listeners. |
| `refresh()` | Re-measure and redraw. Call it after something no event reports, such as a changed custom property or a scroll range that moved without a resize. |
| `setBackground(background)` | Swap the wallpaper description at runtime. |
| `setTier(tier)` | Change this instance's tier. |
| `setReducedTransparency(value)` | `"respect"` or `"ignore"` at runtime. |
| `resetPerformance()` | Forget a remembered automatic step-down and measure again. |
| `setLite(on)` / `isLite()` | Switch between refraction and plain frosted glass. Turning lite on is remembered in `localStorage` and stops measuring; turning it off brings refraction and measuring back. |
| `destroy()` | Remove every listener, observer, timer, canvas, SVG filter, blob URL and the pointer. Call it before you create a new instance for the same page. |

## Configurable surfaces

Any element can be glass with its own settings, without matching the `glass` or `refract` selectors. It may live in an open or closed shadow root (pass the element itself) or in a `showModal()` dialog.

```ts
glass.add(timeline, { blur: 14, opacity: 0.78, tint: [21, 32, 43], radius: 28 });
glass.add(sidebar, { local: true, inset: 8, zIndex: -2 });
glass.update(sidebar, { opacity: 0.42 });
glass.remove(sidebar);
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `blur` | `number` | `14` | Frost blur in CSS px, `0`–`64`. |
| `opacity` | `number` | — | Tint opacity, `0`–`1`. |
| `tint` | `[r, g, b] \| string` | — | The colour under the glass, usually your theme's base colour. |
| `radius` | `number` | the element's `border-top-left-radius` | Corner radius in px. |
| `inset` | `number` | `0` | Inset of the glass layer inside the element, in px. |
| `highlight` | `boolean` | `true` | The specular rim highlight, visible at any opacity. |
| `compactEdges` | `boolean` | `false` | A narrower refraction band, for small popups. |
| `extendTop` | `number \| () => number` | `0` | Extend the glass upwards to join a sticky bar above it. A function is sampled once per scroll frame. |
| `zIndex` | `number` | `-1` | z-index of the generated layer. |
| `local` | `boolean` | see below | Put the layer inside the element, so it moves with the element or an inner scroller. Defaults to fixed for page surfaces and local in shadow roots, dialogs and `.lg-glass` cards. A `position: static` host gets an inline `position: relative` (and `isolation: isolate` where needed) until `remove()` or `destroy()` restores it. |
| `onState` | `(state, el) => void` | — | A state callback for this surface only. |

Option changes redraw at once and size changes are followed with a `ResizeObserver`. Tall elements draw only their visible range. Instances that share a background share one WebGL context (if WebGL is needed at all) and the sampled textures.

With the default `.lg-bg` background, `add(el)` without options keeps the selector-based behaviour; passing options, or using a wallpaper background, selects the configurable path.

## Wallpaper without `.lg-bg`

When the host paints its own fixed wallpaper, describe it and the refraction is sampled to line up pixel for pixel with `background-size`, `background-position`, `background-repeat` and a `filter: brightness(1 - dim)`:

```ts
const glass = createLiquidGlass({
  background: {
    image: wallpaperImg,   // HTMLImageElement or URL (data: URLs too; http(s) loads with crossOrigin="anonymous")
    fit: "cover",          // "cover" | "contain" | "repeat"
    position: "center",    // any CSS background-position
    dim: 0.12,             // 0–1
    box: wallpaperElement, // optional positioning area: an element or () => DOMRect; default: the viewport without scrollbars
  },
});

glass.setBackground({ image: next, fit: "contain", position: "top", dim: 0, box: wallpaperElement });
```

- Pass the same `HTMLImageElement` the host shows, so its `referrerPolicy` carries over.
- Pass `box` when the host's wallpaper element also covers the scrollbar gutter (`position: fixed; inset: 0` with classic scrollbars).
- Call `refresh()` if the box moves without a scroll, resize or other render signal.
- The library samples the wallpaper; painting it stays with the host. A failed load, a cross-origin image without CORS (`SecurityError`) or an image still loading falls back to frosted glass and is reported through `onState`.

## Background helpers

```ts
import { preload, showBackground } from "@tw527e/liquid-glass";

const src = await preload("/next.webp", 8000, { referrerPolicy: "no-referrer" });
const ok = await showBackground(img, src, { fadeMs: 300, timeoutMs: 8000 });
```

- `preload(src, timeoutMs = 8000, options?)` loads and decodes an image off screen, with `crossOrigin = "anonymous"` for cross-origin URLs (resolved against `document.baseURI`). At most four loads run at once. Resolves with the URL.
- `showBackground(img, src, options?)` decodes `src` first, then fades the current image out, swaps, fades in and dispatches `lg:background` on `document`. Resolves `false`, keeping or restoring the previous image, if the load fails or a newer call supersedes it.

## Global lite mode

```ts
import { setLite, isLite, perfChoice } from "@tw527e/liquid-glass";
```

`setLite(on)`, `isLite()` and `perfChoice()` (returns `"lite"` or `null`) act on every `auto` instance on the page. `document` receives `lg:lite` and `lg:full` when the mode changes, whether a visitor or the automatic step-down changed it.

## Other exports

| Export | Description |
| --- | --- |
| `initCursor(options)` | Start the magnetic pointer without glass. Returns a `CursorHandle`. See [cursor.md](cursor.md). |
| `css`, `liquidGlassCss`, `componentsCss` | The stylesheets as strings. |
| `injectStyles(root, { components? })` | Add the styles to a `Document` or `ShadowRoot` once (idempotent per root). Returns a function that removes them. |
| `CLS` | Class names the library sets on `<html>`: `lg-liquid`, `lg-liquid--composite`, `lg-liquid--gl`, `lg-liquid--backdrop`, `lg-liquid--mirror`, `lg-lite`, `lg-fade-rim`, `lg-scrolling`, `lg-cursor-hidden`. |
| `EVT` | Event names: `lg:lite`, `lg:full`, `lg:background` (on `document`), `lg:shift` (on `window`, when the overscroll bounce moves the page). |
| `optics` | The optical constants: band width, refraction strength, dispersion, index of refraction and so on. Read-only. |
| Types | `LiquidGlassOptions`, `LiquidGlass`, `SurfaceOptions`, `BackgroundOptions`, `GlassState`, `Reason`, `StateCallback`, `PerfOptions`, `Tier`, `ReducedTransparency`, `CursorOptions`, `CursorHandle`, `CursorEffect`, `CursorResolveResult`, `InjectStylesOptions`. |
