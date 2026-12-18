# 渲染路径

[English](../en/rendering.md) · [繁體中文](../zh-TW/rendering.md) · **简体中文**

`createLiquidGlass()` 会替每个玻璃面挑一条路径。你很少需要自己选，但了解这几条路径，就知道访客看到的是什么、要付出多少性能。

| 路径 | `mode` / `renderer` | 在哪里运行 |
| --- | --- | --- |
| **合成器** | `composite` | Chromium 和 Firefox（需要 `ScrollTimeline` 和 `plus-lighter`）。一份由滚动驱动的背景副本，经 SVG 位移滤镜弯折，由合成器线程保持定位。滚动的每一帧都不跑 JavaScript，也没有 WebGL context。 |
| **WebGL** | `gl` | Safari、大多数手机，以及合成器处理不了的玻璃面。共用一个 WebGL context，只在预先模糊好的雾面层上画每个玻璃面的折射边缘。 |
| **SVG** | `backdrop` / `mirror` | 没有 WebGL 的宽屏幕（960px 以上），且 `maps` 指向位移贴图时。 |
| **CSS** | `blur` / `solid`（`mode: "css"`） | 软件渲染、轻量模式、`prefers-reduced-transparency: reduce`、`forced-colors: active`，或超过资源上限的玻璃面。 |

同一张主视觉卡片，分别在合成器、WebGL 和轻量模式下：

![合成器](../images/path-composite.webp)
![WebGL](../images/path-gl.webp)
![轻量模式：CSS 雾面玻璃](../images/path-lite.webp)

## 玻璃面怎么分配路径

在 Chromium 和 Firefox 上使用 `auto` 时，每个玻璃面都照同样的顺序：`composite` → `gl`（不支持合成器，例如 Safari）→ `blur`（轻量模式、软件渲染、无法采样的图片、没有 WebGL）→ `solid`（`reducedTransparency: "respect"` 且用户开了 `prefers-reduced-transparency: reduce`、`forced-colors: active`，或不支持 `backdrop-filter`）。`engine: "gl"` 或 `data-lg-engine="gl"` 会强制使用 WebGL。

### 合成器能处理的情况

以下情况滚动时都不跑 JavaScript：

- 一般卡片；
- 比视口高的元素（12000px 高的元素只合成比视口略大的一块，并跟着它真正的上下边缘）；
- `position: sticky` 和 `position: fixed` 元素；
- 嵌套滚动容器里的元素，以及自己会滚动的 `local` 容器（`overflow-y: auto` 的侧栏）；
- 祖先有 `translate`（包括 0）或 `overflow: clip`；
- popover、`showModal()` 对话框，以及开放或封闭的 shadow root。

`extendTop` 若是函数，每一帧滚动只采样一次，值改变时才重新测量自己那个玻璃面；固定数字则没有任何成本。

仍需 JavaScript 测量的：祖先有缩放的 `local` 玻璃面，以及被另一个祖先的 `overflow` 裁切的非 local 叠层。滚动范围或位置改变但视口大小没变时，请调用 `refresh()`。

### 什么时候会离开合成器

玻璃面会转交给 WebGL，并在 `onState` 附上原因：

- `composite-unfit`：裁切后的贴图任一边超过 4096px 或总共超过 4,000,000 个物理像素，或位移贴图准备失败（失败的贴图会在图片或 DPR 改变后重试一次）；
- `composite-budget`：这个实例已经有 64 个合成玻璃面，或总共 32,000,000 个物理像素。

整页都由合成器绘制时，永远不会创建 WebGL context。软件 GPU 的检测是读 WebGPU adapter 的 `isFallbackAdapter`，不会开 WebGL 来试；浏览器回报没有 adapter 时，改由帧率监测让慢的设备降级。

## 性能等级

每个实例有自己的等级和自己的自动降级，同一页上的几组玻璃不会互相影响。

| 等级 | 行为 |
| --- | --- |
| `auto` | 掉帧时降级。合成器玻璃直接降到 `lite`（途中不会创建 WebGL）；WebGL 玻璃先降到 `move`，再到 `lite`。 |
| `full` | 永远不降级，滚动时也持续画折射。 |
| `move` | 在 WebGL 上，玻璃面的位置或采样的壁纸在变动时隐藏边缘，停止 140ms 后再显示。不动的玻璃面（例如另一栏在滚动时的固定面板）会保留边缘。合成器在滚动时本来就不重画，所以 `move` 的效果等同 `full`。 |
| `lite` | 只有雾面，没有折射。 |

在 `auto` 实例上设 `fadeOnScroll: true`，会在移动时淡出边缘（回报为 `fade: true` 且没有原因），但不会被当成手动选了 `move`。

## 自动降级

```ts
interface PerfOptions {
  storagePrefix?: string; // localStorage 前缀（默认 "lg-perf"）
  rememberHours?: number; // 降级要记住多久（默认 5 小时）
  rememberMs?: number;    // 同上，单位 ms
  key?: string;           // 每个实例一笔 { level, at } 纪录（0 full、1 move、2 lite）
  storage?: { get(key: string): unknown; set(key: string, value: { level: number; at: number }): void };
}
```

访客滚动或移动光标时，每 40 帧测量一次：

- 单一次很长的卡顿（超过 250ms，例如切换标签页或长任务）会丢掉这一轮，不怪到设备头上。
- 稳定的节奏（30Hz 屏幕、Safari 的低耗电模式：至少 80% 的画面落在中位数 ±20% 内）永远不会触发降级。
- 连续两轮不规律又慢，就降一级。合成器玻璃是 `full` → `lite`；以 WebGL 为主要路径时是 `full` → `fade-rim` → `lite`。
- `setLite(true)` 会停止测量，`setLite(false)` 重新开始。`resetPerformance()` 会忘掉记住的降级。

互不相干的几组玻璃请各给一个 `key`。在用户脚本里，可以用脚本管理器来存纪录：

```ts
perf: {
  key: "my-script-liquid-performance",
  storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  rememberMs: 5 * 3600_000,
}
```

## 减少透明度与强制色彩

`reducedTransparency: "ignore"`（或 `setReducedTransparency("ignore")`）会在 `prefers-reduced-transparency: reduce` 下保留玻璃效果。Windows 上这个查询跟着系统的「透明效果」开关，所以视觉风格很强的网站有时会选择忽略它。CSS 端则通过实例图层上的 `[data-lg-reduced="ignore"]` 跟着切换。`forced-colors: active` 一律显示不透明底色。

## 状态与原因

```ts
createLiquidGlass({
  onState({ renderer, reason, fade }, el) {
    console.log(el, renderer, reason, fade);
  },
});
```

每个玻璃面各自调用，而且只在改变时调用。`renderer` 是 `"composite"`、`"gl"`、`"backdrop"`、`"mirror"`、`"blur"`、`"solid"`，或 `"off"`（`remove()` 或 `destroy()` 之后）。

| 原因 | 意思 |
| --- | --- |
| `reduced-transparency` | 尊重 `prefers-reduced-transparency: reduce`。 |
| `forced-colors` | 高对比模式。 |
| `backdrop-unavailable` | 不支持 `backdrop-filter`。 |
| `manual-lite` / `performance-lite` | 手动选了轻量模式／自动降级到轻量模式。 |
| `manual-move` / `performance-move` | 手动选了／自动降级成移动时淡出边缘（仅 WebGL）。 |
| `composite-unfit` / `composite-budget` | 从合成器转交给 WebGL（见上方）。 |
| `image-unavailable` / `image-security` | 壁纸加载失败／跨域且没有 CORS。 |
| `webgl-unavailable` / `context-lost` | 没有 WebGL／context 遗失。 |
| `software-gpu` | 检测到软件渲染。 |
| `not-visible` | 玻璃面被隐藏。 |

## 资源上限与安全性

- **跨域图片**以 `crossOrigin = "anonymous"` 加载，产生的副本会保留原本明确设置的 `crossorigin` 和 `referrerpolicy` 属性。无法采样的图片（没有 CORS 响应头、跨域重定向）会退回雾面玻璃，不会丢出错误。
- **资源上限**：每个实例最多 64 个合成玻璃面、8 种不同的旧式模糊半径（`0`–`64px`），每个玻璃面 4096px 和 4,000,000 个物理像素，总共 32,000,000 个，视口大小改变时重新计算。超过合成器上限的玻璃面改用 WebGL；超过 WebGL 上限则改用雾面玻璃。
- **位移贴图**必须是同源的 HTTP(S) 网址，不能带 query 或 hash，否则会被忽略。
