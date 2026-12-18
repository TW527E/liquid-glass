# Guides

**English** · [繁體中文](../zh-TW/guides.md) · [简体中文](../zh-CN/guides.md)

- [Single-page apps and same-document navigation](#single-page-apps-and-same-document-navigation)
- [A lite toggle](#a-lite-toggle)
- [Changing the background](#changing-the-background)
- [Shadow roots](#shadow-roots)
- [Userscripts](#userscripts)
- [Phones](#phones)
- [Accessibility](#accessibility)

## Single-page apps and same-document navigation

Keep one instance for the whole visit and tell it which elements came and went. Creating a new instance per page would rebuild the background copies and, on WebGL, the context.

```ts
const glass = createLiquidGlass();
const SELECTOR = ".lg-glass, [data-lg-refract]";
const glassIn = (root: Element) => [
  ...(root.matches(SELECTOR) ? [root] : []),
  ...root.querySelectorAll<HTMLElement>(SELECTOR),
] as HTMLElement[];

router.beforeSwap((oldPage) => {
  for (const el of glassIn(oldPage)) glass.remove(el);
});
router.afterSwap((newPage) => {
  for (const el of glassIn(newPage)) glass.add(el);
  glass.refresh();
});
```

With View Transitions, the old page's snapshot is shown while the new page renders. On the compositor path a new surface is ready once it has `data-refract-ready`; holding the transition until the visible ones are (for a few hundred ms at most) avoids a flash of frosted glass:

```ts
const ready = () => [...document.querySelectorAll(".lg-refract--composite")]
  .map((layer) => layer.parentElement!)
  .filter((card) => {
    const r = card.getBoundingClientRect();
    return r.height > 0 && r.top < innerHeight && r.bottom > 0;
  })
  .every((card) => card.hasAttribute("data-refract-ready"));
```

Two things to avoid in a view transition:

- Do not give a glass element its own `view-transition-name`. Its snapshot is taken with `backdrop-filter` unclipped by the border radius, which flashes square corners.
- Do not name an element whose size changes between pages; the group animates width and height and stretches the glass.

Call `destroy()` only when the glass is really going away (leaving a micro-frontend, for example). If your framework replaces the whole document, `pagehide` is a good place.

The [Liquid Glass WordPress theme](https://github.com/TW527E/Liquid-Glass-WordPress-Theme) (`src/router.ts`, `src/main.ts`) is a complete example.

## A lite toggle

```html
<button type="button" data-lg-lite-toggle
        data-lg-title-on="Lite mode: on" data-lg-title-off="Lite mode: off"
        aria-label="Lite mode: off" aria-pressed="false">Lite</button>
```

The library handles the click and keeps `aria-pressed`, `title` and `aria-label` in step, including when the automatic step-down turns lite on. Use `liteToggle` to change the selector or `null` to wire your own button to `glass.setLite()`. Listen for `lg:lite` and `lg:full` on `document` to react elsewhere.

## Changing the background

```ts
import { preload, showBackground } from "@tw527e/liquid-glass";

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
async function next(url: string) {
  const src = await preload(url).catch(() => null);
  if (src) await showBackground(img, src, { fadeMs: 400 });
}
```

The glass follows the swap on its own (`lg:background` is dispatched when the new image is in). For a host-painted wallpaper, call `glass.setBackground({ image, ... })` with the new image.

## Shadow roots

```ts
import { createLiquidGlass, injectStyles } from "@tw527e/liquid-glass";

const shadow = host.attachShadow({ mode: "closed" });
const removeStyles = injectStyles(shadow, { components: false });
const glass = createLiquidGlass({ background: { image: wallpaperImg } });
glass.add(shadow.querySelector(".panel")!, { blur: 16, radius: 24 });
glass.cursor?.addRoot(shadow);
```

Configurable surfaces style their layers inline and keep their state in `data-lg-*` attributes on those layers, so they need no classes on `<html>`. Pass `roots` (or call `addRoot`) so the pointer can hit-test inside the shadow root.

## Userscripts

`dist/liquid-glass.iife.js` (package export `@tw527e/liquid-glass/iife`) is an unminified single file that defines one global, `LiquidGlass`, with the MIT licence and version in its header. It has no dynamic `import()`, no dependencies and no side effects beyond the global, so it can be pasted into a userscript (Greasy Fork rejects minified code). Each GitHub release attaches the file.

```js
// ==UserScript==
// ...
// ==/UserScript==
/* paste dist/liquid-glass.iife.js of the pinned version here */
LiquidGlass.injectStyles(document, { components: false });
const glass = LiquidGlass.createLiquidGlass({
  background: { image: wallpaperImg },
  perf: {
    key: "my-script-liquid-performance",
    storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  },
});
```

## Phones

![On a phone](../images/phone.webp)

Phones usually take the WebGL path. The automatic step-down handles slow devices, and Safari's Low Power Mode (a steady 30Hz) is not mistaken for a slow device. The magnetic pointer does not start on touch screens.

## Accessibility

- `prefers-reduced-transparency: reduce` gives frosted or solid glass unless you set `reducedTransparency: "ignore"`.
- `forced-colors: active` always gives solid surfaces with system colours.
- `prefers-reduced-motion` keeps the pointer off and stops the background animations.
- The background markup is `aria-hidden`; the glass layers the library adds are decorative and hidden from assistive technology.
- Check text contrast against the lightest and darkest parts of your background. A stronger `--lg-scrim` or `--lg-glass` is the quickest fix.
