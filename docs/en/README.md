# liquid-glass documentation

**English** · [繁體中文](../zh-TW/README.md) · [简体中文](../zh-CN/README.md)

`@tw527e/liquid-glass` turns ordinary elements into glass over a background image you choose. The edges refract the picture behind them, the middle is frosted, and the whole thing stays aligned with the background while the page scrolls. It has no runtime dependencies and picks the cheapest path that still looks right on each browser.

![Overview in light mode](../images/overview-light.webp)

![Overview in dark mode](../images/overview-dark.webp)

## Contents

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | Install, the background markup, a first card, light and dark |
| [API reference](api.md) | `createLiquidGlass()` options, the instance, configurable surfaces, wallpapers, background helpers, exports |
| [Rendering paths](rendering.md) | Compositor, WebGL, SVG and CSS paths, tiers, automatic step-down, state and reasons, budgets |
| [Magnetic pointer](cursor.md) | The iPadOS-style pointer, per-element effects, shadow roots |
| [Styling](styling.md) | Glass classes, components, design tokens, the contract for custom shapes |
| [Guides](guides.md) | Single-page apps and same-document navigation, lite toggle, shadow roots, userscripts, accessibility |

## At a glance

- **Real refraction at the edges.** A 48px rim bends the background like a thick lens, with a little dispersion and a specular highlight.

  ![Edge refraction close-up](../images/refraction.webp)

- **Scroll stays on the compositor.** On Chromium and Firefox the glass is a scroll-driven copy of the background with SVG displacement filters, so nothing runs in JavaScript per scroll frame and no WebGL context is created.
- **Falls back gracefully.** Safari and phones use one shared WebGL context; wide screens without WebGL use SVG filters; software GPUs, lite mode and `prefers-reduced-transparency` get plain frosted glass.
- **Watches its own frame rate.** When frames drop it steps down (and remembers that for a few hours), and a lite toggle lets visitors choose.
- **Magnetic pointer.** An optional iPadOS-style pointer that snaps to buttons and lifts tiles.
- **Works in the hard places.** Sticky and fixed elements, nested scrollers, open and closed shadow roots, popovers, `showModal()` dialogs, elements 10000px tall.

## Used by

- [tw527e.zip](https://github.com/TW527E/tw527e.zip), a personal homepage (Astro).
- [Liquid Glass WordPress theme](https://github.com/TW527E/Liquid-Glass-WordPress-Theme), a blog theme with same-document page swaps.
