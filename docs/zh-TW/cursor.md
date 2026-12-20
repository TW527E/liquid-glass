# 磁吸游標

[English](../en/cursor.md) · **繁體中文** · [简体中文](../zh-CN/cursor.md)

一個受 iPadOS 啟發、可選用的游標。柔和的圓點跟著滑鼠走；靠近控制項時變成包住它的玻璃底板；滑到磚塊上會讓它朝游標微微浮起；在文字上則變成直線游標。

![按鈕上的 highlight 效果](../images/cursor-highlight.webp)
![磚塊上的 lift 效果](../images/cursor-lift.webp)

## 啟用

```ts
createLiquidGlass({ cursor: true });                       // 疊加模式：系統游標仍然看得到
createLiquidGlass({ cursor: { hideNative: true } });       // 自訂游標顯示時取代系統游標
const pointer = initCursor({ defaultEffect: "highlight" }); // 不建立玻璃，只要游標
```

觸控等粗略指標裝置不會啟動游標；它也會尊重 `prefers-reduced-motion`，在 `forced-colors: active` 下關閉，而且會即時跟著這些媒體查詢變化。

設了 `hideNative: true` 時，只有替代游標看得到的時候才會隱藏系統游標。閒置淡出、打字、觸控輸入、視窗失焦、頁面被隱藏、減少動態效果、原生控制項，以及 `destroy()`，都會讓系統游標回來；回到視窗後再移動滑鼠，磁吸游標就會回來。

## 選項

| 選項 | 型別 | 預設值 | 說明 |
| --- | --- | --- | --- |
| `hideNative` | `boolean` | `false` | 自訂游標顯示時隱藏系統游標。 |
| `defaultEffect` | `"auto" \| "highlight" \| "lift" \| "hover"` | `"auto"` | 沒有 `data-lg-cursor` 的目標使用的效果。`auto` 對高於 `wideHeight` 的目標用 `hover`，其餘用 `highlight`。 |
| `selector` | `string` | `"a, button, [role='button'], summary, label, [data-lg-cursor]"` | 游標會吸附的元素。 |
| `ignore` | `string` | `"[data-lg-cursor='off']"` | 永遠不吸附的元素。 |
| `textBeam` | `boolean` | `true` | 在文字和文字輸入框上變成直線游標。 |
| `magnetize` | `boolean` | `true` | 讓吸附中的控制項朝游標輕微移動、縮放。 |
| `liftScale` | `number` | `1.02` | `lift` 目標的縮放比例。 |
| `wideHeight` | `number` | `72` | 高度超過這個 px 數時，`auto` 改用 `hover`。 |
| `parallax` | `number` | `0.2` | 吸附中的控制項跟著游標移動的比例。 |
| `maxShift` | `number` | `8` | 最大位移，單位 px。 |
| `idleHideMs` | `number` | 有 `hideNative` 時 `3000`，否則 `0` | 閒置多少 ms 後淡出圓點（`0` 表示不淡出）。 |
| `roots` | `(Document \| ShadowRoot)[]` | `[document]` | 額外要做命中測試的 shadow root，封閉的也可以。不支援 iframe 的 document。 |
| `resolve` | `(hit) => Element \| rect \| null` | — | 把命中的元素對應到要吸附的元素（或矩形），回傳 `null` 則忽略。 |
| `variant` | `(target) => string \| undefined` | — | 在游標外框設定 `data-lg-variant`，方便網站自己調樣式，例如 `nav` 或 `slider`。 |
| `tone` | `(el) => "light" \| "dark" \| undefined` | 依 `color` 推斷 | 游標底下要用哪一組配色。 |

## 個別元素的效果

在元素上設定 `data-lg-cursor`：

| 值 | 效果 |
| --- | --- |
| `highlight` | 控制項外圍出現玻璃底板，游標和控制項都朝滑鼠傾。按鈕、連結和膠囊按鈕預設用這個。 |
| `lift` | 圓點化成一層光澤，磚塊微微浮起、放大（期間會設 `data-lg-lifted`）。 |
| `hover` | 大卡片用的淡淡聚光，卡片本身不動。 |
| `beam` | 強制顯示直線游標。 |
| `off` | 不吸附。 |
| `native` | 隱藏自訂游標，顯示系統游標。滑到 `iframe`、`object`、`embed`、`select`、`input[type="range"]` 和 `input[type="color"]` 上會自動套用。 |

特殊造型的微調：

- `data-lg-cursor-pad="<px>"`：覆寫目標周圍的留白（`0`–`24`）。
- `data-lg-cursor-radius="<px>"`：覆寫底板的圓角。
- `data-lg-cursor-magnet="0"`：保留底板，但不移動元素（適合 `position: fixed` 的控制項）。

跨好幾行的行內連結會被跳過，不會套上框。

## Handle

```ts
const handle = glass.cursor ?? initCursor();
handle.setEnabled(false);       // 暫停；handle.enabled 回報網站的設定
handle.setHideNative(true);
handle.addRoot(shadowRoot);     // 之後才建立的 shadow root
handle.removeRoot(shadowRoot);
handle.refresh();               // 版面改變後重新取樣圓角和命中測試
handle.destroy();               // 移除外框和監聽，還原系統游標和目標的樣式
```

游標外框會蓋在之後才打開的 `showModal()` 對話框和 popover 上方；內部捲動容器捲動時會重新挑選目標。

## 游標樣式

游標的顏色都是變數（`--lg-pointer`、`--lg-pointer-dot`、`--lg-pointer-dot-ring`、`--lg-pointer-snap`、`--lg-pointer-snap-edge`、`--lg-pointer-lift`、`--lg-pointer-wide`、`--lg-pointer-beam`、`--lg-pointer-edge`），疊放順序則是 `--lg-cursor-z`（預設 `9999`）。見[樣式](styling.md#設計變數)。
