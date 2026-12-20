# Styling

**English** · [繁體中文](../zh-TW/styling.md) · [简体中文](../zh-CN/styling.md)

## Two stylesheets

| Import | Contents |
| --- | --- |
| `@tw527e/liquid-glass/style.css` | The material: `.lg-bg`, `.lg-glass` and its variants, the pointer, the classes the engines set. Required. |
| `@tw527e/liquid-glass/components.css` | Optional building blocks: `.lg-card`, `.lg-tile`, `.lg-btn`, `.lg-pill`, `.lg-bar`, `.lg-field`. |

In a shadow root or a userscript, use `injectStyles(root, { components })` instead of imports (see [Guides](guides.md#shadow-roots)).

## Glass variants

| Class | Look |
| --- | --- |
| `.lg-glass` | Frosted glass, lit by the pointer. |
| `.lg-glass--clear` | Lighter blur (`4px`) and a thinner tint: more of the background shows. |
| `.lg-glass--tint` | Mixes `--lg-tint` into the glass by `--lg-tint-amount`. |

Add `data-lg-refract` for the refracting rim.

![Default, clear and tint](../images/variants.webp)

## Components

![Tile, field and buttons](../images/components.webp)

| Class | Use | Radius |
| --- | --- | --- |
| `.lg-card` | Content card, safe for `data-lg-refract`. | `28px` (`--lg-card-radius`) |
| `.lg-tile` | Interactive tile; pair it with `data-lg-cursor="lift"`. | `22px` (`--lg-tile-radius`) |
| `.lg-btn` | Button. | `14px` (`--lg-btn-radius`) |
| `.lg-pill` | Pill button. | `999px` |
| `.lg-bar` | Floating toolbar or navigation bar. | `999px` |
| `.lg-field` | Recessed input field. | `14px` (`--lg-btn-radius`) |

Leave `data-lg-refract` off buttons and pills: the 48px refraction band would crowd a small control.

## Design tokens

Tokens live in `:where(:root)`, so any rule of yours overrides them. Light and dark values follow `prefers-color-scheme`; `<html data-theme="light">` or `data-theme="dark"` forces one.

| Token | Default (light) | Meaning |
| --- | --- | --- |
| `--lg-page` | `#dfe7f2` | Page colour behind the background image. |
| `--lg-scrim` | `rgb(255 255 255 / .06)` | Overlay on the background image. |
| `--lg-glass` | `rgb(255 255 255 / .38)` | Glass tint. |
| `--lg-glass-clear` | `rgb(255 255 255 / .24)` | Tint of `.lg-glass--clear`. |
| `--lg-glass-solid` | `#f5f6f9` | Solid surface for reduced transparency and forced colours. |
| `--lg-blur` | `14px` | Frost blur (`4px` on `.lg-glass--clear`). |
| `--lg-tint` / `--lg-tint-amount` | `rgb(156 63 20 / .4)` / `30%` | Accent of `.lg-glass--tint`. Give the colour about the glass's own alpha, or tinted cards turn more opaque than the rest. |
| `--lg-edge`, `--lg-edge-dim`, `--lg-rim`, `--lg-sheen` | white at various alphas | Border, rim highlight and sheen. |
| `--lg-shadow` | `0 14px 44px rgb(20 40 80 / .16)` | Drop shadow. |
| `--lg-ease` | `cubic-bezier(.2, .8, .2, 1)` | Easing for fades and the pointer. |
| `--lg-text`, `--lg-text-muted`, `--lg-focus` | — | Text and focus colours of the components. |
| `--lg-card-radius`, `--lg-tile-radius`, `--lg-btn-radius` | `28px`, `22px`, `14px` | Component radii. |
| `--lg-cursor-z`, `--lg-pointer*` | — | The magnetic pointer (see [cursor.md](cursor.md)). |

```css
:root {
  --lg-glass: rgb(255 255 255 / 0.3);
  --lg-tint: rgb(40 110 200 / 0.4);
}
.sidebar { --lg-blur: 20px; }
```

## Classes the library sets

On `<html>`: `lg-liquid` while a refraction path is active, plus `lg-liquid--composite`, `lg-liquid--gl`, `lg-liquid--backdrop` or `lg-liquid--mirror`; `lg-lite` in lite mode; `lg-fade-rim` and `lg-scrolling` while WebGL rims fade; `lg-cursor-hidden` while the OS cursor is hidden. They are exported as `CLS`, for styling that depends on the path (a stronger text shadow in lite mode, say).

On cards: the pointer light lives in two spans, `.lg-light--sheen` (under the content, or in the refraction box) and `.lg-light--rim` (over the edge). Only the two cards nearest the pointer show them; they slide by `transform`, so moving the pointer repaints nothing. `::before` on `.lg-glass` is the static edge stroke. `--mx` / `--my` are no longer set.

## Custom shapes

For designs beyond the components:

- Put `data-lg-refract` only on elements at least 80×80px with the same radius on every corner, and do not transition `border-radius` (WebGL would sample the radius mid-transition).
- Add `data-lg-engine="gl"` to an element only if the compositor misplaces it; the compositor handles sticky, fixed and nested scrollers on its own.
- For anything that needs its own blur, tint or radius, use a [configurable surface](api.md#configurable-surfaces) instead of classes.
- Use the `data-lg-cursor*` attributes to tell the pointer how to treat unusual shapes.
