# 指南

[English](../en/guides.md) · [繁體中文](../zh-TW/guides.md) · **简体中文**

- [单页应用与无刷新换页](#单页应用与无刷新换页)
- [轻量模式按钮](#轻量模式按钮)
- [更换背景](#更换背景)
- [Shadow root](#shadow-root)
- [用户脚本](#用户脚本)
- [手机](#手机)
- [无障碍](#无障碍)

## 单页应用与无刷新换页

整个浏览过程只用一个实例，并告诉它哪些元素加进来、哪些被移除。每页都创建新实例的话，背景副本要整个重建，在 WebGL 上连 context 都要重建。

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

用 View Transitions 时，新页面绘制期间显示的是旧页面的快照。在合成器路径上，新的玻璃面出现 `data-refract-ready` 才算准备好；把转场停住等看得到的玻璃面都准备好（最多等几百 ms），就不会闪一下雾面玻璃：

```ts
const ready = () => [...document.querySelectorAll(".lg-refract--composite")]
  .map((layer) => layer.parentElement!)
  .filter((card) => {
    const r = card.getBoundingClientRect();
    return r.height > 0 && r.top < innerHeight && r.bottom > 0;
  })
  .every((card) => card.hasAttribute("data-refract-ready"));
```

转场时要避免两件事：

- 不要给玻璃元素自己的 `view-transition-name`。它的快照里 `backdrop-filter` 不会被圆角裁切，会闪出方角。
- 不要命名在不同页面尺寸不同的元素；转场群组会对宽高做动画，把玻璃拉伸。

只有在玻璃真的要消失时（例如离开某个微前端）才调用 `destroy()`。如果框架会换掉整份文档，可以在 `pagehide` 时调用。

完整的示例请看 [Liquid Glass WordPress 主题](https://github.com/TW527E/Liquid-Glass-WordPress-Theme)（`src/router.ts`、`src/main.ts`）。

## 轻量模式按钮

```html
<button type="button" data-lg-lite-toggle
        data-lg-title-on="轻量模式：开" data-lg-title-off="轻量模式：关"
        aria-label="轻量模式：关" aria-pressed="false">轻量</button>
```

库会处理点击，并让 `aria-pressed`、`title` 和 `aria-label` 保持同步，自动降级打开轻量模式时也一样。用 `liteToggle` 可以换选择器，设成 `null` 则改由你自己的按钮调用 `glass.setLite()`。要在其他地方跟着反应，就在 `document` 监听 `lg:lite` 和 `lg:full`。

## 更换背景

```ts
import { preload, showBackground } from "@tw527e/liquid-glass";

const img = document.querySelector<HTMLImageElement>(".lg-bg__img")!;
async function next(url: string) {
  const src = await preload(url).catch(() => null);
  if (src) await showBackground(img, src, { fadeMs: 400 });
}
```

玻璃会自己跟着换图（新图就位时会发出 `lg:background`）。如果壁纸是页面自己画的，就用新图片调用 `glass.setBackground({ image, ... })`。

## Shadow root

```ts
import { createLiquidGlass, injectStyles } from "@tw527e/liquid-glass";

const shadow = host.attachShadow({ mode: "closed" });
const removeStyles = injectStyles(shadow, { components: false });
const glass = createLiquidGlass({ background: { image: wallpaperImg } });
glass.add(shadow.querySelector(".panel")!, { blur: 16, radius: 24 });
glass.cursor?.addRoot(shadow);
```

可设置的玻璃面把图层的样式写在 inline，状态放在这些图层的 `data-lg-*` 属性上，所以不需要 `<html>` 上的 class。传入 `roots`（或调用 `addRoot`），光标才能在 shadow root 里做命中测试。

## 用户脚本

`dist/liquid-glass.iife.js`（包导出名称 `@tw527e/liquid-glass/iife`）是一个没有压缩的单一文件，只定义一个全局变量 `LiquidGlass`，开头附 MIT 授权和版本号。它没有动态 `import()`、没有依赖，除了定义全局变量也没有其他副作用，所以可以直接贴进用户脚本（Greasy Fork 不接受压缩过的代码）。每个 GitHub release 都会附上这个文件。

```js
// ==UserScript==
// ...
// ==/UserScript==
/* 在这里粘贴指定版本的 dist/liquid-glass.iife.js */
LiquidGlass.injectStyles(document, { components: false });
const glass = LiquidGlass.createLiquidGlass({
  background: { image: wallpaperImg },
  perf: {
    key: "my-script-liquid-performance",
    storage: { get: (k) => GM_getValue(k, null), set: (k, v) => GM_setValue(k, v) },
  },
});
```

## 手机

![手机上的画面](../images/phone.webp)

手机通常走 WebGL 路径。慢的设备交给自动降级处理，而 Safari 低耗电模式的稳定 30Hz 不会被误判成慢。触摸屏幕上不会启动磁吸光标。

## 无障碍

- 用户开了 `prefers-reduced-transparency: reduce` 时会显示雾面或不透明的玻璃，除非你设置 `reducedTransparency: "ignore"`。
- `forced-colors: active` 一律以系统色彩显示不透明的面。
- `prefers-reduced-motion` 会让光标保持关闭，并停止背景动画。
- 背景的 HTML 是 `aria-hidden`；库加上的玻璃图层都是装饰用，对辅助科技隐藏。
- 请在背景最亮和最暗的地方都检查文字对比。加重 `--lg-scrim` 或 `--lg-glass` 是最快的解法。
