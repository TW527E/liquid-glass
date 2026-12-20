# Magnetic pointer

**English** · [繁體中文](../zh-TW/cursor.md) · [简体中文](../zh-CN/cursor.md)

An optional pointer inspired by iPadOS. A soft dot follows the mouse and, near a control, morphs into a glass platter around it; tiles lift towards the pointer; over text it becomes an I-beam.

![Highlight on a button](../images/cursor-highlight.webp)
![Lift on a tile](../images/cursor-lift.webp)

## Turning it on

```ts
createLiquidGlass({ cursor: true });                       // overlay: the OS cursor stays visible
createLiquidGlass({ cursor: { hideNative: true } });       // replace the OS cursor while the pointer is visible
const pointer = initCursor({ defaultEffect: "highlight" }); // without glass
```

The pointer never starts on coarse pointers (touch), respects `prefers-reduced-motion`, turns off under `forced-colors: active`, and follows those media queries live.

With `hideNative: true` the OS cursor is hidden only while the replacement is visible. Idle fade, typing, touch input, window blur, a hidden page, reduced motion, native controls and `destroy()` all bring the OS cursor back; the next mouse move after returning to the window brings the magnetic pointer back.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `hideNative` | `boolean` | `false` | Hide the OS cursor while the pointer is visible. |
| `defaultEffect` | `"auto" \| "highlight" \| "lift" \| "hover"` | `"auto"` | Effect for targets without `data-lg-cursor`. `auto` picks `hover` for targets taller than `wideHeight`, otherwise `highlight`. |
| `selector` | `string` | `"a, button, [role='button'], summary, label, [data-lg-cursor]"` | What the pointer snaps to. |
| `ignore` | `string` | `"[data-lg-cursor='off']"` | What it never snaps to. |
| `textBeam` | `boolean` | `true` | Become an I-beam over text and text fields. |
| `magnetize` | `boolean` | `true` | Move and scale snapped controls slightly towards the pointer. |
| `liftScale` | `number` | `1.02` | Scale of `lift` targets. |
| `wideHeight` | `number` | `72` | Height in px above which `auto` uses `hover`. |
| `parallax` | `number` | `0.2` | Share of the pointer's movement passed to a snapped control. |
| `maxShift` | `number` | `8` | Largest shift in px. |
| `idleHideMs` | `number` | `3000` with `hideNative`, else `0` | Fade the idle dot after this many ms (`0` never). |
| `roots` | `(Document \| ShadowRoot)[]` | `[document]` | Extra shadow roots to hit-test, closed ones included. Iframe documents are not supported. |
| `resolve` | `(hit) => Element \| rect \| null` | — | Map a hit to the element (or rectangle) to snap to, or `null` to ignore it. |
| `variant` | `(target) => string \| undefined` | — | Set `data-lg-variant` on the ring for host styling, such as `nav` or `slider`. |
| `tone` | `(el) => "light" \| "dark" \| undefined` | from `color` | Ring palette under the pointer. |

## Per-element effects

Set `data-lg-cursor` on an element:

| Value | Effect |
| --- | --- |
| `highlight` | A glass platter around the control; pointer and control lean towards the mouse. The default for buttons, links and pills. |
| `lift` | The dot dissolves into a sheen while the tile lifts and scales a little (`data-lg-lifted` is set while it does). |
| `hover` | A faint spotlight for large cards; the card does not move. |
| `beam` | Force the I-beam. |
| `off` | Do not snap. |
| `native` | Hide the custom pointer and show the OS cursor. Applied automatically over `iframe`, `object`, `embed`, `select`, `input[type="range"]` and `input[type="color"]`. |

Fine-tuning for unusual shapes:

- `data-lg-cursor-pad="<px>"` overrides the padding around the target (`0`–`24`).
- `data-lg-cursor-radius="<px>"` overrides the platter's corner radius.
- `data-lg-cursor-magnet="0"` keeps the platter but does not move the element (useful for `position: fixed` controls).

Inline links that wrap over several lines are skipped rather than boxed.

## The handle

```ts
const handle = glass.cursor ?? initCursor();
handle.setEnabled(false);       // pause; handle.enabled reports the host's choice
handle.setHideNative(true);
handle.addRoot(shadowRoot);     // a shadow root created later
handle.removeRoot(shadowRoot);
handle.refresh();               // re-sample radii and hit-testing after a layout change
handle.destroy();               // remove the ring and listeners, restore the OS cursor and target styles
```

The ring stays above `showModal()` dialogs and popovers opened after it, and repicks its target when an inner scroller scrolls.

## Styling the pointer

The pointer's colours are tokens (`--lg-pointer`, `--lg-pointer-dot`, `--lg-pointer-dot-ring`, `--lg-pointer-snap`, `--lg-pointer-snap-edge`, `--lg-pointer-lift`, `--lg-pointer-wide`, `--lg-pointer-beam`, `--lg-pointer-edge`) and its stacking order is `--lg-cursor-z` (default `9999`). See [Styling](styling.md#design-tokens).
