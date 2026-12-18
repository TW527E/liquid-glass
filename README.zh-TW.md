# @tw527e/liquid-glass

[English](README.md) · **繁體中文** · [简体中文](README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/@tw527e/liquid-glass)](https://www.npmjs.com/package/@tw527e/liquid-glass)
[![license](https://img.shields.io/npm/l/@tw527e/liquid-glass)](LICENSE)

把卡片變成疊在背景圖上的玻璃，背景圖由你決定。玻璃邊緣會折射後面的畫面，中間是霧面，捲動頁面時玻璃和背景始終對齊。執行時不依賴任何套件。

![城市天際線上的 Liquid Glass 卡片](https://raw.githubusercontent.com/TW527E/liquid-glass/main/docs/images/overview-light.webp)

- **邊緣真的會折射**：48px 寬的邊緣像厚透鏡一樣彎折背景，帶一點色散和鏡面高光。
- **捲動不跑 JavaScript**：在 Chromium 和 Firefox 上由合成器（compositor）移動一份位移過的背景副本，也不會建立 WebGL context。
- **每種瀏覽器都有對應做法**：Safari 和手機共用一個 WebGL context；沒有 WebGL 的寬螢幕用 SVG 濾鏡；軟體繪圖、輕量模式和「減少透明度」改用 CSS 霧面玻璃。
- **掉幀時自動降級**，並記住幾個小時；也可以放一顆輕量模式按鈕讓訪客自己選。
- **可選的 iPadOS 風格游標**：會吸附到按鈕上，滑到磚塊上會讓它微微浮起。
- **麻煩的情境也能用**：sticky 和 fixed 元素、巢狀捲動容器、shadow root、popover、模態對話框，以及高達 10000px 的元素。

## 安裝

```sh
npm install @tw527e/liquid-glass
```

## 快速開始

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>

<main>
  <section class="lg-card lg-glass" data-lg-refract>預設玻璃</section>
  <section class="lg-card lg-glass lg-glass--clear" data-lg-refract>清透玻璃</section>
  <section class="lg-card lg-glass lg-glass--tint" data-lg-refract>染色玻璃</section>
</main>
```

```ts
import "@tw527e/liquid-glass/style.css";
import "@tw527e/liquid-glass/components.css";
import { createLiquidGlass, preload, showBackground } from "@tw527e/liquid-glass";

const glass = createLiquidGlass({ cursor: true });

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
preload("/wallpaper.webp").then((src) => showBackground(img, src));
```

沒有用打包工具的話，直接載入 `dist/liquid-glass.iife.js`，再使用全域變數 `LiquidGlass`。

## 文件

| | |
| --- | --- |
| [入門](docs/zh-TW/getting-started.md) | 安裝、HTML 結構、第一張卡片、深淺色 |
| [API 參考](docs/zh-TW/api.md) | 選項、實例、可設定的玻璃面、桌布、輔助函式 |
| [渲染路徑](docs/zh-TW/rendering.md) | 合成器、WebGL、SVG、CSS；效能等級、自動降級、狀態與原因 |
| [磁吸游標](docs/zh-TW/cursor.md) | 選項、個別元素的效果、shadow root |
| [樣式](docs/zh-TW/styling.md) | class、元件、設計變數 |
| [指南](docs/zh-TW/guides.md) | SPA 與無刷新換頁、輕量模式按鈕、shadow root、使用者腳本 |

## 瀏覽器支援

| 瀏覽器 | 路徑 |
| --- | --- |
| Chrome、Edge、Opera、Vivaldi、Firefox | 合成器 |
| Safari（macOS、iOS）、大多數手機 | WebGL |
| 沒有 WebGL、寬度 960px 以上、有提供 `maps` | SVG 位移濾鏡 |
| 軟體繪圖、輕量模式、減少透明度 | CSS 霧面玻璃 |
| `forced-colors: active` | 不透明底色 |

## 使用這個函式庫的專案

- [tw527e.zip](https://github.com/TW527E/tw527e.zip)：用 Astro 做的個人首頁。
- [Liquid Glass WordPress 主題](https://github.com/TW527E/Liquid-Glass-WordPress-Theme)。

## 開發

```sh
pnpm install
pnpm build   # 產生 dist/liquid-glass.js、dist/liquid-glass.iife.js、dist/*.css、dist/*.d.ts
pnpm check   # 型別檢查
pnpm dev     # 範例伺服器；範例會 import ../dist，所以要先 build
pnpm maps    # 重新產生 maps/ 裡的 SVG 位移貼圖
```

`demo/` 裡的範例：`index`、`showcase`（文件截圖的來源，見 `scripts/docs-screenshots.mjs`）、`compare`、`surfaces`、`roots`、`compositor`（加 `?engine=gl` 強制用 WebGL）、`cursor-shadow-modal`，以及用來自動檢查的 `surfaces-check`、`cursor-check`、`iife-smoke`。

### 發佈新版本

把 `package.json` 的 `version` 改成新版本後合併到 `main`，[Publish workflow](.github/workflows/publish.yml) 就會建置、檢查、帶 provenance 發佈到 npm，再打上 `v<version>` 標籤並建立 GitHub Release。版本號帶連字號（例如 `0.4.0-beta.1`）會發到 `next` 標籤，並標成預先發行版。repo 裡沒有存 npm 權杖，npm 透過[受信任的發佈者](https://docs.npmjs.com/trusted-publishers)信任這個 workflow。

## 授權

[MIT](LICENSE)
