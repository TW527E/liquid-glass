# Getting started

**English** · [繁體中文](../zh-TW/getting-started.md) · [简体中文](../zh-CN/getting-started.md)

## Install

```sh
npm install @tw527e/liquid-glass
# or
pnpm add @tw527e/liquid-glass
```

A release tag on GitHub works too, if you would rather pin a commit:

```sh
pnpm add github:TW527E/liquid-glass#v0.3.2
```

pnpm 10+ does not run install scripts unless you allow them. Installing from GitHub builds the package on install, so list the tarball under `allowBuilds` (or `onlyBuiltDependencies`) in `pnpm-workspace.yaml`. Installing from npm needs nothing extra: the package ships built.

## 1. A background

Glass needs something to refract. Put one fixed background at the start of `<body>`:

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>
```

`.lg-bg` covers the viewport and stays put while the page scrolls. `.lg-bg__scrim` is a thin overlay that keeps text readable; its colour is the `--lg-scrim` token.

If your page already paints its own wallpaper (a `background-image` on `body`, a canvas, a userscript on someone else's site), describe it instead of using `.lg-bg`. See [Wallpaper without `.lg-bg`](api.md#wallpaper-without-lg-bg).

## 2. Glass elements

```html
<main class="page">
  <section class="lg-card lg-glass" data-lg-refract>Default glass</section>
  <section class="lg-card lg-glass lg-glass--clear" data-lg-refract>Clear glass</section>
  <section class="lg-card lg-glass lg-glass--tint" data-lg-refract>Tinted glass</section>
</main>
```

- `.lg-glass` makes an element frosted glass and lets the pointer light it.
- `data-lg-refract` adds the refracting rim. Use it on elements at least 80×80px with the same radius on every corner.
- `.lg-card` comes from the optional components stylesheet: padding and a 28px radius.

![Glass variants](../images/variants.webp)

## 3. Start it

```ts
import "@tw527e/liquid-glass/style.css";
import "@tw527e/liquid-glass/components.css"; // optional: .lg-card, .lg-btn, .lg-pill, .lg-tile, .lg-bar, .lg-field
import { createLiquidGlass, preload, showBackground } from "@tw527e/liquid-glass";

const glass = createLiquidGlass();

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
preload("/wallpaper.webp").then((src) => showBackground(img, src));
```

`createLiquidGlass()` finds `.lg-bg`, every `.lg-glass` and every `[data-lg-refract]`, chooses a rendering path and starts drawing. `glass.mode` tells you which path it chose. `preload()` decodes the image off screen and `showBackground()` fades it in, so the glass never samples a half-loaded picture.

Without a bundler, load the single-file build and use the `LiquidGlass` global:

```html
<script src="https://unpkg.com/@tw527e/liquid-glass/dist/liquid-glass.iife.js"></script>
<script>
  LiquidGlass.injectStyles(document);
  LiquidGlass.createLiquidGlass();
</script>
```

## 4. Light and dark

The tokens follow `prefers-color-scheme`. To force a scheme, set `data-theme` on `<html>`:

```html
<html data-theme="dark">
```

Switching the attribute at runtime is enough: the glass picks up the new tokens on the next frame.

## 5. Optional extras

```ts
createLiquidGlass({
  maps: "/liquid-glass-maps/", // SVG fallback for wide screens without WebGL (copy node_modules/@tw527e/liquid-glass/maps there)
  cursor: true,                // the magnetic pointer, see cursor.md
  overscroll: ".page",         // a custom rubber-band bounce instead of the browser's
});
```

Add a button that lets visitors turn refraction off; the library wires it up:

```html
<button type="button" data-lg-lite-toggle data-lg-title-on="Lite mode: on" data-lg-title-off="Lite mode: off">Lite</button>
```

## Next

- [API reference](api.md) for every option.
- [Rendering paths](rendering.md) to understand what runs where.
- [Guides](guides.md) if your site swaps pages without reloading.
