import { defineConfig } from "vite";

// The library build. The stylesheet is plain CSS and is copied as is (see package.json).
export default defineConfig({
  server: {
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        "**/.dev-tools/**",
        "**/HANDOFF.md",
        "**/wk/**",
      ],
    },
  },
  build: {
    lib: { entry: "src/index.ts", formats: ["es"], fileName: "liquid-glass" },
    sourcemap: true,
    minify: false,
  },
});
