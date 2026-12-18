# 渲染路徑

[English](../en/rendering.md) · **繁體中文** · [简体中文](../zh-CN/rendering.md)

`createLiquidGlass()` 會替每個玻璃面挑一條路徑。你很少需要自己選，但了解這幾條路徑，就知道訪客看到的是什麼、要付出多少效能。

| 路徑 | `mode` / `renderer` | 在哪裡執行 |
| --- | --- | --- |
| **合成器** | `composite` | Chromium 和 Firefox（需要 `ScrollTimeline` 和 `plus-lighter`）。一份由捲動驅動的背景副本，經 SVG 位移濾鏡彎折，由合成器執行緒保持定位。捲動的每一格都不跑 JavaScript，也沒有 WebGL context。 |
| **WebGL** | `gl` | Safari、大多數手機，以及合成器處理不了的玻璃面。共用一個 WebGL context，只在預先模糊好的霧面層上畫每個玻璃面的折射邊緣。 |
| **SVG** | `backdrop` / `mirror` | 沒有 WebGL 的寬螢幕（960px 以上），且 `maps` 指向位移貼圖時。 |
| **CSS** | `blur` / `solid`（`mode: "css"`） | 軟體繪圖、輕量模式、`prefers-reduced-transparency: reduce`、`forced-colors: active`，或超過資源上限的玻璃面。 |

同一張主視覺卡片，分別在合成器、WebGL 和輕量模式下：

![合成器](../images/path-composite.webp)
![WebGL](../images/path-gl.webp)
![輕量模式：CSS 霧面玻璃](../images/path-lite.webp)

## 玻璃面怎麼分配路徑

在 Chromium 和 Firefox 上使用 `auto` 時，每個玻璃面都照同樣的順序：`composite` → `gl`（不支援合成器，例如 Safari）→ `blur`（輕量模式、軟體繪圖、無法取樣的圖片、沒有 WebGL）→ `solid`（`reducedTransparency: "respect"` 且使用者開了 `prefers-reduced-transparency: reduce`、`forced-colors: active`，或不支援 `backdrop-filter`）。`engine: "gl"` 或 `data-lg-engine="gl"` 會強制使用 WebGL。

### 合成器能處理的情況

以下情況捲動時都不跑 JavaScript：

- 一般卡片；
- 比視窗高的元素（12000px 高的元素只合成比視窗略大的一塊，並跟著它真正的上下邊緣）；
- `position: sticky` 和 `position: fixed` 元素；
- 巢狀捲動容器裡的元素，以及自己會捲動的 `local` 容器（`overflow-y: auto` 的側欄）；
- 祖先有 `translate`（包括 0）或 `overflow: clip`；
- popover、`showModal()` 對話框，以及開放或封閉的 shadow root。

`extendTop` 若是函式，每一格捲動只取樣一次，值改變時才重新量測自己那個玻璃面；固定數字則沒有任何成本。

仍需 JavaScript 量測的：祖先有縮放的 `local` 玻璃面，以及被另一個祖先的 `overflow` 裁切的非 local 疊層。捲動範圍或位置改變但視窗大小沒變時，請呼叫 `refresh()`。

### 什麼時候會離開合成器

玻璃面會轉交給 WebGL，並在 `onState` 附上原因：

- `composite-unfit`：裁切後的貼圖任一邊超過 4096px 或總共超過 4,000,000 個實體像素，或位移貼圖準備失敗（失敗的貼圖會在圖片或 DPR 改變後重試一次）；
- `composite-budget`：這個實例已經有 64 個合成玻璃面，或總共 32,000,000 個實體像素。

整頁都由合成器繪製時，永遠不會建立 WebGL context。軟體 GPU 的偵測是讀 WebGPU adapter 的 `isFallbackAdapter`，不會開 WebGL 來試；瀏覽器回報沒有 adapter 時，改由幀率監測讓慢的裝置降級。

## 效能等級

每個實例有自己的等級和自己的自動降級，同一頁上的幾組玻璃不會互相影響。

| 等級 | 行為 |
| --- | --- |
| `auto` | 掉幀時降級。合成器玻璃直接降到 `lite`（途中不會建立 WebGL）；WebGL 玻璃先降到 `move`，再到 `lite`。 |
| `full` | 永遠不降級，捲動時也持續畫折射。 |
| `move` | 在 WebGL 上，玻璃面的位置或取樣的桌布在變動時隱藏邊緣，停止 140ms 後再顯示。不動的玻璃面（例如另一欄在捲動時的固定面板）會保留邊緣。合成器在捲動時本來就不重畫，所以 `move` 的效果等同 `full`。 |
| `lite` | 只有霧面，沒有折射。 |

在 `auto` 實例上設 `fadeOnScroll: true`，會在移動時淡出邊緣（回報為 `fade: true` 且沒有原因），但不會被當成手動選了 `move`。

## 自動降級

```ts
interface PerfOptions {
  storagePrefix?: string; // localStorage 前綴（預設 "lg-perf"）
  rememberHours?: number; // 降級要記住多久（預設 5 小時）
  rememberMs?: number;    // 同上，單位 ms
  key?: string;           // 每個實例一筆 { level, at } 紀錄（0 full、1 move、2 lite）
  storage?: { get(key: string): unknown; set(key: string, value: { level: number; at: number }): void };
}
```

訪客捲動或移動游標時，每 40 格畫面量測一次：

- 單一次很長的卡頓（超過 250ms，例如切換分頁或長任務）會丟掉這一輪，不怪到裝置頭上。
- 穩定的節奏（30Hz 螢幕、Safari 的低耗電模式：至少 80% 的畫面落在中位數 ±20% 內）永遠不會觸發降級。
- 連續兩輪不規律又慢，就降一級。合成器玻璃是 `full` → `lite`；以 WebGL 為主要路徑時是 `full` → `fade-rim` → `lite`。
- `setLite(true)` 會停止量測，`setLite(false)` 重新開始。`resetPerformance()` 會忘掉記住的降級。

互不相干的幾組玻璃請各給一個 `key`。在使用者腳本裡，可以用腳本管理器來存紀錄：

```ts
perf: {
  key: "my-script-liquid-performance",
  storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  rememberMs: 5 * 3600_000,
}
```

## 減少透明度與強制色彩

`reducedTransparency: "ignore"`（或 `setReducedTransparency("ignore")`）會在 `prefers-reduced-transparency: reduce` 下保留玻璃效果。Windows 上這個查詢跟著系統的「透明效果」開關，所以視覺風格很強的網站有時會選擇忽略它。CSS 端則透過實例圖層上的 `[data-lg-reduced="ignore"]` 跟著切換。`forced-colors: active` 一律顯示不透明底色。

## 狀態與原因

```ts
createLiquidGlass({
  onState({ renderer, reason, fade }, el) {
    console.log(el, renderer, reason, fade);
  },
});
```

每個玻璃面各自呼叫，而且只在改變時呼叫。`renderer` 是 `"composite"`、`"gl"`、`"backdrop"`、`"mirror"`、`"blur"`、`"solid"`，或 `"off"`（`remove()` 或 `destroy()` 之後）。

| 原因 | 意思 |
| --- | --- |
| `reduced-transparency` | 尊重 `prefers-reduced-transparency: reduce`。 |
| `forced-colors` | 高對比模式。 |
| `backdrop-unavailable` | 不支援 `backdrop-filter`。 |
| `manual-lite` / `performance-lite` | 手動選了輕量模式／自動降級到輕量模式。 |
| `manual-move` / `performance-move` | 手動選了／自動降級成移動時淡出邊緣（僅 WebGL）。 |
| `composite-unfit` / `composite-budget` | 從合成器轉交給 WebGL（見上方）。 |
| `image-unavailable` / `image-security` | 桌布載入失敗／跨來源且沒有 CORS。 |
| `webgl-unavailable` / `context-lost` | 沒有 WebGL／context 遺失。 |
| `software-gpu` | 偵測到軟體繪圖。 |
| `not-visible` | 玻璃面被隱藏。 |

## 資源上限與安全性

- **跨來源圖片**以 `crossOrigin = "anonymous"` 載入，產生的副本會保留原本明確設定的 `crossorigin` 和 `referrerpolicy` 屬性。無法取樣的圖片（沒有 CORS 標頭、跨來源轉址）會退回霧面玻璃，不會丟出錯誤。
- **資源上限**：每個實例最多 64 個合成玻璃面、8 種不同的舊式模糊半徑（`0`–`64px`），每個玻璃面 4096px 和 4,000,000 個實體像素，總共 32,000,000 個，視窗大小改變時重新計算。超過合成器上限的玻璃面改用 WebGL；超過 WebGL 上限則改用霧面玻璃。
- **位移貼圖**必須是同源的 HTTP(S) 網址，不能帶 query 或 hash，否則會被忽略。
