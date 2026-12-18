# API 参考

[English](../en/api.md) · [繁體中文](../zh-TW/api.md) · **简体中文**

- [`createLiquidGlass(options?)`](#createliquidglassoptions)
- [实例](#实例)
- [可设置的玻璃面](#可设置的玻璃面)
- [不用 `.lg-bg` 的壁纸](#不用-lg-bg-的壁纸)
- [背景辅助函数](#背景辅助函数)
- [全局轻量模式](#全局轻量模式)
- [其他导出](#其他导出)

## `createLiquidGlass(options?)`

```ts
import { createLiquidGlass } from "@tw527e/liquid-glass";
const glass = createLiquidGlass({ cursor: true });
```

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `background` | `HTMLElement \| string \| BackgroundOptions` | `".lg-bg"` | 固定背景的容器（里面有 `img.lg-bg__img` 和 `.lg-bg__scrim`），或是描述一张由页面自己画的壁纸（见[下方](#不用-lg-bg-的壁纸)）。 |
| `glass` | `string` | `".lg-glass"` | 会被光标光照到的元素的选择器。 |
| `refract` | `string` | `"[data-lg-refract]"` | 会折射背景的元素的选择器。 |
| `maps` | `string` | — | 预先产生的位移贴图（包里的 `maps/` 文件夹）所在的同源 HTTP(S) 网址，不能带 query 或 hash。只有 SVG 退路需要；没给的话，不支持 WebGL 的浏览器会显示雾面玻璃。 |
| `overscroll` | `HTMLElement \| string \| null` | `null` | 应用自定义回弹效果的元素。不设置就保留浏览器内置的回弹。 |
| `fadeOnScroll` | `boolean` | `false` | 滚动时淡出 WebGL 边缘，停下来后再画回来。 |
| `engine` | `"auto" \| "composite" \| "gl" \| "svg"` | `"auto"` | 强制使用某条路径，主要用于测试。设了 `data-lg-engine="gl"` 的卡片一律用 WebGL。 |
| `tier` | `"auto" \| "full" \| "move" \| "lite"` | `"auto"` | 这个实例的性能等级，见[性能等级](rendering.md#性能等级)。 |
| `perf` | `PerfOptions \| false` | `{}` | 自动降级的设置，设成 `false` 就完全不测量。见[自动降级](rendering.md#自动降级)。 |
| `reducedTransparency` | `"respect" \| "ignore"` | `"respect"` | 设成 `"ignore"` 时，即使 `prefers-reduced-transparency: reduce` 也保留折射和模糊。`forced-colors: active` 一律是不透明底色。 |
| `onState` | `(state, el) => void` | — | 每个玻璃面的渲染方式或原因改变时调用。见[状态与原因](rendering.md#状态与原因)。 |
| `cursor` | `boolean \| CursorOptions` | `false` | 磁吸光标：`true` 是叠在系统光标上的模式，也可以传 [`CursorOptions`](cursor.md#选项)。 |
| `liteToggle` | `string \| null` | `"[data-lg-lite-toggle]"` | 切换轻量模式的按钮。库会处理点击，并让 `aria-pressed`（以及从 `data-lg-title-on` / `data-lg-title-off` 取得的 `title` / `aria-label`）保持同步，自动降级时也一样。设成 `null` 表示不接手任何按钮。 |

选择器或选项类型不正确时，会在一开始就丢出 `TypeError`，而不是之后才出错。

## 实例

| 成员 | 说明 |
| --- | --- |
| `mode` | 主要路径：`"composite"`、`"gl"`、`"backdrop"`、`"mirror"` 或 `"css"`。退路一律回报 `"css"`；要看每个玻璃面的细节请用 `onState`。 |
| `cursor` | 启用 `cursor` 时是 `CursorHandle`，否则是 `null`。 |
| `add(el, options?)` | 对启动后才加进页面的元素挂上光标光；元素符合 `refract` 时也加上折射。有传 `options` 的话，不管元素有什么 class，都会变成[可设置的玻璃面](#可设置的玻璃面)。 |
| `update(el, options)` | 修改可设置的玻璃面。选项会合并：没传的保持原样。 |
| `remove(el)` | 卸下元素，释放它的图层、canvas、observer 和事件监听。 |
| `refresh()` | 重新测量并重画。发生了没有事件会通知的变化时调用，例如改了某个 CSS 变量，或滚动范围变了但视口大小没变。 |
| `setBackground(background)` | 在运行中更换壁纸描述。 |
| `setTier(tier)` | 改变这个实例的性能等级。 |
| `setReducedTransparency(value)` | 在运行中切换 `"respect"` 或 `"ignore"`。 |
| `resetPerformance()` | 忘掉之前记住的自动降级，重新测量。 |
| `setLite(on)` / `isLite()` | 在折射和单纯雾面玻璃之间切换。打开轻量模式会记在 `localStorage` 并停止测量；关闭则恢复折射和测量。 |
| `destroy()` | 移除所有事件监听、observer、计时器、canvas、SVG 滤镜、blob URL 和光标。要为同一个页面创建新实例之前调用。 |

## 可设置的玻璃面

任何元素都可以变成玻璃并有自己的设置，不必符合 `glass` 或 `refract` 选择器。元素可以在开放或封闭的 shadow root 里（直接传元素本身），也可以在 `showModal()` 对话框里。

```ts
glass.add(timeline, { blur: 14, opacity: 0.78, tint: [21, 32, 43], radius: 28 });
glass.add(sidebar, { local: true, inset: 8, zIndex: -2 });
glass.update(sidebar, { opacity: 0.42 });
glass.remove(sidebar);
```

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `blur` | `number` | `14` | 雾面模糊程度，单位是 CSS px，范围 `0`–`64`。 |
| `opacity` | `number` | — | 底色的不透明度，`0`–`1`。 |
| `tint` | `[r, g, b] \| string` | — | 玻璃下的底色，通常是网站主题的基本色。 |
| `radius` | `number` | 元素的 `border-top-left-radius` | 圆角，单位 px。 |
| `inset` | `number` | `0` | 玻璃层在元素内缩进的距离，单位 px。 |
| `highlight` | `boolean` | `true` | 边缘的镜面高光，不论不透明度多少都看得到。 |
| `compactEdges` | `boolean` | `false` | 较窄的折射带，适合小型弹出窗口。 |
| `extendTop` | `number \| () => number` | `0` | 让玻璃往上延伸，接上方的 sticky 栏。若传函数，每一帧滚动只采样一次。 |
| `zIndex` | `number` | `-1` | 产生的图层的 z-index。 |
| `local` | `boolean` | 见说明 | 把图层放进元素里，让它跟着元素或内部的滚动容器移动。页面上的玻璃面默认是固定的；shadow root、对话框和 `.lg-glass` 卡片里默认是 local。`position: static` 的元素会暂时加上 inline 的 `position: relative`（需要时也加 `isolation: isolate`），`remove()` 或 `destroy()` 时还原。 |
| `onState` | `(state, el) => void` | — | 只给这个玻璃面用的状态回调。 |

改选项会立刻重画，尺寸变化由 `ResizeObserver` 追踪。很高的元素只会画看得到的范围。共用同一个背景的实例会共用一个 WebGL context（如果真的需要 WebGL 的话）和采样好的贴图。

使用默认的 `.lg-bg` 背景时，不带选项的 `add(el)` 会沿用以选择器为准的行为；有传选项，或使用壁纸背景时，才会走可设置的玻璃面这条路。

## 不用 `.lg-bg` 的壁纸

页面自己画了固定壁纸时，把它描述给库，折射的采样就会和 `background-size`、`background-position`、`background-repeat` 以及 `filter: brightness(1 - dim)` 逐像素对齐：

```ts
const glass = createLiquidGlass({
  background: {
    image: wallpaperImg,   // HTMLImageElement 或网址（data: URL 也可以；http(s) 以 crossOrigin="anonymous" 加载）
    fit: "cover",          // "cover" | "contain" | "repeat"
    position: "center",    // 任何 CSS background-position
    dim: 0.12,             // 0–1
    box: wallpaperElement, // 可选的定位范围：元素或 () => DOMRect；默认是不含滚动条的视口
  },
});

glass.setBackground({ image: next, fit: "contain", position: "top", dim: 0, box: wallpaperElement });
```

- 传入页面上实际显示的那个 `HTMLImageElement`，它的 `referrerPolicy` 才会沿用。
- 如果页面的壁纸元素连滚动条那一条也盖住（传统滚动条搭配 `position: fixed; inset: 0`），请传 `box`。
- `box` 在没有滚动、缩放或其他重绘信号的情况下移动时，调用 `refresh()`。
- 库只负责采样，壁纸还是由页面自己画。加载失败、跨域图片没有 CORS（`SecurityError`），或图片还没加载完时，会退回雾面玻璃，并通过 `onState` 回报。

## 背景辅助函数

```ts
import { preload, showBackground } from "@tw527e/liquid-glass";

const src = await preload("/next.webp", 8000, { referrerPolicy: "no-referrer" });
const ok = await showBackground(img, src, { fadeMs: 300, timeoutMs: 8000 });
```

- `preload(src, timeoutMs = 8000, options?)` 在屏幕外加载并解码图片；跨域网址会用 `crossOrigin = "anonymous"`（以 `document.baseURI` 为基准解析）。同时最多四张在加载。完成时返回网址。
- `showBackground(img, src, options?)` 先解码 `src`，再淡出目前的图、换图、淡入，并在 `document` 发出 `lg:background` 事件。如果加载失败或被更新的调用取代，返回 `false`，并保留或还原原本的图。

## 全局轻量模式

```ts
import { setLite, isLite, perfChoice } from "@tw527e/liquid-glass";
```

`setLite(on)`、`isLite()` 和 `perfChoice()`（返回 `"lite"` 或 `null`）作用在页面上所有 `auto` 等级的实例。模式改变时，不论是访客切的还是自动降级，`document` 都会收到 `lg:lite` 或 `lg:full` 事件。

## 其他导出

| 导出 | 说明 |
| --- | --- |
| `initCursor(options)` | 不创建玻璃，只启动磁吸光标。返回 `CursorHandle`。见 [cursor.md](cursor.md)。 |
| `css`、`liquidGlassCss`、`componentsCss` | 字符串形式的样式表。 |
| `injectStyles(root, { components? })` | 把样式加进 `Document` 或 `ShadowRoot`，同一个 root 只会加一次。返回移除样式的函数。 |
| `CLS` | 库加在 `<html>` 上的 class：`lg-liquid`、`lg-liquid--composite`、`lg-liquid--gl`、`lg-liquid--backdrop`、`lg-liquid--mirror`、`lg-lite`、`lg-fade-rim`、`lg-scrolling`、`lg-cursor-hidden`。 |
| `EVT` | 事件名称：`lg:lite`、`lg:full`、`lg:background`（在 `document` 上），`lg:shift`（在 `window` 上，回弹效果移动页面时发出）。 |
| `optics` | 光学常数：折射带宽度、折射强度、色散、折射率等。唯读。 |
| 类型 | `LiquidGlassOptions`、`LiquidGlass`、`SurfaceOptions`、`BackgroundOptions`、`GlassState`、`Reason`、`StateCallback`、`PerfOptions`、`Tier`、`ReducedTransparency`、`CursorOptions`、`CursorHandle`、`CursorEffect`、`CursorResolveResult`、`InjectStylesOptions`。 |
