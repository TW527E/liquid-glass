# @tw527e/liquid-glass

[English](README.md) · [繁體中文](README.zh-TW.md) · **简体中文**

[![npm](https://img.shields.io/npm/v/@tw527e/liquid-glass)](https://www.npmjs.com/package/@tw527e/liquid-glass)
[![license](https://img.shields.io/npm/l/@tw527e/liquid-glass)](LICENSE)

把卡片变成叠在背景图上的玻璃，背景图由你决定。玻璃边缘会折射后面的画面，中间是雾面，滚动页面时玻璃和背景始终对齐。运行时没有任何依赖。

![城市天际线上的 Liquid Glass 卡片](https://raw.githubusercontent.com/TW527E/liquid-glass/main/docs/images/overview-light.webp)

- **边缘真的会折射**：48px 宽的边缘像厚透镜一样弯折背景，带一点色散和镜面高光。
- **滚动不跑 JavaScript**：在 Chromium 和 Firefox 上由合成器（compositor）移动一份位移过的背景副本，也不会创建 WebGL context。
- **每种浏览器都有对应做法**：Safari 和手机共用一个 WebGL context；没有 WebGL 的宽屏幕用 SVG 滤镜；软件渲染、轻量模式和「减少透明度」改用 CSS 雾面玻璃。
- **掉帧时自动降级**，并记住几个小时；也可以放一个轻量模式按钮让访客自己选。
- **可选的 iPadOS 风格光标**：会吸附到按钮上，滑到砖块上会让它微微浮起。
- **麻烦的场景也能用**：sticky 和 fixed 元素、嵌套滚动容器、shadow root、popover、模态对话框，以及高达 10000px 的元素。

## 安装

```sh
npm install @tw527e/liquid-glass
```

## 快速开始

```html
<div class="lg-bg" aria-hidden="true">
  <img class="lg-bg__img" alt="" />
  <div class="lg-bg__scrim"></div>
</div>

<main>
  <section class="lg-card lg-glass" data-lg-refract>默认玻璃</section>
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

没有用打包工具的话，直接加载 `dist/liquid-glass.iife.js`，再使用全局变量 `LiquidGlass`。

## 文档

| | |
| --- | --- |
| [入门](docs/zh-CN/getting-started.md) | 安装、HTML 结构、第一张卡片、深浅色 |
| [API 参考](docs/zh-CN/api.md) | 选项、实例、可设置的玻璃面、壁纸、辅助函数 |
| [渲染路径](docs/zh-CN/rendering.md) | 合成器、WebGL、SVG、CSS；性能等级、自动降级、状态与原因 |
| [磁吸光标](docs/zh-CN/cursor.md) | 选项、个别元素的效果、shadow root |
| [样式](docs/zh-CN/styling.md) | class、组件、设计变量 |
| [指南](docs/zh-CN/guides.md) | SPA 与无刷新换页、轻量模式按钮、shadow root、用户脚本 |

## 浏览器支持

| 浏览器 | 路径 |
| --- | --- |
| Chrome、Edge、Opera、Vivaldi、Firefox | 合成器 |
| Safari（macOS、iOS）、大多数手机 | WebGL |
| 没有 WebGL、宽度 960px 以上、有提供 `maps` | SVG 位移滤镜 |
| 软件渲染、轻量模式、减少透明度 | CSS 雾面玻璃 |
| `forced-colors: active` | 不透明底色 |

## 使用这个库的项目

- [tw527e.zip](https://github.com/TW527E/tw527e.zip)：用 Astro 做的个人首页。
- [Liquid Glass WordPress 主题](https://github.com/TW527E/Liquid-Glass-WordPress-Theme)。

## 开发

```sh
pnpm install
pnpm build   # 产生 dist/liquid-glass.js、dist/liquid-glass.iife.js、dist/*.css、dist/*.d.ts
pnpm check   # 类型检查
pnpm dev     # 示例服务器；示例会 import ../dist，所以要先 build
pnpm maps    # 重新产生 maps/ 里的 SVG 位移贴图
```

`demo/` 里的示例：`index`、`showcase`（文档截屏的来源，见 `scripts/docs-screenshots.mjs`）、`compare`、`surfaces`、`roots`、`compositor`（加 `?engine=gl` 强制用 WebGL）、`cursor-shadow-modal`，以及用来自动检查的 `surfaces-check`、`cursor-check`、`iife-smoke`。

### 发布新版本

把 `package.json` 的 `version` 改成新版本后合并到 `main`，[Publish workflow](.github/workflows/publish.yml) 就会构建、检查、带 provenance 发布到 npm，再打上 `v<version>` 标签并创建 GitHub Release。版本号带连字符（例如 `0.4.0-beta.1`）会发布到 `next` 标签，并标记为预发布版本。仓库里没有保存 npm 令牌，npm 通过[可信发布者](https://docs.npmjs.com/trusted-publishers)信任这个 workflow。

## 授权

[MIT](LICENSE)
