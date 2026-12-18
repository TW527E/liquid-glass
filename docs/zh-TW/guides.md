# 指南

[English](../en/guides.md) · **繁體中文** · [简体中文](../zh-CN/guides.md)

- [單頁應用與無刷新換頁](#單頁應用與無刷新換頁)
- [輕量模式按鈕](#輕量模式按鈕)
- [更換背景](#更換背景)
- [Shadow root](#shadow-root)
- [使用者腳本](#使用者腳本)
- [手機](#手機)
- [無障礙](#無障礙)

## 單頁應用與無刷新換頁

整個瀏覽過程只用一個實例，並告訴它哪些元素加進來、哪些被移除。每頁都建立新實例的話，背景副本要整個重建，在 WebGL 上連 context 都要重建。

```ts
const glass = createLiquidGlass();
const SELECTOR = ".lg-glass, [data-lg-refract]";
const glassIn = (root: Element) => [
  ...(root.matches(SELECTOR) ? [root] : []),
  ...root.querySelectorAll<HTMLElement>(SELECTOR),
] as HTMLElement[];

router.beforeSwap((oldPage) => {
  for (const el of glassIn(oldPage)) glass.remove(el);
});
router.afterSwap((newPage) => {
  for (const el of glassIn(newPage)) glass.add(el);
  glass.refresh();
});
```

用 View Transitions 時，新頁面繪製期間顯示的是舊頁面的快照。在合成器路徑上，新的玻璃面出現 `data-refract-ready` 才算準備好；把轉場停住等看得到的玻璃面都準備好（最多等幾百 ms），就不會閃一下霧面玻璃：

```ts
const ready = () => [...document.querySelectorAll(".lg-refract--composite")]
  .map((layer) => layer.parentElement!)
  .filter((card) => {
    const r = card.getBoundingClientRect();
    return r.height > 0 && r.top < innerHeight && r.bottom > 0;
  })
  .every((card) => card.hasAttribute("data-refract-ready"));
```

轉場時要避免兩件事：

- 不要給玻璃元素自己的 `view-transition-name`。它的快照裡 `backdrop-filter` 不會被圓角裁切，會閃出方角。
- 不要命名在不同頁面尺寸不同的元素；轉場群組會對寬高做動畫，把玻璃拉伸。

只有在玻璃真的要消失時（例如離開某個微前端）才呼叫 `destroy()`。如果框架會換掉整份文件，可以在 `pagehide` 時呼叫。

完整的範例請看 [Liquid Glass WordPress 主題](https://github.com/TW527E/Liquid-Glass-WordPress-Theme)（`src/router.ts`、`src/main.ts`）。

## 輕量模式按鈕

```html
<button type="button" data-lg-lite-toggle
        data-lg-title-on="輕量模式：開" data-lg-title-off="輕量模式：關"
        aria-label="輕量模式：關" aria-pressed="false">輕量</button>
```

函式庫會處理點擊，並讓 `aria-pressed`、`title` 和 `aria-label` 保持同步，自動降級開啟輕量模式時也一樣。用 `liteToggle` 可以換選擇器，設成 `null` 則改由你自己的按鈕呼叫 `glass.setLite()`。要在其他地方跟著反應，就在 `document` 監聽 `lg:lite` 和 `lg:full`。

## 更換背景

```ts
import { preload, showBackground } from "@tw527e/liquid-glass";

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
async function next(url: string) {
  const src = await preload(url).catch(() => null);
  if (src) await showBackground(img, src, { fadeMs: 400 });
}
```

玻璃會自己跟著換圖（新圖就位時會發出 `lg:background`）。如果桌布是頁面自己畫的，就用新圖片呼叫 `glass.setBackground({ image, ... })`。

## Shadow root

```ts
import { createLiquidGlass, injectStyles } from "@tw527e/liquid-glass";

const shadow = host.attachShadow({ mode: "closed" });
const removeStyles = injectStyles(shadow, { components: false });
const glass = createLiquidGlass({ background: { image: wallpaperImg } });
glass.add(shadow.querySelector(".panel")!, { blur: 16, radius: 24 });
glass.cursor?.addRoot(shadow);
```

可設定的玻璃面把圖層的樣式寫在 inline，狀態放在這些圖層的 `data-lg-*` 屬性上，所以不需要 `<html>` 上的 class。傳入 `roots`（或呼叫 `addRoot`），游標才能在 shadow root 裡做命中測試。

## 使用者腳本

`dist/liquid-glass.iife.js`（套件匯出名稱 `@tw527e/liquid-glass/iife`）是一個沒有壓縮的單一檔案，只定義一個全域變數 `LiquidGlass`，開頭附 MIT 授權和版本號。它沒有動態 `import()`、沒有依賴，除了定義全域變數也沒有其他副作用，所以可以直接貼進使用者腳本（Greasy Fork 不接受壓縮過的程式碼）。每個 GitHub release 都會附上這個檔案。

```js
// ==UserScript==
// ...
// ==/UserScript==
/* 在這裡貼上指定版本的 dist/liquid-glass.iife.js */
LiquidGlass.injectStyles(document, { components: false });
const glass = LiquidGlass.createLiquidGlass({
  background: { image: wallpaperImg },
  perf: {
    key: "my-script-liquid-performance",
    storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  },
});
```

## 手機

![手機上的畫面](../images/phone.webp)

手機通常走 WebGL 路徑。慢的裝置交給自動降級處理，而 Safari 低耗電模式的穩定 30Hz 不會被誤判成慢。觸控螢幕上不會啟動磁吸游標。

## 無障礙

- 使用者開了 `prefers-reduced-transparency: reduce` 時會顯示霧面或不透明的玻璃，除非你設定 `reducedTransparency: "ignore"`。
- `forced-colors: active` 一律以系統色彩顯示不透明的面。
- `prefers-reduced-motion` 會讓游標保持關閉，並停止背景動畫。
- 背景的 HTML 是 `aria-hidden`；函式庫加上的玻璃圖層都是裝飾用，對輔助科技隱藏。
- 請在背景最亮和最暗的地方都檢查文字對比。加重 `--lg-scrim` 或 `--lg-glass` 是最快的解法。
