#!/usr/bin/env node
// Regenerates the docs screenshots (docs/images) from demo/showcase.html. It writes PNG;
// the committed files are WebP, 1600px wide at most, quality 82 (Pillow: im.save(..., "WEBP", quality=82, method=6)).
//
//   pnpm build
//   python3 -m http.server 5181 --bind 127.0.0.1   # from the repo root, in another terminal
//   PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/docs-screenshots.mjs
//
// Needs a GPU-capable Chromium (CHROMIUM_PATH, default /usr/bin/chromium) so the compositor
// and WebGL paths render as they do for visitors; a software renderer shows frosted glass.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, "docs", "images");
mkdirSync(out, { recursive: true });
const base = process.env.LG_DEMO_URL ?? "http://127.0.0.1:5181/demo/showcase.html";
const pw = await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
const chromium = pw.chromium ?? pw.default.chromium;

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
  args: ["--no-sandbox", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=vulkan", "--enable-features=Vulkan"],
});

async function open(query, viewport = { width: 1280, height: 860 }, extra = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, ...extra });
  const page = await context.newPage();
  await page.goto(`${base}?${query}`, { waitUntil: "load" });
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1");
  await page.waitForTimeout(900);
  return { page, context };
}

async function shot(page, name, target) {
  const file = path.join(out, `${name}.png`);
  if (target) await page.locator(target).screenshot({ path: file });
  else await page.screenshot({ path: file });
  console.log("wrote", path.relative(root, file));
}

// Overview, light and dark.
for (const theme of ["light", "dark"]) {
  const { page, context } = await open(`theme=${theme}`);
  await shot(page, `overview-${theme}`);
  if (theme === "light") {
    await shot(page, "variants", "#variants");
    await shot(page, "components", "#components");
    // Edge refraction: the right edge of the last card, where the bridge cables bend.
    const card = await page.locator("#components > :last-child").boundingBox();
    const vw = page.viewportSize().width;
    const x = card.x + card.width * 0.45;
    await page.screenshot({
      path: path.join(out, "refraction.png"),
      clip: { x, y: card.y - 30, width: vw - x, height: Math.min(card.height + 90, 860 - card.y + 30) },
    });
    console.log("wrote docs/images/refraction.png");
  }
  await context.close();
}

// The same hero on each rendering path.
for (const [name, query] of [["path-composite", "engine=composite"], ["path-gl", "engine=gl"], ["path-lite", "lite=1"]]) {
  const { page, context } = await open(`theme=light&${query}`, { width: 900, height: 420 });
  await shot(page, name, "#hero");
  await context.close();
}

// Magnetic pointer: highlight on a button, lift on a tile.
{
  const { page, context } = await open("theme=light&cursor=1");
  const btn = await page.locator("#cta").boundingBox();
  await page.mouse.move(btn.x + 10, btn.y + 10);
  await page.mouse.move(btn.x + btn.width / 2 + 6, btn.y + btn.height / 2 + 3, { steps: 12 });
  await page.waitForTimeout(700);
  await shot(page, "cursor-highlight", "#hero");
  const tile = await page.locator(".lg-tile").boundingBox();
  await page.mouse.move(tile.x + tile.width * 0.6, tile.y + tile.height * 0.55, { steps: 16 });
  await page.waitForTimeout(700);
  await shot(page, "cursor-lift", "#components");
  await context.close();
}

// Phone.
{
  const { page, context } = await open("theme=light", { width: 390, height: 844 }, { isMobile: true, hasTouch: true });
  await shot(page, "phone");
  await context.close();
}

await browser.close();
