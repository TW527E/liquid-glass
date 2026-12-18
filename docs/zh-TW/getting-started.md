# 入門

[English](../en/getting-started.md) · **繁體中文** · [简体中文](../zh-CN/getting-started.md)

## 安裝

```sh
npm install @tw527e/liquid-glass
# 或
pnpm add @tw527e/liquid-glass
```

想固定在某個 commit，也可以直接用 GitHub 上的版本 tag：

```sh
pnpm add github:TW527E/liquid-glass#v0.3.2
```

pnpm 10 以後預設不執行安裝腳本。從 GitHub 安裝時，套件要在安裝當下 build，所以要在 `pnpm-workspace.yaml` 的 `allowBuilds`（或 `onlyBuiltDependencies`）列出這個 tarball。從 npm 安裝則不用額外設定，套件已經 build 好了。

## 1. 背景

玻璃要有東西可以折射。在 `<body>` 開頭放一個固定的背景：

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>
```

`.lg-bg` 會蓋滿整個視窗，捲動時保持不動。`.lg-bg__scrim` 是一層很薄的遮罩，讓文字比較好讀，顏色由 `--lg-scrim` 變數決定。

如果頁面已經自己畫了桌布（`body` 的 `background-image`、canvas，或你在別人網站上跑的使用者腳本），就不要用 `.lg-bg`，改成描述那張桌布。請看[不用 `.lg-bg` 的桌布](api.md#不用-lg-bg-的桌布)。

## 2. 玻璃元素

```html
<main class="page">
  <section class="lg-card lg-glass" data-lg-refract>預設玻璃</section>
  <section class="lg-card lg-glass lg-glass--clear" data-lg-refract>清透玻璃</section>
  <section class="lg-card lg-glass lg-glass--tint" data-lg-refract>染色玻璃</section>
</main>
```

- `.lg-glass` 讓元素變成霧面玻璃，並讓游標的光照得到它。
- `data-lg-refract` 加上會折射的邊緣。請用在至少 80×80px、四個角圓角都一樣的元素上。
- `.lg-card` 來自可選的元件樣式表，提供內距和 28px 圓角。

![三種玻璃](../images/variants.webp)

## 3. 啟動

```ts
import "@tw527e/liquid-glass/style.css";
import "@tw527e/liquid-glass/components.css"; // 可選：.lg-card、.lg-btn、.lg-pill、.lg-tile、.lg-bar、.lg-field
import { createLiquidGlass, preload, showBackground } from "@tw527e/liquid-glass";

const glass = createLiquidGlass();

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
preload("/wallpaper.webp").then((src) => showBackground(img, src));
```

`createLiquidGlass()` 會找到 `.lg-bg`、所有 `.lg-glass` 和 `[data-lg-refract]`，選好渲染路徑後開始繪製。`glass.mode` 會告訴你它選了哪條路徑。`preload()` 在畫面外解碼圖片，`showBackground()` 再把它淡入，所以玻璃永遠不會取樣到載到一半的圖。

沒有用打包工具的話，載入單檔版本，使用全域變數 `LiquidGlass`：

```html
<script src="https://unpkg.com/@tw527e/liquid-glass/dist/liquid-glass.iife.js"></script>
<script>
  LiquidGlass.injectStyles(document);
  LiquidGlass.createLiquidGlass();
</script>
```

## 4. 深色與淺色

變數會跟著 `prefers-color-scheme` 走。要固定某一種，在 `<html>` 設定 `data-theme`：

```html
<html data-theme="dark">
```

執行中直接改這個屬性就行，玻璃會在下一格畫面套用新的變數。

## 5. 其他可選功能

```ts
createLiquidGlass({
  maps: "/liquid-glass-maps/", // 給沒有 WebGL 的寬螢幕用的 SVG 退路（把 node_modules/@tw527e/liquid-glass/maps 複製到這裡）
  cursor: true,                // 磁吸游標，見 cursor.md
  overscroll: ".page",         // 用自訂的回彈效果取代瀏覽器內建的
});
```

放一顆讓訪客關掉折射的按鈕，函式庫會自動接手：

```html
<button type="button" data-lg-lite-toggle data-lg-title-on="輕量模式：開" data-lg-title-off="輕量模式：關">輕量</button>
```

## 接下來

- [API 參考](api.md)：所有選項。
- [渲染路徑](rendering.md)：了解哪些東西在哪裡執行。
- [指南](guides.md)：你的網站換頁時不重新載入的話，請看這裡。
