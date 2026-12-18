# liquid-glass 文件

[English](../en/README.md) · **繁體中文** · [简体中文](../zh-CN/README.md)

`@tw527e/liquid-glass` 把一般的元素變成疊在背景圖上的玻璃，背景圖由你決定。玻璃邊緣會折射後面的畫面，中間是霧面，捲動頁面時玻璃和背景始終對齊。它不依賴任何執行時套件，並且會在每種瀏覽器上挑一條成本最低、效果又正確的路徑。

![淺色模式總覽](../images/overview-light.webp)

![深色模式總覽](../images/overview-dark.webp)

## 目錄

| 頁面 | 內容 |
| --- | --- |
| [入門](getting-started.md) | 安裝、背景的 HTML 結構、第一張卡片、深淺色 |
| [API 參考](api.md) | `createLiquidGlass()` 的選項、實例、可設定的玻璃面、桌布、背景輔助函式、所有匯出 |
| [渲染路徑](rendering.md) | 合成器、WebGL、SVG、CSS 四種路徑；效能等級、自動降級、狀態與原因、資源上限 |
| [磁吸游標](cursor.md) | iPadOS 風格游標、個別元素的效果、shadow root |
| [樣式](styling.md) | 玻璃 class、元件、設計變數、自訂造型的規則 |
| [指南](guides.md) | 單頁應用與無刷新換頁、輕量模式按鈕、shadow root、使用者腳本、無障礙 |

## 重點一覽

- **邊緣真的會折射。** 48px 寬的邊緣像厚透鏡一樣彎折背景，帶一點色散和鏡面高光。

  ![邊緣折射特寫](../images/refraction.webp)

- **捲動交給合成器。** 在 Chromium 和 Firefox 上，玻璃是一份由捲動驅動、套了 SVG 位移濾鏡的背景副本，捲動的每一格都不跑 JavaScript，也不會建立 WebGL context。
- **退路很完整。** Safari 和手機共用一個 WebGL context；沒有 WebGL 的寬螢幕用 SVG 濾鏡；軟體繪圖、輕量模式和 `prefers-reduced-transparency` 改用單純的霧面玻璃。
- **會看自己的幀率。** 掉幀時自動降級，並記住幾個小時；也可以放一顆輕量模式按鈕讓訪客自己選。
- **磁吸游標。** 可選的 iPadOS 風格游標，會吸附到按鈕上，滑到磚塊上會讓它微微浮起。
- **麻煩的情境也能用。** sticky 和 fixed 元素、巢狀捲動容器、開放或封閉的 shadow root、popover、`showModal()` 對話框、高達 10000px 的元素。

## 使用這個函式庫的專案

- [tw527e.zip](https://github.com/TW527E/tw527e.zip)：用 Astro 做的個人首頁。
- [Liquid Glass WordPress 主題](https://github.com/TW527E/Liquid-Glass-WordPress-Theme)：支援無刷新換頁的部落格主題。
