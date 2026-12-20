# 样式

[English](../en/styling.md) · [繁體中文](../zh-TW/styling.md) · **简体中文**

## 两份样式表

| 导入 | 内容 |
| --- | --- |
| `@tw527e/liquid-glass/style.css` | 材质本身：`.lg-bg`、`.lg-glass` 和它的变化、光标，以及各渲染路径会设置的 class。必要。 |
| `@tw527e/liquid-glass/components.css` | 可选的组件：`.lg-card`、`.lg-tile`、`.lg-btn`、`.lg-pill`、`.lg-bar`、`.lg-field`。 |

在 shadow root 或用户脚本里，改用 `injectStyles(root, { components })` 而不是 import（见[指南](guides.md#shadow-root)）。

## 玻璃的变化

| Class | 外观 |
| --- | --- |
| `.lg-glass` | 雾面玻璃，会被光标的光照到。 |
| `.lg-glass--clear` | 模糊较轻（`4px`）、底色较淡，看得到更多背景。 |
| `.lg-glass--tint` | 以 `--lg-tint-amount` 的比例把 `--lg-tint` 混进玻璃。 |

加上 `data-lg-refract` 就有会折射的边缘。

![默认、清透和染色](../images/variants.webp)

## 组件

![砖块、输入框和按钮](../images/components.webp)

| Class | 用途 | 圆角 |
| --- | --- | --- |
| `.lg-card` | 内容卡片，可以放心加 `data-lg-refract`。 | `28px`（`--lg-card-radius`） |
| `.lg-tile` | 可交互的砖块，搭配 `data-lg-cursor="lift"`。 | `22px`（`--lg-tile-radius`） |
| `.lg-btn` | 按钮。 | `14px`（`--lg-btn-radius`） |
| `.lg-pill` | 胶囊按钮。 | `999px` |
| `.lg-bar` | 浮动工具栏或导航栏。 | `999px` |
| `.lg-field` | 内凹的输入框。 | `14px`（`--lg-btn-radius`） |

按钮和胶囊按钮不要加 `data-lg-refract`：48px 宽的折射带会把小控件挤满。

## 设计变量

变量声明在 `:where(:root)` 里，所以你写的任何规则都能覆盖它们。浅色和深色的值跟着 `prefers-color-scheme`；`<html data-theme="light">` 或 `data-theme="dark"` 可以固定其中一种。

| 变量 | 默认值（浅色） | 意思 |
| --- | --- | --- |
| `--lg-page` | `#dfe7f2` | 背景图后面的页面底色。 |
| `--lg-scrim` | `rgb(255 255 255 / .06)` | 盖在背景图上的遮罩。 |
| `--lg-glass` | `rgb(255 255 255 / .38)` | 玻璃底色。 |
| `--lg-glass-clear` | `rgb(255 255 255 / .24)` | `.lg-glass--clear` 的底色。 |
| `--lg-glass-solid` | `#f5f6f9` | 减少透明度和强制色彩时的不透明底色。 |
| `--lg-blur` | `14px` | 雾面模糊（`.lg-glass--clear` 是 `4px`）。 |
| `--lg-tint` / `--lg-tint-amount` | `rgb(156 63 20 / .4)` / `30%` | `.lg-glass--tint` 的强调色。颜色的透明度请和玻璃本身差不多，否则染色卡片会比其他卡片更不透明。 |
| `--lg-edge`、`--lg-edge-dim`、`--lg-rim`、`--lg-sheen` | 不同透明度的白色 | 边框、边缘高光和光泽。 |
| `--lg-shadow` | `0 14px 44px rgb(20 40 80 / .16)` | 阴影。 |
| `--lg-ease` | `cubic-bezier(.2, .8, .2, 1)` | 淡入淡出和光标的缓动曲线。 |
| `--lg-text`、`--lg-text-muted`、`--lg-focus` | — | 组件的文字和焦点颜色。 |
| `--lg-card-radius`、`--lg-tile-radius`、`--lg-btn-radius` | `28px`、`22px`、`14px` | 组件圆角。 |
| `--lg-cursor-z`、`--lg-pointer*` | — | 磁吸光标（见 [cursor.md](cursor.md)）。 |

```css
:root {
  --lg-glass: rgb(255 255 255 / 0.3);
  --lg-tint: rgb(40 110 200 / 0.4);
}
.sidebar { --lg-blur: 20px; }
```

## 库会设置的 class

在 `<html>` 上：有折射路径在运作时是 `lg-liquid`，再加上 `lg-liquid--composite`、`lg-liquid--gl`、`lg-liquid--backdrop` 或 `lg-liquid--mirror` 其中之一；轻量模式时是 `lg-lite`；WebGL 边缘淡出期间是 `lg-fade-rim` 和 `lg-scrolling`；系统光标被隐藏时是 `lg-cursor-hidden`。这些名称以 `CLS` 导出，方便写依路径而不同的样式（例如轻量模式下加重文字阴影）。

在卡片上：鼠标的光在两个 span 里，`.lg-light--sheen`（在内容下方，或在折射层里）和 `.lg-light--rim`（在边缘上方）。只有离鼠标最近的两张卡片会显示，它们只用 `transform` 移动，所以移动鼠标不会重绘任何东西。`.lg-glass` 的 `::before` 是不会动的边框线。不再设置 `--mx` / `--my`。

## 自定义造型

超出内置组件的设计：

- `data-lg-refract` 只加在至少 80×80px、四个角圆角一样的元素上，而且不要对 `border-radius` 做 transition（WebGL 会在 transition 中途采样到错的圆角）。
- 只有在合成器把元素放错位置时才加 `data-lg-engine="gl"`；sticky、fixed 和嵌套滚动容器合成器都能自己处理。
- 需要自己的模糊、底色或圆角时，用[可设置的玻璃面](api.md#可设置的玻璃面)，不要靠 class。
- 用 `data-lg-cursor*` 属性告诉光标怎么处理特殊造型。
