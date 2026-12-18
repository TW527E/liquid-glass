# API 參考

[English](../en/api.md) · **繁體中文** · [简体中文](../zh-CN/api.md)

- [`createLiquidGlass(options?)`](#createliquidglassoptions)
- [實例](#實例)
- [可設定的玻璃面](#可設定的玻璃面)
- [不用 `.lg-bg` 的桌布](#不用-lg-bg-的桌布)
- [背景輔助函式](#背景輔助函式)
- [全域輕量模式](#全域輕量模式)
- [其他匯出](#其他匯出)

## `createLiquidGlass(options?)`

```ts
import { createLiquidGlass } from "@tw527e/liquid-glass";
const glass = createLiquidGlass({ cursor: true });
```

| 選項 | 型別 | 預設值 | 說明 |
| --- | --- | --- | --- |
| `background` | `HTMLElement \| string \| BackgroundOptions` | `".lg-bg"` | 固定背景的容器（裡面有 `img.lg-bg__img` 和 `.lg-bg__scrim`），或是描述一張由頁面自己畫的桌布（見[下方](#不用-lg-bg-的桌布)）。 |
| `glass` | `string` | `".lg-glass"` | 會被游標光照到的元素的選擇器。 |
| `refract` | `string` | `"[data-lg-refract]"` | 會折射背景的元素的選擇器。 |
| `maps` | `string` | — | 預先產生的位移貼圖（套件裡的 `maps/` 資料夾）所在的同源 HTTP(S) 網址，不能帶 query 或 hash。只有 SVG 退路需要；沒給的話，不支援 WebGL 的瀏覽器會顯示霧面玻璃。 |
| `overscroll` | `HTMLElement \| string \| null` | `null` | 套用自訂回彈效果的元素。不設定就保留瀏覽器內建的回彈。 |
| `fadeOnScroll` | `boolean` | `false` | 捲動時淡出 WebGL 邊緣，停下來後再畫回來。 |
| `engine` | `"auto" \| "composite" \| "gl" \| "svg"` | `"auto"` | 強制使用某條路徑，主要用於測試。設了 `data-lg-engine="gl"` 的卡片一律用 WebGL。 |
| `tier` | `"auto" \| "full" \| "move" \| "lite"` | `"auto"` | 這個實例的效能等級，見[效能等級](rendering.md#效能等級)。 |
| `perf` | `PerfOptions \| false` | `{}` | 自動降級的設定，設成 `false` 就完全不量測。見[自動降級](rendering.md#自動降級)。 |
| `reducedTransparency` | `"respect" \| "ignore"` | `"respect"` | 設成 `"ignore"` 時，即使 `prefers-reduced-transparency: reduce` 也保留折射和模糊。`forced-colors: active` 一律是不透明底色。 |
| `onState` | `(state, el) => void` | — | 每個玻璃面的渲染方式或原因改變時呼叫。見[狀態與原因](rendering.md#狀態與原因)。 |
| `cursor` | `boolean \| CursorOptions` | `false` | 磁吸游標：`true` 是疊在系統游標上的模式，也可以傳 [`CursorOptions`](cursor.md#選項)。 |
| `liteToggle` | `string \| null` | `"[data-lg-lite-toggle]"` | 切換輕量模式的按鈕。函式庫會處理點擊，並讓 `aria-pressed`（以及從 `data-lg-title-on` / `data-lg-title-off` 取得的 `title` / `aria-label`）保持同步，自動降級時也一樣。設成 `null` 表示不接手任何按鈕。 |

選擇器或選項型別不正確時，會在一開始就丟出 `TypeError`，而不是之後才出錯。

## 實例

| 成員 | 說明 |
| --- | --- |
| `mode` | 主要路徑：`"composite"`、`"gl"`、`"backdrop"`、`"mirror"` 或 `"css"`。退路一律回報 `"css"`；要看每個玻璃面的細節請用 `onState`。 |
| `cursor` | 啟用 `cursor` 時是 `CursorHandle`，否則是 `null`。 |
| `add(el, options?)` | 對啟動後才加進頁面的元素掛上游標光；元素符合 `refract` 時也加上折射。有傳 `options` 的話，不管元素有什麼 class，都會變成[可設定的玻璃面](#可設定的玻璃面)。 |
| `update(el, options)` | 修改可設定的玻璃面。選項會合併：沒傳的保持原樣。 |
| `remove(el)` | 卸下元素，釋放它的圖層、canvas、observer 和事件監聽。 |
| `refresh()` | 重新量測並重畫。發生了沒有事件會通知的變化時呼叫，例如改了某個 CSS 變數，或捲動範圍變了但視窗大小沒變。 |
| `setBackground(background)` | 在執行中更換桌布描述。 |
| `setTier(tier)` | 改變這個實例的效能等級。 |
| `setReducedTransparency(value)` | 在執行中切換 `"respect"` 或 `"ignore"`。 |
| `resetPerformance()` | 忘掉之前記住的自動降級，重新量測。 |
| `setLite(on)` / `isLite()` | 在折射和單純霧面玻璃之間切換。開啟輕量模式會記在 `localStorage` 並停止量測；關閉則恢復折射和量測。 |
| `destroy()` | 移除所有事件監聽、observer、計時器、canvas、SVG 濾鏡、blob URL 和游標。要為同一個頁面建立新實例之前呼叫。 |

## 可設定的玻璃面

任何元素都可以變成玻璃並有自己的設定，不必符合 `glass` 或 `refract` 選擇器。元素可以在開放或封閉的 shadow root 裡（直接傳元素本身），也可以在 `showModal()` 對話框裡。

```ts
glass.add(timeline, { blur: 14, opacity: 0.78, tint: [21, 32, 43], radius: 28 });
glass.add(sidebar, { local: true, inset: 8, zIndex: -2 });
glass.update(sidebar, { opacity: 0.42 });
glass.remove(sidebar);
```

| 選項 | 型別 | 預設值 | 說明 |
| --- | --- | --- | --- |
| `blur` | `number` | `14` | 霧面模糊程度，單位是 CSS px，範圍 `0`–`64`。 |
| `opacity` | `number` | — | 底色的不透明度，`0`–`1`。 |
| `tint` | `[r, g, b] \| string` | — | 玻璃下的底色，通常是網站主題的基本色。 |
| `radius` | `number` | 元素的 `border-top-left-radius` | 圓角，單位 px。 |
| `inset` | `number` | `0` | 玻璃層在元素內縮排的距離，單位 px。 |
| `highlight` | `boolean` | `true` | 邊緣的鏡面高光，不論不透明度多少都看得到。 |
| `compactEdges` | `boolean` | `false` | 較窄的折射帶，適合小型彈出視窗。 |
| `extendTop` | `number \| () => number` | `0` | 讓玻璃往上延伸，接上方的 sticky 列。若傳函式，每一格捲動只取樣一次。 |
| `zIndex` | `number` | `-1` | 產生的圖層的 z-index。 |
| `local` | `boolean` | 見說明 | 把圖層放進元素裡，讓它跟著元素或內部的捲動容器移動。頁面上的玻璃面預設是固定的；shadow root、對話框和 `.lg-glass` 卡片裡預設是 local。`position: static` 的元素會暫時加上 inline 的 `position: relative`（需要時也加 `isolation: isolate`），`remove()` 或 `destroy()` 時還原。 |
| `onState` | `(state, el) => void` | — | 只給這個玻璃面用的狀態回呼。 |

改選項會立刻重畫，尺寸變化由 `ResizeObserver` 追蹤。很高的元素只會畫看得到的範圍。共用同一個背景的實例會共用一個 WebGL context（如果真的需要 WebGL 的話）和取樣好的貼圖。

使用預設的 `.lg-bg` 背景時，不帶選項的 `add(el)` 會沿用以選擇器為準的行為；有傳選項，或使用桌布背景時，才會走可設定的玻璃面這條路。

## 不用 `.lg-bg` 的桌布

頁面自己畫了固定桌布時，把它描述給函式庫，折射的取樣就會和 `background-size`、`background-position`、`background-repeat` 以及 `filter: brightness(1 - dim)` 逐像素對齊：

```ts
const glass = createLiquidGlass({
  background: {
    image: wallpaperImg,   // HTMLImageElement 或網址（data: URL 也可以；http(s) 以 crossOrigin="anonymous" 載入）
    fit: "cover",          // "cover" | "contain" | "repeat"
    position: "center",    // 任何 CSS background-position
    dim: 0.12,             // 0–1
    box: wallpaperElement, // 可選的定位範圍：元素或 () => DOMRect；預設是不含捲軸的視窗
  },
});

glass.setBackground({ image: next, fit: "contain", position: "top", dim: 0, box: wallpaperElement });
```

- 傳入頁面上實際顯示的那個 `HTMLImageElement`，它的 `referrerPolicy` 才會沿用。
- 如果頁面的桌布元素連捲軸那一條也蓋住（傳統捲軸搭配 `position: fixed; inset: 0`），請傳 `box`。
- `box` 在沒有捲動、縮放或其他重繪訊號的情況下移動時，呼叫 `refresh()`。
- 函式庫只負責取樣，桌布還是由頁面自己畫。載入失敗、跨來源圖片沒有 CORS（`SecurityError`），或圖片還沒載完時，會退回霧面玻璃，並透過 `onState` 回報。

## 背景輔助函式

```ts
import { preload, showBackground } from "@tw527e/liquid-glass";

const src = await preload("/next.webp", 8000, { referrerPolicy: "no-referrer" });
const ok = await showBackground(img, src, { fadeMs: 300, timeoutMs: 8000 });
```

- `preload(src, timeoutMs = 8000, options?)` 在畫面外載入並解碼圖片；跨來源網址會用 `crossOrigin = "anonymous"`（以 `document.baseURI` 為基準解析）。同時最多四張在載入。完成時回傳網址。
- `showBackground(img, src, options?)` 先解碼 `src`，再淡出目前的圖、換圖、淡入，並在 `document` 發出 `lg:background` 事件。如果載入失敗或被更新的呼叫取代，回傳 `false`，並保留或還原原本的圖。

## 全域輕量模式

```ts
import { setLite, isLite, perfChoice } from "@tw527e/liquid-glass";
```

`setLite(on)`、`isLite()` 和 `perfChoice()`（回傳 `"lite"` 或 `null`）作用在頁面上所有 `auto` 等級的實例。模式改變時，不論是訪客切的還是自動降級，`document` 都會收到 `lg:lite` 或 `lg:full` 事件。

## 其他匯出

| 匯出 | 說明 |
| --- | --- |
| `initCursor(options)` | 不建立玻璃，只啟動磁吸游標。回傳 `CursorHandle`。見 [cursor.md](cursor.md)。 |
| `css`、`liquidGlassCss`、`componentsCss` | 字串形式的樣式表。 |
| `injectStyles(root, { components? })` | 把樣式加進 `Document` 或 `ShadowRoot`，同一個 root 只會加一次。回傳移除樣式的函式。 |
| `CLS` | 函式庫加在 `<html>` 上的 class：`lg-liquid`、`lg-liquid--composite`、`lg-liquid--gl`、`lg-liquid--backdrop`、`lg-liquid--mirror`、`lg-lite`、`lg-fade-rim`、`lg-scrolling`、`lg-cursor-hidden`。 |
| `EVT` | 事件名稱：`lg:lite`、`lg:full`、`lg:background`（在 `document` 上），`lg:shift`（在 `window` 上，回彈效果移動頁面時發出）。 |
| `optics` | 光學常數：折射帶寬度、折射強度、色散、折射率等。唯讀。 |
| 型別 | `LiquidGlassOptions`、`LiquidGlass`、`SurfaceOptions`、`BackgroundOptions`、`GlassState`、`Reason`、`StateCallback`、`PerfOptions`、`Tier`、`ReducedTransparency`、`CursorOptions`、`CursorHandle`、`CursorEffect`、`CursorResolveResult`、`InjectStylesOptions`。 |
