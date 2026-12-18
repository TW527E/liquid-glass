# @tw527e/liquid-glass

**English** · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/@tw527e/liquid-glass)](https://www.npmjs.com/package/@tw527e/liquid-glass)
[![license](https://img.shields.io/npm/l/@tw527e/liquid-glass)](LICENSE)

Glass cards over a background image you choose. The edges refract the picture behind them, the middle is frosted, and the glass stays aligned with the background while the page scrolls. No runtime dependencies.

![Liquid Glass cards over a city skyline](https://raw.githubusercontent.com/TW527E/liquid-glass/main/docs/images/overview-light.webp)

- **Refraction at the edges**: a 48px rim bends the background like a thick lens, with a little dispersion and a specular highlight.
- **Scrolling costs no JavaScript** on Chromium and Firefox: the compositor moves a displaced copy of the background, and no WebGL context is created.
- **A path for every browser**: one shared WebGL context on Safari and phones, SVG filters on wide screens without WebGL, frosted CSS glass for software GPUs, lite mode and reduced transparency.
- **Steps down on its own** when frames drop, and remembers it for a few hours. A lite toggle lets visitors decide.
- **An optional iPadOS-style pointer** that snaps to buttons and lifts tiles.
- **Works in the awkward places**: sticky and fixed elements, nested scrollers, shadow roots, popovers, modal dialogs, elements 10000px tall.

## Install

```sh
npm install @tw527e/liquid-glass
```

## Quick start

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>

<main>
  <section class="lg-card lg-glass" data-lg-refract>Default glass</section>
  <section class="lg-card lg-glass lg-glass--clear" data-lg-refract>Clear glass</section>
  <section class="lg-card lg-glass lg-glass--tint" data-lg-refract>Tinted glass</section>
</main>
```

```ts
import "@tw527e/liquid-glass/style.css";
import "@tw527e/liquid-glass/components.css";
import { createLiquidGlass, preload, showBackground } from "@tw527e/liquid-glass";

const glass = createLiquidGlass({ cursor: true });

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
preload("/wallpaper.webp").then((src) => showBackground(img, src));
```

No bundler? Load `dist/liquid-glass.iife.js` and use the `LiquidGlass` global.

## Documentation

| | |
| --- | --- |
| [Getting started](docs/en/getting-started.md) | Install, markup, first card, light and dark |
| [API reference](docs/en/api.md) | Options, the instance, configurable surfaces, wallpapers, helpers |
| [Rendering paths](docs/en/rendering.md) | Compositor, WebGL, SVG, CSS; tiers, step-down, state and reasons |
| [Magnetic pointer](docs/en/cursor.md) | Options, per-element effects, shadow roots |
| [Styling](docs/en/styling.md) | Classes, components, design tokens |
| [Guides](docs/en/guides.md) | SPAs and same-document navigation, lite toggle, shadow roots, userscripts |

## Browser support

| Browser | Path |
| --- | --- |
| Chrome, Edge, Opera, Vivaldi, Firefox | Compositor |
| Safari (macOS, iOS), most phones | WebGL |
| No WebGL, 960px and wider, with `maps` | SVG displacement |
| Software rendering, lite mode, reduced transparency | Frosted CSS glass |
| `forced-colors: active` | Solid |

## Used by

- [tw527e.zip](https://github.com/TW527E/tw527e.zip), a personal homepage built with Astro.
- [Liquid Glass WordPress theme](https://github.com/TW527E/Liquid-Glass-WordPress-Theme).

## Development

```sh
pnpm install
pnpm build   # dist/liquid-glass.js, dist/liquid-glass.iife.js, dist/*.css, dist/*.d.ts
pnpm check   # type check
pnpm dev     # demo server; the demos import ../dist, so build first
pnpm maps    # regenerate the SVG displacement maps in maps/
```

Demos in `demo/`: `index`, `showcase` (the docs screenshots, `scripts/docs-screenshots.mjs`), `compare`, `surfaces`, `roots`, `compositor` (`?engine=gl` forces WebGL), `cursor-shadow-modal`, and the assertion pages `surfaces-check`, `cursor-check` and `iife-smoke`.

### Releasing

Raise `version` in `package.json` and merge to `main`. The [Publish workflow](.github/workflows/publish.yml) then builds and checks the package, publishes it to npm with provenance, tags `v<version>` and creates the GitHub release. A version with a hyphen (`0.4.0-beta.1`) is published under the `next` dist-tag as a pre-release. No npm token is stored in the repository: npm trusts this workflow through [trusted publishing](https://docs.npmjs.com/trusted-publishers).

## License

[MIT](LICENSE)
