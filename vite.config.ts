import { readFileSync } from "node:fs";
import { defineConfig, type Plugin, type UserConfig } from "vite";

// The library build. The stylesheet is plain CSS and is copied as is (see package.json).
const denyFs = [
  ".env",
  ".env.*",
  "*.{crt,pem,key,p12,pfx,cer,der}",
  ".npmrc",
  ".yarnrc.yml",
  "**/.git/**",
  "**/.dev-tools/**",
  "**/HANDOFF.md",
  "**/wk/**",
];

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
const license = readFileSync(new URL("./LICENSE", import.meta.url), "utf8").trimEnd();

function iifeBannerPlugin(): Plugin {
  const banner = `/*!\n * @tw527e/liquid-glass v${pkg.version}\n *\n * ${license.replace(/\n/g, "\n * ")}\n */\n`;
  return {
    name: "liquid-glass-iife-banner",
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === "chunk" && item.fileName.endsWith(".iife.js")) {
          item.code = banner + item.code;
        }
      }
    },
  };
}

const sharedBuild = {
  sourcemap: true,
  minify: false as const,
  target: "es2022",
};

const esConfig: UserConfig = {
  server: { fs: { deny: denyFs } },
  build: {
    ...sharedBuild,
    emptyOutDir: true,
    lib: { entry: "src/index.ts", formats: ["es"], fileName: "liquid-glass" },
  },
};

const iifeConfig: UserConfig = {
  server: { fs: { deny: denyFs } },
  plugins: [iifeBannerPlugin()],
  build: {
    ...sharedBuild,
    emptyOutDir: false,
    lib: {
      entry: "src/iife.ts",
      formats: ["iife"],
      name: "LiquidGlass",
      fileName: "liquid-glass",
    },
  },
};

export default defineConfig(({ mode }) => (mode === "iife" ? iifeConfig : esConfig));