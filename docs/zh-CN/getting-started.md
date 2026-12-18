# 入门

[English](../en/getting-started.md) · [繁體中文](../zh-TW/getting-started.md) · **简体中文**

## 安装

```sh
npm install @tw527e/liquid-glass
# 或
pnpm add @tw527e/liquid-glass
```

想固定在某个 commit，也可以直接用 GitHub 上的版本 tag：

```sh
pnpm add github:TW527E/liquid-glass#v0.3.2
```

pnpm 10 以后默认不运行安装脚本。从 GitHub 安装时，包要在安装当下 build，所以要在 `pnpm-workspace.yaml` 的 `allowBuilds`（或 `onlyBuiltDependencies`）列出这个 tarball。从 npm 安装则不用额外设置，包已经 build 好了。

## 1. 背景

玻璃要有东西可以折射。在 `<body>` 开头放一个固定的背景：

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>
```

`.lg-bg` 会盖满整个视口，滚动时保持不动。`.lg-bg__scrim` 是一层很薄的遮罩，让文字比较好读，颜色由 `--lg-scrim` 变量决定。

如果页面已经自己画了壁纸（`body` 的 `background-image`、canvas，或你在别人网站上跑的用户脚本），就不要用 `.lg-bg`，改成描述那张壁纸。请看[不用 `.lg-bg` 的壁纸](api.md#不用-lg-bg-的壁纸)。

## 2. 玻璃元素

```html
<main class="page">
  <section class="lg-card lg-glass" data-lg-refract>默认玻璃</section>
  <section class="lg-card lg-glass lg-glass--clear" data-lg-refract>清透玻璃</section>
  <section class="lg-card lg-glass lg-glass--tint" data-lg-refract>染色玻璃</section>
</main>
```

- `.lg-glass` 让元素变成雾面玻璃，并让光标的光照得到它。
- `data-lg-refract` 加上会折射的边缘。请用在至少 80×80px、四个角圆角都一样的元素上。
- `.lg-card` 来自可选的组件样式表，提供内边距和 28px 圆角。

![三种玻璃](../images/variants.webp)

## 3. 启动

```ts
import "@tw527e/liquid-glass/style.css";
import "@tw527e/liquid-glass/components.css"; // 可选：.lg-card、.lg-btn、.lg-pill、.lg-tile、.lg-bar、.lg-field
import { createLiquidGlass, preload, showBackground } from "@tw527e/liquid-glass";

const glass = createLiquidGlass();

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
preload("/wallpaper.webp").then((src) => showBackground(img, src));
```

`createLiquidGlass()` 会找到 `.lg-bg`、所有 `.lg-glass` 和 `[data-lg-refract]`，选好渲染路径后开始绘制。`glass.mode` 会告诉你它选了哪条路径。`preload()` 在屏幕外解码图片，`showBackground()` 再把它淡入，所以玻璃永远不会采样到加载到一半的图。

没有用打包工具的话，加载单文件版本，使用全局变量 `LiquidGlass`：

```html
<script src="https://unpkg.com/@tw527e/liquid-glass/dist/liquid-glass.iife.js"></script>
<script>
  LiquidGlass.injectStyles(document);
  LiquidGlass.createLiquidGlass();
</script>
```

## 4. 深色与浅色

变量会跟着 `prefers-color-scheme` 走。要固定某一种，在 `<html>` 设置 `data-theme`：

```html
<html data-theme="dark">
```

运行中直接改这个属性就行，玻璃会在下一帧应用新的变量。

## 5. 其他可选功能

```ts
createLiquidGlass({
  maps: "/liquid-glass-maps/", // 给没有 WebGL 的宽屏幕用的 SVG 退路（把 node_modules/@tw527e/liquid-glass/maps 拷贝到这里）
  cursor: true,                // 磁吸光标，见 cursor.md
  overscroll: ".page",         // 用自定义的回弹效果取代浏览器内置的
});
```

放一个让访客关掉折射的按钮，库会自动接手：

```html
<button type="button" data-lg-lite-toggle data-lg-title-on="轻量模式：开" data-lg-title-off="轻量模式：关">轻量</button>
```

## 接下来

- [API 参考](api.md)：所有选项。
- [渲染路径](rendering.md)：了解哪些东西在哪里运行。
- [指南](guides.md)：你的网站换页时不重新加载的话，请看这里。
