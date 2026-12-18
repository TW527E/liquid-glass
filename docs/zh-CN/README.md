# liquid-glass 文档

[English](../en/README.md) · [繁體中文](../zh-TW/README.md) · **简体中文**

`@tw527e/liquid-glass` 把一般的元素变成叠在背景图上的玻璃，背景图由你决定。玻璃边缘会折射后面的画面，中间是雾面，滚动页面时玻璃和背景始终对齐。它不依赖任何运行时库，并且会在每种浏览器上挑一条成本最低、效果又正确的路径。

![浅色模式总览](../images/overview-light.webp)

![深色模式总览](../images/overview-dark.webp)

## 目录

| 页面 | 内容 |
| --- | --- |
| [入门](getting-started.md) | 安装、背景的 HTML 结构、第一张卡片、深浅色 |
| [API 参考](api.md) | `createLiquidGlass()` 的选项、实例、可设置的玻璃面、壁纸、背景辅助函数、所有导出 |
| [渲染路径](rendering.md) | 合成器、WebGL、SVG、CSS 四种路径；性能等级、自动降级、状态与原因、资源上限 |
| [磁吸光标](cursor.md) | iPadOS 风格光标、个别元素的效果、shadow root |
| [样式](styling.md) | 玻璃 class、组件、设计变量、自定义造型的规则 |
| [指南](guides.md) | 单页应用与无刷新换页、轻量模式按钮、shadow root、用户脚本、无障碍 |

## 重点一览

- **边缘真的会折射。** 48px 宽的边缘像厚透镜一样弯折背景，带一点色散和镜面高光。

  ![边缘折射特写](../images/refraction.webp)

- **滚动交给合成器。** 在 Chromium 和 Firefox 上，玻璃是一份由滚动驱动、套了 SVG 位移滤镜的背景副本，滚动的每一帧都不跑 JavaScript，也不会创建 WebGL context。
- **退路很完整。** Safari 和手机共用一个 WebGL context；没有 WebGL 的宽屏幕用 SVG 滤镜；软件渲染、轻量模式和 `prefers-reduced-transparency` 改用单纯的雾面玻璃。
- **会看自己的帧率。** 掉帧时自动降级，并记住几个小时；也可以放一个轻量模式按钮让访客自己选。
- **磁吸光标。** 可选的 iPadOS 风格光标，会吸附到按钮上，滑到砖块上会让它微微浮起。
- **麻烦的场景也能用。** sticky 和 fixed 元素、嵌套滚动容器、开放或封闭的 shadow root、popover、`showModal()` 对话框、高达 10000px 的元素。

## 使用这个库的项目

- [tw527e.zip](https://github.com/TW527E/tw527e.zip)：用 Astro 做的个人首页。
- [Liquid Glass WordPress 主题](https://github.com/TW527E/Liquid-Glass-WordPress-Theme)：支持无刷新换页的博客主题。
