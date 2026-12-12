/**
 * Single-file IIFE entry for userscript embedding (`LiquidGlass` global).
 * Re-exports the ES module surface plus stylesheet helpers.
 */
export * from "./index";
export { componentsCss, css, injectStyles, liquidGlassCss, type InjectStylesOptions } from "./styles";