# 樣式

[English](../en/styling.md) · **繁體中文** · [简体中文](../zh-CN/styling.md)

## 兩份樣式表

| 匯入 | 內容 |
| --- | --- |
| `@tw527e/liquid-glass/style.css` | 材質本身：`.lg-bg`、`.lg-glass` 和它的變化、游標，以及各渲染路徑會設定的 class。必要。 |
| `@tw527e/liquid-glass/components.css` | 可選的元件：`.lg-card`、`.lg-tile`、`.lg-btn`、`.lg-pill`、`.lg-bar`、`.lg-field`。 |

在 shadow root 或使用者腳本裡，改用 `injectStyles(root, { components })` 而不是 import（見[指南](guides.md#shadow-root)）。

## 玻璃的變化

| Class | 外觀 |
| --- | --- |
| `.lg-glass` | 霧面玻璃，會被游標的光照到。 |
| `.lg-glass--clear` | 模糊較輕（`4px`）、底色較淡，看得到更多背景。 |
| `.lg-glass--tint` | 以 `--lg-tint-amount` 的比例把 `--lg-tint` 混進玻璃。 |

加上 `data-lg-refract` 就有會折射的邊緣。

![預設、清透和染色](../images/variants.webp)

## 元件

![磚塊、輸入框和按鈕](../images/components.webp)

| Class | 用途 | 圓角 |
| --- | --- | --- |
| `.lg-card` | 內容卡片，可以放心加 `data-lg-refract`。 | `28px`（`--lg-card-radius`） |
| `.lg-tile` | 可互動的磚塊，搭配 `data-lg-cursor="lift"`。 | `22px`（`--lg-tile-radius`） |
| `.lg-btn` | 按鈕。 | `14px`（`--lg-btn-radius`） |
| `.lg-pill` | 膠囊按鈕。 | `999px` |
| `.lg-bar` | 浮動工具列或導覽列。 | `999px` |
| `.lg-field` | 內凹的輸入框。 | `14px`（`--lg-btn-radius`） |

按鈕和膠囊按鈕不要加 `data-lg-refract`：48px 寬的折射帶會把小控制項擠滿。

## 設計變數

變數宣告在 `:where(:root)` 裡，所以你寫的任何規則都能覆寫它們。淺色和深色的值跟著 `prefers-color-scheme`；`<html data-theme="light">` 或 `data-theme="dark"` 可以固定其中一種。

| 變數 | 預設值（淺色） | 意思 |
| --- | --- | --- |
| `--lg-page` | `#dfe7f2` | 背景圖後面的頁面底色。 |
| `--lg-scrim` | `rgb(255 255 255 / .06)` | 蓋在背景圖上的遮罩。 |
| `--lg-glass` | `rgb(255 255 255 / .38)` | 玻璃底色。 |
| `--lg-glass-clear` | `rgb(255 255 255 / .24)` | `.lg-glass--clear` 的底色。 |
| `--lg-glass-solid` | `#f5f6f9` | 減少透明度和強制色彩時的不透明底色。 |
| `--lg-blur` | `14px` | 霧面模糊（`.lg-glass--clear` 是 `4px`）。 |
| `--lg-tint` / `--lg-tint-amount` | `rgb(156 63 20 / .4)` / `30%` | `.lg-glass--tint` 的強調色。顏色的透明度請和玻璃本身差不多，否則染色卡片會比其他卡片更不透明。 |
| `--lg-edge`、`--lg-edge-dim`、`--lg-rim`、`--lg-sheen` | 不同透明度的白色 | 邊框、邊緣高光和光澤。 |
| `--lg-shadow` | `0 14px 44px rgb(20 40 80 / .16)` | 陰影。 |
| `--lg-ease` | `cubic-bezier(.2, .8, .2, 1)` | 淡入淡出和游標的緩動曲線。 |
| `--lg-text`、`--lg-text-muted`、`--lg-focus` | — | 元件的文字和焦點顏色。 |
| `--lg-card-radius`、`--lg-tile-radius`、`--lg-btn-radius` | `28px`、`22px`、`14px` | 元件圓角。 |
| `--lg-cursor-z`、`--lg-pointer*` | — | 磁吸游標（見 [cursor.md](cursor.md)）。 |

```css
:root {
  --lg-glass: rgb(255 255 255 / 0.3);
  --lg-tint: rgb(40 110 200 / 0.4);
}
.sidebar { --lg-blur: 20px; }
```

## 函式庫會設定的 class

在 `<html>` 上：有折射路徑在運作時是 `lg-liquid`，再加上 `lg-liquid--composite`、`lg-liquid--gl`、`lg-liquid--backdrop` 或 `lg-liquid--mirror` 其中之一；輕量模式時是 `lg-lite`；WebGL 邊緣淡出期間是 `lg-fade-rim` 和 `lg-scrolling`；系統游標被隱藏時是 `lg-cursor-hidden`。這些名稱以 `CLS` 匯出，方便寫依路徑而不同的樣式（例如輕量模式下加重文字陰影）。

在卡片上：滑鼠的光在兩個 span 裡，`.lg-light--sheen`（在內容下方，或在折射層裡）和 `.lg-light--rim`（在邊緣上方）。只有離滑鼠最近的兩張卡片會顯示，它們只用 `transform` 移動，所以移動滑鼠不會重畫任何東西。`.lg-glass` 的 `::before` 是不會動的邊框線。不再設定 `--mx` / `--my`。

## 自訂造型

超出內建元件的設計：

- `data-lg-refract` 只加在至少 80×80px、四個角圓角一樣的元素上，而且不要對 `border-radius` 做 transition（WebGL 會在 transition 中途取樣到錯的圓角）。
- 只有在合成器把元素放錯位置時才加 `data-lg-engine="gl"`；sticky、fixed 和巢狀捲動容器合成器都能自己處理。
- 需要自己的模糊、底色或圓角時，用[可設定的玻璃面](api.md#可設定的玻璃面)，不要靠 class。
- 用 `data-lg-cursor*` 屬性告訴游標怎麼處理特殊造型。
