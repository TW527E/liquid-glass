# 磁吸光标

[English](../en/cursor.md) · [繁體中文](../zh-TW/cursor.md) · **简体中文**

一个受 iPadOS 启发、可选用的光标。柔和的圆点跟着鼠标走；靠近控件时变成包住它的玻璃底板；滑到砖块上会让它朝光标微微浮起；在文字上则变成直线光标。

![按钮上的 highlight 效果](../images/cursor-highlight.webp)
![砖块上的 lift 效果](../images/cursor-lift.webp)

## 启用

```ts
createLiquidGlass({ cursor: true });                       // 叠加模式：系统光标仍然看得到
createLiquidGlass({ cursor: { hideNative: true } });       // 自定义光标显示时取代系统光标
const pointer = initCursor({ defaultEffect: "highlight" }); // 不创建玻璃，只要光标
```

触摸等粗略指针设备不会启动光标；它也会尊重 `prefers-reduced-motion`，在 `forced-colors: active` 下关闭，而且会实时跟着这些媒体查询变化。

设了 `hideNative: true` 时，只有替代光标看得到的时候才会隐藏系统光标。闲置淡出、打字、触摸输入、窗口失焦、页面被隐藏、减少动态效果、原生控件，以及 `destroy()`，都会让系统光标回来；回到窗口后再移动鼠标，磁吸光标就会回来。

## 选项

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `hideNative` | `boolean` | `false` | 自定义光标显示时隐藏系统光标。 |
| `defaultEffect` | `"auto" \| "highlight" \| "lift" \| "hover"` | `"auto"` | 没有 `data-lg-cursor` 的目标使用的效果。`auto` 对高于 `wideHeight` 的目标用 `hover`，其余用 `highlight`。 |
| `selector` | `string` | `"a, button, [role='button'], summary, label, [data-lg-cursor]"` | 光标会吸附的元素。 |
| `ignore` | `string` | `"[data-lg-cursor='off']"` | 永远不吸附的元素。 |
| `textBeam` | `boolean` | `true` | 在文字和文字输入框上变成直线光标。 |
| `magnetize` | `boolean` | `true` | 让吸附中的控件朝光标轻微移动、缩放。 |
| `liftScale` | `number` | `1.02` | `lift` 目标的缩放比例。 |
| `wideHeight` | `number` | `72` | 高度超过这个 px 数时，`auto` 改用 `hover`。 |
| `parallax` | `number` | `0.2` | 吸附中的控件跟着光标移动的比例。 |
| `maxShift` | `number` | `8` | 最大位移，单位 px。 |
| `idleHideMs` | `number` | 有 `hideNative` 时 `3000`，否则 `0` | 闲置多少 ms 后淡出圆点（`0` 表示不淡出）。 |
| `roots` | `(Document \| ShadowRoot)[]` | `[document]` | 额外要做命中测试的 shadow root，封闭的也可以。不支持 iframe 的 document。 |
| `resolve` | `(hit) => Element \| rect \| null` | — | 把命中的元素对应到要吸附的元素（或矩形），返回 `null` 则忽略。 |
| `variant` | `(target) => string \| undefined` | — | 在光标外框设置 `data-lg-variant`，方便网站自己调样式，例如 `nav` 或 `slider`。 |
| `tone` | `(el) => "light" \| "dark" \| undefined` | 依 `color` 推断 | 光标底下要用哪一组配色。 |

## 个别元素的效果

在元素上设置 `data-lg-cursor`：

| 值 | 效果 |
| --- | --- |
| `highlight` | 控件外围出现玻璃底板，光标和控件都朝鼠标倾。按钮、链接和胶囊按钮默认用这个。 |
| `lift` | 圆点化成一层光泽，砖块微微浮起、放大（期间会设 `data-lg-lifted`）。 |
| `hover` | 大卡片用的淡淡聚光，卡片本身不动。 |
| `beam` | 强制显示直线光标。 |
| `off` | 不吸附。 |
| `native` | 隐藏自定义光标，显示系统光标。滑到 `iframe`、`object`、`embed`、`select`、`input[type="range"]` 和 `input[type="color"]` 上会自动应用。 |

特殊造型的微调：

- `data-lg-cursor-pad="<px>"`：覆盖目标周围的留白（`0`–`24`）。
- `data-lg-cursor-radius="<px>"`：覆盖底板的圆角。
- `data-lg-cursor-magnet="0"`：保留底板，但不移动元素（适合 `position: fixed` 的控件）。

跨好几行的行内链接会被跳过，不会套上框。

## Handle

```ts
const handle = glass.cursor ?? initCursor();
handle.setEnabled(false);       // 暂停；handle.enabled 回报网站的设置
handle.setHideNative(true);
handle.addRoot(shadowRoot);     // 之后才创建的 shadow root
handle.removeRoot(shadowRoot);
handle.refresh();               // 版面改变后重新采样圆角和命中测试
handle.destroy();               // 移除外框和监听，还原系统光标和目标的样式
```

光标外框会盖在之后才打开的 `showModal()` 对话框和 popover 上方；内部滚动容器滚动时会重新挑选目标。

## 光标样式

光标的颜色都是变量（`--lg-pointer`、`--lg-pointer-dot`、`--lg-pointer-dot-ring`、`--lg-pointer-snap`、`--lg-pointer-snap-edge`、`--lg-pointer-lift`、`--lg-pointer-wide`、`--lg-pointer-beam`、`--lg-pointer-edge`），叠放顺序则是 `--lg-cursor-z`（默认 `9999`）。见[样式](styling.md#设计变量)。
